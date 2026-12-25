/* Siren Signal Robot: detection core and signal controller, C++ version of js/core.js.
 * No Arduino dependencies and no heap use, so it also compiles on a PC for tests/parity.
 * Microphones and approaches: 0 = north, 1 = east, 2 = south, 3 = west.
 */
#pragma once
#include <math.h>
#include <string.h>
#include <stdint.h>

namespace siren {

static const int N = 256, HOP = 128, HALF = 128, MAXW = 64;
static const float PI_F = 3.14159265358979f, C_SOUND = 343.0f;

struct Config {
  float fs = 8000, micSpacing = 0.08f, fLo = 500, fHi = 1800, toneRatio = 4;
  float window = 0.64f, tonalShare = 0.6f, minSpan = 130, maxStep = 170, smoothShare = 0.7f, confirm = 0.1f, keep = 0.6f;
};

struct Road { bool on = false; float freq = 0, level = -99, trend = 0, bearing = 0; };

struct Result {
  Road road[4];
  bool siren = false, fault = false;
  float ratio = 0, freq = 0, tonal = 0, span = 0, smooth = 0, bearing = 0, quality = 0, trend = 0;
  int approach = -1;
};

class Detector {
 public:
  Config cfg; Result out;
  explicit Detector(const Config &c = Config()) : cfg(c) { reset(); }

  void reset() {
    fps = cfg.fs / HOP; binHz = cfg.fs / N;
    k0 = (int)ceilf(cfg.fLo / binHz); k1 = (int)floorf(cfg.fHi / binHz);
    W = (int)lroundf(cfg.window * fps); if (W > MAXW) W = MAXW;
    calm = 0; for (int a = 0; a < 4; a++) ear[a] = Ear();
    memset(buf, 0, sizeof buf); memset(flr, 0, sizeof flr); memset(hist, 0, sizeof hist); memset(rms, 0, sizeof rms);
    hp = 0; frame = 0; pass = 0; miss = 1000000; ux = uy = lf = ls = 0; lvlInit = false; bad = 0; out = Result();
    for (int i = 0; i < N / 2; i++) { cs[i] = cosf(2 * PI_F * i / N); sn[i] = sinf(2 * PI_F * i / N); }
    for (int i = 0; i < N; i++) {
      int r = 0; for (int b = 0; b < 8; b++) if (i & (1 << b)) r |= 128 >> b;
      rev[i] = (uint8_t)r; hann[i] = 0.5f - 0.5f * cosf(2 * PI_F * i / N);
    }
  }

