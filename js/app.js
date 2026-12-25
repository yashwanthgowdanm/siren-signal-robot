/* Page: controls, instruments, sound and the main loop. */
(function () {
  'use strict';
  const { World, DEFAULTS } = SirenWorld, $ = id => document.getElementById(id), FILM = /[?&]film/.test(location.search);
  const KIND = { ambulance: 'ambulance', fire: 'fire truck' }, ROAD = ['north', 'east', 'south', 'west'], LIT = ['#d3231c', '#f5a800', '#12a454'];
  const cfg = Object.assign({}, DEFAULTS, { vehicles: ['none', 'none', 'ambulance', 'none'], gap: 1 }); if (FILM) document.body.classList.add('film');
  let w = new World(cfg), scene = null, paused = false, speed = 1, acc = 0, audio = null, hist = [], fleet = [];

  /* ---- controls ---- */
  const RANGES = {
    amb: [['distance', 'Start', 60, 350, 10, ' m away'], ['gap', 'Time between them', 0, 10, 0.5, ' s'], ['speed', 'Speed', 8, 28, 1, ' m/s'], ['sirenDb', 'Siren loudness', 100, 130, 1, ' dB']],
    street: [['noiseDb', 'Traffic noise', 50, 95, 1, ' dB'], ['traffic', 'Cars', 0, 1, 0.1, '']],
    tune: [['toneRatio', 'Tone must stand out by', 2, 12, 0.5, '×'], ['minSpan', 'Pitch must move', 0, 400, 10, ' Hz'], ['hold', 'Hold after siren stops', 1, 8, 0.5, ' s'], ['green', 'Normal green time', 6, 30, 1, ' s'], ['gamma', "Paper's threshold", 0.3, 0.95, 0.01, '']]
  };
  const CHECKS = [['horn', 'Car horn'], ['beeper', 'Reversing truck'], ['jackhammer', 'Jackhammer'], ['phone', 'Phone playing a siren'], ['echoes', 'Echoes off buildings'], ['deadMic', 'Unplug the east microphone']];
  const NOTES = { v2: 'Looks for a tone that glides in pitch, road by road, using the four microphones.', paper: 'Reacts to loudness between 600 and 1500 Hz. It has no direction, so it always gives the south road green.', off: 'Ordinary timed lights. Use it to see how long the ambulance waits.' };
  const from = (n, e, so, we) => [n, e, so, we].map(k => k === 'A' ? 'ambulance' : k === 'F' ? 'fire' : 'none');
  const SCENARIOS = [
    ['Ambulance from the south', {}, 1], ['Fire truck from the west', { vehicles: from(0, 0, 0, 'F') }, 1],
    ['Horn and reversing truck', { siren: 'off', horn: true, beeper: true }, 0], ['Same noise, original paper', { siren: 'off', horn: true, beeper: true, detector: 'paper' }, 0],
    ['No robot, heavy traffic', { vehicles: from(0, 0, 0, 'A'), detector: 'off', traffic: 0.9 }, 1], ['Broken microphone', { deadMic: true }, 1],
    ['Siren in the noise', { noiseDb: 90, horn: true, jackhammer: true, vehicles: from('A', 0, 0, 0) }, 1], ['Fooled by a phone', { siren: 'off', phone: true }, 0],
    ['Two, opposite roads', { vehicles: from('F', 0, 'A', 0) }, 1], ['Two, crossing roads', { vehicles: from(0, 'F', 'A', 0) }, 1],
    ['Three roads', { vehicles: from('F', 'A', 'A', 0) }, 1], ['All four roads', { vehicles: from('F', 'A', 'A', 'F') }, 1],
    ['All four, same moment', { vehicles: from('F', 'A', 'A', 'F'), gap: 0 }, 1], ['All four, no robot', { vehicles: from('F', 'A', 'A', 'F'), detector: 'off' }, 1]
  ];
  $('roads').innerHTML = ROAD.map((n, a) => `<div class="field"><span>${n[0].toUpperCase() + n.slice(1)}</span><div class="seg" role="group" aria-label="From the ${n}"><button data-a="${a}" data-k="none">None</button><button data-a="${a}" data-k="ambulance">Ambulance</button><button data-a="${a}" data-k="fire">Fire truck</button></div></div>`).join('');
  document.querySelectorAll('.ranges').forEach(b => { b.innerHTML = RANGES[b.dataset.set].map(r => `<label class="range"><span>${r[1]}</span><output id="o-${r[0]}"></output><input id="r-${r[0]}" type="range" min="${r[2]}" max="${r[3]}" step="${r[4]}"></label>`).join(''); });
  $('checks').innerHTML = CHECKS.map(c => `<label class="check"><input type="checkbox" id="c-${c[0]}">${c[1]}</label>`).join('');
  SCENARIOS.forEach((s, i) => $(i < 8 ? 'scenarios' : 'several').insertAdjacentHTML('beforeend', `<button data-i="${i}" aria-pressed="false">${s[0]}</button>`));
  const press = (box, fn) => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', fn(b))), mark = i => { press($('scenarios'), b => +b.dataset.i === i); press($('several'), b => +b.dataset.i === i); };

  function show() {
    for (const k in RANGES) for (const r of RANGES[k]) { $('r-' + r[0]).value = cfg[r[0]]; $('o-' + r[0]).textContent = (r[0] === 'traffic' ? ['None', 'Few', 'Some', 'Many', 'Packed'][Math.round(cfg.traffic * 4)] : cfg[r[0]]) + r[5]; }
    for (const c of CHECKS) $('c-' + c[0]).checked = cfg[c[0]];
    $('siren').value = cfg.siren; $('detector').value = cfg.detector; $('detNote').textContent = NOTES[cfg.detector];
    press($('roads'), b => cfg.vehicles[b.dataset.a] === b.dataset.k); $('first').value = +cfg.loudestFirst;
    const n = cfg.vehicles.filter(k => k !== 'none'); $('send').textContent = n.length > 1 ? `Send all ${n.length}` : n.length ? 'Send ' + KIND[n[0]] : 'Pick a vehicle'; $('send').disabled = !n.length;
  }
  const change = (k, v) => { cfg[k] = v; w.cfg = cfg; w.applyLive(); mark(-1); show(); };
  for (const k in RANGES) for (const r of RANGES[k]) $('r-' + r[0]).oninput = e => change(r[0], +e.target.value);
  for (const c of CHECKS) $('c-' + c[0]).onchange = e => change(c[0], e.target.checked);
  $('siren').onchange = e => change('siren', e.target.value); $('detector').onchange = e => change('detector', e.target.value);
  $('first').onchange = e => change('loudestFirst', e.target.value === '1');
  $('roads').onclick = e => { const d = e.target.dataset; if (d.k) change('vehicles', cfg.vehicles.map((k, i) => i === +d.a ? d.k : k)); };

  function restart(over, send) {
    Object.assign(cfg, DEFAULTS, { vehicles: from(0, 0, 'A', 0), gap: 1 }, over, { seed: 1 + Math.floor(Math.random() * 1e6) }, over); w = new World(cfg); hist = []; $('result').hidden = true; specClear(); show();
    for (let i = 0; i < 120; i++) { w.step(); record(); } fleet = []; if (send) w.send(); setPause(false);
  }
  $('scenarios').onclick = $('several').onclick = e => { const i = e.target.dataset.i; if (i === undefined) return; restart(SCENARIOS[i][1], SCENARIOS[i][2]); mark(+i); };
  $('send').onclick = () => { fleet = []; w.send(); $('result').hidden = true; setPause(false); };
  $('reset').onclick = () => restart({}, 0);
  function setPause(p) { paused = p; $('pause').textContent = p ? 'Play' : 'Pause'; }
  $('pause').onclick = () => setPause(!paused);
  $('speed').onclick = e => { if (e.target.dataset.x) { speed = +e.target.dataset.x; press($('speed'), b => +b.dataset.x === speed); } };
  function setView(v) { if (scene) scene.view(v); press($('views'), b => b.dataset.v === v); }
  $('views').onclick = e => { if (e.target.dataset.v) setView(e.target.dataset.v); };

  /* ---- sound: what the north microphone hears, with automatic volume ---- */
  let gain = 1;
  function level(x) { let e = 0; for (const v of x) e += v * v; const g = 0.13 / (Math.sqrt(e / x.length) + 0.012); gain += 0.04 * (g - gain); return x.map(v => Math.tanh(v * gain)); }
  $('sound').onclick = () => {
    if (audio) { audio.ctx.close(); audio = null; } else { const C = window.AudioContext || window.webkitAudioContext; if (!C) return; audio = { ctx: new C(), next: 0, q: [] }; audio.ctx.resume(); }
    $('sound').textContent = audio ? 'Sound on' : 'Sound off'; $('sound').setAttribute('aria-pressed', !!audio);
  };
  function play() {
    if (!audio || !audio.q.length) return; const n = audio.q.length * 128, b = audio.ctx.createBuffer(1, n, cfg.fs), d = b.getChannelData(0); audio.q.forEach((x, i) => d.set(x, i * 128)); audio.q = [];
    const s = audio.ctx.createBufferSource(); s.buffer = b; s.connect(audio.ctx.destination); const now = audio.ctx.currentTime; if (audio.next < now + 0.02 || audio.next > now + 0.5) audio.next = now + 0.08; s.start(audio.next); audio.next += b.duration;
  }

  /* ---- instruments ---- */
  function fit(c) { const r = c.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1), W = Math.max(2, Math.round(r.width * k)), H = Math.max(2, Math.round(r.height * k)); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } const g = c.getContext('2d'); g.setTransform(k, 0, 0, k, 0, 0); return [g, r.width, r.height]; }
  const SW = 320, F0 = 10, F1 = 62, sp = document.createElement('canvas'); sp.width = SW; sp.height = F1 - F0; const sg = sp.getContext('2d', { willReadFrequently: true }), col = sg.createImageData(1, F1 - F0); let ridge = [];
  function specClear() { sg.fillStyle = '#1c1e1d'; sg.fillRect(0, 0, SW, F1 - F0); ridge = []; } specClear();
  const RAMP = [[28, 30, 29], [70, 72, 66], [178, 128, 20], [255, 196, 0], [255, 246, 214]];
  function record() {
    const d = w.det, o = d.out; sg.drawImage(sp, -1, 0);
    for (let k = F0; k < F1; k++) { const ref = d.floor[Math.max(d.k0, Math.min(d.k1, k))] || 1, v = Math.max(0, Math.min(0.999, 10 * Math.log10(d.P[k] / ref) / 24)) * 4, i = Math.floor(v), u = v - i, p = (F1 - 1 - k) * 4; for (let c = 0; c < 3; c++) col.data[p + c] = RAMP[i][c] + u * (RAMP[i + 1][c] - RAMP[i][c]); col.data[p + 3] = 255; }
    sg.putImageData(col, SW - 1, 0); ridge.push(o.roads.map(R => R.on ? R.freq : 0)); if (ridge.length > SW) ridge.shift();
    hist.push([w.ctl.heads.join(''), w.sig.roads.map(R => +R.on).join('')]); for (const e of w.evs) if (!fleet.includes(e)) fleet.push(e); if (hist.length > 1875) hist.shift();
  }
  const S = FILM ? 1.45 : 1, font = (px, wt) => `${wt || 700} ${px * S}px Overpass, sans-serif`;
  function drawSpec() {
    const [g, W, H] = fit($('spec')), bin = w.det.binHz, y = f => H * (1 - (f / bin - F0 + 0.5) / (F1 - F0)); g.imageSmoothingEnabled = true; g.drawImage(sp, 0, 0, W, H);
    if (w.det.out.siren) { g.fillStyle = '#fff'; ridge.forEach((fs, i) => fs.forEach(f => { if (f) g.fillRect((i + SW - ridge.length) / SW * W, y(f) - 1, 2 * S, 2 * S); })); }
    g.font = font(13); g.fillStyle = '#fff'; g.textBaseline = 'middle'; for (const f of [500, 1000, 1500]) { g.globalAlpha = 0.35; g.fillRect(0, y(f), W, 1); g.globalAlpha = 1; g.fillText(f === 1000 ? '1000 Hz' : f, 6, y(f) - 9 * S); }
    $('hz').textContent = w.det.out.freq ? 'loudest tone ' + Math.round(w.det.out.freq / 10) * 10 + ' Hz' : 'no clear tone';
  }
  function drawTests() {
    const o = w.det.out, c = w.det.cfg, p = w.paperOut || { level: 0, siren: false }; let rows;
    if (cfg.detector === 'paper') { $('whyTitle').textContent = 'Is it loud enough?'; rows = [['Energy in 600–1500 Hz', p.level.toFixed(2), p.level, cfg.gamma, p.raw], ['Says siren', p.siren ? 'Yes' : 'No', p.siren ? 1 : 0, 0.5, p.siren]]; }
    else if (cfg.detector === 'v2' && (fleet.filter(e => e.s > -40).length > 1 || o.roads.filter(R => R.on).length > 1)) {
      $('whyTitle').textContent = 'Siren on which roads?'; const line = w.ctl.queue;
      rows = ROAD.map((n, a) => { const R = o.roads[a], q = w.ctl.req[a].wait; return [n[0].toUpperCase() + n.slice(1), w.ctl.served(a) ? 'Going now' : q ? (line.indexOf(a) ? 'Waiting' : 'Next') : R.on ? (w.ctl.req[a].locked || R.trend < -0.5 ? 'Driving away' : 'Checking') : 'Quiet', R.tonal, c.tonalShare, q]; });
    } else { $('whyTitle').textContent = 'Is it a siren?'; rows = [['Clear tone', Math.round(o.tonal * 100) + '%', o.tonal, c.tonalShare, o.tests.tone], ['Pitch moves', Math.round(o.span) + ' Hz', Math.min(1, o.span / 500), c.minSpan / 500, o.tests.sweep], ['Moves smoothly', o.tests.tone ? Math.round(o.smooth * 100) + '%' : '–', o.tests.tone ? o.smooth : 0, c.smoothShare, o.tests.smooth], ['Direction agrees', o.tests.tone ? Math.round(o.quality * 100) + '%' : '–', o.tests.tone ? o.quality : 0, 0.3, o.tests.tone && o.quality > 0.3]]; }
    $('tests').innerHTML = rows.map(r => `<div class="t${r[4] ? ' ok' : ''}"><span>${r[0]}</span><b>${r[1]}</b><i style="--w:${r[2] * 100}%;--m:${r[3] * 100}%"></i></div>`).join('');
  }
  function drawCompass() {
    const [g, W, H] = fit($('compass')), R = Math.min(W, H) / 2 - 16 * S, o = w.det.out; g.clearRect(0, 0, W, H); g.save(); g.translate(W / 2, H / 2);
    g.lineWidth = R * 0.3; g.strokeStyle = '#55595a'; g.beginPath(); g.moveTo(0, -R); g.lineTo(0, R); g.moveTo(-R, 0); g.lineTo(R, 0); g.stroke();
    if (cfg.detector !== 'paper') o.roads.forEach(q => { if (!q.on) return; const a = (q.bearing - 90) * Math.PI / 180, e = 0.16; g.fillStyle = '#ffc400'; g.globalAlpha = 0.9; g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, R, a - e, a + e); g.fill(); g.globalAlpha = 1; });
    for (const e of w.evs) if (Math.abs(e.s) < 352) { const p = w.pos(e.a, e.s, 0), k = R / 350; g.fillStyle = e.kind === 'fire' ? '#d3231c' : '#fff'; g.strokeStyle = e.kind === 'fire' ? '#fff' : '#d3231c'; g.lineWidth = 2.5; g.beginPath(); g.arc(p[0] * k, -p[1] * k, 6 * S, 0, 7); g.fill(); g.stroke(); }
    w.ctl.heads.forEach((h, i) => { const u = SirenWorld.OUT[i]; g.fillStyle = LIT[h]; g.beginPath(); g.arc(u[0] * R * 0.27, -u[1] * R * 0.27, 5 * S, 0, 7); g.fill(); });
    g.fillStyle = '#1c1e1d'; g.font = font(14, 800); g.textAlign = 'center'; g.textBaseline = 'middle'; 'NESW'.split('').forEach((c, i) => { const u = SirenWorld.OUT[i]; g.fillText(c, u[0] * (R + 9 * S), -u[1] * (R + 9 * S) + 1); }); g.restore();
  }
  function drawLog() {
    const [g, W, H] = fit($('lane')), x0 = 48 * S, n = 1875, h = H / 4, X = j => x0 + (j + n - hist.length) / n * (W - x0); g.clearRect(0, 0, W, H); g.font = font(13); g.textBaseline = 'middle';
    const runs = (k, r, fn) => { let i = 0; while (i < hist.length) { const v = hist[i][k][r]; let j = i; while (j < hist.length && hist[j][k][r] === v) j++; fn(+v, X(i), X(j) - X(i) + 0.4); i = j; } };
    ['North', 'East', 'South', 'West'].forEach((t, r) => {
      const y = h * r + 3, b = h - 7; g.fillStyle = '#1c1e1d'; g.fillText(t, 0, y + b / 2 + 1); g.fillStyle = '#eceae4'; g.fillRect(x0, y, W - x0, b);
      runs(0, r, (v, x, d) => { g.fillStyle = LIT[v]; g.fillRect(x, y, d, b); }); runs(1, r, (v, x, d) => { if (v) { g.fillStyle = '#1c1e1d'; g.fillRect(x, y + b * 0.68, d, b * 0.32); } });
    });
  }
  function drawStatus() {
    const k = w.ctl, p = k.phase, A = w.amb, and = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1], going = [0, 1, 2, 3].filter(i => k.served(i)).map(i => ROAD[i]), line = k.queue.map(i => ROAD[i]);
    const road = and(going), m = A ? Math.round(Math.abs(A.s)) : 0, wait = line.length ? `Next: ${line.join(', then ')}.` : ''; let c = '', t = 'Listening', s = '';
    if (p === 'FAULT') { c = 'bad'; t = 'Microphone fault'; s = 'Every road gets flashing red until all four microphones agree again.'; }
    else if (p === 'CLEARING') { c = 'wait'; t = cfg.detector === 'paper' ? 'Reports a siren' : `Siren from the ${road}`; s = wait || 'Stopping the other roads: yellow, then all red.'; }
    else if (p === 'EMERGENCY GREEN') { c = 'go'; t = going.length > 1 ? `Green for ${road}` : `Green for the ${road} road`; s = cfg.detector === 'paper' ? (A ? 'The paper\'s method always picks the south road.' : 'There is no siren. This is a false alarm.') : wait || 'Every other road is held at red.'; if (cfg.detector === 'paper' && !A) c = 'bad'; }
    else if (k.reason === 'Vehicle has passed' && k.req.some(q => q.locked)) { t = fleet.length > 1 ? 'Everyone has passed' : 'It has passed'; s = 'Back to the normal lights.'; }
    else if (cfg.detector === 'off') { t = 'Timed lights only'; s = 'The robot is switched off.'; }
    else s = w.det.out.tests.tone ? 'A tone, but it does not move like a siren.' : 'No siren. Normal light cycle.';
    if (A) { const n = w.evs.filter(e => e.s > -12).length, who = A.kind === 'fire' ? 'Fire truck' : 'Ambulance'; s += n > 1 ? `\n${n} vehicles coming, ${m < 12 ? 'one in the junction' : `nearest ${m} m away`}.` : A.s > 0 ? `\n${who} ${m} m away.` : `\n${who} ${m} m past.`; }
    $('status').className = c; if ($('stTitle').textContent !== t) $('stTitle').textContent = t; if ($('stText').textContent !== s) $('stText').textContent = s;
    if (fleet.length && !w.due.length && $('result').hidden && fleet.every(e => e.log.crossed)) {
      const l = fleet.slice().sort((a, b) => a.log.crossed - b.log.crossed), g = l[0].log, red = l.filter(e => e.log.onRed).length;
      $('result').innerHTML = l.length === 1 ? `<b>Through in ${g.crossTime.toFixed(1)} s</b>, ${Math.max(0, g.crossTime - g.ideal).toFixed(1)} s slower than an empty road.` + (g.greenAt > 0 ? ` The light was green ${g.greenAt.toFixed(0)} m before it arrived.` : '')
        : `<b>All ${l.length} through in ${(l[l.length - 1].log.crossed - Math.min(...l.map(e => e.log.sent))).toFixed(0)} s.</b> Order: ${l.map(e => `${ROAD[e.a]} (${KIND[e.kind]})`).join(', ')}. ` + (red ? `${red} entered on a red light.` : 'Nobody entered on a red light.');
      $('result').hidden = false;
    }
  }

  /* ---- loop ---- */
  function advance(dt) {
    acc += dt; const h = 128 / cfg.fs; let n = 0; while (acc >= h) { acc -= h; if (n++ > 60) { acc = 0; break; } w.step(); record(); if (audio && speed === 1) audio.q.push(level(w.ch[0])); if (api.onstep) api.onstep(level(w.ch[0])); }
  }
  function render(dt) { if (scene) scene.draw(w, dt); drawSpec(); drawTests(); drawCompass(); drawLog(); drawStatus(); }
  function size() { if (scene) { const r = $('stage').getBoundingClientRect(); scene.resize(Math.round(r.width), Math.round(r.height), FILM ? 1 : Math.min(2, devicePixelRatio || 1)); } }
  const api = window.SIM = { cfg, get world() { return w; }, restart, setView, advance, render, get scene() { return scene; }, onstep: null };
  try { scene = new SirenScene($('gl')); } catch (e) { console.error(e); $('stText').textContent = ''; $('views').hidden = true; }
  new ResizeObserver(size).observe($('stage')); size(); show(); restart({}, !FILM); mark(0);
  if (!FILM) { let last = performance.now(); (function tick(now) { const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now; if (!paused) advance(dt * speed); play(); render(paused ? 0 : dt * speed); requestAnimationFrame(tick); })(last); }
})();
