/* Siren Signal Robot: detection core and signal controller.
 *
 * This is the same algorithm that runs on the robot (firmware/.../SirenCore.h).
 * tests/parity feeds both with the same audio and checks that they agree.
 *
 * Microphones: 0 = north, 1 = east, 2 = south, 3 = west, on a circle.
 * Bearings:    degrees clockwise from north. Approach n = the road a vehicle
 *              arrives FROM (0 N, 1 E, 2 S, 3 W).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SirenCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const N = 256, HOP = 128, C = 343;
  const DEFAULTS = {
    fs: 8000,
    micSpacing: 0.08,     // m between opposite microphones (< 9.5 cm keeps 1800 Hz unambiguous)
    fLo: 500, fHi: 1800,  // Hz, wider than 600-1500 to leave room for Doppler
    toneRatio: 4,         // peak must be this many times its bin's noise floor (4 = 6 dB)
    window: 0.64,         // s of ridge history examined
    tonalShare: 0.6,      // share of that window that must contain a clear tone
    minSpan: 130,         // Hz the tone must travel inside the window
    maxStep: 170,         // Hz per frame; bigger jumps are noise, not a sweep
    smoothShare: 0.7,     // share of steps that must be smaller than maxStep
    confirm: 0.1,         // s all tests must hold before a siren is declared
    keep: 0.6             // s a declared siren survives a failed test
  };

  /* In-place radix-2 complex FFT, N = 256. */
  const COS = new Float64Array(N / 2), SIN = new Float64Array(N / 2), REV = new Uint8Array(N), HANN = new Float64Array(N);
  for (let i = 0; i < N / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / N); SIN[i] = Math.sin(2 * Math.PI * i / N); }
  for (let i = 0; i < N; i++) {
    let r = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 128 >> b;
    REV[i] = r; HANN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  }
  function fft(re, im) {
    for (let i = 0; i < N; i++) { const j = REV[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= N; len <<= 1) {
      const h = len >> 1, st = N / len;
      for (let i = 0; i < N; i += len) for (let k = 0; k < h; k++) {
        const c = COS[k * st], s = SIN[k * st], a = i + k, b = a + h;
        const xr = re[b] * c + im[b] * s, xi = im[b] * c - re[b] * s;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }

  class Detector {
    constructor(cfg) { this.cfg = Object.assign({}, DEFAULTS, cfg); this.reset(); }

    reset() {
      const c = this.cfg;
      this.fps = c.fs / HOP; this.binHz = c.fs / N;
      this.k0 = Math.ceil(c.fLo / this.binHz); this.k1 = Math.floor(c.fHi / this.binHz);
      this.buf = [0, 1, 2, 3].map(() => new Float64Array(N));
      this.re = [0, 1].map(() => new Float64Array(N)); this.im = [0, 1].map(() => new Float64Array(N));
      this.Xr = [0, 1, 2, 3].map(() => new Float64Array(N / 2)); this.Xi = [0, 1, 2, 3].map(() => new Float64Array(N / 2));
      this.P = new Float64Array(N / 2); this.floor = new Float64Array(N / 2);
      this.W = Math.round(c.window * this.fps);
      this.hist = new Float64Array(this.W); this.hp = 0;  // 0 = no tone in that frame
      this.calm = 0; this.frame = 0; this.pass = 0; this.miss = 1e9;
      this.ux = 0; this.uy = 0; this.lf = 0; this.ls = 0; this.lvlInit = false;
      this.rms = [0, 0, 0, 0]; this.bad = 0;
      // One listener per road, so several sirens can be followed at once.
      this.ear = [0, 1, 2, 3].map(() => ({ hist: new Float64Array(this.W), pass: 0, miss: 1e9, ux: 0, uy: 0, lf: 0, ls: 0, pk: -99, init: false, on: false }));
      this.out = { roads: [0, 1, 2, 3].map(() => ({ on: false, tonal: 0, freq: 0, level: -99, trend: 0, bearing: 0 })), siren: false, fault: false, ratio: 0, freq: 0, tonal: 0, span: 0, smooth: 0,
        tests: { tone: false, sweep: false, smooth: false }, bearing: 0, quality: 0, approach: -1, trend: 0 };
    }

    /* Tests one stretch of tone history: enough tone, enough travel, smooth enough. */
    judge(hist) {
      const c = this.cfg, v = []; let steps = 0, good = 0, prev = 0;
      for (let i = 0; i < this.W; i++) {
        const x = hist[(this.hp + i) % this.W];
        if (x > 0) { v.push(x); if (prev > 0) { steps++; if (Math.abs(x - prev) < c.maxStep) good++; } }
        prev = x;
      }
      v.sort((a, b) => a - b);
      const j = { tonal: v.length / this.W, span: v.length > 4 ? v[Math.floor(0.9 * (v.length - 1))] - v[Math.floor(0.1 * (v.length - 1))] : 0, smooth: steps ? good / steps : 0 };
      j.tone = j.tonal >= c.tonalShare; j.sweep = j.tone && j.span >= c.minSpan; j.even = j.tone && j.smooth >= c.smoothShare; j.ok = j.sweep && j.even;
      return j;
    }

    /* Horizontal direction of the sound in the bins around kb, from the phase across each microphone pair. */
    direction(kb, f) {
      const { Xr, Xi } = this; let nr = 0, ni = 0, er = 0, ei = 0;
      for (let k = kb - 1; k <= kb + 1; k++) {
        nr += Xr[0][k] * Xr[2][k] + Xi[0][k] * Xi[2][k]; ni += Xi[0][k] * Xr[2][k] - Xr[0][k] * Xi[2][k];
        er += Xr[1][k] * Xr[3][k] + Xi[1][k] * Xi[3][k]; ei += Xi[1][k] * Xr[3][k] - Xr[1][k] * Xi[3][k];
      }
      const s = C / (2 * Math.PI * f * this.cfg.micSpacing), lim = v => Math.max(-1.2, Math.min(1.2, v));
      return [lim(Math.atan2(ei, er) * s), lim(Math.atan2(ni, nr) * s)];
    }

    /* Exact frequency of a peak, by fitting a parabola to three bins. */
    peakHz(kb) {
      const P = this.P, l = Math.log(P[kb - 1]), q = Math.log(P[kb]), r = Math.log(P[kb + 1]), den = l - 2 * q + r;
      const d = den < -1e-9 ? 0.5 * (l - r) / den : 0; return (kb + Math.max(-0.5, Math.min(0.5, d))) * this.binHz;
    }

    /* ch: four arrays of HOP samples in -1..1. Returns this.out. */
    process(ch) {
      const c = this.cfg, o = this.out, { re, im, Xr, Xi, P, floor, k0, k1 } = this;

      // 1. Window and transform. Two real channels share one complex FFT.
      for (let m = 0; m < 4; m++) {
        const b = this.buf[m]; b.copyWithin(0, HOP); let e = 0;
        for (let i = 0; i < HOP; i++) { b[N - HOP + i] = ch[m][i]; e += ch[m][i] * ch[m][i]; }
        this.rms[m] += 0.05 * (e / HOP - this.rms[m]);
        const dst = (m & 1) ? im[m >> 1] : re[m >> 1];
        for (let i = 0; i < N; i++) dst[i] = b[i] * HANN[i];
      }
      for (let p = 0; p < 2; p++) {
        fft(re[p], im[p]);
        for (let k = 1; k < N / 2; k++) {
          const a = re[p][k], b = im[p][k], d = re[p][N - k], e = im[p][N - k];
          Xr[2 * p][k] = (a + d) / 2; Xi[2 * p][k] = (b - e) / 2;
          Xr[2 * p + 1][k] = (b + e) / 2; Xi[2 * p + 1][k] = (d - a) / 2;
        }
      }
      for (let k = 1; k < N / 2; k++) {
        let s = 0; for (let m = 0; m < 4; m++) s += Xr[m][k] * Xr[m][k] + Xi[m][k] * Xi[m][k];
        P[k] = s / 4 + 1e-12;
      }
      this.frame++;

      // 2. Microphone health: one channel far from the median of the others.
      const srt = this.rms.slice().sort((a, b) => a - b), med = (srt[1] + srt[2]) / 2 + 1e-12;
      const off = srt[0] < med * 0.02 || srt[3] > med * 50;
      this.bad = off ? this.bad + 1 : Math.max(0, this.bad - 1);
      if (this.bad > this.fps) { o.fault = true; this.bad = this.fps * 2; } else if (this.bad === 0) o.fault = false;

      // 3. Causal noise floor per frequency bin. A steady tone (horn) is absorbed; a sweep is not.
      const warm = this.frame <= 20;
      for (let k = k0 - 1; k <= k1 + 1; k++) {
        if (warm) floor[k] += (P[k] - floor[k]) / this.frame;
        else floor[k] += 0.012 * (Math.min(P[k], 2.5 * floor[k]) - floor[k]);
      }

      // 4. Strongest tone relative to its own floor.
      let kb = k0, rb = 0;
      for (let k = k0; k <= k1; k++) { const r = P[k] / floor[k]; if (r > rb) { rb = r; kb = k; } }
      const f = this.peakHz(kb), tone = !warm && rb > c.toneRatio;
      o.ratio = rb; o.freq = tone ? f : 0;
      this.hist[this.hp] = o.freq;

      // 5. Every clear peak is handed to the road its direction points to; each road keeps its strongest one.
      const best = [0, 0, 0, 0], pow = [0, 0, 0, 0], dir = [null, null, null, null];
      if (!warm) for (let k = k0; k <= k1; k++) {
        if (P[k] <= c.toneRatio * floor[k] || P[k] < P[k - 1] || P[k] <= P[k + 1]) continue;
        const fk = this.peakHz(k), u = this.direction(k, fk), q = Math.hypot(u[0], u[1]);
        if (q < 0.8 || q > 1.4) continue;   // under 0.8 the source is almost directly below, where direction means little
        const a = Math.round((Math.atan2(u[0], u[1]) * 180 / Math.PI + 360) / 90) % 4;
        if (P[k] > pow[a]) { pow[a] = P[k]; best[a] = fk; dir[a] = u; }
      }
      for (let a = 0; a < 4; a++) this.ear[a].hist[this.hp] = best[a];
      this.hp = (this.hp + 1) % this.W;

      // 6. Does the tone move like a siren? Once for the strongest tone overall, once for each road.
      const j = this.judge(this.hist), t = o.tests;
      o.tonal = j.tonal; o.span = j.span; o.smooth = j.smooth; t.tone = j.tone; t.sweep = j.sweep; t.smooth = j.even;
      if (j.ok) { this.pass++; if (this.pass >= c.confirm * this.fps) this.miss = 0; } else { this.pass = 0; this.miss++; }
      let any = false;
      for (let a = 0; a < 4; a++) {
        const e = this.ear[a], R = o.roads[a], was = e.on, j2 = this.judge(e.hist), ok = j2.ok; R.tonal = j2.tonal;
        if (ok) { e.pass++; if (e.pass >= c.confirm * this.fps) e.miss = 0; } else { e.pass = 0; e.miss++; }
        R.on = e.on = !o.fault && e.miss < c.keep * this.fps; R.freq = best[a]; any = any || R.on;
        if (!best[a]) e.pk -= 10 / this.fps;
        else {
          // Envelope of the level: a frame where only a weaker harmonic was found must not look like a drop.
          const L = e.pk = Math.max(10 * Math.log10(pow[a]), e.pk - 10 / this.fps); if (!e.init || (R.on && !was)) { e.lf = e.ls = L; e.init = true; }
          e.lf += (L - e.lf) / (0.7 * this.fps); e.ls += (L - e.ls) / (2.5 * this.fps); R.level = e.lf; R.trend = e.lf - e.ls;
          e.ux += 0.08 * (dir[a][0] - e.ux); e.uy += 0.08 * (dir[a][1] - e.uy); R.bearing = (Math.atan2(e.ux, e.uy) * 180 / Math.PI + 360) % 360;
        }
      }
      const was = o.siren; o.siren = any || (!o.fault && this.miss < c.keep * this.fps);

      // 7. Direction of the strongest tone.
      if (tone) { const u = this.direction(kb, f); this.ux += 0.08 * (u[0] - this.ux); this.uy += 0.08 * (u[1] - this.uy); }
      o.quality = Math.min(1, Math.hypot(this.ux, this.uy));
      if (o.quality > 0.3) {
        o.bearing = (Math.atan2(this.ux, this.uy) * 180 / Math.PI + 360) % 360;
        o.approach = Math.round(o.bearing / 90) % 4;
      } else o.approach = -1;

      // 8. Getting louder or quieter? Fast average minus slow average of the tone level, dB.
      if (tone) {
        const L = 10 * Math.log10(P[kb]);
        if (!this.lvlInit || (o.siren && !was)) { this.lf = this.ls = L; this.lvlInit = true; }
        this.lf += (L - this.lf) / (0.7 * this.fps); this.ls += (L - this.ls) / (2.5 * this.fps);
        o.trend = this.lf - this.ls;
      }
      // A faint or diagonal siren may satisfy no single road. Then the overall direction decides.
      this.calm = any ? 0 : (this.calm || 0) + 1;
      if (o.siren && this.calm > 2 * this.fps && o.approach >= 0 && o.quality > 0.7) { const R = o.roads[o.approach]; R.on = true; R.level = this.lf; R.trend = o.trend; R.bearing = o.bearing; }
      return o;
    }
  }

  /* The published method: mean band magnitude, divided by the largest value so far, compared with 0.65,
   * then a 10-frame moving average. (The paper divides by the maximum of the whole recording,
   * which a live system cannot know; a running maximum is the closest causal equivalent.) */
  class PaperDetector {
    constructor(cfg) { this.cfg = Object.assign({ fs: 8000, gamma: 0.65 }, cfg); this.reset(); }
    reset() { this.buf = new Float64Array(N); this.re = new Float64Array(N); this.im = new Float64Array(N); this.max = 1e-9; this.last = new Array(10).fill(0); this.n = 0; this.out = { siren: false, level: 0, raw: false }; }
    process(x) {
      this.buf.copyWithin(0, HOP); for (let i = 0; i < HOP; i++) this.buf[N - HOP + i] = x[i];
      for (let i = 0; i < N; i++) { this.re[i] = this.buf[i] * HANN[i]; this.im[i] = 0; }
      fft(this.re, this.im); const b = this.cfg.fs / N; let s = 0, n = 0;
      for (let k = Math.ceil(600 / b); k <= 1500 / b; k++) { s += Math.hypot(this.re[k], this.im[k]); n++; }
      const e = s / n; this.max = Math.max(this.max, e);
      const o = this.out; o.level = e / this.max; o.raw = o.level > this.cfg.gamma;
      this.last[this.n++ % 10] = o.raw ? 1 : 0;
      o.siren = this.last.reduce((a, c) => a + c, 0) > 5; return o;
    }
  }

  /* Four-way signal controller. A head can only go green -> yellow -> red, and nothing turns green
   * until every conflicting head has been red for the all-red time.
   *
   * Several sirens: each road with an approaching siren joins a queue. The first in the queue is served,
   * together with the opposite road if that is waiting too (their paths do not cross). Everyone else is held
   * at red until the served vehicles have passed. The choice is not changed half-way. */
  const R = 0, Y = 1, G = 2;
  const TIMING = { green: 14, yellow: 3.5, allRed: 1.5, hold: 3, maxPreempt: 60, maxShared: 30, lockout: 20, loudestFirst: false };
  class Controller {
    constructor(cfg) { this.cfg = Object.assign({}, TIMING, cfg); this.reset(); }
    reset() {
      this.heads = [G, R, G, R]; this.want = [true, false, true, false]; this.yt = [0, 0, 0, 0];
      this.clear = 0; this.group = 0; this.gt = 0; this.mode = 'CYCLE'; this.target = -1; this.now = 0; this.preT = 0; this.reason = '';
      this.req = [0, 1, 2, 3].map(() => ({ wait: false, since: 0, level: -99, onT: 0, quiet: 1e9, fallT: 0, riseT: 0, passT: 0, lockT: 0, locked: false }));
    }
    served(i) { return this.mode === 'PREEMPT' && (i === this.target || (i === (this.target + 2) % 4 && this.req[i].wait)); }
    /* Roads with a siren that are being held at red, in the order they asked. */
    get queue() { return [0, 1, 2, 3].filter(i => this.req[i].wait && !this.served(i)).sort((a, b) => this.req[a].since - this.req[b].since); }

    /* d: { fault, roads: four of { on, level, trend } } */
    update(dt, d) {
      const c = this.cfg; this.now += dt;
      if (d.fault) { this.mode = 'FAULT'; this.target = -1; this.reason = 'Microphone fault'; for (const q of this.req) { q.wait = false; q.locked = false; q.onT = 0; } }
      else if (this.mode === 'FAULT') { this.mode = 'CYCLE'; this.reason = ''; this.group = 1; this.gt = 0; }

      if (this.mode !== 'FAULT') {
        for (let i = 0; i < 4; i++) {
          const q = this.req[i], s = d.roads[i], far = this.req[(i + 2) % 4], sf = d.roads[(i + 2) % 4];
          q.quiet = s.on ? 0 : q.quiet + dt; if (s.on) q.level = s.level;
          q.riseT = s.on && s.trend > 0.8 ? q.riseT + dt : 0;
          q.fallT = s.on && s.trend < -1.5 ? q.fallT + dt : 0;
          q.onT = s.on && s.trend > -0.5 ? q.onT + dt : 0;
          // A vehicle that drove away can fade in and out for a while, so its road stays locked unless the siren gets louder.
          q.lockT = q.locked ? q.lockT + dt : 0;
          if (q.locked && ((q.quiet > c.hold && q.lockT > c.lockout) || q.riseT > 2)) q.locked = false;
          if (!q.wait) {
            // The road opposite a siren gets a longer check: it may only be that vehicle driving away.
            if (!q.locked && q.onT > (far.wait ? 1.5 : 0.3)) { q.wait = true; q.since = this.now; q.passT = 0; }
          } else {
            // Gone past: this road is silent and the opposite one is getting quieter.
            q.passT = !s.on && sf.on && sf.trend < -0.5 ? q.passT + dt : 0;
            let end = '';
            if (q.passT > 0.4) { end = 'Vehicle has passed'; q.locked = true; if (!far.wait) far.locked = true; }
            else if (q.fallT > 1.5) { end = 'Vehicle has passed'; q.locked = true; }
            else if (q.quiet > c.hold) { end = 'Siren gone'; q.locked = this.served(i) && sf.on; }
            if (end) { q.wait = false; q.onT = 0; q.lockT = 0; this.reason = end; }
          }
        }
        this.preT += dt;
        if (this.mode === 'PREEMPT') {
          const t = this.target, o = (t + 2) % 4, others = this.queue.length > 0;
          if (this.preT > c.maxPreempt || (others && this.preT > c.maxShared)) {   // do not starve the others
            for (const i of [t, o]) if (this.req[i].wait) { if (others) this.req[i].since = this.now; else { this.req[i].wait = false; this.req[i].locked = true; } }
            this.reason = 'Time limit'; this.target = -1;
          } else if (!this.req[t].wait) this.target = this.req[o].wait ? o : -1;
        }
        if (this.target < 0) {
          let b = -1;
          for (let i = 0; i < 4; i++) if (this.req[i].wait && (b < 0 || (c.loudestFirst ? this.req[i].level > this.req[b].level : this.req[i].since < this.req[b].since))) b = i;
          if (b >= 0) { this.mode = 'PREEMPT'; this.target = b; this.preT = 0; this.last = b; }
          else if (this.mode === 'PREEMPT') { this.mode = 'CYCLE'; this.group = this.last % 2 === 0 ? 1 : 0; this.gt = 0; }
        } else this.last = this.target;
      }

      for (let i = 0; i < 4; i++) this.want[i] = this.mode === 'FAULT' ? false : this.mode === 'PREEMPT' ? this.served(i) : i % 2 === this.group;

      let busy = false;
      for (let i = 0; i < 4; i++) {
        if (this.heads[i] === G && !this.want[i]) { this.heads[i] = Y; this.yt[i] = 0; }
        else if (this.heads[i] === Y) { this.yt[i] += dt; if (this.yt[i] >= c.yellow) this.heads[i] = R; }
        if (this.heads[i] === Y) busy = true;
      }
      this.clear = busy ? 0 : this.clear + dt;
      if (this.clear >= c.allRed) for (let i = 0; i < 4; i++) if (this.want[i]) this.heads[i] = G;

      if (this.mode === 'CYCLE' && this.heads[this.group] === G) { this.gt += dt; if (this.gt >= c.green) { this.group = 1 - this.group; this.gt = 0; } }
      return this.heads;
    }
    get phase() {
      if (this.mode !== 'PREEMPT') return this.mode;
      return this.heads[this.target] === G ? 'EMERGENCY GREEN' : 'CLEARING';
    }
  }

  return { N, HOP, DEFAULTS, TIMING, Detector, PaperDetector, Controller, R, Y, G, fft, HANN };
});