  /* ch[m] points to HOP new samples of microphone m, scaled to -1..1. */
  const Result &process(const float *const ch[4]) {
    // 1. Window and transform, two real channels per complex FFT.
    for (int m = 0; m < 4; m++) {
      memmove(buf[m], buf[m] + HOP, HOP * sizeof(float)); float e = 0;
      for (int i = 0; i < HOP; i++) { buf[m][N - HOP + i] = ch[m][i]; e += ch[m][i] * ch[m][i]; }
      rms[m] += 0.05f * (e / HOP - rms[m]);
      float *dst = (m & 1) ? im[m >> 1] : re[m >> 1];
      for (int i = 0; i < N; i++) dst[i] = buf[m][i] * hann[i];
    }
    for (int p = 0; p < 2; p++) {
      fft(re[p], im[p]);
      for (int k = 1; k < HALF; k++) {
        float a = re[p][k], b = im[p][k], d = re[p][N - k], e = im[p][N - k];
        Xr[2 * p][k] = (a + d) / 2; Xi[2 * p][k] = (b - e) / 2;
        Xr[2 * p + 1][k] = (b + e) / 2; Xi[2 * p + 1][k] = (d - a) / 2;
      }
    }
    for (int k = 1; k < HALF; k++) {
      float s = 0; for (int m = 0; m < 4; m++) s += Xr[m][k] * Xr[m][k] + Xi[m][k] * Xi[m][k];
      P[k] = s / 4 + 1e-12f;
    }
    if (frame < 1000000) frame++;

    // 2. Microphone health.
    float q4[4]; memcpy(q4, rms, sizeof q4); sort(q4, 4);
    float med = (q4[1] + q4[2]) / 2 + 1e-12f;
    bool off = q4[0] < med * 0.02f || q4[3] > med * 50;
    bad = off ? bad + 1 : (bad > 1 ? bad - 1 : 0);
    if (bad > fps) { out.fault = true; bad = fps * 2; } else if (bad == 0) out.fault = false;

    // 3. Noise floor per bin.
    bool warm = frame <= 20;
    for (int k = k0 - 1; k <= k1 + 1; k++) {
      if (warm) flr[k] += (P[k] - flr[k]) / frame;
      else { float p = P[k] < 2.5f * flr[k] ? P[k] : 2.5f * flr[k]; flr[k] += 0.012f * (p - flr[k]); }
    }

    // 4. Strongest tone relative to its floor.
    int kb = k0; float rb = 0;
    for (int k = k0; k <= k1; k++) { float r = P[k] / flr[k]; if (r > rb) { rb = r; kb = k; } }
    float f = peakHz(kb); bool tone = !warm && rb > cfg.toneRatio;
    out.ratio = rb; out.freq = tone ? f : 0;
    hist[hp] = out.freq;

    // 5. Hand every clear peak to the road its direction points to; each road keeps its strongest one.
    float best[4] = {0, 0, 0, 0}, pw[4] = {0, 0, 0, 0}, dx[4] = {0, 0, 0, 0}, dy[4] = {0, 0, 0, 0};
    if (!warm) for (int k = k0; k <= k1; k++) {
      if (P[k] <= cfg.toneRatio * flr[k] || P[k] < P[k - 1] || P[k] <= P[k + 1]) continue;
      float fk = peakHz(k), x, y; direction(k, fk, x, y); float q = sqrtf(x * x + y * y);
      if (q < 0.8f || q > 1.4f) continue;   // under 0.8 the source is almost directly below, where direction means little
      int a = (int)lroundf((atan2f(x, y) * 180 / PI_F + 360) / 90) % 4;
      if (P[k] > pw[a]) { pw[a] = P[k]; best[a] = fk; dx[a] = x; dy[a] = y; }
    }
    for (int a = 0; a < 4; a++) ear[a].hist[hp] = best[a];
    hp = (hp + 1) % W;

    // 6. Does the tone move like a siren? Once overall, once for each road.
    Judged j = judge(hist);
    out.tonal = j.tonal; out.span = j.span; out.smooth = j.smooth;
    if (j.ok) { if (pass < 1000000) pass++; if (pass >= cfg.confirm * fps) miss = 0; } else { pass = 0; if (miss < 1000000) miss++; }
    bool any = false;
    for (int a = 0; a < 4; a++) {
      Ear &e = ear[a]; Road &R = out.road[a]; bool wasOn = e.on;
      if (judge(e.hist).ok) { if (e.pass < 1000000) e.pass++; if (e.pass >= cfg.confirm * fps) e.miss = 0; } else { e.pass = 0; if (e.miss < 1000000) e.miss++; }
      R.on = e.on = !out.fault && e.miss < cfg.keep * fps; R.freq = best[a]; any = any || R.on;
      if (best[a] <= 0) { if (e.pk > -999) e.pk -= 10 / fps; }
      else {
        float L = 10 * log10f(pw[a]); e.pk -= 10 / fps; if (L > e.pk) e.pk = L; L = e.pk; if (!e.init || (R.on && !wasOn)) { e.lf = e.ls = L; e.init = true; }
        e.lf += (L - e.lf) / (0.7f * fps); e.ls += (L - e.ls) / (2.5f * fps); R.level = e.lf; R.trend = e.lf - e.ls;
        e.ux += 0.08f * (dx[a] - e.ux); e.uy += 0.08f * (dy[a] - e.uy); R.bearing = fmodf(atan2f(e.ux, e.uy) * 180 / PI_F + 360, 360);
      }
    }
    bool was = out.siren; out.siren = any || (!out.fault && miss < cfg.keep * fps);

    // 7. Direction of the strongest tone.
    if (tone) { float x, y; direction(kb, f, x, y); ux += 0.08f * (x - ux); uy += 0.08f * (y - uy); }
    float qual = sqrtf(ux * ux + uy * uy); out.quality = qual < 1 ? qual : 1;
    if (out.quality > 0.3f) {
      out.bearing = fmodf(atan2f(ux, uy) * 180 / PI_F + 360, 360);
      out.approach = (int)lroundf(out.bearing / 90) % 4;
    } else out.approach = -1;

    // 8. Louder or quieter.
    if (tone) {
      float L = 10 * log10f(P[kb]);
      if (!lvlInit || (out.siren && !was)) { lf = ls = L; lvlInit = true; }
      lf += (L - lf) / (0.7f * fps); ls += (L - ls) / (2.5f * fps); out.trend = lf - ls;
    }
    // A faint or diagonal siren may satisfy no single road. Then the overall direction decides.
    calm = any ? 0 : (calm < 1000000 ? calm + 1 : calm);
    if (out.siren && calm > 2 * fps && out.approach >= 0 && out.quality > 0.7f) { Road &R = out.road[out.approach]; R.on = true; R.level = lf; R.trend = out.trend; R.bearing = out.bearing; }
    return out;
  }

