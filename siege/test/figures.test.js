// figures.js: the id list, the sizes against the board's scale, the Node
// import, and what drawFigure and present() promise.
//
// Run from siege/:  node --test test/figures.test.js   (or: npm test)
//
// The figures themselves are judged by eye on siege/lab/figures.html; this
// file pins what the board, the scene page and the movement code are written
// against.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const hadDocument = 'document' in globalThis;
const hadWindow = 'window' in globalThis;
const { PALETTE, FIGURE_IDS, FIGURES, drawFigure, present, warmFigures } = await import('../src/figures.js');

// siege/src/board.js SCALE, in stage pixels. Not imported: this file has to
// stay green while the board is being rebuilt.
const SCALE = { soldier: 28, wall: 34, gate: 42, tower: 56, keep: 95 };

const IDS = [
  'scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult', 'villager', 'festival',
  'patrol', 'barricade', 'brace', 'portcullis', 'def_archers', 'shields', 'mason', 'gatekeeper', 'sortie', 'lone_scout', 'king',
];
const ATTACKERS = ['scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult'];
const HARMLESS = ['villager', 'festival'];

// ----------------------------------------------------------------- the import

test('importing in Node touches no DOM and makes none', () => {
  assert.equal(hadDocument, false, 'this test has to run where there is no document');
  assert.equal('document' in globalThis, false);
  assert.equal('window' in globalThis, hadWindow);
});

test('the module reads no clock and no random source, and loads nothing', () => {
  const src = readFileSync(new URL('../src/figures.js', import.meta.url), 'utf8');
  for (const banned of ['Math.random', 'Date.now', 'new Date', 'performance.now', 'requestAnimationFrame', 'setTimeout', 'setInterval', 'fetch(', 'new Image', 'XMLHttpRequest']) {
    assert.equal(src.includes(banned), false, `figures.js must not use ${banned}`);
  }
  assert.equal(/^\s*import\s/m.test(src), false, 'figures.js imports nothing');
});

// ---------------------------------------------------------------- the palette

test('PALETTE is black, white, the brand pink and the four material colours', () => {
  assert.deepEqual({ ...PALETTE }, {
    black: '#000000', white: '#FEFEFE', pink: '#F386A1',
    wood: '#B0763A', steel: '#7FA6C6', cloth: '#6FA86E', flame: '#FFC233',
  });
  assert.ok(Object.isFrozen(PALETTE));
});

// ------------------------------------------------------------------- the ids

test('FIGURE_IDS is the 21 ids, in order', () => {
  assert.deepEqual([...FIGURE_IDS], IDS);
  assert.deepEqual(Object.keys(FIGURES), IDS);
});

test('every id has whole-pixel size, a role and a body count', () => {
  for (const id of IDS) {
    const F = FIGURES[id];
    assert.ok(Number.isInteger(F.w) && F.w > 0, `${id}.w`);
    assert.ok(Number.isInteger(F.h) && F.h > 0, `${id}.h`);
    assert.ok(Number.isInteger(F.bodies) && F.bodies >= 1, `${id}.bodies`);
    const role = ATTACKERS.includes(id) ? 'attacker' : HARMLESS.includes(id) ? 'harmless' : 'defender';
    assert.equal(F.role, role, `${id}.role`);
    // where (sx, sy) sits inside the box: inside it, on the bottom row
    assert.ok(F.ax > 0 && F.ax < F.w, `${id}.ax`);
    assert.equal(F.ay, F.h - 1, `${id}: the halo row under the feet is the last row of the box`);
    for (const pose of ['walk', 'stand', 'act']) {
      const P = F.poses[pose];
      assert.ok(P && P.frames >= 1 && P.fps > 0, `${id} has a ${pose} pose`);
      assert.ok(P.w <= F.w && P.h <= F.h, `${id}.${pose} fits the figure's box`);
    }
  }
});

test('the crowds are three bodies to a sprite; the ladder crew, the brace, the wall archers and the shield-bearers two; the rest one', () => {
  const many = { swarm: 3, festival: 3, ladder_crew: 2, brace: 2, def_archers: 2, shields: 2 };
  for (const id of IDS) assert.equal(FIGURES[id].bodies, many[id] ?? 1, id);
});

test('all 21 figures are drawn, none is a marker any more', () => {
  for (const id of IDS) assert.equal(FIGURES[id].placeholder, false, id);
});

test('the king\'s two other states are hidden: drawFigure takes them, the lists do not have them', () => {
  for (const id of ['king_hurt', 'king_down']) {
    assert.equal(FIGURE_IDS.includes(id), false);
    assert.equal(id in FIGURES, false);
  }
});

// ------------------------------------------------------------------ the scale
//
// w and h hold every pose and frame, with the one-pixel black halo on each
// side and whatever is carried. `tall` is the bodies alone: no props, no halo.

const HALO = 2;

