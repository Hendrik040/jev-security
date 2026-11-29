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

/** The [x, y] of every pixel of one colour in a baked sprite. */
function pixelsOf(canvas, colour) {
  const d = canvas.image.data, w = canvas.image.width, out = [];
  for (let p = 0; p < d.length; p += 4) {
    if (d[p + 3] && ((d[p] << 16) | (d[p + 1] << 8) | d[p + 2]) === colour) out.push([(p >> 2) % w, Math.floor((p >> 2) / w)]);
  }
  return out;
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

test('the festival: one pennant to a knot of three, so a called-out crowd reads mostly pink', () => {
  // The critic's case: one green pennant per body made a green thicket over
  // the gate that hid the pink of a crowd the lookout had called out.
  fakeDom();
  try {
    const sprite = (opt) => { const ctx = recorder(); drawFigure(ctx, 0, 0, 'festival', opt); return ctx.calls[0].canvas; };
    const cloth = parseInt(PALETTE.cloth.slice(1), 16);
    for (const pose of ['walk', 'stand', 'act']) {
      const P = FIGURES.festival.poses[pose];
      for (let f = 0; f < P.frames; f++) {
        for (const dir of [1, -1]) {
          const t = (f + 0.01) / P.fps;
          const hot = colours(sprite({ pose, t, walkT: t, dir, flagged: true }));
          const pink = hot.get(PINK) || 0, green = hot.get(cloth) || 0;
          assert.ok(green > 0, `festival ${pose} ${f}: still a pennant`);
          assert.ok(pink >= 4 * green, `festival ${pose} ${f}: ${pink} pink pixels against ${green} green`);
          // one pennant: the green is in one piece no wider than a pennant
          const xs = pixelsOf(sprite({ pose, t, walkT: t, dir }), cloth).map((q) => q[0]);
          assert.ok(Math.max(...xs) - Math.min(...xs) <= 12, `festival ${pose} ${f}: green ${Math.max(...xs) - Math.min(...xs) + 1} px across`);
        }
      }
    }
  } finally {
    delete globalThis.document;
  }
});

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
    for (const pose of ['stand', 'act']) {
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
    // 'act' runs on t; a rider's legs in it follow walkT when it is given (see the riders' test below)
    assert.equal(sprite({ pose: 'act', t: 0, walkT: 0 }), sprite({ pose: 'act', t: 0 }));
    assert.equal(sprite({ pose: 'stand', t: 0, walkT: 5 }), sprite({ pose: 'stand', t: 0 }));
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

// --------------------------------------------------------------------- motion
//
// What the movement code is written against: how far a figure travels per
// frame of its walk (so feet and wheels stick to the ground), which frame of
// 'act' is the release, and that nothing changes size or kind between poses.

/** The colour of the stage pixel (px, py) of a drawn sprite, or -1 where it has none. */
function pixel(call, px, py) {
  const { canvas, x, y } = call, X = px - x, Y = py - y;
  if (X < 0 || Y < 0 || X >= canvas.width || Y >= canvas.height) return -1;
  const d = canvas.image.data, p = (Y * canvas.width + X) * 4;
  return d[p + 3] ? (d[p] << 16) | (d[p + 1] << 8) | d[p + 2] : -1;
}
/** How many stage pixels differ between two drawn sprites (optionally only rows y0..y1). */
function differ(a, b, y0 = -Infinity, y1 = Infinity) {
  let n = 0;
  const ya = Math.max(y0, Math.min(a.y, b.y)), yb = Math.min(y1, Math.max(a.y + a.canvas.height, b.y + b.canvas.height) - 1);
  for (let y = ya; y <= yb; y++) for (let x = Math.min(a.x, b.x); x < Math.max(a.x + a.canvas.width, b.x + b.canvas.width); x++) if (pixel(a, x, y) !== pixel(b, x, y)) n++;
  return n;
}
/** Frame f of a pose, drawn at (0, 0). */
const frameOf = (id, pose, f, more = {}) => { const P = FIGURES[id].poses[pose]; return drawn(id, { pose, t: (f + 0.01) / P.fps, ...more }); };
const WHITE_C = hexC('white'), STEEL_C = hexC('steel'), WOOD_C = hexC('wood'), FLAME_C = hexC('flame');

const ON_FOOT = ['swarm', 'ladder_crew', 'archers', 'impostor', 'villager', 'festival', 'barricade', 'brace', 'def_archers', 'shields', 'mason', 'gatekeeper'];
const RIDERS = ['knights', 'patrol', 'sortie', 'lone_scout'];

test('stride: every walk publishes the speed at which its feet, hooves or wheels stick to the ground', () => {
  for (const id of IDS) {
    const W = FIGURES[id].poses.walk;
    assert.ok(Number.isFinite(W.stride) && W.stride > 0, `${id}.poses.walk.stride is ${W.stride}`);
    // only the walk has one
    assert.equal('stride' in FIGURES[id].poses.stand, false, `${id}.poses.stand has no stride`);
  }
  // stride is stage pixels per second of walkT; a frame lasts 1 / fps of it. On foot a frame is four pixels of road.
  for (const id of ON_FOOT) assert.equal(FIGURES[id].poses.walk.stride, 4 * FIGURES[id].poses.walk.fps, `${id}: four pixels a frame`);
  assert.equal(FIGURES.scouts.poses.walk.stride, 7 * FIGURES.scouts.poses.walk.fps, 'the runner: seven pixels a frame');
  for (const id of RIDERS) assert.equal(FIGURES[id].poses.walk.stride, 9 * FIGURES[id].poses.walk.fps, `${id}: nine pixels a frame`);
  // an engine's wheel is 9 across: an eighth of a turn is 3.5 pixels of road
  for (const id of ['ram', 'catapult']) {
    assert.equal(FIGURES[id].poses.walk.frames, 8, `${id}: eight frames to a turn of the wheel`);
    assert.equal(FIGURES[id].poses.walk.stride, 3.5 * FIGURES[id].poses.walk.fps, `${id}: 3.5 pixels a frame`);
  }
  // sensible speeds: a walker 25 to 40 a second, a runner twice that, a rider more, an engine less
  for (const id of ON_FOOT) assert.ok(FIGURES[id].poses.walk.stride >= 25 && FIGURES[id].poses.walk.stride <= 40, `${id} walks ${FIGURES[id].poses.walk.stride}`);
  assert.ok(FIGURES.scouts.poses.walk.stride >= 60);
  assert.ok(FIGURES.knights.poses.walk.stride > FIGURES.scouts.poses.walk.stride);
  assert.ok(FIGURES.catapult.poses.walk.stride < FIGURES.ram.poses.walk.stride && FIGURES.ram.poses.walk.stride < FIGURES.villager.poses.walk.stride);
});

test('feet do not slide: a planted foot goes back four pixels a frame, the same at every step', () => {
  fakeDom();
  try {
    // where the soles are on the ground row: the middles of the groups of lit pixels on the row above the halo
    const soles = (call) => {
      const cols = [];
      for (let x = call.x; x < call.x + call.canvas.width; x++) if (pixel(call, x, -1) > 0) cols.push(x);
      const groups = [];
      for (const x of cols) { const g = groups[groups.length - 1]; if (g && x - g[1] <= 2) g[1] = x; else groups.push([x, x]); }
      return groups.map(([a, b]) => (a + b) / 2);
    };
    for (const id of ['villager', 'archers', 'mason']) {
      const s = [0, 1, 2, 3].map((f) => soles(frameOf(id, 'walk', f)));
      assert.deepEqual(s.map((g) => g.length), [2, 1, 2, 1], `${id}: both feet down, one passing, both down, one passing (${JSON.stringify(s)})`);
      const near = [s[0][1], s[1][0], s[2][0]], far = [s[2][1], s[3][0], s[0][0]];
      for (const [name, q] of [['near', near], ['far', far]]) {
        for (const k of [0, 1]) assert.ok(Math.abs(q[k] - q[k + 1] - 4) <= 1, `${id}: the ${name} foot is at ${q} on the ground`);
        assert.ok(Math.abs(q[0] - q[2] - 8) <= 1, `${id}: the ${name} foot travels ${q[0] - q[2]} in a stance`);
      }
    }
  } finally {
    delete globalThis.document;
  }
});

test('the engines\' wheels turn: a white spoke goes once round in the eight walk frames, the way they roll', () => {
  fakeDom();
  try {
    for (const [id, hubs] of [['ram', [-11, 7]], ['catapult', [-10, 10]]]) {
      for (const dir of [1, -1]) for (const hub of hubs) {
        const angle = (call) => {
          let sx = 0, sy = 0, n = 0;
          for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
            if ((!i && !j) || i * i + j * j > 9) continue; // the spoke, not the light on the rim
            if (pixel(call, dir * hub + i, -5 + j) === WHITE_C) { sx += i; sy += j; n++; }
          }
          assert.ok(n >= 2, `${id}: a white spoke on the wheel at ${hub}`);
          return (Math.atan2(sy, sx) * 180) / Math.PI;
        };
        const a = [];
        for (let f = 0; f < 8; f++) a.push(angle(frameOf(id, 'walk', f, { dir })));
        for (let f = 0; f < 8; f++) {
          // y is down, so a growing angle is clockwise: the way a wheel rolls to the right
          const step = ((((a[(f + 1) % 8] - a[f]) * dir) % 360) + 360) % 360;
          assert.ok(Math.abs(step - 45) <= 20, `${id} facing ${dir}: the wheel at ${hub} turns ${Math.round(step)} degrees from frame ${f}`);
        }
        // and stands still when the engine does
        assert.equal(differ(frameOf(id, 'stand', 0, { dir }), drawn(id, { pose: 'stand', t: 3.3, dir }), -9, -1), 0);
      }
    }
  } finally {
    delete globalThis.document;
  }
});

test('the ladder is one length, carried and raised', () => {
  fakeDom();
  try {
    // the only wood of the crew is the ladder: two rails six apart, so its box is the rail's plus about seven
    const c = extent(frameOf('ladder_crew', 'walk', 0), WOOD_C), r = extent(frameOf('ladder_crew', 'act', 0), WOOD_C);
    const carried = Math.hypot(c.x1 - c.x0, c.y1 - c.y0 - 7), raised = Math.hypot(r.x1 - r.x0 - 7, r.y1 - r.y0);
    assert.ok(Math.abs(carried - raised) <= 2, `carried it is ${carried.toFixed(1)} long, raised ${raised.toFixed(1)}`);
    assert.ok(carried >= 43 && carried <= 48, `${carried.toFixed(1)}`);
    // raised, its head is still 14 ahead of sx and it leans: the foot is behind sx
    assert.ok(r.x1 >= 14 && r.x1 <= 16, `the head is at ${r.x1}`);
    assert.ok(r.x0 <= -10, `the foot is at ${r.x0}`);
  } finally {
    delete globalThis.document;
  }
});

test('the shooters: frame 0 of act is the release, for archers, wall archers and catapult alike', () => {
  fakeDom();
  try {
    // the bowmen: at t = 0 the arrow is off the string and furthest out; one frame on there is none in the air
    for (const id of ['archers', 'def_archers']) {
      const n = FIGURES[id].poses.act.frames;
      const head = [];
      for (let f = 0; f < n; f++) head.push(extent(frameOf(id, 'act', f), STEEL_C).x1);
      for (let f = 1; f < n; f++) assert.ok(head[0] > head[f], `${id}: the arrowhead is at ${head}`);
      assert.equal(drawn(id, { pose: 'act', t: 0 }).canvas, frameOf(id, 'act', 0).canvas);
    }
    // the last frame before it is the full draw: an arrow on the string (the road archer has no other steel)
    const A = FIGURES.archers.poses.act;
    assert.ok(extent(frameOf('archers', 'act', A.frames - 1), STEEL_C).n > 0, 'drawn and held before the loose');
    assert.equal(extent(frameOf('archers', 'act', 1), STEEL_C).n, 0, 'after the loose the string is empty');
    // the catapult: 0 the arm has snapped up and the cup is empty; the stone is only back once the arm is cocked again
    const C = FIGURES.catapult.poses.act;
    const up = (f) => -extent(frameOf('catapult', 'act', f), WOOD_C).y0, white = (f) => extent(frameOf('catapult', 'act', f), WHITE_C).n;
    assert.ok(up(0) >= 50 && up(C.frames - 1) <= 46, `the arm: up ${up(0)}, cocked ${up(C.frames - 1)}`);
    assert.equal(up(5), up(7), 'frame 5 is cocked');
    assert.ok(white(7) >= white(5) + 12, `the stone is ${white(7) - white(5)} white pixels: frame 5 is cocked and empty, 7 loaded`);
    assert.ok(white(6) >= white(5) + 12, 'frame 6 is loaded');
    assert.ok(white(4) <= white(5) + 4, 'the arm comes down empty');
  } finally {
    delete globalThis.document;
  }
});

test('the wall archers walk as two whole men without masonry, and their parapet is the same standing and shooting', () => {
  fakeDom();
  try {
    const P = FIGURES.def_archers.poses;
    for (let f = 0; f < P.walk.frames; f++) {
      const w = frameOf('def_archers', 'walk', f);
      let lit = 0;
      for (let x = -23; x <= 22; x++) if (pixel(w, x, -1) > 0) lit++;
      assert.ok(lit >= 2 && lit <= 20, `walk ${f}: ${lit} lit pixels on the ground row: feet, not a course of stone`);
      // legs: green tabard hem and white hose below where the breastwork used to be
      let low = 0;
      for (let y = -8; y <= -2; y++) for (let x = -23; x <= 22; x++) if (pixel(w, x, y) === -1) low++;
      assert.ok(low >= 120, `walk ${f}: ${low} empty pixels where the parapet was`);
      assert.ok(extent(w, STEEL_C).n >= 30, 'two kettle hats');
    }
    assert.ok(P.walk.h >= SCALE.soldier + HALO && P.walk.h <= SCALE.gate, `walking they are ${P.walk.h} high`);
    // the masonry: nothing of it changes between stand and any frame of act
    const stand = frameOf('def_archers', 'stand', 0);
    for (let f = 0; f < P.act.frames; f++) {
      const a = frameOf('def_archers', 'act', f);
      for (let y = -9; y <= -1; y++) for (let x = -23; x <= 22; x++) assert.equal(pixel(a, x, y), pixel(stand, x, y), `act ${f}: the breastwork at ${x},${y}`);
      // and the shield hung on it
      for (let y = -13; y <= -10; y++) for (let x = -2; x <= 2; x++) assert.equal(pixel(a, x, y), pixel(stand, x, y), `act ${f}: the shield at ${x},${y}`);
    }
    for (const [x0, x1] of [[-23, -18], [-3, 3], [17, 22]]) {
      for (let f = 0; f < P.act.frames; f++) for (let x = x0; x <= x1; x++) assert.ok(pixel(frameOf('def_archers', 'act', f), x, -12) > -1 && pixel(stand, x, -12) > -1, `merlon at ${x}`);
    }
    // shooting, the kettle hats are whole: every hat pixel of 'stand' is there in every frame of 'act'
    for (let f = 0; f < P.act.frames; f++) {
      const a = frameOf('def_archers', 'act', f);
      for (const man of [-11, 10]) for (let y = -29; y <= -23; y++) for (let x = man - 5; x <= man + 7; x++) {
        if (pixel(stand, x, y) === STEEL_C) assert.equal(pixel(a, x, y), STEEL_C, `act ${f}: the hat of the man at ${man} is broken at ${x},${y}`);
      }
    }
  } finally {
    delete globalThis.document;
  }
});

test('the barricade keeps its man: he carries the stakes under his chin, stands at sx by the planted row and drives it home', () => {
  fakeDom();
  try {
    const face = (call, cx) => { let n = 0; for (let y = -25; y <= -20; y++) for (let x = cx - 2; x <= cx + 5; x++) if (pixel(call, x, y) === WOOD_C) n++; return n; };
    for (let f = 0; f < 4; f++) assert.equal(face(frameOf('barricade', 'walk', f), 0), 0, `walk ${f}: no timber across his face`);
    // planted: the man is still there, where he walked (on sx), kettle hat and all
    const hatAt = (call) => { const e = extent(call, STEEL_C); return e.n ? (e.x0 + e.x1) / 2 : NaN; };
    const walk = frameOf('barricade', 'walk', 0);
    for (const pose of ['stand', 'act']) for (let f = 0; f < FIGURES.barricade.poses[pose].frames; f++) {
      const c = frameOf('barricade', pose, f), hat = extent(c, STEEL_C);
      assert.ok(hat.n >= 15, `${pose} ${f}: a kettle hat (${hat.n} steel pixels)`);
      assert.ok(Math.abs(hatAt(c) - hatAt(walk)) <= 3, `${pose} ${f}: his hat is at ${hatAt(c)}, walking at ${hatAt(walk)}`);
    }
    // at work the two frames are a mallet up and a mallet down
    assert.ok(differ(frameOf('barricade', 'act', 0), frameOf('barricade', 'act', 1)) >= 60, `the blow changes ${differ(frameOf('barricade', 'act', 0), frameOf('barricade', 'act', 1))} pixels`);
    assert.ok(FIGURES.barricade.w <= 60);
  } finally {
    delete globalThis.document;
  }
});

test('the planted barricade is a whole row: four complete stakes in front of the man, and no second shield or bundle on the ground', () => {
  fakeDom();
  try {
    // where the four white points are, 22 up; each stake runs down and back from its point to the ground 10 behind it
    const TIPS = [-17, -9, 14, 22];
    const frames = [];
    for (const pose of ['stand', 'act']) for (let f = 0; f < FIGURES.barricade.poses[pose].frames; f++) frames.push([`${pose} ${f}`, frameOf('barricade', pose, f)]);
    for (const [name, c] of frames) {
      for (const tx of TIPS) {
        assert.equal(pixel(c, tx, -22), WHITE_C, `${name}: the point of the stake at ${tx}`);
        // the timber, pixel by pixel along its middle: nothing of the man, his maul or a shield is in front of it
        for (let y = -17; y <= -3; y++) {
          const x = Math.round(tx - 10 + (10 * (-2.3 - y)) / 19.7);
          assert.equal(pixel(c, x, y), WOOD_C, `${name}: the stake that points at ${tx} is covered at ${x},${y}`);
        }
      }
      // from the bar down there is nothing white but his hose, in the gap in the middle: no shield stood against
      // the row, no banded bundle or maul head at his feet
      for (let y = -11; y <= -1; y++) for (let x = -38; x <= 26; x++) {
        if (x >= -4 && x <= 5) continue;
        assert.notEqual(pixel(c, x, y), WHITE_C, `${name}: something white low on the row at ${x},${y}`);
      }
      // two stakes on either side of him: he is in the middle of his row, not at one end of it
      assert.equal(TIPS.filter((tx) => tx < 0).length, TIPS.filter((tx) => tx > 5).length);
      // his face is clear of timber, as on the way
      let across = 0;
      for (let y = -25; y <= -20; y++) for (let x = -2; x <= 5; x++) if (pixel(c, x, y) === WOOD_C) across++;
      assert.equal(across, 0, `${name}: ${across} pixels of timber across his face`);
    }
    // the row does not move with the blow, and neither do his legs behind it: from the bar's top down the two
    // frames of the work are the same pixels, and they are the pixels of the row at rest
    const [, rest] = frames[0], [, up] = frames[2], [, blow] = frames[3];
    for (let y = -11; y <= -1; y++) for (let x = -38; x <= 26; x++) {
      assert.equal(pixel(up, x, y), pixel(blow, x, y), `the row changes with the blow at ${x},${y}`);
      assert.equal(pixel(up, x, y), pixel(rest, x, y), `the row at work is not the row at rest at ${x},${y}`);
    }
    // the one shield of the piece is the badge on his chest: the castle's green device shows once
    const CLOTH_C = hexC('cloth');
    for (const [name, c] of frames) {
      let device = 0;
      for (let y = -18; y <= -8; y++) for (let x = -38; x <= 26; x++) if (pixel(c, x, y) === CLOTH_C && pixel(c, x - 1, y) === WHITE_C && pixel(c, x + 1, y) === WHITE_C) device++;
      assert.ok(device >= 1, `${name}: his badge shows`);
      for (let y = -18; y <= -1; y++) for (let x = -38; x <= 26; x++) {
        if (x >= -1 && x <= 6) continue;
        assert.ok(!(pixel(c, x, y) === CLOTH_C && pixel(c, x - 1, y) === WHITE_C && pixel(c, x + 1, y) === WHITE_C), `${name}: a second shield at ${x},${y}`);
      }
    }
    assert.ok(FIGURES.barricade.w <= 60, `the barricade is ${FIGURES.barricade.w} wide`);
  } finally {
    delete globalThis.document;
  }
});

test('the swarm waves its torches: the flames sweep, they do not shuffle', () => {
  fakeDom();
  try {
    const x0 = [], x1 = [];
    for (let f = 0; f < 4; f++) { const e = extent(frameOf('swarm', 'act', f), FLAME_C); x0.push(e.x0); x1.push(e.x1); }
    assert.ok(Math.max(...x0) - Math.min(...x0) >= 7, `the leftmost flame is at ${x0}`);
    assert.ok(Math.max(...x1) - Math.min(...x1) >= 7, `the rightmost flame is at ${x1}`);
    assert.ok(FIGURES.swarm.w <= 46, `the swarm is ${FIGURES.swarm.w} wide`);
    assert.ok(differ(frameOf('swarm', 'act', 0), frameOf('swarm', 'stand', 0)) >= 250, 'waving is not standing');
  } finally {
    delete globalThis.document;
  }
});

test('the villager\'s greeting is in his outline: an arm above his hat, swinging', () => {
  fakeDom();
  try {
    const P = FIGURES.villager.poses;
    assert.ok(P.act.h >= P.stand.h + 4 && P.act.h <= 36, `waving he is ${P.act.h} high, standing ${P.stand.h}`);
    assert.ok(differ(frameOf('villager', 'act', 0), frameOf('villager', 'act', 1)) >= 35, `the wave changes ${differ(frameOf('villager', 'act', 0), frameOf('villager', 'act', 1))} pixels`);
    assert.ok(differ(frameOf('villager', 'act', 0), frameOf('villager', 'stand', 0)) >= 45);
    // the hand is above the hat: something lit in the rows over the straw
    const hat = extent(frameOf('villager', 'stand', 0), WOOD_C).y0;
    for (const f of [0, 1]) assert.ok(extent(frameOf('villager', 'act', f), WHITE_C).y0 <= hat - 3, `act ${f}`);
  } finally {
    delete globalThis.document;
  }
});

test('the ram\'s blow lands: sparks at the head on the stroke, and only then', () => {
  fakeDom();
  try {
    // below the roof's eaves
    const ahead = (call, x) => { let n = 0; for (let y = -25; y <= -1; y++) for (let px = x; px <= 31; px++) if (pixel(call, px, y) === WHITE_C) n++; return n; };
    // the head is five further out on the blow than at rest: what is white beside it then, and not at rest, are the sparks
    const sparks = ahead(frameOf('ram', 'act', 0), 24) - ahead(frameOf('ram', 'stand', 0), 19);
    assert.ok(sparks >= 4, `${sparks} white pixels of impact`);
    assert.equal(ahead(frameOf('ram', 'act', 2), 20), 0, 'none when it is drawn back: nothing white is ahead of the head');
    for (const f of [1, 3]) assert.equal(ahead(frameOf('ram', 'act', f), 24 + [5, 1, -5, -2][f] - 5) - ahead(frameOf('ram', 'stand', 0), 19), 0, `none in frame ${f}`);
    assert.ok(FIGURES.ram.w <= 60);
  } finally {
    delete globalThis.document;
  }
});

test('the knight\'s lance is one length: at rest, on the road and levelled', () => {
  fakeDom();
  try {
    const len = (pose) => { const e = extent(frameOf('knights', pose, 0), WOOD_C); return Math.hypot(e.x1 - e.x0, e.y1 - e.y0); };
    assert.ok(Math.abs(len('stand') - len('walk')) <= 1.5, `at rest ${len('stand').toFixed(1)}, on the road ${len('walk').toFixed(1)}`);
    assert.ok(Math.abs(len('act') - len('walk')) <= 2, `levelled ${len('act').toFixed(1)}`);
  } finally {
    delete globalThis.document;
  }
});

test('riders at work: the horse\'s legs follow walkT when it is given, the weapon follows t', () => {
  fakeDom();
  try {
    for (const id of ['knights', 'patrol', 'sortie']) {
      const P = FIGURES[id].poses;
      assert.equal(P.act.fps, P.walk.fps, `${id}: without walkT the charge gallops at the pace of the ride`);
      const wt = (g) => (g + 0.01) / P.walk.fps, at = (f) => (f + 0.01) / P.act.fps;
      const base = drawn(id, { pose: 'act', t: at(0), walkT: wt(0) });
      assert.equal(drawn(id, { pose: 'act', t: at(0) }).canvas, base.canvas, `${id}: without walkT the legs run on t`);
      // the same moment of the stroke on another stride: the legs have moved
      const stride = drawn(id, { pose: 'act', t: at(0), walkT: wt(2) });
      assert.ok(differ(base, stride, -9, 0) >= 20, `${id}: the legs differ by ${differ(base, stride, -9, 0)} pixels`);
      // and in every frame of the stroke they are the legs of the ride at that walkT
      for (let g = 0; g < P.walk.frames; g++) {
        const ride = drawn(id, { pose: 'walk', walkT: wt(g) });
        for (let f = 0; f < P.act.frames; f++) assert.equal(differ(ride, drawn(id, { pose: 'act', t: at(f), walkT: wt(g) }), -6, 0), 0, `${id}: act ${f} on stride ${g}`);
      }
      // the same stride at another moment of the stroke: the weapon has moved, the legs have not
      const stroke = drawn(id, { pose: 'act', t: at(2), walkT: wt(0) });
      assert.equal(differ(base, stroke, -6, 0), 0, `${id}: the legs hold`);
      assert.ok(differ(base, stroke) >= 20, `${id}: the stroke changes ${differ(base, stroke)} pixels`);
    }
  } finally {
    delete globalThis.document;
  }
});

test('hooves do not slide: a hind hoof on the ground goes back nine pixels a frame', () => {
  fakeDom();
  try {
    for (const id of RIDERS) {
      const hooves = (f) => { const c = frameOf(id, 'walk', f); let a = Infinity, b = -Infinity; for (let x = c.x; x < c.x + c.canvas.width; x++) if (pixel(c, x, -1) > 0) { a = Math.min(a, x); b = Math.max(b, x); } return [a, b]; };
      const h2 = hooves(2), h3 = hooves(3);
      assert.ok(Math.abs(h2[1] - h3[1] - 9) <= 1 && Math.abs(h2[0] - h3[0] - 9) <= 1, `${id}: the hind hooves are at ${h2} and then at ${h3}`);
    }
  } finally {
    delete globalThis.document;
  }
});

test('the king lying down is on the ground row like everyone, and still stirs', () => {
  fakeDom();
  try {
    const a = drawn('king_down', { pose: 'stand', t: 0 }), b = drawn('king_down', { pose: 'stand', t: 1.3 });
    assert.equal(a.y + a.canvas.height - 1, 0, 'the halo row is on sy');
    let body = 0;
    for (let x = a.x; x < a.x + a.canvas.width; x++) if (pixel(a, x, -1) > 0) body++;
    assert.ok(body >= 20, 'he lies on the row above it');
    assert.ok(differ(a, b) > 0);
  } finally {
    delete globalThis.document;
  }
});

test('the sheet warms the sprites before it times them', () => {
  const html = readFileSync(new URL('../lab/figures.html', import.meta.url), 'utf8');
  const bench = html.slice(html.indexOf('if (query.get("bench"))'));
  assert.ok(/import \{[^}]*\bwarmFigures\b[^}]*\} from "\.\.\/src\/figures\.js"/.test(html), 'figures.html imports warmFigures');
  assert.ok(bench.indexOf('warmFigures(') > 0 && bench.indexOf('warmFigures(') < bench.indexOf('drawAll('), 'and calls it before the first figure is drawn or timed');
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