 private:
  struct Ear { float hist[MAXW] = {0}; int pass = 0, miss = 1000000; float ux = 0, uy = 0, lf = 0, ls = 0, pk = -99; bool init = false, on = false; } ear[4];
  int calm = 0;
  struct Judged { float tonal, span, smooth; bool ok; };

  /* Enough tone, enough travel, smooth enough. */
  Judged judge(const float *h) const {
    float v[MAXW], prev = 0; int n = 0, steps = 0, good = 0;
    for (int i = 0; i < W; i++) {
      float x = h[(hp + i) % W];
      if (x > 0) { v[n++] = x; if (prev > 0) { steps++; if (fabsf(x - prev) < cfg.maxStep) good++; } }
      prev = x;
    }
    sort(v, n);
    Judged j; j.tonal = (float)n / W; j.span = n > 4 ? v[9 * (n - 1) / 10] - v[(n - 1) / 10] : 0; j.smooth = steps ? (float)good / steps : 0;
    j.ok = j.tonal >= cfg.tonalShare && j.span >= cfg.minSpan && j.smooth >= cfg.smoothShare;
    return j;
  }
  /* Horizontal direction of the sound around bin kb, from the phase across each microphone pair. */
  void direction(int kb, float f, float &x, float &y) const {
    float nr = 0, ni = 0, er = 0, ei = 0;
    for (int k = kb - 1; k <= kb + 1; k++) {
      nr += Xr[0][k] * Xr[2][k] + Xi[0][k] * Xi[2][k]; ni += Xi[0][k] * Xr[2][k] - Xr[0][k] * Xi[2][k];
      er += Xr[1][k] * Xr[3][k] + Xi[1][k] * Xi[3][k]; ei += Xi[1][k] * Xr[3][k] - Xr[1][k] * Xi[3][k];
    }
    float s = C_SOUND / (2 * PI_F * f * cfg.micSpacing); x = clamp(atan2f(ei, er) * s, 1.2f); y = clamp(atan2f(ni, nr) * s, 1.2f);
  }
  float peakHz(int kb) const {
    float l = logf(P[kb - 1]), q = logf(P[kb]), r = logf(P[kb + 1]), den = l - 2 * q + r, d = den < -1e-9f ? 0.5f * (l - r) / den : 0;
    return (kb + clamp(d, 0.5f)) * binHz;
  }
  float fps, binHz; int k0, k1, W, hp, pass, miss; long frame; float ux, uy, lf, ls, bad; bool lvlInit;
  float buf[4][N], re[2][N], im[2][N], Xr[4][HALF], Xi[4][HALF], P[HALF], flr[HALF], hist[MAXW], rms[4];
  float cs[N / 2], sn[N / 2], hann[N]; uint8_t rev[N];

  static float clamp(float x, float m) { return x > m ? m : x < -m ? -m : x; }
  static void sort(float *a, int n) { for (int i = 1; i < n; i++) { float x = a[i]; int j = i - 1; while (j >= 0 && a[j] > x) { a[j + 1] = a[j]; j--; } a[j + 1] = x; } }
  void fft(float *a, float *b) {
    for (int i = 0; i < N; i++) { int j = rev[i]; if (j > i) { float t = a[i]; a[i] = a[j]; a[j] = t; t = b[i]; b[i] = b[j]; b[j] = t; } }
    for (int len = 2; len <= N; len <<= 1) {
      int h = len >> 1, st = N / len;
      for (int i = 0; i < N; i += len) for (int k = 0; k < h; k++) {
        float c = cs[k * st], s = sn[k * st]; int p = i + k, q = p + h;
        float xr = a[q] * c + b[q] * s, xi = b[q] * c - a[q] * s;
        a[q] = a[p] - xr; b[q] = b[p] - xi; a[p] += xr; b[p] += xi;
      }
    }
  }
};

enum Head : uint8_t { RED = 0, YELLOW = 1, GREEN = 2 };
enum Mode : uint8_t { CYCLE = 0, PREEMPT = 1, FAULT = 2 };
struct Timing { float green = 14, yellow = 3.5f, allRed = 1.5f, hold = 3, maxPreempt = 60, maxShared = 30, lockout = 20; bool loudestFirst = false; };

/* Green -> yellow -> red only, and no new green until all conflicting heads have been red for allRed.
 * Several sirens queue up: first come, first served, together with the opposite road if it is waiting too. */
class Controller {
 public:
  struct Request { bool wait = false, locked = false; float since = 0, level = -99, onT = 0, quiet = 1e6f, fallT = 0, riseT = 0, passT = 0, lockT = 0; };
  Timing cfg; Head heads[4]; Mode mode; int target; Request req[4];
  explicit Controller(const Timing &t = Timing()) : cfg(t) { reset(); }