test('nothing is taller than a tower or wider than the ram may be', () => {
  for (const id of IDS) {
    assert.ok(FIGURES[id].h <= SCALE.tower, `${id} is ${FIGURES[id].h} high`);
    assert.ok(FIGURES[id].w <= 60, `${id} is ${FIGURES[id].w} wide`);
  }
});

test('a foot soldier is 28 stage pixels tall with his helmet', () => {
  assert.equal(FIGURES.gatekeeper.tall, SCALE.soldier);
  assert.equal(FIGURES.impostor.tall, SCALE.soldier);
});

test('people on foot: bodies no taller than a soldier, and with their props no taller than the gate', () => {
  for (const id of ['scouts', 'archers', 'impostor', 'villager', 'gatekeeper']) {
    const F = FIGURES[id];
    assert.ok(F.tall <= SCALE.soldier + 2, `${id} body is ${F.tall}`);
    assert.ok(F.tall >= 20, `${id} body is only ${F.tall}`);
    assert.ok(F.poses.walk.h <= SCALE.gate + HALO, `${id} on the road is ${F.poses.walk.h} high`);
    assert.ok(F.h <= SCALE.gate + HALO + 1, `${id} is ${F.h} high`);
  }
  // the crowds are smaller people; what they hold up may reach the gate's height
  for (const id of ['swarm', 'festival']) {
    assert.ok(FIGURES[id].h <= SCALE.gate + HALO, `${id} is ${FIGURES[id].h} high`);
  }
});

test('the ladder is the tallest thing carried on foot, and stands taller than the wall when raised', () => {
  const L = FIGURES.ladder_crew;
  assert.ok(L.poses.walk.h > FIGURES.gatekeeper.tall + 8, 'carried overhead, well above the heads');
  assert.ok(L.poses.walk.h <= SCALE.gate + HALO, `carried it is ${L.poses.walk.h} high`);
  assert.ok(L.poses.act.h > SCALE.wall + HALO, `raised it is ${L.poses.act.h} high`);
  assert.ok(L.poses.act.h <= SCALE.gate + HALO);
});

test('the running scout is a person, not a streak: at least 22 tall, and no longer than a rider', () => {
  const S = FIGURES.scouts;
  assert.ok(S.poses.walk.h - HALO >= 22, `running he is ${S.poses.walk.h - HALO} tall`);
  assert.ok(S.poses.walk.w <= 40, `running he is ${S.poses.walk.w} long`);
});

test('the archer is soldier sized with his cap and feather', () => {
  assert.ok(FIGURES.archers.tall <= SCALE.soldier, `the archer is ${FIGURES.archers.tall}`);
});

test('a rider is about 40', () => {
  const K = FIGURES.knights;
  assert.ok(K.tall >= 36 && K.tall <= 42, `horse and rider are ${K.tall}`);
  assert.ok(K.h <= 44, `with the lance ${K.h}`);
});

test('the ram is about 34 high and no wider than 60', () => {
  const R = FIGURES.ram;
  assert.ok(R.h >= 30 && R.h <= SCALE.wall + 1, `the ram is ${R.h} high`);
  assert.ok(R.w <= 60, `the ram is ${R.w} wide`);
});

test('the catapult is no taller than 56 with its arm up, and lower on the road', () => {
  const C = FIGURES.catapult;
  assert.ok(C.poses.act.h <= SCALE.tower, `arm up: ${C.poses.act.h}`);
  assert.ok(C.poses.walk.h < C.poses.act.h, 'the arm goes up when it shoots');
  assert.ok(C.w <= 60);
});

// ---- the garrison

test('the garrison on foot is soldier sized, and no taller than the gate with what it holds up', () => {
  for (const id of ['mason', 'gatekeeper']) assert.equal(FIGURES[id].tall, SCALE.soldier, id);
  // two men to a sprite, the far one three pixels further back
  for (const id of ['brace', 'shields']) assert.ok(FIGURES[id].tall >= SCALE.soldier && FIGURES[id].tall <= SCALE.soldier + 4, `${id} bodies are ${FIGURES[id].tall}`);
  for (const id of ['brace', 'mason', 'barricade']) assert.ok(FIGURES[id].h <= SCALE.gate + HALO, `${id} is ${FIGURES[id].h} high`);
  // the roof of shields goes up over the heads, arrows standing in it
  assert.ok(FIGURES.shields.poses.act.h > FIGURES.shields.poses.walk.h + 8, 'the shields go up');
  assert.ok(FIGURES.shields.h <= 50, `the roof of shields is ${FIGURES.shields.h} high`);
});

