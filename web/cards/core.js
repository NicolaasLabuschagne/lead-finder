// The Health card: a slowly turning sphere of circuit lines.
// Each section (a client website) owns one patch of the outer shell; nothing else is drawn out there.
// A section with a problem turns its patch red. Activity fires signals out from the core.
//
//   const core = createCore(canvas, { onSelect(section) {} });
//   core.setSections([{ id, label, alert }]);  // alert: true paints that patch red
//   core.setSections(list, { via: "in", from: id });  // fly into one patch, then show list (e.g. a category's sites)
//   core.setSections(list, { via: "out", to: id });   // pull back to list, facing the patch you came from
//   core.pulse();       // a signal from the core
//   core.burst(id);     // signals run through one section's patch
//   core.flash();       // the whole sphere flushes red for a moment (e.g. a failed save)
//
// It draws at most 30 times a second, stops while the card is off screen or the tab is hidden,
// and shows a still picture when the computer asks for reduced motion.
(function () {
  const TAU = Math.PI * 2;
  // The layout comes from seeded numbers, so the same sections always give the same sphere: a patch keeps its
  // place and its wiring when other sections come or go. Signals at run time stay truly random.
  let rand = Math.random;
  const seeded = (n) => () => { // mulberry32
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const hash = (str) => { let h = 2166136261; for (const ch of String(str)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
  const rnd = (a = 1, b) => (b === undefined ? rand() * a : a + rand() * (b - a));
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  // The gold palette from wires.html. Its orange inner shell became a muted brown, and problem red leans
  // crimson, so a red patch can never be mistaken for the gold.
  const PAL = {
    line: [255, 196, 110], dim: [205, 145, 70], alt: [170, 140, 110], hot: [255, 235, 170],
    spark: [255, 250, 225], core: [255, 225, 160], red: [255, 58, 72], redHot: [255, 150, 160],
    bg: ["#2a1606", "#120904", "#040202"],
  };
  // outer = bold gold, middle = thinner and deeper, inner = fine brown lines
  const SHELLS = [
    { r: 1.0, n: 170, spin: 0.05, tilt: 0, width: 1.15, lo: 0.1, hi: 0.8, col: "line" },
    { r: 0.66, n: 110, spin: -0.09, tilt: 0.25, width: 0.75, lo: 0.05, hi: 0.45, col: "dim" },
    { r: 0.36, n: 60, spin: 0.14, tilt: -0.35, width: 0.6, lo: 0.04, hi: 0.4, col: "alt" },
  ];
  for (const s of SHELLS) { s.ct = Math.cos(s.tilt); s.st = Math.sin(s.tilt); }
  const NB = 4; // brightness steps: lines are batched per step, so each frame needs only a few strokes
  const bucket = (a) => Math.max(0, Math.min(NB - 1, (a * NB) | 0));
  const level = (b, lo, hi) => lo + ((hi - lo) * (b + 0.5)) / NB;
  const pathSet = () => Array.from({ length: NB }, () => new Path2D());
  // 1 = front of its shell, about 0 = back. The back is faded so it doesn't pile up on the inner layers.
  const facing = (z, r) => {
    const f = Math.max(-1, Math.min(1, -z / r)), u = Math.max(0, Math.min(1, (f + 0.35) / 1.15));
    return 0.06 + 0.94 * u * u * (3 - 2 * u);
  };
  const depthA = (z) => Math.max(0.12, Math.min(1, 0.6 - z * 0.5));
  const DIST = 3.6, MAX_PULSES = 400, FPS = 30;

  // ---------- where things sit on the sphere
  const randDir = () => {
    const lat = Math.asin(rnd(-1, 1)), lon = rnd(TAU), c = Math.cos(lat);
    return [c * Math.cos(lon), Math.sin(lat), c * Math.sin(lon)];
  };
  const fib = (i, n) => { // n points spread evenly over a sphere
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), th = i * 2.399963;
    return [r * Math.cos(th), y, r * Math.sin(th)];
  };
  // Outer shell: one round patch per section and nothing else, so everything out there can be clicked.
  // With no sections there is no outer shell. Section i always sits in slot i of SLOTS fixed places, so adding
  // a section fills the next slot and leaves the others where they were. Past SLOTS the places spread out.
  const SLOTS = 12;
  const MIN_TRACES = 10, MIN_SPIKES = 3; // however many sections there are, each patch stays big enough to see and click
  const outerAngle = (k) => 1.5 / Math.sqrt(Math.max(k, 6)); // a patch's radius in radians
  const OUTER_PER = (k) => Math.max(MIN_TRACES, Math.round(SHELLS[0].n / Math.max(k, 6))); // traces per patch
  function outerPatches(list) {
    const k = list.length, ang = outerAngle(k), slots = Math.max(k, SLOTS);
    return list.map((s, i) => {
      rand = seeded(hash(s.id));
      return { type: 0, c: fib(i, slots), cos: Math.cos(ang * rnd(0.8, 1)), sec: i, seed: hash(s.id) };
    });
  }
  // Two directions at right angles to c, for laying things out around it
  function around(c) {
    const a = Math.abs(c[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let u = [c[1] * a[2] - c[2] * a[1], c[2] * a[0] - c[0] * a[2], c[0] * a[1] - c[1] * a[0]];
    const ul = Math.hypot(...u); u = u.map((q) => q / ul);
    return [u, [c[1] * u[2] - c[2] * u[1], c[2] * u[0] - c[0] * u[2], c[0] * u[1] - c[1] * u[0]]];
  }
  // Focused on one spot (zoomed into a category): the sections sit in a tight cluster around it, slot i in a
  // fixed place of a sunflower spiral, so the camera can stay close on the spot and see them all.
  const FOCUS_R = 0.6, FOCUS_CAP = 0.15;
  function clusterPatches(list, c) {
    const [u, v] = around(c), slots = Math.max(list.length, SLOTS);
    return list.map((s, i) => {
      rand = seeded(hash(s.id));
      const r = FOCUS_R * Math.sqrt((i + 0.5) / slots), th = i * 2.399963, sr = Math.sin(r), cr = Math.cos(r);
      const d = [0, 1, 2].map((j) => c[j] * cr + (u[j] * Math.cos(th) + v[j] * Math.sin(th)) * sr);
      return { type: 0, c: d, cos: Math.cos(FOCUS_CAP * rnd(0.85, 1)), sec: i, seed: hash(s.id) };
    });
  }
  // A point inside a round patch, picked directly (picking anywhere and keeping hits misses small patches)
  function pickInCap(p) {
    const c = p.c, [u, v] = around(c);
    const cosT = 1 - rand() * (1 - p.cos) * 0.85, sinT = Math.sqrt(1 - cosT * cosT), ph = rnd(TAU);
    const d = [0, 1, 2].map((j) => c[j] * cosT + (u[j] * Math.cos(ph) + v[j] * Math.sin(ph)) * sinT);
    const lat = Math.max(-1.45, Math.min(1.45, Math.asin(d[1])));
    return [lat, Math.atan2(d[2], d[0]), p];
  }
  // Middle shell: a few loose patches and curved bands, for texture only.
  function loosePatches(caps, bands) {
    const list = [];
    for (let i = 0; i < caps; i++) list.push({ type: 0, c: randDir(), cos: Math.cos(rnd(0.45, 0.85)), sec: -1 });
    for (let i = 0; i < bands; i++) {
      const n = randDir();
      let u = Math.abs(n[1]) < 0.9 ? [n[2], 0, -n[0]] : [1, 0, 0];
      const ul = Math.hypot(...u); u = u.map((q) => q / ul);
      const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
      list.push({ type: 1, n, u, v, w: rnd(0.12, 0.24), a0: rnd(TAU), span: rnd(1.4, 3.4), sec: -1 });
    }
    return list;
  }
  function inside(p, x, y, z) {
    if (p.type === 0) return x * p.c[0] + y * p.c[1] + z * p.c[2] > p.cos;
    if (Math.abs(x * p.n[0] + y * p.n[1] + z * p.n[2]) > p.w) return false;
    const a = Math.atan2(x * p.v[0] + y * p.v[1] + z * p.v[2], x * p.u[0] + y * p.u[1] + z * p.u[2]);
    return (((a - p.a0) % TAU) + TAU) % TAU < p.span;
  }
  // A start point inside one of the given patches; returns [lat, lon, patch]
  function pickIn(patches) {
    for (let k = 0; k < 800; k++) {
      const lat = Math.asin(rnd(-0.97, 0.97)), lon = rnd(TAU), c = Math.cos(lat);
      const x = c * Math.cos(lon), y = Math.sin(lat), z = c * Math.sin(lon);
      if (!patches) return [lat, lon, null];
      const p = patches.find((q) => inside(q, x, y, z));
      if (p) return [lat, lon, p];
    }
    return [Math.asin(rnd(-0.97, 0.97)), rnd(TAU), null];
  }

  // A trace runs like circuit-board wiring: along a latitude, then a longitude, and so on.
  function buildTrace(shell, rr, lat, lon, moves, sec) {
    const pts = [];
    const push = () => { const c = Math.cos(lat); pts.push(rr * c * Math.cos(lon), rr * Math.sin(lat), rr * c * Math.sin(lon)); };
    push();
    for (const [isLat, len] of moves) {
      const n = Math.max(1, Math.ceil(Math.abs(len) / 0.07));
      for (let i = 0; i < n; i++) {
        if (isLat) lat = Math.max(-1.45, Math.min(1.45, lat + len / n));
        else lon += len / n / Math.max(0.25, Math.cos(lat));
        push();
      }
    }
    const n = pts.length / 3;
    return { shell, rr, sec, p: new Float32Array(pts), n, sx: new Float32Array(n), sy: new Float32Array(n), d: 0, flash: 0, pad: rand() < 0.6, next: [], ok: false };
  }

  function createCore(canvas, { onSelect } = {}) {
    const main = canvas.getContext("2d");
    let ctx = main; // the drawing functions draw here: the canvas, or the small blur layer while focused
    let W = 0, H = 0, DPR = 1, cx = 0, cy = 0, F = 1, F0 = 1, bg = null;
    let zoom = 1, fade = 1, trans = null; // a zoom between levels: see setSections
    let focus = null; // while zoomed into a category: the spot on the outer shell the camera stays on
    let dim = 0;      // 0..1: how far everything but the focused sites has faded back and blurred
    let PX = 0, PY = 0, PZ = 0, cY = 1, sY = 0, cP = 1, sP = 0;
    const cam = { yaw: 0.5, pitch: -0.2, vyaw: 0, vpitch: 0 };
    let T = 0, coreFlash = 0, alarm = 0, spawnAcc = 0, feedAcc = 0;
    let traces = [], spikes = [], feeders = [], arcs = [], flecks = [], stars = [], pulses = [], waves = [];
    let sections = [], hover = -1, drag = null;

    // ---------- camera
    function setupCam() { cY = Math.cos(cam.yaw); sY = Math.sin(cam.yaw); cP = Math.cos(cam.pitch); sP = Math.sin(cam.pitch); }
    function project(x, y, z) {
      const x1 = x * cY + z * sY, z1 = -x * sY + z * cY;
      const y2 = y * cP - z1 * sP, z2 = y * sP + z1 * cP, zc = z2 + DIST;
      if (zc < 0.15) { PZ = 99; return 0; }
      const f = F / zc;
      PX = cx + x1 * f; PY = cy + y2 * f; PZ = z2;
      return f;
    }
    function shellProject(s, x, y, z) {
      const y1 = y * s.ct - z * s.st, z1 = y * s.st + z * s.ct;
      return project(x * s.cs + z1 * s.ss, y1, -x * s.ss + z1 * s.cs);
    }

    // ---------- layout
    function seed() {
      traces = []; pulses = []; waves = [];
      const outer = SHELLS[0].patches = focus ? clusterPatches(sections, focus) : outerPatches(sections);
      SHELLS[2].patches = null; // inner shell is whole
      const wire = (si, rr, lat, lon, sec, scale) => {
        const moves = [];
        let isLat = rand() < 0.5;
        for (let k = 0, steps = 1 + ((rand() * 4) | 0); k < steps; k++) {
          moves.push([isLat, (rand() < 0.5 ? -1 : 1) * scale * (isLat ? rnd(0.04, 0.2) : rnd(0.05, 0.32))]);
          isLat = !isLat;
        }
        traces.push(buildTrace(si, rr, lat, lon, moves, sec));
        if (rand() < 0.18) { // parallel "bus" lines
          const off = rnd(0.018, 0.03) * Math.max(0.6, scale);
          for (const k of [1, 2]) traces.push(buildTrace(si, rr, lat + off * k, lon, moves, sec));
        }
      };
      // Each patch draws its wiring from its own seed, and short enough to stay inside the patch
      const per = focus ? Math.min(18, OUTER_PER(outer.length)) : OUTER_PER(outer.length);
      const scale = Math.min(1, (focus ? FOCUS_CAP : outerAngle(outer.length)) / 0.6);
      for (const p of outer) {
        rand = seeded(p.seed);
        for (let i = 0; i < per; i++) { const [lat, lon] = pickInCap(p); wire(0, SHELLS[0].r * (1 + rnd(-0.012, 0.012)), lat, lon, p.sec, scale); }
      }
      rand = seeded(7); // the inner shells are texture: the same every time
      SHELLS[1].patches = loosePatches(5, 3);
      for (const si of [1, 2]) {
        const s = SHELLS[si];
        for (let i = 0; i < s.n; i++) { const [lat, lon] = pickIn(s.patches); wire(si, s.r * (1 + rnd(-0.012, 0.012)), lat, lon, -1, 1); }
      }
      for (const a of traces) { // a signal reaching the end of one trace can hop to a nearby one
        const ex = a.p[a.n * 3 - 3], ey = a.p[a.n * 3 - 2], ez = a.p[a.n * 3 - 1];
        for (let j = 0; j < traces.length && a.next.length < 4; j++) {
          const b = traces[j];
          if (b !== a && (b.p[0] - ex) ** 2 + (b.p[1] - ey) ** 2 + (b.p[2] - ez) ** 2 < 0.04) a.next.push(j);
        }
      }
      spikes = [];
      const spike = (sh, [lat, lon], sec) => {
        const c = Math.cos(lat), r0 = SHELLS[sh].r * rnd(0.97, 1.03);
        spikes.push({ dx: c * Math.cos(lon), dy: Math.sin(lat), dz: c * Math.sin(lon), r0, r1: r0 + 0.04 + Math.pow(rand(), 2.2) * 0.28, sh, sec });
      };
      const spikesPer = Math.max(MIN_SPIKES, Math.round(82 / Math.max(outer.length, 6)));
      for (const p of outer) { // spikes on the outside grow only from section patches
        rand = seeded(p.seed ^ 0x5bd1e995);
        for (let i = 0; i < spikesPer; i++) spike(0, pickInCap(p), p.sec);
      }
      rand = seeded(11);
      for (let i = 0; i < 28; i++) spike(1, pickIn(SHELLS[1].patches), -1);
      const inner = traces.map((t, i) => i).filter((i) => traces[i].shell === 2);
      feeders = Array.from({ length: 30 }, () => inner[(rand() * inner.length) | 0]);
      arcs = Array.from({ length: 5 }, (_, i) => {
        const a = rnd(-1.4, 1.4), b = rnd(-1.4, 1.4);
        return { r: i % 2 ? rnd(0.46, 0.56) : rnd(0.78, 0.88), // in the gaps between the shells
          span: rnd(1.6, 4.2), ph: rnd(TAU), spin: rnd(0.25, 0.7) * (rand() < 0.5 ? -1 : 1),
          ca: Math.cos(a), sa: Math.sin(a), cb: Math.cos(b), sb: Math.sin(b) };
      });
      stars = Array.from({ length: 140 }, () => {
        const [x, y, z] = randDir(), r = rnd(2.6, 8);
        return { x: x * r, y: y * r, z: z * r, tw: rnd(TAU), s: rnd(0.6, 1.4) };
      });
      flecks = Array.from({ length: 24 }, (_, i) => {
        const [x, y, z] = randDir(), r = rnd(0.3, 1.7);
        return { x: x * r, y: y * r, z: z * r, s: rnd(1.4, 3), ph: rnd(TAU), alt: i % 3 === 0 };
      });
      rand = Math.random;
    }

    // ---------- signals
    const spawnTrace = (ti, gen) => { if (pulses.length < MAX_PULSES) pulses.push({ k: 1, tr: ti, i: 0, sp: rnd(9, 16), gen }); };
    const spawnFeeder = (fi, gen) => { if (pulses.length < MAX_PULSES) pulses.push({ k: 0, f: fi, t: 0, sp: rnd(0.9, 1.6), gen }); };
    function thought() {
      coreFlash = 1;
      waves.push({ r: 0 });
      for (let i = 0; i < feeders.length; i++) spawnFeeder(i, 0);
    }
    function step(dt) {
      spawnAcc += dt * 7; feedAcc += dt * 2; // quiet background chatter
      while (spawnAcc > 1) { spawnAcc--; spawnTrace((Math.random() * traces.length) | 0, 3); }
      while (feedAcc > 1) { feedAcc--; spawnFeeder((Math.random() * feeders.length) | 0, 1); }
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        if (p.k === 0) {
          p.t += p.sp * dt;
          if (p.t >= 1) { spawnTrace(feeders[p.f], p.gen); pulses.splice(i, 1); }
        } else {
          p.i += p.sp * dt;
          const tr = traces[p.tr];
          if (p.i >= tr.n - 1) {
            tr.flash = 1;
            if (p.gen < 6) for (const j of tr.next) if (Math.random() < 0.55 - p.gen * 0.08) spawnTrace(j, p.gen + 1);
            pulses.splice(i, 1);
          }
        }
      }
      for (const t of traces) t.flash *= Math.pow(0.05, dt);
      for (const w of waves) w.r += dt * 1.25;
      waves = waves.filter((w) => w.r < 1.7);
      coreFlash *= Math.pow(0.15, dt);
      alarm *= Math.pow(0.2, dt);
    }
    const waveLight = (r) => waves.reduce((L, w) => L + Math.exp(-((r - w.r) ** 2) / 0.006) * (1 - w.r / 1.7), 0);

    // ---------- drawing
    function drawBackground() {
      if (!bg) {
        bg = document.createElement("canvas");
        bg.width = canvas.width; bg.height = canvas.height;
        const b = bg.getContext("2d");
        b.setTransform(DPR, 0, 0, DPR, 0, 0);
        const g = b.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.75);
        g.addColorStop(0, PAL.bg[0]); g.addColorStop(0.45, PAL.bg[1]); g.addColorStop(1, PAL.bg[2]);
        b.fillStyle = g; b.fillRect(0, 0, W, H);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(bg, 0, 0);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    }

    function drawStars(dt) {
      const P = pathSet();
      for (const s of stars) {
        s.tw += dt * 1.6;
        const f = project(s.x, s.y, s.z);
        if (!f || PX < 0 || PY < 0 || PX > W || PY > H) continue;
        const sz = Math.min(2.2, (s.s * f) / 320 + 0.4);
        P[bucket((0.5 + 0.5 * Math.sin(s.tw)) * Math.min(1, f / 170))].rect(PX, PY, sz, sz);
      }
      for (let b = 0; b < NB; b++) { ctx.fillStyle = rgba(PAL.line, level(b, 0.04, 0.45)); ctx.fill(P[b]); }
    }

    const ALL = () => true, BACK = (sh) => sh > 0, FRONT = (sh) => sh === 0; // which shells to draw
    function drawTraces(want = ALL) {
      const LP = SHELLS.map(pathSet), LPads = SHELLS.map(pathSet), RP = pathSet(), RPads = pathSet();
      const hot = new Path2D(), hotPads = new Path2D(), halo = new Path2D();
      const k = F / DIST / 330;
      for (const t of traces) {
        const s = SHELLS[t.shell];
        let zs = 0, ok = true;
        for (let i = 0; i < t.n; i++) {
          if (!shellProject(s, t.p[i * 3], t.p[i * 3 + 1], t.p[i * 3 + 2])) { ok = false; break; }
          t.sx[i] = PX; t.sy[i] = PY; zs += PZ;
        }
        t.ok = ok;
        if (!ok) continue;
        t.d = facing(zs / t.n, s.r);
        if (!want(t.shell)) continue;
        const lit = Math.max(t.flash, Math.min(1, waveLight(t.rr))) * (0.3 + 0.7 * t.d); // back-side flashes stay muted
        const red = t.sec >= 0 && sections[t.sec]?.alert;
        let b = t.sec >= 0 && t.sec === hover ? Math.min(NB - 1, bucket(t.d) + 2) : bucket(t.d);
        if (red) b = Math.max(b, 1); // a problem stays visible even round the back
        const path = lit > 0.4 ? hot : red ? RP[b] : LP[t.shell][b];
        path.moveTo(t.sx[0], t.sy[0]);
        for (let i = 1; i < t.n; i++) path.lineTo(t.sx[i], t.sy[i]);
        if (t.pad) {
          const ex = t.sx[t.n - 1], ey = t.sy[t.n - 1], q = (t.flash > 0.3 ? 2.6 : 1.8 - 0.4 * t.shell) * k;
          (lit > 0.4 ? hotPads : red ? RPads[b] : LPads[t.shell][b]).rect(ex - q, ey - q, q * 2, q * 2);
          if (t.flash > 0.12 && t.d > 0.4) { const hr = q * (2 + 5 * t.flash); halo.moveTo(ex + hr, ey); halo.arc(ex, ey, hr, 0, TAU); }
        }
      }
      SHELLS.forEach((s, si) => {
        const c = mix(PAL[s.col], PAL.red, alarm);
        ctx.lineWidth = s.width;
        for (let b = 0; b < NB; b++) { ctx.strokeStyle = rgba(c, level(b, s.lo, s.hi)); ctx.stroke(LP[si][b]); }
        for (let b = 0; b < NB; b++) { ctx.fillStyle = rgba(c, level(b, s.lo * 2, s.hi + 0.1)); ctx.fill(LPads[si][b]); }
      });
      const beat = 0.7 + 0.3 * Math.sin(T * 3.2); // problem patches breathe so they catch the eye
      ctx.lineWidth = 1.5;
      for (let b = 0; b < NB; b++) { ctx.strokeStyle = rgba(PAL.red, level(b, 0.3, 1) * beat); ctx.stroke(RP[b]); }
      for (let b = 0; b < NB; b++) { ctx.fillStyle = rgba(PAL.redHot, level(b, 0.3, 1) * beat); ctx.fill(RPads[b]); }
      ctx.lineWidth = 1.4; ctx.strokeStyle = rgba(PAL.hot, 0.9); ctx.stroke(hot);
      ctx.fillStyle = rgba(PAL.hot, 0.14); ctx.fill(halo);
      ctx.fillStyle = rgba(PAL.spark, 1); ctx.fill(hotPads);
    }

    // A soft red glow over each problem patch, so it reads from across the room, front or back.
    function drawAlerts() {
      const beat = 0.75 + 0.25 * Math.sin(T * 3.2), s = SHELLS[0];
      for (const p of s.patches) {
        if (p.sec < 0 || !sections[p.sec]?.alert) continue;
        const f = shellProject(s, p.c[0], p.c[1], p.c[2]);
        if (!f) continue;
        const front = facing(PZ, 1), r = f * Math.acos(p.cos) * 1.6;
        const g = ctx.createRadialGradient(PX, PY, 0, PX, PY, r);
        g.addColorStop(0, rgba(PAL.red, (0.16 + 0.22 * front) * beat));
        g.addColorStop(1, rgba(PAL.red, 0));
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(PX, PY, r, 0, TAU); ctx.fill();
      }
    }

    function drawSpikes(want = ALL) {
      const P = pathSet(), R = pathSet();
      for (const sp of spikes) {
        if (!want(sp.sh)) continue;
        const s = SHELLS[sp.sh];
        if (!shellProject(s, sp.dx * sp.r0, sp.dy * sp.r0, sp.dz * sp.r0)) continue;
        const ax = PX, ay = PY, az = PZ;
        if (!shellProject(s, sp.dx * sp.r1, sp.dy * sp.r1, sp.dz * sp.r1)) continue;
        const b = bucket(facing(az, sp.r0)), p = sp.sec >= 0 && sections[sp.sec]?.alert ? R[b] : P[b];
        p.moveTo(ax, ay); p.lineTo(PX, PY);
      }
      ctx.lineWidth = 1.1;
      const c = mix(PAL.line, PAL.red, alarm);
      for (let b = 0; b < NB; b++) { ctx.strokeStyle = rgba(c, level(b, 0.05, 0.65)); ctx.stroke(P[b]); }
      for (let b = 0; b < NB; b++) { ctx.strokeStyle = rgba(PAL.red, level(b, 0.1, 0.85)); ctx.stroke(R[b]); }
    }

    function drawFeeders() {
      const path = new Path2D();
      project(0, 0, 0);
      const ox = PX, oy = PY;
      for (const ti of feeders) { const t = traces[ti]; if (t.ok) { path.moveTo(ox, oy); path.lineTo(t.sx[0], t.sy[0]); } }
      ctx.lineWidth = 0.6; ctx.strokeStyle = rgba(PAL.dim, 0.13); ctx.stroke(path);
    }

    function drawArcs() {
      const P = pathSet(), SEGS = 40;
      for (const a of arcs) {
        const rot = a.ph + T * a.spin;
        let prevOk = false, lx = 0, ly = 0;
        for (let i = 0; i <= SEGS; i++) {
          const u = i / SEGS, th = rot + (a.spin > 0 ? 1 : -1) * u * a.span;
          let x = Math.cos(th) * a.r, y = 0, z = Math.sin(th) * a.r;
          const y1 = y * a.ca - z * a.sa; z = y * a.sa + z * a.ca; y = y1;
          const x1 = x * a.cb - y * a.sb; y = x * a.sb + y * a.cb; x = x1;
          const ok = project(x, y, z);
          if (ok && prevOk) { const p = P[bucket(Math.pow(1 - u, 1.6) * depthA(PZ))]; p.moveTo(lx, ly); p.lineTo(PX, PY); } // brighter at the leading end
          lx = PX; ly = PY; prevOk = !!ok;
        }
      }
      for (let b = 0; b < NB; b++) { ctx.lineWidth = 0.8 + b * 0.5; ctx.strokeStyle = rgba(PAL.line, level(b, 0.04, 0.6)); ctx.stroke(P[b]); }
    }

    function drawPulses(want = ALL) {
      const heads = new Path2D(), trail = new Path2D();
      project(0, 0, 0);
      const ox = PX, oy = PY, k = F / DIST / 330;
      for (const p of pulses) {
        if (p.k === 0) {
          const t = traces[feeders[p.f]];
          if (!t.ok || !want(2)) continue;
          const x = ox + (t.sx[0] - ox) * p.t, y = oy + (t.sy[0] - oy) * p.t, s = 2.4 * k;
          heads.rect(x - s / 2, y - s / 2, s, s);
        } else {
          const t = traces[p.tr];
          if (!t.ok || !want(t.shell)) continue;
          for (let j = 0; j < 3; j++) {
            const fi = p.i - j * 0.5;
            if (fi < 0) break;
            const i0 = Math.min(t.n - 2, fi | 0), u = fi - i0;
            const x = t.sx[i0] + (t.sx[i0 + 1] - t.sx[i0]) * u, y = t.sy[i0] + (t.sy[i0 + 1] - t.sy[i0]) * u;
            const s = (j ? 2.2 - j * 0.5 : 3) * k;
            (j ? trail : heads).rect(x - s / 2, y - s / 2, s, s);
          }
        }
      }
      ctx.fillStyle = rgba(PAL.hot, 0.5); ctx.fill(trail);
      ctx.fillStyle = rgba(PAL.spark, 1); ctx.fill(heads);
    }

    function drawCore() {
      const path = new Path2D();
      for (const [r, a, b] of [[0.11, T * 1.1, 0.4], [0.14, -T * 0.8, 1.3], [0.075, T * 1.7, 2.2]]) { // three small rings
        const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
        for (let i = 0; i <= 36; i++) {
          const th = (i / 36) * TAU;
          let x = Math.cos(th) * r, y = Math.sin(th) * r, z = 0;
          const y1 = y * ca - z * sa; z = y * sa + z * ca; y = y1;
          const x1 = x * cb + z * sb; z = -x * sb + z * cb; x = x1;
          project(x, y, z);
          i ? path.lineTo(PX, PY) : path.moveTo(PX, PY);
        }
      }
      ctx.lineWidth = 1.5; ctx.strokeStyle = rgba(mix(PAL.hot, PAL.redHot, alarm), 0.85); ctx.stroke(path);
      const f = project(0, 0, 0), r = 0.2 * f * (1 + 0.06 * Math.sin(T * 1.7) + 0.5 * coreFlash);
      const g = ctx.createRadialGradient(PX, PY, 0, PX, PY, r);
      g.addColorStop(0, rgba(PAL.spark, 0.9));
      g.addColorStop(0.25, rgba(mix(PAL.core, PAL.red, alarm), 0.35 + 0.3 * coreFlash));
      g.addColorStop(1, rgba(PAL.dim, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(PX, PY, r, 0, TAU); ctx.fill();
    }

    function drawFlecks() {
      for (const f of flecks) {
        const k = project(f.x, f.y, f.z);
        if (!k) continue;
        const s = f.s * Math.min(1.5, k / 280);
        ctx.globalAlpha = (0.5 + 0.5 * Math.sin(T * 2 + f.ph)) * depthA(PZ / 2) * (1 - 0.8 * dim);
        ctx.fillStyle = rgba(f.alt ? PAL.alt : PAL.hot, 1);
        ctx.fillRect(PX - s / 2, PY - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
    }

    // Cheap glow: shrink the lit lines to 1/8 size and stretch them back on top, softly.
    const bloom = document.createElement("canvas"), bctx = bloom.getContext("2d");
    function drawBloom() {
      const bw = Math.ceil(canvas.width / 8), bh = Math.ceil(canvas.height / 8);
      if (bloom.width !== bw || bloom.height !== bh) { bloom.width = bw; bloom.height = bh; }
      bctx.clearRect(0, 0, bw, bh);
      bctx.drawImage(canvas, 0, 0, bw, bh);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingQuality = "high";
      ctx.globalAlpha = 0.35;
      ctx.drawImage(bloom, 0, 0, canvas.width, canvas.height);
      ctx.restore();
    }

    // Everything behind the focused sites, drawn small and stretched back up (which blurs it), and faded.
    // While the fade is under way the sharp version crossfades out.
    const haze = document.createElement("canvas"), hctx = haze.getContext("2d"), HAZE = 4;
    function backLayer(dt) {
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "butt"; ctx.lineJoin = "bevel";
      drawStars(dt);
      drawTraces(BACK); // also works out the screen positions for the rest, front included
      drawSpikes(BACK);
      drawFeeders();
      drawArcs();
      drawPulses(BACK);
      drawCore();
    }
    function drawHaze(dt) {
      const hw = Math.ceil(canvas.width / HAZE), hh = Math.ceil(canvas.height / HAZE);
      if (haze.width !== hw || haze.height !== hh) { haze.width = hw; haze.height = hh; }
      hctx.setTransform(1, 0, 0, 1, 0, 0);
      hctx.clearRect(0, 0, hw, hh);
      hctx.setTransform(DPR / HAZE, 0, 0, DPR / HAZE, 0, 0);
      ctx = hctx;
      backLayer(dt);
      ctx = main;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingQuality = "high";
      ctx.globalAlpha = 0.55 * dim;
      ctx.drawImage(haze, 0, 0, canvas.width, canvas.height);
      ctx.restore();
      if (dim < 0.98) { // still fading: the sharp version on top, going out
        ctx.globalAlpha = 1 - dim;
        backLayer(0);
        ctx.globalAlpha = 1;
      }
    }

    function draw(dt) {
      if (!W || !H) return;
      F = F0 * zoom;
      setupCam();
      for (const s of SHELLS) { const a = T * s.spin; s.cs = Math.cos(a); s.ss = Math.sin(a); }
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "butt"; ctx.lineJoin = "bevel"; // round caps and joins nearly double the cost
      dim = !dt ? (focus ? 1 : 0) : dim + ((focus ? 1 : 0) - dim) * Math.min(1, dt * 3);
      if (dim < 0.02) {
        drawStars(dt);
        drawTraces(); // also works out the screen positions the feeders and signals use
        drawAlerts();
        drawSpikes();
        drawFeeders();
        drawArcs();
        drawPulses();
        drawBloom();
        drawCore();
      } else { // focused: the rest of the brain sits back, dim and out of focus, behind the sites you're looking at
        drawHaze(dt);
        drawTraces(FRONT);
        drawAlerts();
        drawSpikes(FRONT);
        drawPulses(FRONT);
        drawBloom();
      }
      ctx.globalCompositeOperation = "destination-over";
      drawBackground();
      ctx.globalCompositeOperation = "source-over";
      drawFlecks();
      if (fade < 1) { // mid-zoom: the old or new view shows through the background
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1 - fade; ctx.drawImage(bg, 0, 0); ctx.globalAlpha = 1;
      }
    }

    // ---------- running only while someone can see it
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0, running = false, onScreen = true, lastDraw = 0;
    function frame(now) {
      raf = requestAnimationFrame(frame);
      if (now - lastDraw < 1000 / FPS - 4) return;
      const dt = Math.min(0.05, (now - lastDraw) / 1000);
      lastDraw = now;
      T += dt;
      if (trans) stepZoom(dt);
      else if (!drag && focus) { // stay on the category: ease back to it after a drag, with a slight sway
        const a = faceDir(focus);
        cam.yaw += cam.vyaw * dt; cam.pitch += cam.vpitch * dt;
        cam.vyaw *= Math.pow(0.05, dt); cam.vpitch *= Math.pow(0.05, dt);
        const k = Math.min(1, dt * 1.2);
        cam.yaw += (a.yaw + 0.07 * Math.sin(T * 0.35) - cam.yaw) * k;
        cam.pitch += (a.pitch + 0.04 * Math.sin(T * 0.23) - cam.pitch) * k;
        zoom += (focusZoom() - zoom) * Math.min(1, dt * 3); // e.g. after a site is added or removed
      } else if (!drag) {
        cam.yaw += 0.12 * dt + cam.vyaw * dt;
        cam.pitch += cam.vpitch * dt;
        cam.vyaw *= Math.pow(0.12, dt); cam.vpitch *= Math.pow(0.12, dt);
        cam.pitch += (-0.18 + 0.14 * Math.sin(T * 0.17) - cam.pitch) * Math.min(1, dt * 0.5);
      }
      cam.pitch = Math.max(-1.3, Math.min(1.3, cam.pitch));
      step(dt);
      draw(dt);
    }
    function wake() {
      const want = onScreen && !document.hidden && !reduce.matches && W > 0;
      if (want && !running) { running = true; lastDraw = performance.now(); raf = requestAnimationFrame(frame); }
      if (!want && running) { running = false; cancelAnimationFrame(raf); finishZoom(); }
      if (!running && !document.hidden) draw(0); // a still picture, never a blank card
    }

    function resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (w === W && h === H) return;
      W = w; H = h;
      DPR = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.round(W * DPR)); canvas.height = Math.max(1, Math.round(H * DPR));
      cx = W / 2; cy = H / 2;
      F = F0 = Math.min(W, H) * 0.36 * DIST; // the sphere and its spikes about fill the shorter side
      bg = null;
      wake();
    }

    // ---------- pointer: drag to turn it, click a patch to open that section
    function hitSection(x, y) {
      if (trans) return -1;
      let best = -1, bestD = 14 * 14;
      for (const t of traces) {
        if (t.shell !== 0 || t.sec < 0 || !t.ok || t.d < 0.45) continue;
        for (let i = 0; i < t.n; i += 2) {
          const d = (t.sx[i] - x) ** 2 + (t.sy[i] - y) ** 2;
          if (d < bestD) { bestD = d; best = t.sec; }
        }
      }
      return best;
    }
    const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    function setHover(sec) {
      if (sec === hover) return;
      hover = sec;
      canvas.style.cursor = drag ? "grabbing" : sec >= 0 ? "pointer" : "grab";
      canvas.title = sec >= 0 ? sections[sec].label : "";
      if (!running) draw(0);
    }
    const onDown = (e) => {
      drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false };
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e) => {
      if (!drag) return setHover(hitSection(...local(e)));
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y, now = performance.now(), dts = Math.max(1, now - drag.t) / 1000;
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) { drag.moved = true; canvas.style.cursor = "grabbing"; }
      cam.yaw -= dx * 0.006; cam.pitch += dy * 0.006; // the front follows your pointer: right is right, down is down
      cam.vyaw = (-dx * 0.006) / dts; cam.vpitch = (dy * 0.006) / dts;
      drag.x = e.clientX; drag.y = e.clientY; drag.t = now;
      if (!running) draw(0);
    };
    const onUp = (e) => {
      if (!drag) return;
      const wasClick = !drag.moved, stale = performance.now() - drag.t > 80;
      drag = null;
      if (wasClick || stale) cam.vyaw = cam.vpitch = 0;
      if (wasClick) {
        const sec = hitSection(...local(e));
        if (sec >= 0) { burst(sections[sec].id); onSelect?.(sections[sec]); } else thought();
      }
      canvas.style.cursor = hover >= 0 ? "pointer" : "grab";
    };
    const onCancel = () => { drag = null; }; // the page took over, e.g. to scroll on a phone
    const onLeave = () => { if (!drag) setHover(-1); };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onCancel);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.style.cursor = "grab";

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; wake(); });
    io.observe(canvas);
    document.addEventListener("visibilitychange", wake);
    reduce.addEventListener("change", wake);

    // ---------- what the dashboard calls
    // setSections(list)                          new data for the same view: patches only change colour
    // setSections(list, { via: "in", slot: [i, n] })  fly into top-level slot i of n (a category patch) and stay
    //                                            focused there, showing list clustered on that spot
    // setSections(list, { via: "out", to })      pull back to the whole sphere, facing the patch `to`
    // Pass { focus: false } with a plain update to drop a focus the dashboard no longer has.
    function setSections(list, opts = {}) {
      list = list.map((s) => ({ ...s }));
      if (trans?.phase === 1) { trans.list = list; return; } // still leaving the old view: this arrives with the swap
      if (opts.via) {
        const c = opts.via === "in" ? fib(opts.slot[0], Math.max(opts.slot[1], SLOTS)) : null;
        trans = { phase: 1, t: 0, list, opts, c, z0: zoom, y0: cam.yaw, p0: cam.pitch, aim: c && faceDir(c) };
        cam.vyaw = cam.vpitch = 0;
        setHover(-1);
        if (!running) finishZoom();
        if (!running) draw(0);
        return;
      }
      const drop = opts.focus === false && focus;
      if (drop) focus = null;
      const sameShape = !drop && list.length === sections.length && list.every((s, i) => s.id === sections[i].id);
      sections = list;
      if (!sameShape) { hover = -1; seed(); } // only rebuild when sections come or go, so the sphere doesn't jump
      if (drop) zoom = 1;
      if (!running) draw(0);
    }

    // The camera angles that put a point of the outer shell at the front, nearest the current angles
    function faceDir(c) {
      const a = T * SHELLS[0].spin, cs = Math.cos(a), ss = Math.sin(a);
      const x = c[0] * cs + c[2] * ss, y = c[1], z = -c[0] * ss + c[2] * cs;
      const yaw = Math.atan2(z, x) + Math.PI / 2;
      return { yaw: cam.yaw + ((((yaw - cam.yaw) % TAU) + TAU * 1.5) % TAU) - Math.PI, pitch: Math.max(-1.3, Math.min(1.3, Math.atan2(-y, Math.hypot(x, z)))) };
    }
    function aimAt(id) {
      const p = SHELLS[0].patches?.[sections.findIndex((s) => s.id === id)];
      if (p) { const a = faceDir(p.c); cam.yaw = a.yaw; cam.pitch = a.pitch; }
    }
    // How close to sit when focused: near enough that the cluster about fills the shorter side
    function focusZoom() {
      if (!focus || !W) return 1;
      const e = FOCUS_R * Math.sqrt(Math.min(Math.max(sections.length, 1), SLOTS) / SLOTS) + FOCUS_CAP + 0.06;
      return Math.max(1.2, Math.min(2.4, (0.4 * (DIST - Math.cos(e))) / (0.36 * DIST * Math.sin(e))));
    }

    const ZOOM_S = 0.45, NEAR = 1.8, FAR = 0.55; // seconds per half, and how far the view flies
    const ease = (u) => (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2);
    function swapView() {
      sections = trans.list; hover = -1;
      focus = trans.opts.via === "in" ? trans.c : null;
      seed();
      if (trans.opts.via === "out") aimAt(trans.opts.to);
      else { const a = faceDir(focus); cam.yaw = a.yaw; cam.pitch = a.pitch; }
      trans.phase = 2; trans.t = 0;
      trans.z1 = focusZoom(); // where this view settles
      trans.zs = trans.z1 * (trans.opts.via === "in" ? 0.8 : NEAR); // and where it starts: still flying in, or arriving from close up
    }
    function finishZoom() { // when the sphere stops mid-zoom (hidden, off screen), jump to the end
      if (!trans) return;
      if (trans.phase === 1) swapView();
      zoom = trans.z1; fade = 1; trans = null;
    }
    function stepZoom(dt) {
      trans.t += dt;
      const u = Math.min(1, trans.t / ZOOM_S), e = ease(u), inward = trans.opts.via === "in";
      if (trans.phase === 1) { // turn to the spot while flying towards it (or away), fading out
        if (trans.aim) {
          const a = faceDir(trans.c); // the shell keeps turning, so follow the spot
          cam.yaw = trans.y0 + (a.yaw - trans.y0) * e; cam.pitch = trans.p0 + (a.pitch - trans.p0) * e;
        }
        const far = inward ? (focus ? 1.3 : NEAR) : FAR; // from one category to the next is a shorter hop
        zoom = trans.z0 * (1 + (far - 1) * e * e);
        fade = 1 - e;
        if (u < 1) return;
        swapView();
        zoom = trans.zs; fade = 0;
        if (inward) thought(); // arriving lights the new view up
        return;
      }
      if (inward) { const a = faceDir(focus); cam.yaw = a.yaw; cam.pitch = a.pitch; }
      zoom = trans.zs + (trans.z1 - trans.zs) * e; // settle into the new view
      fade = e;
      if (u >= 1) { zoom = trans.z1; fade = 1; trans = null; }
    }
    function burst(id) {
      const idx = sections.findIndex((s) => s.id === id);
      let n = 0;
      traces.forEach((t, i) => { if (t.sec === idx && idx >= 0 && n < 24 && Math.random() < 0.6) { spawnTrace(i, 2); n++; } });
      coreFlash = Math.max(coreFlash, 0.6);
      waves.push({ r: 0 });
    }
    seed();
    resize();
    return {
      setSections,
      pulse: thought,
      burst,
      flash() { alarm = 1; if (!running) draw(0); },
      destroy() {
        cancelAnimationFrame(raf); running = false;
        ro.disconnect(); io.disconnect();
        document.removeEventListener("visibilitychange", wake);
        reduce.removeEventListener("change", wake);
        for (const [ev, fn] of [["pointerdown", onDown], ["pointermove", onMove], ["pointerup", onUp], ["pointercancel", onCancel], ["pointerleave", onLeave]]) canvas.removeEventListener(ev, fn);
      },
    };
  }

  window.createCore = createCore;
})();
