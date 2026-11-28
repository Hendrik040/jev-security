// The figure lab: page logic.
//
// It loads every drawing direction it can find (siege/lab/dir-<key>.js for
// kit, a, b, c) and shows each through the same five panels. A panel has one
// size in SCREEN pixels; its stage canvas is that size divided by the
// direction's META.pixel, so styles made for x2 and for x3 are compared the
// way an audience would see them on a 1920 x 1080 projector.
//
// The clock lives here and nowhere else: drawing modules are handed t.
//
// Query switches
//   ?only=<key>[,<key>]  show only these directions
//   ?panel=<name>        show one panel of every direction, stacked
//                        (lineup, called, pairs, castle, road)
//   ?t=<seconds>         draw that one moment and stop
//   ?move=1              let the three still panels run on the clock too
//   ?blind=<n>           hide every figure label and shuffle (see PERMS)
//   ?reveal=1            with ?blind: add a hidden element #answer-<key>

const KEYS = ['kit', 'a', 'b', 'c'];

const IDS = ['scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult', 'villager', 'festival', 'gatekeeper'];
const ATTACKERS = IDS.slice(0, 8);

/** What a chip says: the name on the board, then the real attack. */
const LABELS = {
  scouts: ['SCOUTS', 'port scan'],
  swarm: ['SWARM', 'ddos'],
  ram: ['RAM', 'flood, one source'],
  knights: ['KNIGHTS', 'password guessing'],
  ladder_crew: ['LADDER CREW', 'sql injection'],
  archers: ['ARCHERS', 'cross-site scripting'],
  impostor: ['IMPOSTOR', 'stolen session'],
  catapult: ['CATAPULT', 'remote code execution'],
  villager: ['VILLAGER', 'ordinary visitor'],
  festival: ['FESTIVAL', 'harmless sale crowd'],
  gatekeeper: ['GATEKEEPER', 'own guard'],
};

const PAIRS = [['swarm', 'festival'], ['impostor', 'gatekeeper'], ['scouts', 'archers']];

// Panel sizes in screen pixels. Every number is a multiple of 6, so it is a
// whole number of stage pixels at x2 and at x3.
//                 x2 stage     x3 stage
//   lineup  1872 x 216   936 x 108    624 x 72
//   called  1248 x 216   624 x 108    416 x 72
//   pairs   1248 x 216   624 x 108    416 x 72
//   castle   612 x 444   306 x 222    204 x 148
//   road    1872 x 216   936 x 108    624 x 72
const PANELS = {
  lineup: { w: 1872, h: 216, title: 'line-up' },
  called: { w: 1248, h: 216, title: 'called out' },
  pairs: { w: 1248, h: 216, title: 'look-alike pairs' },
  castle: { w: 612, h: 444, title: 'at the castle' },
  road: { w: 1872, h: 216, title: 'the road' },
};
// In the three still panels the ground line is 150 screen pixels down (stage
// row 75 at x2, 50 at x3) and the chips sit under it. A figure may be up to
// 144 screen pixels tall and 156 wide (the narrowest slot) before it touches
// a neighbour or the frame.
const FEET = 150;
const SLOT_MIN = 156;
const FIGURE_MAX_H = 144;
// The pairs panel is three groups of 416. In a group the pair stands at 58
// and 170, then again called out at 274 and 366: the six ids that appear
// there stand 92 apart at the closest.
const PAIR_X = [58, 170, 274, 366];
const PAIR_MIN = 92;

// The road strip: kerbs at 96 and 186 screen pixels, feet between 108 and
// 174, chips for called-out figures on a rail underneath.
const ROAD = { top: 96, bottom: 186, rail: 190, wrap: 2112, lead: 120, right: 30, left: -24 };