  void reset() {
    for (int i = 0; i < 4; i++) { heads[i] = i % 2 ? RED : GREEN; yt[i] = 0; req[i] = Request(); }
    mode = CYCLE; target = -1; last = 0; clear = gt = preT = 0; group = 0;
  }
  bool served(int i) const { return mode == PREEMPT && (i == target || (i == (target + 2) % 4 && req[i].wait)); }

  void update(float dt, const Result &d) {
    for (Request &q : req) if (q.wait) q.since += dt;      // here: seconds spent waiting, so it never overflows
    if (d.fault) { mode = FAULT; target = -1; for (Request &q : req) { q.wait = q.locked = false; q.onT = 0; } }
    else if (mode == FAULT) { mode = CYCLE; group = 1; gt = 0; }

    if (mode != FAULT) {
      for (int i = 0; i < 4; i++) {
        Request &q = req[i], &far = req[(i + 2) % 4]; const Road &s = d.road[i], &sf = d.road[(i + 2) % 4];
        q.quiet = s.on ? 0 : (q.quiet < 1e6f ? q.quiet + dt : q.quiet); if (s.on) q.level = s.level;
        q.riseT = s.on && s.trend > 0.8f ? q.riseT + dt : 0;
        q.fallT = s.on && s.trend < -1.5f ? q.fallT + dt : 0;
        q.onT = s.on && s.trend > -0.5f ? q.onT + dt : 0;
        q.lockT = q.locked ? q.lockT + dt : 0;
        if (q.locked && ((q.quiet > cfg.hold && q.lockT > cfg.lockout) || q.riseT > 2)) q.locked = false;
        if (!q.wait) {
          if (!q.locked && q.onT > (far.wait ? 1.5f : 0.3f)) { q.wait = true; q.since = 0; q.passT = 0; }
        } else {
          q.passT = !s.on && sf.on && sf.trend < -0.5f ? q.passT + dt : 0;
          bool end = false;
          if (q.passT > 0.4f) { end = true; q.locked = true; if (!far.wait) far.locked = true; }
          else if (q.fallT > 1.5f) { end = true; q.locked = true; }
          else if (q.quiet > cfg.hold) { end = true; q.locked = served(i) && sf.on; }
          if (end) { q.wait = false; q.onT = 0; q.lockT = 0; }
        }
      }
      preT += dt;
      if (mode == PREEMPT) {
        int o = (target + 2) % 4; bool others = false;
        for (int i = 0; i < 4; i++) if (req[i].wait && !served(i)) others = true;
        if (preT > cfg.maxPreempt || (others && preT > cfg.maxShared)) {
          const int pair[2] = {target, o};
          for (int i : pair) if (req[i].wait) { if (others) req[i].since = 0; else { req[i].wait = false; req[i].locked = true; } }
          target = -1;
        } else if (!req[target].wait) target = req[o].wait ? o : -1;
      }
      if (target < 0) {
        int b = -1;
        for (int i = 0; i < 4; i++) if (req[i].wait && (b < 0 || (cfg.loudestFirst ? req[i].level > req[b].level : req[i].since > req[b].since))) b = i;
        if (b >= 0) { mode = PREEMPT; target = b; preT = 0; last = b; }
        else if (mode == PREEMPT) { mode = CYCLE; group = last % 2 == 0 ? 1 : 0; gt = 0; }
      } else last = target;
    }

    bool want[4], busy = false;
    for (int i = 0; i < 4; i++) want[i] = mode == FAULT ? false : mode == PREEMPT ? served(i) : i % 2 == group;
    for (int i = 0; i < 4; i++) {
      if (heads[i] == GREEN && !want[i]) { heads[i] = YELLOW; yt[i] = 0; }
      else if (heads[i] == YELLOW) { yt[i] += dt; if (yt[i] >= cfg.yellow) heads[i] = RED; }
      if (heads[i] == YELLOW) busy = true;
    }
    clear = busy ? 0 : (clear < 1e6f ? clear + dt : clear);
    if (clear >= cfg.allRed) for (int i = 0; i < 4; i++) if (want[i]) heads[i] = GREEN;
    if (mode == CYCLE && heads[group] == GREEN) { gt += dt; if (gt >= cfg.green) { group = 1 - group; gt = 0; } }
  }

 private:
  float yt[4], clear, gt, preT; int group, last;
};

}  // namespace siren