test('the garrison\'s riders are about 40, like the knights', () => {
  for (const id of ['patrol', 'sortie', 'lone_scout']) {
    const R = FIGURES[id];
    assert.ok(R.tall >= 36 && R.tall <= 42, `${id}: horse and rider are ${R.tall}`);
    assert.ok(R.h <= SCALE.tower - 2, `${id} with what it carries is ${R.h}`);
    assert.ok(R.w <= 52, `${id} is ${R.w} wide`);
    // they ride out through the gate: on the way and at rest, spear, sword and lantern stay under its arch
    for (const pose of ['walk', 'stand']) assert.ok(R.poses[pose].h <= SCALE.gate + HALO, `${id} ${pose} is ${R.poses[pose].h} high`);
  }
  // the attackers' knight fits it in every pose
  assert.ok(FIGURES.knights.h <= SCALE.gate + HALO);
});

test('the gatekeeper bars the way upright, the halberd level across him', () => {
  const P = FIGURES.gatekeeper.poses;
  assert.ok(P.act.h >= SCALE.soldier, `barring the way he is ${P.act.h} high with the halo`);
  assert.ok(P.act.h < P.stand.h - 8, 'the halberd is no longer upright');
  assert.ok(P.act.w >= P.stand.w + 12, `the bar reaches out to both sides: ${P.act.w} wide against ${P.stand.w}`);
});

test('the portcullis fits a gate arch 42 high and about 20 wide, in one box for every pose', () => {
  const P = FIGURES.portcullis;
  assert.equal(P.h, SCALE.gate + HALO);
  assert.ok(P.w >= 20 && P.w <= 22 + HALO, `the grille is ${P.w} wide with its halo`);
  assert.equal(P.ax, (P.w - 1) / 2, 'sx is the middle of the arch');
  for (const pose of ['walk', 'stand', 'act']) assert.deepEqual([P.poses[pose].w, P.poses[pose].h], [P.w, P.h], pose);
  assert.equal(P.poses.act.clamp, true, 'the drop is not a loop');
  assert.ok(P.poses.act.frames >= 4, 'hanging, frames of the drop, shut');
  assert.equal(P.poses.walk.clamp, false);
});

test('the wall archers come with their parapet and are people from the waist up', () => {
  const A = FIGURES.def_archers;
  // above the wall's top: the breastwork to the waist, then a man's upper half and his bow
  assert.ok(A.h >= 30 && A.h <= SCALE.gate, `they stand ${A.h} above the wall's top`);
  assert.ok(A.w <= 60, `${A.w} wide`);
});

test('the king: no taller than a soldier and the widest man in the castle; hurt and down are other outlines', () => {
  const K = FIGURES.king;
  assert.ok(K.tall >= 24 && K.tall <= SCALE.soldier, `the king is ${K.tall}`);
  assert.ok(K.h <= SCALE.wall, `with the sceptre raised he is ${K.h}`);
  // the robe is 25 at its hem; the sceptre stands beside it
  assert.ok(K.w >= 24 + HALO && K.w <= 30, `the king is ${K.w} wide`);
  for (const id of ['gatekeeper', 'mason']) assert.ok(K.poses.stand.w > FIGURES[id].poses.stand.w, `wider than the ${id}`);
  fakeDom();
  try {
    const box = (id) => { const ctx = recorder(); drawFigure(ctx, 0, 0, id, { pose: 'stand' }); const { canvas, y } = ctx.calls[0]; return { w: canvas.width, h: canvas.height, bottom: y + canvas.height - 1 }; };
    const well = box('king'), hurt = box('king_hurt'), down = box('king_down');
    assert.ok(hurt.h <= well.h - 4, 'hurt, he is on one knee');
    assert.ok(hurt.w >= well.w + 6, 'and the crown and the sceptre are off him, in front');
    assert.ok(down.h <= hurt.h - 8, 'down, he lies flat');
    assert.ok(down.w >= 3 * down.h, `flat: ${down.w} x ${down.h}`);
    assert.ok(down.w <= 60);
    // nothing of either state is under the ground row
    assert.equal(hurt.bottom, 0);
    assert.equal(down.bottom, 0);
  } finally {
    delete globalThis.document;
  }
});

// ------------------------------------------------------------- drawFigure

/** A 2D context that records what drawFigure asks of it; document.createElement('canvas') in the same spirit. */
function fakeDom() {
  const made = [];
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = {
        width: 0, height: 0, image: null,
        getContext() {
          return {
            createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: (im) => { canvas.image = im; },
          };
        },
      };
      made.push(canvas);
      return canvas;
    },
  };
  return made;
}

function recorder() {
  const calls = [];
  return { calls, drawImage: (canvas, x, y) => calls.push({ canvas, x, y }) };
}

const PURE = new Set(Object.values(PALETTE).map((h) => parseInt(h.slice(1), 16)));
const PINK = parseInt(PALETTE.pink.slice(1), 16);

function colours(canvas) {
  const d = canvas.image.data, seen = new Map();
  for (let p = 0; p < d.length; p += 4) {
    if (!d[p + 3]) continue;
    assert.equal(d[p + 3], 255, 'sprite pixels are opaque or absent');
    const c = (d[p] << 16) | (d[p + 1] << 8) | d[p + 2];
    seen.set(c, (seen.get(c) || 0) + 1);
  }
  return seen;
}

