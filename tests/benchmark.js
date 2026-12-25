/* node tests/benchmark.js   Reproduces every number in README.md and docs/REVIEW.md. Takes a few minutes. */
const fs = require('fs'), path = require('path'), Core = require('../js/core.js'), { World } = require('../js/world.js');
const { N, HOP, HANN, fft } = Core, med = a => a.sort((x, y) => x - y)[a.length >> 1], pct = (a, p) => a.sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const res = {};

/* A. The paper's own experiment: 10 s, siren 2-8 s, amplitude 0.3, noise 0.4, Eq. (1), threshold 0.65. */
{
  let seed = 11; const u = () => (seed = (seed * 48271) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const over = [], lat1 = [], lat10 = [], missed = []; let runsWithFalse = 0, runs = 200;
  for (let r = 0; r < runs; r++) {
    const x = new Float64Array(80000); let ph = 0;
    for (let i = 0; i < x.length; i++) { const t = i / 8000, p = 4.5 * t; ph += (600 + 900 * (p - Math.floor(p))) / 8000; x[i] = (t >= 2 && t < 8 ? 0.3 * Math.sin(2 * Math.PI * ph) : 0) + 0.4 * g(); }
    const E = []; for (let s = 0; s + N <= x.length; s += HOP) { const a = new Float64Array(N), b = new Float64Array(N); for (let i = 0; i < N; i++) a[i] = x[s + i] * HANN[i]; fft(a, b); let e = 0, n = 0; for (let k = 20; k <= 48; k++) { e += Math.hypot(a[k], b[k]); n++; } E.push(e / n); }
    const m = Math.max(...E), D = E.map(e => e / m > 0.65), tEnd = i => (i * HOP + N) / 8000;
    const quiet = D.filter((_, i) => tEnd(i) < 2 || i * HOP / 8000 > 8), f = quiet.filter(Boolean).length / quiet.length; over.push(f); if (f > 0) runsWithFalse++;
    lat1.push(D.map((d, i) => d && tEnd(i) >= 2 ? tEnd(i) - 2 : 9).reduce((a, b) => Math.min(a, b)));
    let run = 0, hit = null; D.forEach((d, i) => { if (tEnd(i) < 2) return; run = d ? run + 1 : 0; if (run > 10 && hit === null) hit = tEnd(i) - 2; }); if (hit === null) missed.push(1); else lat10.push(hit);
  }
  res.paper = { runs, noiseFramesOverThreshold: med(over), runsWithAnyFalseFrame: runsWithFalse / runs, firstFrameLatency: med(lat1), latencyWithOwnTenFrameRule: med(lat10), neverMetTenFrameRule: missed.length / runs };
}

/* B. False triggers: one hour of each sound with no emergency vehicle. */
res.falseTriggers = {};
for (const [name, cfg] of Object.entries({ traffic: {}, loudTraffic: { noiseDb: 88 }, horn: { horn: true }, beeper: { beeper: true }, jackhammer: { jackhammer: true } })) {
  const w = new World({ siren: 'off', seed: 31, ...cfg }); let a = 0, b = 0, pa = false, pb = false;
  while (w.t < 3600) { w.step(); const x = w.det.out.siren, y = w.paperOut.siren; if (x && !pa) a++; if (y && !pb) b++; pa = x; pb = y; }
  res.falseTriggers[name] = { thisVersion: a, paper: b };
}

/* C. Detection from 300 m, random start point in the siren cycle. */
res.detection = {};
for (const siren of ['wail', 'yelp']) for (const noiseDb of [75, 85, 90]) {
  const lat = [], err = []; let ok = 0; const n = 40;
  for (let i = 0; i < n; i++) {
    const a = i % 4, w = new World({ siren, noiseDb, approach: a, seed: 100 + i, echoes: i % 8 > 3 }), t0 = 3 + (i * 0.618 % 1) * 5; while (w.t < t0) w.step(); w.send(); const arrive = w.t + 300 / 343;
    while (w.t < t0 + 15) { w.step(); const o = w.det.out; if (o.siren && o.approach >= 0) err.push(Math.abs((o.bearing - 90 * a + 540) % 360 - 180)); }
    if (w.log.heard !== undefined) { lat.push(w.log.heard - arrive); if (w.log.target === a) ok++; }
  }
  res.detection[siren + ' ' + noiseDb + ' dB'] = { runs: n, correctRoad: ok, latencyMedian: med(lat), latency95: pct(lat, 0.95), bearingErrorMedian: med(err), bearingError95: pct(err, 0.95) };
}

/* D. Ambulance travel time over 300 m, same traffic with three detectors. */
res.travel = {};
for (const detector of ['off', 'paper', 'v2']) {
  const d = []; let stuck = 0; for (let i = 0; i < 80; i++) { const w = new World({ detector, approach: i % 4, seed: 500 + i, traffic: 0.7 }), t0 = 4 + i % 20 * 1.7; while (w.t < t0) w.step(); w.send(); while (w.t < t0 + 90 && !w.log.crossed) w.step(); if (!w.log.crossed) stuck++; d.push((w.log.crossTime || 90) - 312 / w.cfg.speed); }
  res.travel[detector] = { runs: d.length, notThroughIn90s: stuck, meanDelay: d.reduce((a, b) => a + b) / d.length, delay95: pct(d, 0.95) };
}
/* E. Two, three and four emergency vehicles at once, ambulances and fire trucks, 0 to 5 s apart. */
res.several = {};
const SETS = { crossing2: [[0, 1], [1, 2], [2, 3], [0, 3]], opposite2: [[0, 2], [1, 3]], three: [[0, 1, 2], [1, 2, 3], [0, 2, 3], [0, 1, 3]], four: [[0, 1, 2, 3]] };
for (const [name, sets] of Object.entries(SETS)) for (const detector of ['off', 'v2']) {
  const r = { runs: 40, vehicles: 0, heardOver60m: 0, enteredOnRed: 0, greenForEmptyRoad: 0, metInJunction: 0, notThrough: 0 }, d = [], last = [];
  for (let i = 0; i < r.runs; i++) {
    const roads = sets[i % sets.length], v = ['none', 'none', 'none', 'none']; roads.forEach((a, j) => v[a] = (i + j) % 2 ? 'fire' : 'ambulance');
    const w = new World({ vehicles: v, detector, seed: 900 + i, gap: [0, 2, 5][i % 3], siren: i % 4 > 1 ? 'yelp' : 'wail' }), t0 = 4 + (i * 0.618 % 1) * 20, all = new Set(); let empty = false, was = [];
    while (w.t < t0) w.step(); w.send();
    while (w.t < t0 + 150) { w.step(); w.evs.forEach(e => all.add(e)); const now = [0, 1, 2, 3].filter(a => w.ctl.served(a)); if (now.some(a => !was.includes(a) && !w.evs.some(e => e.a === a && e.s > -12))) empty = true; was = now; if (all.size === roads.length && [...all].every(e => e.log.crossed)) break; }
    const x = [...all].map(e => { r.vehicles++; if (e.log.heardAt > 60) r.heardOver60m++; if (e.log.onRed) r.enteredOnRed++; if (!e.log.crossed) r.notThrough++; return (e.log.crossTime || 150) - 312 / 18; });
    d.push(...x); last.push(Math.max(...x)); if (empty) r.greenForEmptyRoad++; if (w.conflict) r.metInJunction++;
  }
  const mean = a => a.reduce((p, q) => p + q, 0) / a.length; r.meanDelay = mean(d); r.meanDelayOfLast = mean(last); (res.several[name] ||= {})[detector === 'off' ? 'timedLights' : 'robot'] = r;
}
const out = JSON.stringify(res, (k, v) => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v, 2);
fs.writeFileSync(path.join(__dirname, 'benchmark-results.json'), out + '\n'); console.log(out);