// Who walks the road: [id, x at t = 0, lane (feet y), called out]. Screen
// pixels; lanes are multiples of 6. Written out by hand, so it is the same
// crowd every time and in every direction.
const ROAD_RIGHT = [
  ['swarm', 60, 150, 1], ['swarm', 84, 168, 1], ['swarm', 102, 138, 1], ['swarm', 120, 156, 1], ['swarm', 146, 174, 1], ['swarm', 164, 144, 1],
  ['villager', 250, 162],
  ['archers', 330, 132, 1],
  ['ladder_crew', 440, 168],
  ['villager', 520, 138],
  ['knights', 610, 156, 1],
  ['scouts', 720, 174],
  ['impostor', 810, 144],
  ['gatekeeper', 870, 150],
  ['villager', 950, 174],
  ['festival', 1040, 138], ['festival', 1064, 162], ['festival', 1086, 144], ['festival', 1110, 168],
  ['ram', 1220, 156],
  ['archers', 1330, 174],
  ['villager', 1400, 132],
  ['catapult', 1510, 162, 1],
  ['knights', 1640, 138],
  ['festival', 1740, 168, 1],
  ['villager', 1830, 150],
  ['scouts', 1920, 132],
  ['villager', -60, 168],
];
// the far lane walks the other way, so dir = -1 is on show too
const ROAD_LEFT = [['villager', 180, 114], ['festival', 480, 108], ['villager', 980, 114], ['scouts', 1460, 108], ['villager', 1700, 114]];
// one chip per called-out figure or knot: [id, x at t = 0, second line]
const ROAD_CHIPS = [['swarm', 112], ['archers', 330], ['knights', 610], ['catapult', 1510], ['festival', 1740, 'false alarm']];

// A dozen arriving at the gate, nearest first.
const GATE_CAST = ['villager', 'knights', 'swarm', 'swarm', 'ladder_crew', 'festival', 'archers', 'impostor', 'ram', 'villager', 'scouts', 'catapult'];

// ---- blind mode
//
// ?blind=<n> hides every figure label and shuffles the three still panels.
// Slot i of the line-up shows IDS[perm[i]], where
//     perm = PERMS[(n + 3 * d) % 8]      d = 0 kit, 1 a, 2 b, 3 c
// so one n gives every direction a different order. The eight permutations
// are fixed (index into IDS: 0 scouts, 1 swarm, 2 ram, 3 knights,
// 4 ladder_crew, 5 archers, 6 impostor, 7 catapult, 8 villager, 9 festival,
// 10 gatekeeper):
//   0  knights gatekeeper ladder_crew villager swarm ram impostor festival scouts catapult archers
//   1  ram gatekeeper impostor catapult knights festival archers ladder_crew swarm scouts villager
//   2  knights ram archers villager gatekeeper ladder_crew swarm impostor festival scouts catapult
//   3  ram knights gatekeeper catapult scouts swarm ladder_crew impostor archers villager festival
//   4  impostor knights villager ladder_crew archers swarm catapult gatekeeper festival ram scouts
//   5  knights ram catapult scouts festival ladder_crew villager archers impostor gatekeeper swarm
//   6  archers catapult ladder_crew impostor swarm gatekeeper scouts villager festival knights ram
//   7  swarm archers catapult knights impostor festival ladder_crew ram gatekeeper villager scouts
// The called-out panel shows the eight attackers in the order they have in
// that shuffled line-up. The pairs panel shows pairs 0, 1, 2 (swarm/festival,
// impostor/gatekeeper, scouts/archers) in the order the values 0, 1, 2 appear
// in perm, and swaps the two sides of pair k when perm[k] is odd.
// With ?reveal=1 a hidden <div id="answer-<key>"> holds the line-up order as
// its text (ids, left to right, comma-separated) and the other two orders in
// data-called and data-pairs. Without ?reveal=1 that element does not exist.
const PERMS = [
  [3, 10, 4, 8, 1, 2, 6, 9, 0, 7, 5],
  [2, 10, 6, 7, 3, 9, 5, 4, 1, 0, 8],
  [3, 2, 5, 8, 10, 4, 1, 6, 9, 0, 7],
  [2, 3, 10, 7, 0, 1, 4, 6, 5, 8, 9],
  [6, 3, 8, 4, 5, 1, 7, 10, 9, 2, 0],
  [3, 2, 7, 0, 9, 4, 8, 5, 6, 10, 1],
  [5, 7, 4, 6, 1, 10, 0, 8, 9, 3, 2],
  [1, 5, 7, 3, 6, 9, 4, 2, 10, 8, 0],
];