test('drawFigure: one drawImage of a baked sprite, pure palette colours only, pink only when called out', () => {
  const made = fakeDom();
  try {
    for (const id of IDS.concat(['king_hurt', 'king_down'])) {
      for (const pose of ['walk', 'stand', 'act', 'carry', 'ride']) {
        const ctx = recorder();
        drawFigure(ctx, 100, 200, id, { t: 0.3, pose });
        assert.equal(ctx.calls.length, 1, `${id} ${pose}`);
        const { canvas, x, y } = ctx.calls[0];
        assert.ok(Number.isInteger(x) && Number.isInteger(y));
        const F = FIGURES[id];
        if (F) {
          // inside the box FIGURES promises, placed by ax / ay
          assert.ok(x >= 100 - F.ax && x + canvas.width <= 100 - F.ax + F.w, `${id} ${pose} x`);
          assert.ok(y >= 200 - F.ay && y + canvas.height <= 200 - F.ay + F.h, `${id} ${pose} y`);
          assert.equal(y + canvas.height - 1, 200, `${id} ${pose}: the halo row is on sy`);
        }
        const seen = colours(canvas);
        for (const c of seen.keys()) assert.ok(PURE.has(c), `${id} ${pose}: #${c.toString(16)} is not a palette colour`);
        assert.equal(seen.has(PINK), false, `${id} ${pose}: nothing is pink at rest`);
      }
    }
    // the same call again draws the same canvas: baked once
    const before = made.length, ctx = recorder();
    drawFigure(ctx, 5, 5, 'ram', { t: 0.3, pose: 'walk' });
    drawFigure(ctx, 9, 9, 'ram', { t: 0.3, pose: 'carry' });
    assert.equal(made.length, before);
    assert.equal(ctx.calls[0].canvas, ctx.calls[1].canvas);
  } finally {
    delete globalThis.document;
  }
});

test('flagged: the body turns pink and the prop keeps its colour; defenders ignore it', () => {
  fakeDom();
  try {
    const sprite = (id, opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, id, opt); return ctx.calls[0].canvas; };
    const hex = (name) => parseInt(PALETTE[name].slice(1), 16);
    // which of its own colours each visitor has to keep when it is called out
    const KEEPS = {
      scouts: ['steel'], swarm: ['flame', 'wood'], ram: ['wood', 'steel'], knights: ['wood', 'steel'],
      ladder_crew: ['wood'], archers: ['wood'], impostor: ['steel', 'cloth'], catapult: ['wood', 'steel'],
      villager: ['wood'], festival: ['cloth', 'wood'],
    };
    for (const id of ATTACKERS.concat(HARMLESS)) {
      for (const dir of [1, -1]) {
        const plain = colours(sprite(id, { dir })), hot = colours(sprite(id, { dir, flagged: true }));
        assert.ok((hot.get(PINK) || 0) > 20, `${id}: a called-out body is pink`);
        for (const name of KEEPS[id]) assert.ok((hot.get(hex(name)) || 0) > 0, `${id}: called out, its ${name} is still there`);
        assert.ok(plain.size >= 3);
      }
    }
    // a false alarm reads as pink people under green flags, and fire is never pink
    assert.equal(colours(sprite('festival', { flagged: true })).get(hex('cloth')), colours(sprite('festival', {})).get(hex('cloth')));
    assert.equal(colours(sprite('swarm', { flagged: true })).get(hex('flame')), colours(sprite('swarm', {})).get(hex('flame')));
    for (const id of IDS.filter((i) => FIGURES[i].role === 'defender').concat(['king_hurt', 'king_down'])) {
      assert.equal(sprite(id, { flagged: true }), sprite(id, {}), `${id} ignores flagged`);
    }
  } finally {
    delete globalThis.document;
  }
});

/** Where one colour is in a drawn sprite, in stage pixels about (sx, sy) = (0, 0): { n, x0, x1, y0, y1 }. */
function extent(call, colour) {
  const { canvas, x, y } = call, w = canvas.width, d = canvas.image.data;
  const e = { n: 0, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (let p = 0, k = 0; p < d.length; p += 4, k++) {
    if (!d[p + 3] || ((d[p] << 16) | (d[p + 1] << 8) | d[p + 2]) !== colour) continue;
    const px = x + (k % w), py = y + Math.floor(k / w);
    e.n++;
    if (px < e.x0) e.x0 = px; if (px > e.x1) e.x1 = px; if (py < e.y0) e.y0 = py; if (py > e.y1) e.y1 = py;
  }
  return e;
}
const drawn = (id, opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, id, opt); return ctx.calls[0]; };
const hexC = (name) => parseInt(PALETTE[name].slice(1), 16);

