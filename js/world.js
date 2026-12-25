/* The simulated street: vehicles, and the sound that reaches each of the four microphones.
 *
 * Sound is made sample by sample. Every microphone hears the source as it was r/c seconds ago,
 * so arrival-time differences, propagation delay and Doppler shift come out of the geometry.
 * x = east, y = north, metres. The robot hangs over the centre of the junction.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.SirenWorld = factory(root.SirenCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';
  const { HOP, G } = Core, C = 343, HEIGHT = 5.5, STOP = 12, LANE = 2.3;
  const OUT = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  const amp = dB => Math.SQRT2 * Math.pow(10, (dB - 120) / 20);   // 120 dB SPL = RMS 1.0

  const DEFAULTS = {
    fs: 8000, seed: 1,
    approach: 2, distance: 300, speed: 18,        // m, m/s
    vehicles: null,                               // per road [N, E, S, W]: 'none', 'ambulance' or 'fire'; null = one ambulance from `approach`
    gap: 0,                                       // s between departures when there are several
    siren: 'wail', sirenDb: 120,                  // ambulance siren type; dB SPL at 3 m
    noiseDb: 75,                                  // traffic noise at the robot, dB SPL
    traffic: 0.5, echoes: false,
    horn: false, beeper: false, jackhammer: false, phone: false, deadMic: false,
    detector: 'v2', gamma: 0.65, toneRatio: 4, minSpan: 130, hold: 3, green: 14, loudestFirst: false
  };
  // Extra sources: position, dB SPL at 1 m.
  const PROPS = {
    horn: { x: 14, y: -5, z: 1, dB: 108 }, beeper: { x: -20, y: 13, z: 1, dB: 102 },
    jackhammer: { x: 15, y: 15, z: 0.3, dB: 112 }, phone: { x: 11, y: -11, z: 1.4, dB: 95 }
  };

  function rng(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

  function sirenFreq(type, t) {
    const tri = p => { p -= Math.floor(p); return p < 0.5 ? 2 * p : 2 - 2 * p; };
    if (type === 'wail') return 600 + 900 * tri(t * 0.2);        // slow rise and fall, 5 s
    if (type === 'yelp') return 600 + 900 * tri(t * 3);          // fast, 3 per second
    if (type === 'fire') return 500 + 700 * tri(t * 0.3);        // deeper, 3.3 s; an illustration, not a specific model
    if (type === 'paper') { const p = t * 4.5; return 600 + 900 * (p - Math.floor(p)); }  // Eq. (1)
    return 0;
  }

  /* A tonal source whose phase history is kept, so it can be read at any past emission time. */
  class Tone {
    constructor(fs, n) { this.fs = fs; this.len = fs * 2; this.ph = new Float64Array(this.len); this.g = new Float64Array(this.len); this.n = n || 0; this.p = 0; }
    push(f, gain) { this.p += f / this.fs; const i = this.n++ % this.len; this.ph[i] = this.p; this.g[i] = gain; }
    read(at, harm) {
      const i = Math.floor(at); if (i < 0 || i < this.n - this.len + 1 || i + 1 >= this.n) return 0;
      const a = i % this.len, b = (i + 1) % this.len, u = at - i, g = this.g[a]; if (!g) return 0;
      const p = 2 * Math.PI * (this.ph[a] + u * (this.ph[b] - this.ph[a])); let y = Math.sin(p);
      for (let h = 0; h < harm.length; h++) y += harm[h] * Math.sin((h + 2) * p);
      return g * y;
    }
  }

  class World {
    constructor(cfg) { this.cfg = Object.assign({}, DEFAULTS, cfg); this.reset(); }

    reset() {
      const c = this.cfg; this.rand = rng(c.seed); this.t = 0; this.n = 0;
      this.det = new Core.Detector({ fs: c.fs }); this.paper = new Core.PaperDetector({ fs: c.fs }); this.ctl = new Core.Controller();
      const r = this.det.cfg.micSpacing / 2; this.mics = OUT.map(u => [u[0] * r, u[1] * r]);
      this.ch = [0, 1, 2, 3].map(() => new Float64Array(HOP));
      this.hornSrc = new Tone(c.fs); this.beepSrc = new Tone(c.fs); this.phoneSrc = new Tone(c.fs);
      this.lp = new Float64Array(5); this.jh = new Float64Array(c.fs * 2); this.jl = 0;
      this.lanes = [[], [], [], []]; this.next = [1, 2, 3, 4].map(() => this.rand() * 4); this.id = 0;
      this.evs = []; this.due = []; this.log = {}; this.live = {};
      this.applyLive();
      for (let k = 0; k < 600; k++) this.traffic(0.05);   // start with cars already on the road
      this.ctl.reset();
    }

    /* Settings that may change while running. */
    applyLive() {
      const c = this.cfg; this.det.cfg.toneRatio = c.toneRatio; this.det.cfg.minSpan = c.minSpan;
      this.paper.cfg.gamma = c.gamma; this.ctl.cfg.hold = c.hold; this.ctl.cfg.green = c.green; this.ctl.cfg.loudestFirst = c.loudestFirst;
    }

    pos(a, s, lat) { const u = OUT[a], q = LANE + (lat || 0); return [u[0] * s - u[1] * q, u[1] * s + u[0] * q]; }

    /* Sends every vehicle in the settings, `gap` seconds apart. */
    send() {
      const c = this.cfg, list = c.vehicles ? [2, 1, 0, 3].filter(a => c.vehicles[a] !== 'none').map(a => [a, c.vehicles[a]]) : [[c.approach, 'ambulance']];
      list.forEach(([a, kind], i) => this.due.push({ t: this.t + i * c.gap, a, kind })); this.log = {}; this.launch();
    }
    launch() {
      const c = this.cfg;
      this.due = this.due.filter(q => {
        if (q.t > this.t + 1e-6) return true;
        const fire = q.kind === 'fire', log = { sent: this.t }; if (this.log.sent === undefined) this.log = log;
        this.evs.push({ id: this.id++, a: q.a, kind: q.kind, s: c.distance, v: c.speed * 0.8, len: fire ? 9 : 7, log, src: new Tone(c.fs, this.n), phase: c.vehicles ? this.rand() * 10 : 0 }); return false;
      });
    }
    /* The vehicle nearest the junction that has not crossed yet, else the last one through. */
    get amb() { let b = null; for (const e of this.evs) if (!b || (e.s > -12) > (b.s > -12) || ((e.s > -12) === (b.s > -12) && Math.abs(e.s) < Math.abs(b.s))) b = e; return b; }

    gaussian() { return Math.sqrt(-2 * Math.log(this.rand() + 1e-12)) * Math.cos(2 * Math.PI * this.rand()); }

    /* ---- vehicles ---- */
    traffic(dt) {
      const c = this.cfg, H = this.ctl.heads, evs = this.evs;
      const idm = (v, v0, gap, dv) => { const s = 2.5 + Math.max(0, v * 1.2 + v * dv / 4.2); return 1.8 * (1 - Math.pow(v / v0, 4) - Math.pow(s / Math.max(gap, 0.3), 2)); };
      for (let a = 0; a < 4; a++) {
        const L = this.lanes[a], own = evs.filter(e => e.a === a);
        this.next[a] -= dt;
        if (this.next[a] <= 0 && c.traffic > 0) {
          this.next[a] = 1.6 + (0.4 + 1.2 * this.rand()) * 5 / (c.traffic * 2 + 0.05);
          const last = L[L.length - 1], clash = own.some(e => Math.abs(e.s - 170) < 25);
          if ((!last || last.s < 155) && !clash) L.push({ id: this.id++, s: 170, v: 12, lat: 0, len: 4.6 });
        }
        for (let i = 0; i < L.length; i++) {
          const q = L[i], lead = L[i - 1]; let v0 = 13, acc;
          const chased = Math.abs(q.s) > STOP + 1 && own.some(e => e.s > q.s - 4 && e.s - q.s < 50);
          if (chased) v0 = 4;
          const tl = chased ? 2.7 : 0; if (q.v > 0.7) q.lat += Math.max(-1.6 * dt, Math.min(1.6 * dt, tl - q.lat));
          acc = lead ? idm(q.v, v0, q.s - lead.s - 4.6, q.v - lead.v) : idm(q.v, v0, 1e3, 0);
          const yieldTo = H[a] !== G;
          if (yieldTo && q.s > STOP) { const g = q.s - STOP; if (q.v * q.v / 9 < g + 0.5) acc = Math.min(acc, idm(q.v, v0, g + 1.5, q.v)); }
          for (const e of own) if (e.s < q.s && q.s - e.s < 25 && q.lat < 1.6) acc = Math.min(acc, idm(q.v, v0, q.s - e.s - 2.5 - e.len / 2, q.v - e.v));
          q.v = Math.max(0, q.v + Math.max(-7, acc) * dt); q.s -= q.v * dt;
        }
        while (L.length && L[0].s < -170) L.shift();
      }
      for (const e of evs) {
        let v0 = c.speed, acc; const red = H[e.a] !== G && e.s > STOP - 2 && e.s < 40; if (red) v0 = Math.max(3.5, Math.min(c.speed, (e.s - STOP) * 0.7));
        acc = (e.kind === 'fire' ? 1 : 1.4) * idm(e.v, v0, 1e3, 0);
        for (const q of this.lanes[e.a]) if (q.s < e.s && q.lat < 1.7) acc = Math.min(acc, 1.3 * idm(e.v, v0, e.s - q.s - 2.5 - e.len / 2, e.v - q.v));
        // At a red light, wait for a crossing emergency vehicle that has the green, is in the junction, or is closer.
        if (H[e.a] !== G && e.s > STOP) {
          const cross = evs.some(o => o.a % 2 !== e.a % 2 && o.s > -STOP && ((H[o.a] === G && o.s < 90) || o.s < STOP || (o.s < 45 && (o.s < e.s || (o.s === e.s && o.id < e.id)))));
          if (cross) acc = Math.min(acc, idm(e.v, v0, e.s - STOP - e.len / 2 + 2, e.v));
        }
        e.v = Math.max(0, e.v + Math.max(-7, Math.min(3, acc)) * dt); e.s -= e.v * dt;
        const g = e.log; if (g.onRed === undefined && e.s < STOP - 2) g.onRed = H[e.a] === 0;   // light when it entered the junction
        if (!g.crossed && e.s < -STOP) { g.crossed = this.t; g.crossTime = this.t - g.sent; g.ideal = (c.distance + STOP) / c.speed; }
      }
      for (const e of evs) for (const o of evs) if (e.id < o.id && e.a % 2 !== o.a % 2 && Math.abs(e.s) < 7 && Math.abs(o.s) < 7) this.conflict = true;
      this.evs = evs.filter(e => e.s > -260);
    }

    /* ---- sound ---- */
    addTone(src, p0, p1, dBat1, harm, wall) {
      const fs = this.cfg.fs;
      for (let m = 0; m < 4; m++) {
        const d = p => Math.hypot(p[0] - this.mics[m][0], p[1] - this.mics[m][1], HEIGHT - p[2]);
        const r0 = d(p0), r1 = d(p1), A = r => amp(dBat1 - 20 * Math.log10(r) - 0.005 * r) * (wall || 1);
        const a0 = A(r0), a1 = A(r1), y = this.ch[m];
        for (let i = 0; i < HOP; i++) { const u = i / HOP, r = r0 + u * (r1 - r0); y[i] += (a0 + u * (a1 - a0)) * src.read(this.n + i - r / C * fs, harm); }
      }
    }

    sound(moves) {
      const c = this.cfg, fs = c.fs, dt = 1 / fs;
      for (const y of this.ch) y.fill(0);
      for (let i = 0; i < HOP; i++) {
        const t = this.t + i * dt;
        for (const m of moves) { const type = m.e.kind === 'fire' ? 'fire' : c.siren; m.e.src.push(sirenFreq(type, t + m.e.phase), c.siren !== 'off' ? 1 : 0); }
        this.hornSrc.push(415, c.horn && t % 2.6 < 1.7 ? 1 : 0);
        this.beepSrc.push(1050, c.beeper && t % 1 < 0.5 ? 1 : 0);
        this.phoneSrc.push(sirenFreq('yelp', t), c.phone ? 1 : 0);
      }
      for (const { e, p0, p1 } of moves) {
        const L = c.sirenDb + 20 * Math.log10(3);
        this.addTone(e.src, p0, p1, L, [0.3]);
        if (c.echoes) for (const w of [19, -19]) {          // facades either side of the road, 40% reflected
          const f = p => e.a % 2 ? [p[0], 2 * w - p[1], p[2]] : [2 * w - p[0], p[1], p[2]];
          this.addTone(e.src, f(p0), f(p1), L, [0.3], 0.4);
        }
      }
      const at = k => [PROPS[k].x, PROPS[k].y, PROPS[k].z];
      if (c.horn) this.addTone(this.hornSrc, at('horn'), at('horn'), PROPS.horn.dB, [0.8, 0.5, 0.3]);
      if (c.beeper) this.addTone(this.beepSrc, at('beeper'), at('beeper'), PROPS.beeper.dB, [0.1]);
      if (c.phone) this.addTone(this.phoneSrc, at('phone'), at('phone'), PROPS.phone.dB, [0.3]);

      // Jackhammer: 25 noise bursts a second, delayed per microphone.
      const JL = this.jh.length; 
      for (let i = 0; i < HOP; i++) { const t = this.t + i * dt, e = c.jackhammer && t % 3 < 2.2 ? Math.exp(-(t * 25 % 1) * 5) : 0; this.jl += 0.6 * (this.gaussian() - this.jl); this.jh[(this.n + i) % JL] = e * this.jl * 1.6; }
      // Traffic: low rumble plus hiss, mostly different at each microphone, partly shared.
      const nA = Math.pow(10, (c.noiseDb - 120) / 20), k = 0.35, J = PROPS.jackhammer;
      for (let m = 0; m < 4; m++) {
        const y = this.ch[m], r = Math.hypot(J.x - this.mics[m][0], J.y - this.mics[m][1], HEIGHT), ja = amp(J.dB - 20 * Math.log10(r)), jd = r / C * fs;
        for (let i = 0; i < HOP; i++) {
          this.lp[m] += k * (this.gaussian() - this.lp[m]);
          let v = y[i] + nA * (1.45 * this.lp[m] + 0.75 * this.gaussian());
          if (c.jackhammer) { const q = this.n + i - jd, a = Math.floor(q), u = q - a; if (a > 0) v += ja * ((1 - u) * this.jh[a % JL] + u * this.jh[(a + 1) % JL]); }
          if (c.deadMic && m === 1) v = 1e-5 * this.gaussian();
          y[i] = Math.max(-1, Math.min(1, v));
        }
      }
    }

    /* One 16 ms step of the whole system. */
    step() {
      const dt = HOP / this.cfg.fs, P = e => { const p = this.pos(e.a, e.s, 0); p.push(2.4); return p; };
      this.launch();
      const moves = this.evs.map(e => ({ e, p0: P(e) })); this.traffic(dt); for (const m of moves) m.p1 = P(m.e);
      this.sound(moves);
      const d = this.det.process(this.ch), pp = this.paper.process(this.ch[0]); this.paperOut = pp;
      const none = { on: false, level: -99, trend: 0 }; let sig;
      if (this.cfg.detector === 'off') sig = { siren: false, fault: false, roads: [none, none, none, none] };
      else if (this.cfg.detector === 'paper') sig = { siren: pp.siren, fault: false, roads: [none, none, { on: pp.siren, level: 0, trend: 0 }, none] };  // one light, one road: south
      else sig = d;
      this.sig = sig; this.ctl.update(dt, sig);
      for (const e of this.evs) {
        const g = e.log; if (g.heard === undefined && sig.roads[e.a].on) { g.heard = this.t; g.heardAt = Math.abs(e.s); }
        if (g.green === undefined && e.s > 0 && this.ctl.served(e.a) && this.ctl.heads[e.a] === G) { g.green = this.t; g.greenAt = e.s; g.target = e.a; }
      }
      this.n += HOP; this.t += dt;
    }
  }
  return { World, DEFAULTS, PROPS, OUT, STOP, LANE, HEIGHT, sirenFreq };
});