// ---- switches

const params = new URLSearchParams(location.search);
const ONLY = (params.get('only') || '').split(',').map((s) => s.trim()).filter((s) => KEYS.includes(s));
const ONE_PANEL = PANELS[params.get('panel')] ? params.get('panel') : null;
const BLIND = params.has('blind') ? Math.abs(parseInt(params.get('blind'), 10)) || 0 : null;
const REVEAL = BLIND != null && params.get('reveal') === '1';
const FIXED_T = params.has('t') ? Number(params.get('t')) || 0 : null;
const MOVE = params.get('move') === '1';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const frac = (v) => v - Math.floor(v);
const hash = (n) => frac(Math.sin(n * 127.1 + 31.7) * 43758.5453);

function buildSwitches() {
  const nav = document.getElementById('switches');
  const link = (text, patch, on) => {
    const q = new URLSearchParams(location.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) q.delete(k);
      else q.set(k, v);
    }
    const a = el('a', on ? 'on' : '', text);
    const s = q.toString();
    a.href = s ? '?' + s : location.pathname;
    return a;
  };
  const group = (name, links) => {
    const g = el('span');
    g.append(name, ...links);
    nav.append(g);
  };
  group('show', [link('all', { only: null }, !ONLY.length), ...KEYS.map((k) => link(k, { only: k }, ONLY.length === 1 && ONLY[0] === k))]);
  group('panel', [link('all', { panel: null }, !ONE_PANEL), ...Object.keys(PANELS).map((p) => link(p, { panel: p }, ONE_PANEL === p))]);
  group('time', [link('live', { t: null }, FIXED_T == null), link('t=0', { t: 0 }, FIXED_T === 0), link('t=3', { t: 3 }, FIXED_T === 3)]);
  group('blind', [link('off', { blind: null, reveal: null }, BLIND == null), ...[1, 2, 3].map((n) => link(String(n), { blind: n }, BLIND === n))]);
}

// ---- loading a direction

async function loadDirection(key, index) {
  const url = `./dir-${key}.js`;
  let mod;
  try {
    mod = await import(url);
  } catch (err) {
    // tell "not written yet" from "written and broken" for whoever is building it
    let why = `siege/lab/dir-${key}.js could not be loaded: ${err && err.message ? err.message : err}`;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 404) why = `siege/lab/dir-${key}.js is not there yet.`;
    } catch { /* keep the import error */ }
    return { key, missing: why };
  }
  const meta = mod.META;
  if (!meta || typeof mod.drawFigure !== 'function') {
    return { key, missing: `siege/lab/dir-${key}.js loads but does not export META and drawFigure.` };
  }
  const notes = [];
  if (meta.key !== key) notes.push(`META.key is "${meta.key}", expected "${key}".`);
  let pixel = meta.pixel;
  if (pixel !== 2 && pixel !== 3) {
    notes.push(`META.pixel is ${JSON.stringify(meta.pixel)}; it has to be 2 or 3. Shown at 2.`);
    pixel = 2;
  }
  const size = mod.SIZE || {};
  if (!mod.SIZE) notes.push('SIZE is not exported.');
  const unsized = IDS.filter((id) => !size[id]);
  if (mod.SIZE && unsized.length) notes.push(`SIZE has no entry for ${unsized.join(', ')}.`);
  for (const id of IDS) {
    const s = size[id];
    if (!s) continue;
    if (s.w * pixel > SLOT_MIN) notes.push(`${id} is ${s.w * pixel} px wide on screen; the narrowest slot is ${SLOT_MIN}.`);
    else if (s.w * pixel > PAIR_MIN && PAIRS.some((p) => p.includes(id))) notes.push(`${id} is ${s.w * pixel} px wide on screen; in the pairs panel figures stand ${PAIR_MIN} apart.`);
    if (s.h * pixel > FIGURE_MAX_H) notes.push(`${id} is ${s.h * pixel} px tall on screen; the still panels have room for ${FIGURE_MAX_H}.`);
  }
  return { key, index, mod, meta, pixel, notes, present: typeof mod.present === 'function' ? mod.present : null };
}