test('the ram is a log through a shed: it sticks out at both ends, and swings ten pixels when it rams', () => {
  fakeDom();
  try {
    const P = FIGURES.ram.poses.act;
    const at = (f) => drawn('ram', { pose: 'act', t: (f + 0.01) / P.fps });
    // the steel head, at least 8 x 8, ahead of everything else
    const rest = drawn('ram', { pose: 'stand' }), head = extent(rest, hexC('steel')), log = extent(rest, hexC('wood'));
    assert.ok(head.x1 - head.x0 + 1 >= 8 && head.y1 - head.y0 + 1 >= 8, `the head is ${head.x1 - head.x0 + 1} x ${head.y1 - head.y0 + 1}`);
    assert.equal(head.x1, rest.x + rest.canvas.width - 2, 'the head is the front of the figure');
    assert.ok(log.x0 <= rest.x + 1, 'the tail of the log is the back of the figure');
    // the stroke
    const reach = [];
    for (let f = 0; f < P.frames; f++) reach.push(extent(at(f), hexC('steel')).x1);
    assert.ok(Math.max(...reach) - Math.min(...reach) >= 10, `the head travels ${Math.max(...reach) - Math.min(...reach)}`);
    assert.equal(reach[0], Math.max(...reach), 'act starts on the blow');
    // called out: the log stays wood and the head steel; frame, roof, wheels and the man turn pink
    const hot = drawn('ram', { pose: 'stand', flagged: true });
    assert.equal(extent(hot, hexC('steel')).n, head.n);
    const wood = extent(hot, hexC('wood'));
    assert.ok(wood.n >= 120 && wood.n < log.n / 2, `called out, ${wood.n} of ${log.n} wood pixels are left: the log`);
    assert.ok(wood.y1 - wood.y0 + 1 <= 7, 'and nothing but the log');
  } finally {
    delete globalThis.document;
  }
});

test('the impostor\'s tells are shapes: a long blade behind him, and a cowl that is dark until he is called out', () => {
  fakeDom();
  try {
    const plain = drawn('impostor', { pose: 'walk' }), hot = drawn('impostor', { pose: 'walk', flagged: true });
    const keeper = drawn('gatekeeper', { pose: 'walk' });
    // the blade: steel well behind his heels, where the gatekeeper has none
    const blade = extent(plain, hexC('steel'));
    assert.ok(blade.x0 <= -18, `the blade trails to ${blade.x0}`);
    assert.ok(extent(keeper, hexC('steel')).x0 >= -8);
    // no helmet: the gatekeeper's kettle hat is the steel at his head's height, the impostor has none there
    const headRow = (call) => { const { canvas, x, y } = call, d = canvas.image.data; let n = 0; for (let py = -27; py <= -21; py++) for (let px = -6; px <= 5; px++) { const p = ((py - y) * canvas.width + (px - x)) * 4; if (d[p + 3] && ((d[p] << 16) | (d[p + 1] << 8) | d[p + 2]) === hexC('steel')) n++; } return n; };
    assert.ok(headRow(keeper) >= 20);
    assert.equal(headRow(plain), 0);
    // called out he is mostly pink: cowl, body and shaft; blade, halberd head and shield keep their colours
    assert.equal(extent(hot, hexC('wood')).n, 0, 'the shaft turns pink');
    assert.equal(extent(hot, hexC('steel')).n, extent(plain, hexC('steel')).n);
    // of his green only the device on the shield is left: the tabard is pink
    assert.equal(extent(hot, hexC('cloth')).n, DEVICE.join('').split('#').length - 1);
    const lit = [...colours(hot.canvas)].filter(([c]) => c !== 0).reduce((a, [, n]) => a + n, 0);
    assert.ok(extent(hot, PINK).n >= 0.4 * lit, `${extent(hot, PINK).n} of ${lit} lit pixels are pink`);
  } finally {
    delete globalThis.document;
  }
});

test('the villager wears no green on his chest and carries nothing at head height but his hat', () => {
  fakeDom();
  try {
    for (const pose of ['walk', 'stand']) {
      const v = drawn('villager', { pose });
      const cloth = extent(v, hexC('cloth'));
      assert.ok(cloth.n > 0 && cloth.y0 >= -12, `${pose}: his green starts ${-cloth.y0} above the ground`);
      // the basket: wood at the hip, as well as the hat's
      const wood = extent(v, hexC('wood'));
      assert.ok(wood.y1 >= -8 && wood.y0 <= -24, `${pose}: straw hat and basket`);
    }
  } finally {
    delete globalThis.document;
  }
});

// ---- one side

const hexOf = (name) => parseInt(PALETTE[name].slice(1), 16);
const DEFENDERS = IDS.filter((id) => !ATTACKERS.includes(id) && !HARMLESS.includes(id));
// the castle's device, cloth on white: a tower with three merlons. Small on the shields, large on the pavises.
const DEVICE = ['#.#.#', '#####', '.###.', '.#.#.'];
const DEVICE_BIG = ['#.#.#.#', '#######', '.#####.', '.#####.', '.##.##.', '.##.##.'];

