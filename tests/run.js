/* node tests/run.js    (needs Node 18+; g++ is used for the parity test if present) */
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const Core = require('../js/core.js'), { World } = require('../js/world.js');
const { R, Y, G, HOP } = Core; let failed = 0;
const test = (name, fn) => { try { const m = fn(); console.log('ok    ' + name + (m ? '  (' + m + ')' : '')); } catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + e.message); } };
const must = (c, m) => { if (!c) throw new Error(m); };

/* Runs a world and checks the light rules on every frame. */
function drive(cfg, secs, each) {
  const w = new World(cfg); let prev = w.ctl.heads.slice(), lastBusy = [-9, -9];
  while (w.t < 4) w.step(); if (cfg.siren !== 'off') w.send(); prev = w.ctl.heads.slice();
  const end = w.t + secs;
  while (w.t < end) { w.step(); lights(prev, w.ctl.heads); prev = w.ctl.heads.slice(); if (each) each(w); }
  return w;
}
function lights(a, b) {
  for (let i = 0; i < 4; i++) { must(!(a[i] === G && b[i] === R), 'green went straight to red'); must(!(a[i] === R && b[i] === Y), 'red went to yellow'); }
  must(!((b[0] !== R || b[2] !== R) && (b[1] !== R || b[3] !== R)), 'conflicting heads open together');
}

for (const siren of ['wail', 'yelp', 'paper']) for (const approach of [0, 1, 2, 3])
  test(`${siren} from road ${'NESW'[approach]}: right road goes green before arrival`, () => {
    const w = drive({ siren, approach, seed: 5 + approach }, 26);
    must(w.log.target === approach, 'wrong road: ' + w.log.target); must(w.log.greenAt > 60, 'green too late: ' + w.log.greenAt);
    return `heard after ${(w.log.heard - w.log.sent).toFixed(2)} s, green at ${w.log.greenAt.toFixed(0)} m`;
  });
for (const k of ['horn', 'beeper', 'jackhammer'])
  test(`${k} for 60 s: never preempts`, () => { drive({ siren: 'off', [k]: true }, 60, w => must(w.ctl.mode === 'CYCLE', 'preempted at ' + w.t)); });