// ---- one direction on the page

function mountMissing(host, d) {
  const sec = el('section', 'dir missing');
  sec.dataset.key = d.key;
  const head = el('header', 'dir-head');
  head.append(el('span', 'chip o', d.key.toUpperCase()), el('h2', null, 'not built'), el('p', 'pitch', d.missing));
  sec.append(head);
  host.append(sec);
}

function mountDirection(host, d, kit) {
  const { makeIso, depthKey, createStage, drawGround, drawCastle, castleLayout, grey, TONE } = kit;
  const px = d.pixel;
  const S = (v) => Math.round(v / px); // screen pixels to stage pixels

  const sec = el('section', 'dir');
  sec.dataset.key = d.key;
  sec.dataset.pixel = px;
  const head = el('header', 'dir-head');
  head.append(
    el('span', 'chip', d.key.toUpperCase()),
    el('h2', null, d.meta.name || d.key),
    el('p', 'pitch', d.meta.pitch || ''),
    el('span', 'px', `1 stage pixel = ${px} x ${px} on screen${d.present ? ' · own present()' : ' · kit dither'}`),
  );
  const notesEl = el('ul', 'dir-notes');
  const grid = el('div', 'dir-grid');
  sec.append(head, notesEl, grid);
  host.append(sec);

  const said = new Set();
  const note = (text) => {
    if (said.has(text)) return;
    said.add(text);
    notesEl.append(el('li', null, text));
    console.warn(`[lab:${d.key}] ${text}`);
  };
  d.notes.forEach(note);

  /** One figure, fenced in: a figure that throws marks its spot and the rest carry on. */
  const figure = (ctx, sx, sy, id, opt) => {
    ctx.save();
    try {
      d.mod.drawFigure(ctx, Math.round(sx), Math.round(sy), id, opt);
    } catch (err) {
      note(`drawFigure threw for ${id}: ${err && err.message ? err.message : err}`);
      ctx.fillStyle = '#fff';
      ctx.fillRect(Math.round(sx) - 3, Math.round(sy) - 7, 7, 7);
      ctx.fillStyle = '#000';
      ctx.fillRect(Math.round(sx) - 2, Math.round(sy) - 6, 5, 5);
    }
    ctx.restore();
  };

  function panel(name) {
    const { w, h, title } = PANELS[name];
    const fig = el('figure', 'panel');
    fig.dataset.panel = name;
    fig.style.width = w + 'px';
    fig.style.height = h + 'px';
    const canvas = el('canvas', 'stage');
    const stage = createStage(canvas, { width: w / px, height: h / px });
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const cap = el('figcaption');
    cap.append(el('b', null, title), `${w} x ${h} on screen · ${stage.width} x ${stage.height} stage`);
    const labels = el('div', 'labels');
    fig.append(canvas, cap, labels);
    grid.append(fig);
    const finish = () => {
      try {
        if (d.present) d.present(stage.ctx, stage.width, stage.height);
        else stage.present();
      } catch (err) {
        note(`present threw: ${err && err.message ? err.message : err}`);
      }
    };
    return { ctx: stage.ctx, W: stage.width, H: stage.height, labels, finish };
  }

  /** A chip centred on screen x. Plain: two lines on white. In blind mode: a slot mark. */
  const chip = (host2, x, top, id, mark) => {
    const t = el('div', 'tag' + (BLIND != null ? ' o' : ''));
    if (BLIND != null) t.append(el('b', null, mark));
    else t.append(el('b', null, LABELS[id][0]), el('i', null, LABELS[id][1]));
    t.style.left = x + 'px';
    t.style.top = top + 'px';
    host2.append(t);
    return t;
  };

  // ---- the shuffle
  const perm = BLIND == null ? IDS.map((_, i) => i) : PERMS[(BLIND + 3 * d.index) % PERMS.length];
  const lineupIds = perm.map((i) => IDS[i]);
  const calledIds = lineupIds.filter((id) => ATTACKERS.includes(id));
  const pairList = perm.filter((i) => i < PAIRS.length).map((k) => (BLIND != null && perm[k] % 2 ? [PAIRS[k][1], PAIRS[k][0]] : PAIRS[k]));
  if (REVEAL) {
    const a = el('div', null, lineupIds.join(','));
    a.id = 'answer-' + d.key;
    a.hidden = true;
    a.dataset.called = calledIds.join(',');
    a.dataset.pairs = pairList.map((p) => p.join('|')).join(',');
    sec.append(a);
  }

  // ---- panels 1, 2 and 5: figures standing on one white line
  function standing(name, slots) {
    const p = panel(name);
    for (const s of slots) if (s.id) chip(p.labels, s.x, FEET + 12, s.id, s.mark);
    for (const s of slots) if (s.text) {
      const t = el('div', 'tag o');
      t.append(el('b', null, s.text));
      t.style.left = s.x + 'px';
      t.style.top = FEET + 12 + 'px';
      p.labels.append(t);
    }
    return (t) => {
      const { ctx, W, H } = p;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      ctx.fillRect(S(12), S(FEET) + 1, W - 2 * S(12), 1);
      for (const s of slots) for (const f of s.figures || []) figure(ctx, S(f.x), S(FEET), f.id, { t, flagged: !!f.flagged, dir: 1 });
      p.finish();
    };
  }

  const slotW = PANELS.lineup.w / IDS.length;
  const drawLineup = standing('lineup', lineupIds.map((id, i) => {
    const x = Math.round(slotW * (i + 0.5));
    return { id, x, mark: String(i + 1), figures: [{ id, x }] };
  }));

  const calledW = PANELS.called.w / ATTACKERS.length;
  const drawCalled = standing('called', calledIds.map((id, i) => {
    const x = Math.round(calledW * (i + 0.5));
    return { id, x, mark: String(i + 1), figures: [{ id, x, flagged: true }] };
  }));

  // each pair: the two side by side, then the same two as they look when the
  // lookout has called them out (the gatekeeper is the castle's own and is
  // never called out, so he stays as he is next to a called-out impostor)
  const groupW = PANELS.pairs.w / PAIRS.length;
  const pairSlots = [];
  pairList.forEach(([a, b], g) => {
    const x0 = groupW * g;
    const hot = (id) => id !== 'gatekeeper';
    pairSlots.push({ id: a, x: x0 + PAIR_X[0], mark: 'ABCDEF'[g * 2], figures: [{ id: a, x: x0 + PAIR_X[0] }] });
    pairSlots.push({ id: b, x: x0 + PAIR_X[1], mark: 'ABCDEF'[g * 2 + 1], figures: [{ id: b, x: x0 + PAIR_X[1] }] });
    // blind: a pink impostor beside a white gatekeeper would give the answer away, so that group shows the plain pair only
    if (BLIND != null && !(hot(a) && hot(b))) return;
    pairSlots.push({ text: 'called out', x: x0 + (PAIR_X[2] + PAIR_X[3]) / 2, figures: [{ id: a, x: x0 + PAIR_X[2], flagged: hot(a) }, { id: b, x: x0 + PAIR_X[3], flagged: hot(b) }] });
  });
  const drawPairs = standing('pairs', pairSlots);

  // ---- panel 4: a castle from the kit with a dozen arriving at its gate
  const drawGate = (() => {
    const p = panel('castle');
    const { ctx, W, H } = p;
    // the foot of the keep sits right of centre so the road has room to run out to the lower left
    const CX = Math.round(W * 0.66), CY = Math.round(H * 0.47);
    const castle = { x: 33, y: 30, size: 6, gateSide: 'sw' };
    const iso = makeIso({ ox: CX - 30, oy: CY - 345 });
    const lay = castleLayout(castle);
    // as many road tiles as the panel shows, so the walk is the same length on screen at x2 and x3
    const tiles = Math.floor(Math.min((H - CY - 20) / iso.quarter, (CX - 31) / iso.half)) + 2;
    const path = [[lay.outside.x, lay.outside.y + tiles], [lay.gate.x, lay.gate.y], [lay.inside.x, lay.inside.y]];
    const roads = [];
    for (let y = Math.floor(lay.gate.y); y <= Math.floor(lay.outside.y + tiles) + 3; y++) {
      for (let w = -1; w <= 1; w++) roads.push([Math.floor(lay.gate.x) + w, y]);
    }
    const ground = document.createElement('canvas');
    ground.width = W;
    ground.height = H;
    const g = ground.getContext('2d');
    g.fillStyle = grey(TONE.ground);
    g.fillRect(0, 0, W, H);
    drawGround(g, iso, { size: 72, roads, courts: [castle] });

    const seg = [], total = (() => {
      let sum = 0;
      for (let k = 1; k < path.length; k++) {
        const l = Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]);
        seg.push(l);
        sum += l;
      }
      return sum;
    })();
    const along = (dist) => {
      for (let k = 0; k < seg.length; k++) {
        if (dist <= seg[k] || k === seg.length - 1) {
          const f = Math.min(1, dist / seg[k]);
          const dx = path[k + 1][0] - path[k][0], dy = path[k + 1][1] - path[k][1];
          return { x: path[k][0] + dx * f, y: path[k][1] + dy * f, nx: -dy / seg[k], ny: dx / seg[k], dir: dx - dy >= 0 ? 1 : -1, last: k === seg.length - 1 };
        }
        dist -= seg[k];
      }
    };
    const walkers = GATE_CAST.map((id, i) => ({
      id,
      at: 1 - (i + 0.8 + 0.4 * hash(i + 1)) / GATE_CAST.length,
      lat: (hash(i * 3 + 5) - 0.5) * 2,
      phase: hash(i * 5 + 2),
    }));
    const speed = 0.9 * (2 / px); // tiles a second: the same pace on screen at x2 and x3
    const state = { wallHp: 1, kingHp: 1, alive: true, alarm: 0, lookoutBusy: 0 };

    return (t) => {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(ground, 0, 0);
      const items = [];
      let called = false;
      for (const w of walkers) {
        const dist = (w.at * total + t * speed) % total;
        const q = along(dist);
        const left = total - dist;
        const squeeze = q.last ? 0.1 : Math.min(1, Math.max(0.1, (left - 1.6) / 3)); // file through the gate
        const x = q.x + q.nx * w.lat * squeeze, y = q.y + q.ny * w.lat * squeeze;
        const flagged = left < total * 0.5 && ATTACKERS.includes(w.id) && w.id !== 'impostor'; // the impostor walks through
        if (flagged) called = true;
        const [sx, sy] = iso.toScreen(x, y);
        items.push({ key: depthKey(x, y), draw: () => figure(ctx, sx, sy, w.id, { t: t + w.phase, flagged, dir: q.dir }) });
      }
      {
        const x = lay.outside.x + 1.4, y = lay.outside.y + 0.1;
        const [sx, sy] = iso.toScreen(x, y);
        items.push({ key: depthKey(x, y), draw: () => figure(ctx, sx, sy, 'gatekeeper', { t, flagged: false, dir: -1 }) });
      }
      state.alarm = called ? 1 : 0;
      for (const it of drawCastle(ctx, iso, castle, state, t)) items.push(it);
      items.sort((a, b) => a.key - b.key);
      for (const it of items) it.draw();
      p.finish();
    };
  })();

  // ---- panel 3: a strip of road with a mixed crowd walking along it
  const drawRoad = (() => {
    const p = panel('road');
    const { ctx, W, H } = p;
    const walkers = [
      ...ROAD_LEFT.map(([id, x, y], i) => ({ id, x, y, v: ROAD.left, dir: -1, flagged: false, phase: hash(i * 7 + 3) })),
      ...ROAD_RIGHT.map(([id, x, y, hot], i) => ({ id, x, y, v: ROAD.right, dir: 1, flagged: !!hot, phase: hash(i * 5 + 11) })),
    ].sort((a, b) => a.y - b.y || a.x - b.x); // lanes never change, so back to front is fixed
    const at = (x, v, t) => ((((x + ROAD.lead + v * t) % ROAD.wrap) + ROAD.wrap) % ROAD.wrap) - ROAD.lead;
    const chips = BLIND != null ? [] : ROAD_CHIPS.map(([id, x, text]) => {
      const c = el('div', 'tag rail');
      c.append(el('b', null, LABELS[id][0]), el('i', null, text || LABELS[id][1]));
      c.style.top = ROAD.rail + 'px';
      p.labels.append(c);
      return { c, x };
    });
    return (t) => {
      ctx.fillStyle = grey(TONE.ground);
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, S(ROAD.top), W, S(ROAD.bottom) - S(ROAD.top) + 1);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, S(ROAD.top), W, 1);
      ctx.fillRect(0, S(ROAD.bottom), W, 1);
      for (const w of walkers) figure(ctx, S(at(w.x, w.v, t)), S(w.y), w.id, { t: t + w.phase, flagged: w.flagged, dir: w.dir });
      p.finish();
      for (const k of chips) k.c.style.left = S(at(k.x, ROAD.right, t)) * px + 'px';
    };
  })();

  return {
    stills(t) { drawLineup(t); drawCalled(t); drawPairs(t); },
    moving(t) { drawGate(t); drawRoad(t); },
  };
}

