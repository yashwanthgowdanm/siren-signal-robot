/* Draws the junction, the vehicles and the robot with three.js. Reads the World, never changes it. */
(function (root) {
  'use strict';
  const T = root.THREE, { OUT, STOP, LANE, PROPS } = root.SirenWorld;
  const at = (x, y, h) => new T.Vector3(x, h || 0, -y);         // world (east, north, up) -> three.js
  const LIT = [0xff2a1f, 0xffb400, 0x19e36b], DIM = [0x3a0f0d, 0x3b2c08, 0x0b3320];
  const mat = (c, o) => new T.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.8 }, o));
  const box = (w, h, d, m) => { const b = new T.Mesh(new T.BoxGeometry(w, h, d), m); b.castShadow = b.receiveShadow = true; return b; };

  function label(text) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 128; const g = c.getContext('2d');
    g.font = '700 56px Overpass, sans-serif'; const w = g.measureText(text).width + 56;
    g.fillStyle = '#1c1e1d'; g.beginPath(); g.roundRect(256 - w / 2, 16, w, 92, 18); g.fill();
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 256, 66);
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace;
    const s = new T.Sprite(new T.SpriteMaterial({ map: t, depthTest: false })); s.scale.set(9, 2.25, 1); s.renderOrder = 5; return s;
  }

  class Scene {
    constructor(canvas) {
      this.r = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
      this.r.shadowMap.enabled = true; this.r.shadowMap.type = T.PCFShadowMap;
      this.r.toneMapping = T.ACESFilmicToneMapping; this.r.toneMappingExposure = 1.05;
      const s = this.s = new T.Scene(); s.background = new T.Color(0xc5dbe3); s.fog = new T.Fog(0xc5dbe3, 130, 420);
      this.cam = new T.PerspectiveCamera(42, 1, 0.1, 700);
      this.orbit = new T.OrbitControls(this.cam, canvas); this.orbit.enableDamping = true; this.orbit.maxPolarAngle = 1.5; this.orbit.minDistance = 3; this.orbit.maxDistance = 190; this.orbit.enableZoom = true;
      s.add(new T.HemisphereLight(0xeaf5ff, 0x77806c, 1.7));
      const sun = this.sun = new T.DirectionalLight(0xfff1d6, 2.6); sun.position.set(-45, 70, 30); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 200 }); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.05; s.add(sun, sun.target);
      this.ground(); this.buildings(); this.robot(); this.props(); this.emergency(); this.effects();
      this.cars = new Map(); this.paint = [0xe9e6df, 0x9aa3a6, 0x34424a, 0x7c2f2a, 0x2f5d73, 0x55605a, 0xc9b58c].map(c => mat(c, { roughness: 0.45 }));
      this.glass = mat(0x1d262a, { roughness: 0.2 }); this.dark = mat(0x161817);
      this.view('street'); this.time = 0;
    }

    ground() {
      const s = this.s, grass = new T.Mesh(new T.PlaneGeometry(900, 900), mat(0x9fb087)); grass.rotation.x = -Math.PI / 2; grass.position.y = -0.06; grass.receiveShadow = true; s.add(grass);
      const flat = (w, d, m, x, y, h) => { const p = new T.Mesh(new T.PlaneGeometry(w, d), m); p.rotation.x = -Math.PI / 2; p.position.copy(at(x, y, h)); p.receiveShadow = true; s.add(p); return p; };
      const road = mat(0x4b4f50), walk = mat(0xbcbab2), white = mat(0xf3f1ea), yellow = mat(0xf2b90c);
      flat(24, 800, walk, 0, 0, -0.03); flat(800, 24, walk, 0, 0, -0.02);
      flat(15, 800, road, 0, 0, 0); flat(800, 15, road, 0, 0, 0.005);
      this.stops = [];
      for (let a = 0; a < 4; a++) {
        const u = OUT[a], v = a % 2 === 0, put = (s0, q, len, wid, m, h) => flat(v ? wid : len, v ? len : wid, m, u[0] * s0 - u[1] * q, u[1] * s0 + u[0] * q, h || 0.02);
        for (const q of [0.14, -0.14]) put(210, q, 390, 0.12, yellow);
        for (const q of [7.1, -7.1]) put(204, q, 390, 0.12, white);
        for (let i = -6; i <= 6; i++) put(9.6, i * 1.1, 2.6, 0.55, white);
        this.stops.push(put(STOP - 0.2, 3.7, 0.7, 6.6, new T.MeshBasicMaterial({ color: LIT[0] }), 0.03));
      }
    }

    buildings() {
      const tex = (wall, win) => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); g.fillStyle = wall; g.fillRect(0, 0, 128, 128); g.fillStyle = win; for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) g.fillRect(14 + x * 64, 16 + y * 64, 36, 38); const t = new T.CanvasTexture(c); t.wrapS = t.wrapT = T.RepeatWrapping; t.colorSpace = T.SRGBColorSpace; return t; };
      const looks = [['#b5674c', '#3b4a50'], ['#d9cdb6', '#55666b'], ['#8d9a98', '#2f3d42'], ['#c79a5b', '#46443d'], ['#e8e4da', '#6d7f86']].map(l => tex(l[0], l[1])), roof = mat(0x6b6a65);
      let n = 0; const add = (x, y, w, d, h) => {
        const t = looks[n++ % looks.length], side = L => { const k = t.clone(); k.repeat.set(Math.round(L / 6), Math.round(h / 6)); return mat(0xffffff, { map: k }); };
        const m = new T.Mesh(new T.BoxGeometry(w, h, d), [side(d), side(d), roof, roof, side(w), side(w)]); m.position.copy(at(x, y, h / 2)); m.castShadow = m.receiveShadow = true; this.s.add(m);
      };
      let q = 3; const rnd = () => (q = (q * 48271) % 2147483647) / 2147483647;
      for (const sx of [1, -1]) for (const sy of [1, -1]) {
        for (let i = 0; i < 9; i++) { const L = 24 + i * 27, h = i ? 8 + Math.floor(rnd() * 4) * 5 : 9 + Math.floor(rnd() * 2) * 4; if (i || sx > 0 || sy > 0) add(sx * (i ? 26 : 32), sy * (L + 9), i ? 20 : 22, 21, h); if (i) add(sx * (L + 9), sy * 26, 21, 20, 8 + Math.floor(rnd() * 4) * 5); }
      }
      const trunk = mat(0x6b5138), leaf = mat(0x5d7d47), spots = []; for (const a of OUT) for (let i = 0; i < 9; i++) for (const q2 of [10.4, -10.4]) spots.push([a[0] * (31 + i * 19) - a[1] * q2, a[1] * (31 + i * 19) + a[0] * q2]);
      spots.push([-20, -19], [-29, -25], [-19, -33], [-34, -37], [-41, -21]);   // small park
      const A = new T.InstancedMesh(new T.CylinderGeometry(0.16, 0.22, 2.4, 6), trunk, spots.length), B = new T.InstancedMesh(new T.IcosahedronGeometry(1.7, 1), leaf, spots.length), M = new T.Matrix4();
      spots.forEach((p, i) => { A.setMatrixAt(i, M.makeTranslation(p[0], 1.2, -p[1])); B.setMatrixAt(i, M.makeTranslation(p[0], 3.5, -p[1])); }); A.castShadow = B.castShadow = true; this.s.add(A, B);
    }

    /* The robot: four signal heads, a ring of four microphones, and a turning face. */
    robot() {
      const g = this.bot = new T.Group(), yel = mat(0xf7b500, { roughness: 0.45 }), blk = mat(0x1a1c1b, { roughness: 0.6 }), steel = mat(0x8f9694, { metalness: 0.5, roughness: 0.45 });
      this.lens = []; const core = box(0.86, 2.3, 0.86, yel); g.add(core);
      for (let a = 0; a < 4; a++) {
        const h = new T.Group(), row = [], plate = box(0.95, 2.5, 0.08, blk); plate.position.z = 0.46; h.add(plate);
        for (let i = 0; i < 3; i++) {
          const l = new T.Mesh(new T.CircleGeometry(0.29, 28), new T.MeshBasicMaterial({ color: DIM[i], toneMapped: false })); l.position.set(0, 0.76 - i * 0.76, 0.515); h.add(l); row.push(l);
          const vis = new T.Mesh(new T.CylinderGeometry(0.33, 0.33, 0.22, 24, 1, true, Math.PI / 2, Math.PI), new T.MeshStandardMaterial({ color: 0x1a1c1b, side: T.DoubleSide })); vis.rotation.x = Math.PI / 2; vis.position.set(0, 0.76 - i * 0.76, 0.61); h.add(vis);
        }
        h.rotation.y = Math.atan2(OUT[a][0], -OUT[a][1]); this.lens.push(row); g.add(h);
      }
      // Face on top: turns toward the siren.
      const face = this.face = new T.Group(); const neck = new T.Mesh(new T.CylinderGeometry(0.22, 0.3, 0.3, 20), steel); neck.position.y = 1.3; g.add(neck);
      const skull = box(0.95, 0.62, 0.8, yel); skull.position.y = 1.76; const visor = box(0.8, 0.36, 0.06, blk); visor.position.set(0, 1.78, 0.42); face.add(skull, visor);
      this.eyes = [-0.19, 0.19].map(x => { const e = new T.Mesh(new T.CircleGeometry(0.105, 24), new T.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })); e.position.set(x, 1.78, 0.455); face.add(e); return e; });
      g.add(face);
      // Microphone ring underneath (drawn larger than its real 8 cm so it can be seen).
      const disc = new T.Mesh(new T.CylinderGeometry(0.62, 0.62, 0.07, 36), blk); disc.position.y = -1.42; g.add(disc); const stem = new T.Mesh(new T.CylinderGeometry(0.1, 0.1, 0.3, 12), steel); stem.position.y = -1.25; g.add(stem);
      this.mics = OUT.map(u => { const m = new T.Mesh(new T.CylinderGeometry(0.1, 0.1, 0.12, 18), new T.MeshBasicMaterial({ color: 0xffffff })); m.position.set(u[0] * 0.48, -1.5, -u[1] * 0.48); g.add(m); return m; });
      g.position.y = 6.2; this.s.add(g);
      const pole = new T.Mesh(new T.CylinderGeometry(0.18, 0.25, 9.1, 14), steel); pole.position.copy(at(9.6, 9.6, 4.55)); pole.castShadow = true;
      const arm = new T.Mesh(new T.CylinderGeometry(0.09, 0.14, 13.6, 12), steel); arm.position.copy(at(4.8, 4.8, 8.9)); arm.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(-1, 0, 1).normalize()); arm.castShadow = true;
      const hang = new T.Mesh(new T.CylinderGeometry(0.06, 0.06, 0.75, 8), steel); hang.position.y = 8.6; this.s.add(pole, arm, hang); g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    }

    vehicle(len, w, h, paint, cab) {
      const g = new T.Group(), b = box(len, h * 0.5, w, paint); b.position.y = 0.35 + h * 0.25; g.add(b);
      if (cab) { const c = box(len * 0.52, h * 0.42, w * 0.86, this.glass); c.position.set(-len * 0.05, 0.35 + h * 0.7, 0); const top = box(len * 0.42, 0.08, w * 0.8, paint); top.position.set(-len * 0.05, 0.35 + h * 0.93, 0); g.add(c, top); }
      for (const x of [-0.31, 0.31]) for (const z of [-0.47, 0.47]) { const t = new T.Mesh(new T.CylinderGeometry(0.34, 0.34, 0.24, 14), this.dark); t.rotation.x = Math.PI / 2; t.position.set(x * len, 0.34, z * w); g.add(t); }
      return g;
    }

    /* Four slots, each holding an ambulance and a fire truck, so the number of lights never changes. */
    emergency() {
      this.dark = mat(0x161817); this.glass = mat(0x1d262a, { roughness: 0.2 });
      const white = mat(0xfbfbf8, { roughness: 0.4 }), red = mat(0xd3231c, { roughness: 0.4 }), chrome = mat(0xc9cdcb, { metalness: 0.4, roughness: 0.4 });
      const put = (g, m, x, y, z) => { m.position.set(x, y, z || 0); g.add(m); return m; };
      const wheels = (g, xs, r) => { for (const x of xs) for (const z of [-1, 1]) { const t = new T.Mesh(new T.CylinderGeometry(r, r, 0.3, 16), this.dark); t.rotation.x = Math.PI / 2; put(g, t, x, r, z * 1.02); } };
      const bar = (g, x, y) => [-0.6, 0.6].map(z => put(g, new T.Mesh(new T.BoxGeometry(0.35, 0.22, 0.7), new T.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })), x, y, z));
      this.slots = [0, 1, 2, 3].map(() => {
        const slot = new T.Group(), A = new T.Group(), F = new T.Group(); slot.add(A, F);
        put(A, box(4.4, 2.1, 2.2, white), -1.1, 1.55); put(A, box(1.9, 1.3, 2.05, white), 2.05, 1.15); put(A, box(1.0, 0.75, 1.9, this.glass), 1.45, 2.05); put(A, box(4.42, 0.32, 2.24, red), -1.1, 1.35);
        for (const z of [-1.13, 1.13]) { put(A, box(0.9, 0.26, 0.02, red), -1.6, 2.1, z); put(A, box(0.26, 0.9, 0.02, red), -1.6, 2.1, z); }
        wheels(A, [-2, 2], 0.42); A.flash = bar(A, 0.8, 2.72);
        // Fire truck: cab, long body with lockers, ladder on top.
        put(F, box(2.4, 2.1, 2.4, red), 3.2, 1.6); put(F, box(0.08, 0.95, 2.1, this.glass), 4.42, 2.05); for (const z of [-1.21, 1.21]) put(F, box(1.3, 0.8, 0.04, this.glass), 3.3, 2.1, z);
        put(F, box(6.2, 2.0, 2.4, red), -1.3, 1.6); put(F, box(8.7, 0.22, 2.46, white), -0.05, 1.05); for (const z of [-1.215, 1.215]) for (const x of [-3.5, -2.0, -0.5]) put(F, box(1.25, 1.0, 0.04, chrome), x, 1.85, z);
        for (const z of [-0.42, 0.42]) put(F, box(7.2, 0.14, 0.12, chrome), -0.9, 3.0, z); for (let i = 0; i < 12; i++) put(F, box(0.09, 0.09, 0.8, chrome), -4.2 + i * 0.6, 3.0);
        for (const x of [-3.6, 0.6]) put(F, box(0.2, 0.4, 0.9, this.dark), x, 2.75); wheels(F, [-3.2, -2.0, 3.0], 0.52); F.flash = bar(F, 3.2, 2.78);
        const glow = new T.PointLight(0xff3020, 0, 30, 1.6); glow.position.set(0.8, 3.8, 0); slot.add(glow);
        A.visible = F.visible = false; this.s.add(slot); return { g: slot, ambulance: A, fire: F, glow, ringT: 0 };
      });
    }

    props() {
      const P = this.prop = {}, mk = (k, text, build, h) => { const g = new T.Group(); build(g); const l = label(text); l.position.y = h; g.add(l); g.position.copy(at(PROPS[k].x, PROPS[k].y)); g.visible = false; this.s.add(g); P[k] = g; };
      const orange = mat(0xe8641b), skin = mat(0x9b6b4c), navy = mat(0x2b3a4c);
      const person = (g, shirt) => { const b = box(0.55, 0.9, 0.35, shirt), l = box(0.45, 0.8, 0.3, navy), h = new T.Mesh(new T.SphereGeometry(0.2, 14, 12), skin); b.position.y = 1.25; l.position.y = 0.4; h.position.y = 1.92; g.add(b, l, h); };
      this.dark = mat(0x161817); this.glass = mat(0x1d262a);
      mk('horn', 'Car horn', g => g.add(this.vehicle(4.4, 1.8, 1.5, mat(0x8a1f3d, { roughness: 0.4 }), true)), 4);
      mk('beeper', 'Reversing truck', g => { const c = box(5, 2.6, 2.3, mat(0xe4e2da)), d = box(1.7, 1.9, 2.2, mat(0x2f6b63)); c.position.set(-0.6, 1.9, 0); d.position.set(2.9, 1.4, 0); g.add(c, d); }, 5);
      mk('jackhammer', 'Jackhammer', g => { person(g, orange); const j = box(0.14, 1.2, 0.14, this.dark); j.position.set(0.5, 0.7, 0); g.add(j); this.jack = j; }, 4);
      mk('phone', 'Phone playing a siren', g => { person(g, mat(0x7a4d8c)); const p = box(0.2, 0.36, 0.06, this.dark); p.position.set(0.4, 1.5, 0.15); g.add(p); }, 4);
    }

    effects() {
      this.rings = Array.from({ length: 20 }, () => { const m = new T.Mesh(new T.RingGeometry(0.965, 1, 72), new T.MeshBasicMaterial({ color: 0xd3231c, transparent: true, depthWrite: false, side: T.DoubleSide })); m.rotation.x = -Math.PI / 2; m.visible = false; this.s.add(m); return { m, age: 9 }; });
      const sh = new T.Shape(); sh.moveTo(0, 0); for (let i = -6; i <= 6; i++) sh.lineTo(Math.sin(i * 0.018) * 46, Math.cos(i * 0.018) * 46); sh.lineTo(0, 0);
      this.beams = [0, 1, 2, 3].map(() => { const w = new T.Mesh(new T.ShapeGeometry(sh), new T.MeshBasicMaterial({ color: 0xffc400, transparent: true, opacity: 0.5, depthWrite: false })); w.rotation.order = 'YXZ'; w.rotation.x = -Math.PI / 2; w.position.y = 0.06; w.visible = false; this.s.add(w); return w; });
    }

    view(v) {
      this.v = v; this.orbit.enabled = v !== 'chase';
      if (v === 'street') { this.cam.position.set(-34, 33, 46); this.orbit.target.set(0, 1, 2); }
      if (v === 'robot') { const a = (this.road || 0) * Math.PI / 2 - 0.5; this.cam.position.set(Math.sin(a) * 8.6, 5.7, -Math.cos(a) * 8.6); this.orbit.target.set(0, 6.3, 0); }
      this.size && this.resize(...this.size);
    }
    resize(w, h, dpr) {
      this.size = [w, h, dpr]; this.r.setPixelRatio(dpr); this.r.setSize(w, h, false); this.cam.aspect = w / h;
      this.cam.fov = w / h < 1.1 ? 58 : 42; this.cam.updateProjectionMatrix();
    }

    draw(w, dt) {
      const from = w.cfg.vehicles ? Math.max(0, [2, 1, 0, 3].find(a => w.cfg.vehicles[a] !== 'none') ?? 2) : w.cfg.approach;
      if (this.road !== from) { this.road = from; if (this.v === 'robot') this.view('robot'); }
      this.time += dt; const H = w.ctl.heads, blink = Math.floor(this.time * 2) % 2 === 0, fault = w.ctl.mode === 'FAULT';
      for (let a = 0; a < 4; a++) {
        const lit = fault && H[a] === 0 ? (blink ? 0 : -1) : H[a];
        for (let i = 0; i < 3; i++) this.lens[a][i].material.color.setHex(i === lit ? LIT[i] : DIM[i]);
        this.stops[a].material.color.setHex(lit < 0 ? 0xf3f1ea : LIT[lit]);
      }
      // Face, eyes and microphones
      const o = w.det.out, v2 = w.cfg.detector === 'v2', tgt = w.ctl.mode === 'PREEMPT' ? w.ctl.target : -1, hear = v2 && o.siren;
      const goal = tgt >= 0 ? Math.PI - (v2 && o.roads[tgt].on ? o.roads[tgt].bearing * Math.PI / 180 : tgt * Math.PI / 2) : Math.sin(this.time * 0.5) * 0.7 - 0.5;
      let d = (goal - this.face.rotation.y) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; this.face.rotation.y += d * Math.min(1, dt * 5);
      const eye = fault ? 0xff2a1f : w.sig && w.sig.siren ? 0xffc400 : 0xffffff, lid = !hear && this.time % 4 > 3.88 ? 0.1 : 1; this.eyes.forEach(e => { e.material.color.setHex(eye); e.scale.y = lid; });
      this.mics.forEach((m, i) => m.material.color.setHex(w.cfg.deadMic && i === 1 ? 0xff2a1f : 0xffffff));
      this.beams.forEach((b, a) => { const R = o.roads[a]; b.visible = v2 && R.on; b.rotation.y = -R.bearing * Math.PI / 180; b.material.opacity = w.ctl.served(a) || !w.ctl.req[a].wait ? 0.5 : 0.22; });
      // Vehicles
      const place = (g, a, s, lat) => { const p = w.pos(a, s, lat); g.position.copy(at(p[0], p[1])); g.rotation.y = Math.atan2(-OUT[a][1], -OUT[a][0]); }, seen = new Set();
      w.lanes.forEach((L, a) => L.forEach(q => { seen.add(q.id); let g = this.cars.get(q.id); if (!g) { g = this.vehicle(4.4, 1.85, 1.5, this.paint[q.id % this.paint.length], true); this.cars.set(q.id, g); this.s.add(g); } place(g, a, q.s, q.lat); }));
      for (const [id, g] of this.cars) if (!seen.has(id)) { this.s.remove(g); g.traverse(m => m.geometry && m.geometry.dispose()); this.cars.delete(id); }
      const A = w.amb, on = Math.floor(this.time * 6) % 2, act = w.cfg.siren !== 'off'; let shown = null;
      this.slots.forEach((q, i) => {
        const e = w.evs.find(e => e.a === i && e.s > -12) || w.evs.find(e => e.a === i); q.ambulance.visible = !!e && e.kind !== 'fire'; q.fire.visible = !!e && e.kind === 'fire'; q.glow.intensity = e && act ? 90 : 0; if (!e) return;
        if (e === A) shown = q.g; place(q.g, e.a, e.s, 0); const fl = q[e.kind].flash; fl[0].material.color.setHex(act && on ? 0xff2015 : 0x551512); fl[1].material.color.setHex(act && !on ? (e.kind === 'fire' ? 0xffffff : 0x2f7bff) : 0x15264d);
        q.glow.color.setHex(on ? 0xff3020 : e.kind === 'fire' ? 0xffd9b0 : 0x3a7bff);
        q.ringT -= dt; if (q.ringT <= 0 && act) { q.ringT = 0.55; const r = this.rings.reduce((x, y) => x.age > y.age ? x : y); r.age = 0; r.m.position.copy(q.g.position); r.m.position.y = 1.2; }
      });
      for (const r of this.rings) { r.age += dt; const k = r.age / 2.6; r.m.visible = k < 1; if (k < 1) { r.m.scale.setScalar(3 + k * 85); r.m.material.opacity = 0.75 * (1 - k); } }
      for (const k in this.prop) this.prop[k].visible = !!w.cfg[k]; this.jack.position.y = 0.7 + (w.cfg.jackhammer && w.t % 3 < 2.2 ? Math.sin(this.time * 80) * 0.05 : 0);
      // Camera
      if (this.v === 'chase') {
        const a = A ? A.a : from, s = A ? A.s : 70, u = OUT[a], p = w.pos(a, s + 18, 1.5), q = w.pos(a, s - 22, -1.5);
        this.cam.position.lerp(at(p[0], p[1], 7.5), this.jump ? 1 : Math.min(1, dt * 6)); this.orbit.target.copy(at(q[0], q[1], 2.5)); this.cam.lookAt(this.orbit.target);
      } else this.orbit.update();
      const f = this.v === 'chase' && shown ? shown.position : new T.Vector3(); this.sun.position.set(f.x - 45, 70, f.z + 30); this.sun.target.position.copy(f);
      this.r.render(this.s, this.cam);
    }
  }
  root.SirenScene = Scene;
})(window);