/** Does the sprite show this device somewhere: cloth where the pattern has '#', white where it has '.'? */
function shows(canvas, pattern) {
  const { width: w, height: h } = canvas, d = canvas.image.data, cloth = hexOf('cloth'), white = hexOf('white');
  const at = (x, y) => { const p = (y * w + x) * 4; return d[p + 3] ? (d[p] << 16) | (d[p + 1] << 8) | d[p + 2] : -1; };
  for (let y = 0; y + pattern.length <= h; y++) for (let x = 0; x + pattern[0].length <= w; x++) {
    let ok = true;
    for (let j = 0; j < pattern.length && ok; j++) for (let i = 0; i < pattern[0].length; i++) {
      if (at(x + i, y + j) !== (pattern[j][i] === '#' ? cloth : white)) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

test('one side: every defender wears cloth green and shows the castle\'s device, in every pose and facing either way', () => {
  fakeDom();
  try {
    const sprite = (id, opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, id, opt); return ctx.calls[0].canvas; };
    for (const id of DEFENDERS.concat(['king_hurt', 'king_down'])) {
      for (const pose of ['walk', 'stand', 'act']) for (const dir of [1, -1]) for (const t of [0, 0.3, 0.6, 1]) {
        const c = sprite(id, { pose, dir, t });
        assert.ok((colours(c).get(hexOf('cloth')) || 0) >= 12, `${id} ${pose} ${dir} t=${t}: cloth green`);
        // the grille's shield is in its middle, so it only shows once the grille is most of the way down
        if (id === 'portcullis' && !(pose === 'act' && t === 1)) continue;
        assert.ok(shows(c, DEVICE) || shows(c, DEVICE_BIG), `${id} ${pose} ${dir} t=${t}: the device`);
      }
    }
  } finally {
    delete globalThis.document;
  }
});

test('the other side: no attacker shows the device but the impostor, and the only fire is the swarm\'s torches and the lone scout\'s lantern', () => {
  fakeDom();
  try {
    const sprite = (id, opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, id, opt); return ctx.calls[0].canvas; };
    for (const id of ATTACKERS.concat(HARMLESS)) {
      for (const pose of ['walk', 'stand', 'act']) {
        const c = sprite(id, { pose });
        assert.equal(shows(c, DEVICE) || shows(c, DEVICE_BIG), id === 'impostor', `${id} ${pose}`);
        // bare white, steel, wood and flame: cloth is only on the harmless, and on the impostor, who stole it
        if (!['impostor', 'villager', 'festival'].includes(id)) assert.equal(colours(c).has(hexOf('cloth')), false, `${id} ${pose} wears no green`);
      }
    }
    for (const id of IDS.concat(['king_hurt', 'king_down'])) {
      for (const pose of ['walk', 'stand', 'act']) {
        assert.equal(colours(sprite(id, { pose })).has(hexOf('flame')), id === 'swarm' || id === 'lone_scout', `${id} ${pose}: flame`);
      }
    }
  } finally {
    delete globalThis.document;
  }
});

test('the portcullis runs on t = 0..1, held at both ends: hanging, the drop, shut', () => {
  fakeDom();
  try {
    const sprite = (opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, 'portcullis', opt); return ctx.calls[0].canvas; };
    // how many rows of the box have anything of the grille in them (the halo is black, the grille is not)
    const rows = (canvas) => {
      const { width: w, height: h } = canvas, d = canvas.image.data;
      let n = 0;
      for (let y = 0; y < h; y++) { let on = false; for (let x = 0; x < w && !on; x++) { const p = (y * w + x) * 4; on = d[p + 3] > 0 && d[p] + d[p + 1] + d[p + 2] > 0; } if (on) n++; }
      return n;
    };
    const hanging = sprite({ pose: 'act', t: 0 }), shut = sprite({ pose: 'act', t: 1 });
    assert.equal(sprite({ pose: 'act', t: -3 }), hanging);
    assert.equal(sprite({ pose: 'act', t: 7 }), shut);
    assert.equal(sprite({ pose: 'stand', t: 0.9 }).image.data.join(), hanging.image.data.join(), 'at rest it hangs');
    assert.equal(sprite({ pose: 'walk', t: 0.9 }).image.data.join(), hanging.image.data.join());
    assert.ok(rows(hanging) >= 8 && rows(hanging) <= 14, `hanging, ${rows(hanging)} rows show under the arch's head`);
    assert.equal(rows(shut), SCALE.gate, 'shut, it fills the arch from head to threshold');
    // the drop only ever comes down
    let last = rows(hanging);
    const n = FIGURES.portcullis.poses.act.frames;
    for (let f = 1; f < n; f++) { const r = rows(sprite({ pose: 'act', t: f / (n - 1) })); assert.ok(r >= last, `frame ${f}`); last = r; }
    assert.equal(last, SCALE.gate);
  } finally {
    delete globalThis.document;
  }
});