// ---- start

async function start() {
  buildSwitches();
  if (ONE_PANEL) document.body.dataset.onePanel = ONE_PANEL;
  const host = document.getElementById('directions');
  const foot = document.getElementById('foot');

  let kit;
  try {
    const [iso, draw] = await Promise.all([import('../src/iso.js'), import('../src/draw.js')]);
    kit = { ...iso, ...draw };
  } catch (err) {
    host.append(el('p', 'lab-foot', `The kit (siege/src/iso.js, draw.js) could not be loaded, so nothing can be drawn: ${err && err.message ? err.message : err}`));
    return;
  }

  const shown = KEYS.filter((k) => !ONLY.length || ONLY.includes(k));
  const loaded = await Promise.all(shown.map((k) => loadDirection(k, KEYS.indexOf(k))));
  const live = [];
  for (const d of loaded) {
    if (d.missing) mountMissing(host, d);
    else live.push(mountDirection(host, d, kit));
  }

  foot.textContent = BLIND != null
    ? `Blind ${BLIND}: no labels, and the line-up, the called-out row and the pairs are shuffled, differently in every direction. Name each numbered figure, then check against ?blind=${BLIND}&reveal=1.`
    : 'Line-up, called out and pairs hold the pose at t = 0 (add ?move=1 to let them run). The road and the castle run on the clock; ?t=3 draws one moment and stops. Pink is a figure the lookout has called out.';

  const lab = { ready: false, t: 0, fixed: FIXED_T != null, keys: loaded.filter((d) => !d.missing).map((d) => d.key), missing: loaded.filter((d) => d.missing).map((d) => d.key) };
  window.__lab = lab;

  if (FIXED_T != null) {
    for (const d of live) { d.stills(FIXED_T); d.moving(FIXED_T); }
    lab.t = FIXED_T;
    lab.ready = true;
    document.documentElement.dataset.ready = '1';
    return;
  }
  for (const d of live) { d.stills(0); d.moving(0); }
  lab.ready = true;
  document.documentElement.dataset.ready = '1';
  let t0 = null;
  const loop = (now) => {
    if (t0 == null) t0 = now;
    const t = (now - t0) / 1000;
    for (const d of live) {
      if (MOVE) d.stills(t);
      d.moving(t);
    }
    lab.t = t;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

start();