test('siren still found with horn, beeper and jackhammer running', () => { const w = drive({ horn: true, beeper: true, jackhammer: true }, 26); must(w.log.target === 2, 'missed'); });
test('building echoes do not change the chosen road', () => { for (let a = 0; a < 4; a++) must(drive({ approach: a, echoes: true }, 26).log.target === a, 'road ' + a); });
test('dead microphone: fault mode, all red', () => { const w = drive({ siren: 'wail', deadMic: true }, 10); must(w.ctl.mode === 'FAULT' && w.ctl.heads.every(h => h === R), w.ctl.mode); });
test('passing ambulance is released, not taken for a second one', () => { const w = drive({}, 26); must(w.ctl.mode === 'CYCLE' && w.ctl.reason === 'Vehicle has passed', w.ctl.reason); });
test('fire truck alone, from every road', () => { for (let a = 0; a < 4; a++) { const v = ['none', 'none', 'none', 'none']; v[a] = 'fire'; const w = drive({ vehicles: v, seed: 40 + a }, 26); must(w.log.greenAt > 60, 'road ' + a + ' ' + w.log.greenAt); } });
/* Sends several vehicles and waits until all have crossed. */
function crowd(v, more) {
  const all = new Set(), roads = v.map((k, i) => k === 'none' ? -1 : i).filter(i => i >= 0);
  const w = drive({ vehicles: v, ...more }, 110, w => { w.evs.forEach(e => all.add(e)); if (w.ctl.mode === 'PREEMPT' && [...all].some(e => e.s > 0)) must(roads.includes(w.ctl.target), 'green for an empty road ' + w.ctl.target); });
  const list = [...all]; must(list.length === roads.length && list.every(e => e.log.crossed), 'not everyone got through'); must(!w.conflict, 'two vehicles met in the junction');
  for (const e of list) { must(e.log.heardAt > 60, 'road ' + e.a + ' heard late'); must(!e.log.onRed, 'road ' + e.a + ' entered on red'); }
  return 'all through in ' + (Math.max(...list.map(e => e.log.crossed)) - Math.min(...list.map(e => e.log.sent))).toFixed(0) + ' s';
}
const A = 'ambulance', F = 'fire', _ = 'none';
test('two on opposite roads: both green together', () => { let both = false; const w = drive({ vehicles: [A, _, F, _] }, 12, w => { if (w.ctl.heads[0] === G && w.ctl.heads[2] === G && w.ctl.mode === 'PREEMPT') both = true; }); must(both, 'never both green'); return crowd([A, _, F, _]); });
test('two on crossing roads: one waits', () => crowd([_, F, A, _]));
test('three roads', () => crowd([F, A, A, _], { gap: 2 }));
test('all four roads', () => crowd([F, A, A, F]));
test('all four roads, loudest first', () => crowd([A, F, F, A], { loudestFirst: true }));
test('known weakness: a phone playing a siren does trigger it', () => { const w = drive({ siren: 'off', phone: true }, 10); must(w.ctl.mode === 'PREEMPT', 'no longer true, update the docs'); });
test('controller: 2,000,000 random inputs never break the light rules', () => {
  let s = 7; const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647, c = new Core.Controller({ maxPreempt: 20 });
  let d = { fault: false, roads: [0, 1, 2, 3].map(() => ({ on: false, level: -99, trend: 0 })) }, open = -9;
  for (let i = 0; i < 2e6; i++) {
    if (rnd() < 0.01) d = { fault: rnd() < 0.03, roads: [0, 1, 2, 3].map(() => ({ on: rnd() < 0.5, level: rnd() * 60 - 60, trend: rnd() * 6 - 3 })) };
    const a = c.heads.slice(), t = i * 0.016; c.update(0.016, d); lights(a, c.heads);
    for (let g = 0; g < 2; g++) if (c.heads[g] !== R || c.heads[g + 2] !== R) { if (open.g !== undefined && open.g !== g) must(t - open.t >= 1.49, 'all-red too short'); open = { g, t }; }
  }
});
test('C++ firmware core agrees with the JavaScript core', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ssr-')), bin = path.join(tmp, 'parity');
  try { execFileSync('g++', ['-O2', '-Wall', '-o', bin, path.join(__dirname, 'parity.cpp')], { stdio: 'pipe' }); } catch (e) { if (e.code === 'ENOENT') return 'skipped, no g++'; throw e; }
  let n = 0, same = 0, worst = 0;
  for (const cfg of [{}, { siren: 'yelp', approach: 1, echoes: true }, { horn: true, jackhammer: true, approach: 3 }, { fs: 44117.64706 / 5, approach: 0 }, { deadMic: true }, { vehicles: ['fire', 'ambulance', 'ambulance', 'fire'], gap: 1 }, { vehicles: ['none', 'fire', 'ambulance', 'none'], siren: 'yelp' }]) {
    const w = new World(cfg), file = path.join(tmp, 'a.bin'), out = fs.openSync(file, 'w'), log = []; let sent = false; const ctl = new Core.Controller(), det = new Core.Detector({ fs: w.cfg.fs });
    while (w.t < 32) {
      if (!sent && w.t > 4) { w.send(); sent = true; } w.step();
      const f = new Float32Array(4 * HOP); w.ch.forEach((c, m) => f.set(c, m * HOP)); fs.writeSync(out, Buffer.from(f.buffer));
      const o = det.process(w.ch); ctl.update(HOP / w.cfg.fs, o); log.push([+o.siren, o.approach, o.bearing, { CYCLE: 0, PREEMPT: 1, FAULT: 2 }[ctl.mode], ctl.heads.join(''), o.roads.map(x => +x.on).join('')]);
    }
    fs.closeSync(out);
    execFileSync(bin, [file, String(w.cfg.fs)], { maxBuffer: 1e8 }).toString().trim().split('\n').forEach((l, i) => {
      const p = l.split(' '), q = log[i]; n++; if (+p[0] === q[0] && +p[1] === q[1] && +p[3] === q[3] && p[4] === q[4] && p[5] === q[5]) same++;
      if (q[0]) worst = Math.max(worst, Math.abs((+p[2] - q[2] + 540) % 360 - 180));
    });
  }
  must(same / n > 0.999, `${same} of ${n} frames agree`); must(worst < 0.5, 'bearing differs by ' + worst);
  return `${same} of ${n} frames identical, bearing within ${worst.toFixed(3)} degrees`;
});
console.log(failed ? `\n${failed} failed` : '\nAll tests passed'); process.exit(failed ? 1 : 0);