test('the wall archers stand behind their parapet: its foot is one unbroken course on the wall\'s top row', () => {
  fakeDom();
  try {
    for (const pose of ['walk', 'stand', 'act']) {
      const ctx = recorder();
      drawFigure(ctx, 100, 200, 'def_archers', { pose });
      const { canvas, x } = ctx.calls[0], w = canvas.width, d = canvas.image.data;
      // the row above the halo row is the wall's top row: the breastwork, 46 wide about sx
      const y = canvas.height - 2;
      for (let sx = 100 - 23; sx <= 100 + 22; sx++) assert.ok(d[(y * w + (sx - x)) * 4 + 3] > 0, `${pose}: parapet at ${sx - 100}`);
    }
  } finally {
    delete globalThis.document;
  }
});

test('facing left is the mirrored outline, lit again from the upper left', () => {
  fakeDom();
  try {
    const sprite = (dir) => { const ctx = recorder(); drawFigure(ctx, 50, 50, 'gatekeeper', { dir, pose: 'stand' }); return ctx.calls[0]; };
    const r = sprite(1), l = sprite(-1);
    const w = r.canvas.width, h = r.canvas.height;
    assert.equal(l.canvas.width, w);
    assert.equal(l.canvas.height, h);
    // mirrored about sx
    assert.equal(l.x - 50, -(r.x - 50 + w - 1));
    let same = 0, differ = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = r.canvas.image.data, b = l.canvas.image.data, p = (y * w + x) * 4, q = (y * w + (w - 1 - x)) * 4;
      assert.equal(a[p + 3], b[q + 3], 'the outline is the mirror image');
      if (a[p] === b[q] && a[p + 1] === b[q + 1] && a[p + 2] === b[q + 2]) same++; else differ++;
    }
    assert.ok(differ > 0, 'the shading is not mirrored: the light stays where it is');
    assert.ok(same > differ);
  } finally {
    delete globalThis.document;
  }
});

test('walk frames follow walkT, the other poses follow t, and a looping pose wraps', () => {
  fakeDom();
  try {
    const sprite = (opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, 'knights', opt); return ctx.calls[0].canvas; };
    const P = FIGURES.knights.poses;
    const step = 1 / P.walk.fps;
    assert.equal(sprite({ pose: 'walk', t: 9, walkT: 0 }), sprite({ pose: 'walk', t: 0 }));
    assert.notEqual(sprite({ pose: 'walk', t: 0, walkT: step * 1.5 }), sprite({ pose: 'walk', t: 0 }));
    assert.equal(sprite({ pose: 'walk', walkT: step * (P.walk.frames + 0.5) }), sprite({ pose: 'walk', walkT: step * 0.5 }));
    assert.equal(sprite({ pose: 'walk', walkT: -step * 0.5 }), sprite({ pose: 'walk', walkT: step * (P.walk.frames - 0.5) }));
    assert.equal(sprite({ pose: 'act', t: 0, walkT: 5 }), sprite({ pose: 'act', t: 0 }));
    assert.notEqual(sprite({ pose: 'act', t: 0 }), sprite({ pose: 'walk', t: 0 }));
    assert.notEqual(sprite({ pose: 'stand', t: 0 }), sprite({ pose: 'walk', t: 0 }));
    assert.equal(sprite({ pose: 'ride', t: 0 }), sprite({ pose: 'walk', t: 0 }));
  } finally {
    delete globalThis.document;
  }
});

test('an id that does not exist throws; an id that is not drawn yet does not', () => {
  fakeDom();
  try {
    assert.throws(() => drawFigure(recorder(), 0, 0, 'dragon'), /unknown figure/);
    for (const id of IDS.filter((i) => FIGURES[i].placeholder)) {
      assert.doesNotThrow(() => drawFigure(recorder(), 0, 0, id, { pose: 'act', t: 0.5 }));
      assert.ok(FIGURES[id].h <= SCALE.soldier + HALO, `the marker for ${id} is soldier sized`);
    }
  } finally {
    delete globalThis.document;
  }
});

test('warmFigures bakes every frame ahead, so drawing makes no canvas afterwards', () => {
  const made = fakeDom();
  try {
    const n = warmFigures(['ram', 'gatekeeper']);
    assert.ok(n >= made.length && made.length > 0);
    const before = made.length;
    for (const id of ['ram', 'gatekeeper']) for (const pose of ['walk', 'stand', 'act']) for (const dir of [1, -1]) for (const flagged of [false, true]) {
      for (let i = 0; i < 12; i++) drawFigure(recorder(), 0, 0, id, { t: i * 0.13, pose, dir, flagged });
    }
    assert.equal(made.length, before);
    assert.throws(() => warmFigures(['dragon']), /unknown figure/);
  } finally {
    delete globalThis.document;
  }
});

// ------------------------------------------------------------------ present

/** A stage of w x h with one colour per pixel from fill(x, y) -> [r, g, b]; returns the picture after present(). */
function dither(w, h, fill) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = fill(x, y), p = (y * w + x) * 4;
    data[p] = c[0]; data[p + 1] = c[1]; data[p + 2] = c[2]; data[p + 3] = 255;
  }
  let out = null;
  present({ getImageData: () => ({ data, width: w, height: h }), putImageData: (im) => { out = im.data; } }, w, h);
  assert.ok(out, 'present() writes the picture back');
  return (x, y) => { const p = (y * w + x) * 4; return [out[p], out[p + 1], out[p + 2], out[p + 3]]; };
}

// the kit's pass, as in siege/src/draw.js createStage().present
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function kit(r, g, b, x, y) {
  const th = (BAYER[((y & 3) << 2) | (x & 3)] + 0.5) / 16;
  if (r > 24 && g < r * 0.72 && b < r * 0.82) return r > th * 243 ? [243, 134, 161, 255] : [0, 0, 0, 255];
  return r + g + b > th * 765 ? [254, 254, 254, 255] : [0, 0, 0, 255];
}

test('present: every grey comes out exactly as the kit dithers it', () => {
  // 256 greys, each over a full 4 x 4 cell of the pattern
  const at = dither(256 * 4, 4, (x) => { const v = x >> 2; return [v, v, v]; });
  for (let x = 0; x < 256 * 4; x++) for (let y = 0; y < 4; y++) {
    const v = x >> 2;
    assert.deepEqual(at(x, y), kit(v, v, v, x, y), `grey ${v} at ${x & 3},${y}`);
  }
});

test('present: a stage whose width is not a multiple of four, and a cleared (transparent) one', () => {
  const W = 13, H = 7;
  const tone = (x, y) => { const v = (x * 37 + y * 101) % 256; return [v, v, v]; };
  const at = dither(W, H, tone);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [v] = tone(x, y); assert.deepEqual(at(x, y), kit(v, v, v, x, y), `${x},${y}`); }
  // transparent black, as after clearRect, comes out opaque black
  const data = new Uint8ClampedArray(6 * 6 * 4);
  let out = null;
  present({ getImageData: () => ({ data }), putImageData: (im) => { out = im.data; } }, 6, 6);
  for (let p = 0; p < out.length; p += 4) assert.deepEqual([out[p], out[p + 1], out[p + 2], out[p + 3]], [0, 0, 0, 255]);
});

test('present: every pink of the kit comes out exactly as the kit dithers it', () => {
  const N = 400;
  const tone = (i) => { const v = i / N; return [Math.round(243 * v), Math.round(134 * v), Math.round(161 * v)]; };
  const at = dither((N + 1) * 4, 4, (x) => tone(x >> 2));
  for (let x = 0; x < (N + 1) * 4; x++) for (let y = 0; y < 4; y++) {
    const [r, g, b] = tone(x >> 2);
    assert.deepEqual(at(x, y), kit(r, g, b, x, y), `pink(${(x >> 2) / N}) at ${x & 3},${y}`);
  }
});

test('present: the pure palette passes untouched, wherever it lies on the pattern', () => {
  const pure = Object.values(PALETTE).map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
  const at = dither(pure.length * 4, 4, (x) => pure[x >> 2]);
  for (let x = 0; x < pure.length * 4; x++) for (let y = 0; y < 4; y++) assert.deepEqual(at(x, y), [...pure[x >> 2], 255]);
  // and pure white as a page draws it
  assert.deepEqual(dither(4, 4, () => [255, 255, 255])(1, 1), [254, 254, 254, 255]);
});

test('present: a darker tone of a material becomes a pattern of that material and black, never another colour', () => {
  for (const name of ['wood', 'steel', 'cloth', 'flame']) {
    const h = PALETTE[name], full = [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    const half = full.map((c) => Math.round(c * 0.5));
    const at = dither(4, 4, () => half);
    let on = 0;
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) {
      const c = at(x, y);
      if (c[0] || c[1] || c[2]) { assert.deepEqual(c, [...full, 255], `${name} at half brightness`); on++; }
    }
    assert.equal(on, 8, `${name} at half brightness covers half the cell`);
  }
});

test('present: only the seven colours ever come out, and every pixel is opaque', () => {
  const allowed = new Set(Object.values(PALETTE).map((h) => parseInt(h.slice(1), 16)));
  // a sweep through the colour cube, coarse but all over it
  const side = 18, n = side * side * side;
  const at = dither(n, 4, (x) => [(x % side) * 15, (((x / side) | 0) % side) * 15, ((x / side / side) | 0) * 15]);
  for (let x = 0; x < n; x++) for (let y = 0; y < 4; y++) {
    const c = at(x, y);
    assert.equal(c[3], 255);
    assert.ok(allowed.has((c[0] << 16) | (c[1] << 8) | c[2]), `[${c}] out of colour ${x}`);
  }
});
