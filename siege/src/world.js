// The world: everything on the stage that is not a castle and not a figure.
//
// One landscape, four territories. Each has the same places (board.js says
// where): a wood on the left, the besiegers' camp along the bottom, a river
// landing on the right, a village in the bottom-left corner with its road to
// the gate. What differs is the dressing: which trees grow, what is in the
// fields, which mill stands where.
//
// Between left and right territories runs a river with a wooded far bank;
// between top and bottom a ridge with the camp and a hedgerow along it.
//
//   createWorld(board, { keepClear }) -> world        bakes the static layers once
//   world.drawGround(ctx, t)      everything flat: land, fields, road, river
//   world.items(t) -> [{ key, draw(ctx) }]
//                                 everything that stands up, keyed with
//                                 depthKey(x, y) of its foot; sort these with
//                                 the castles and the figures, small key first
//   world.drawOver(ctx, t)        smoke and birds, above everything
//
//   layoutWorld(board, { keepClear }) -> layout       where things stand; plain
//                                 data and arithmetic, runs without a document
//
// keepClear: [{ unit, id, bodies? }], the visitors of the show. Nothing that
// stands up is ever put where routes run: the open ground is found by walking
// some thirteen hundred sample routes of every kind (routeFor of board.js). Inside
// the wood, where every tile is somebody's way out, trees stand between the
// ways the listed visitors take (or between a few sample ways if none are
// listed), so pass the show's own events and nobody walks through a trunk.
//
// Drawing is done in flat greys on the kit's low-resolution stage; the
// stage's present() turns them into black and white. The battlefield stays
// black so white and pink figures read anywhere on it; texture thickens with
// the distance from the nearest route. Nothing here is ever pink: pink means
// the lookout raised the alarm.
//
// The world never competes with the castles. Everything that stands up is
// painted in full tones and then taken down (dim()): a quarter dither for
// what faces the light, less for the rest, and white only on the one-pixel
// rim of a lit edge. The solid white masses on the stage are the castles and
// the figures; huts, tents and tree crowns are quiet grey shapes with a rim
// of light. What is bright out here is small and alive: flags, sails, fire.
//
// The borders are land, not frames. The river meanders (its course is pinned
// only at the landing and at the crossing, see COURSES) and is black water
// between two bank lines with ripples sliding down it. The camps do not make
// a band: three tents each, in another place and order in every territory,
// and one thing only that camp has (a palisade, a wagon park, a horse line).
//
// No clock and no random source: t is seconds, variety comes from hashes.
// items(t) returns the same array with the same entries every call; the
// animated ones draw the moment of the latest call, so draw the list before
// asking again. Copy it if you want to sort it together with other things.
//
// Sizes follow board.js SCALE (a foot soldier is 28 px): a house about 38,
// a tent 30, a tree 30 to 46, the mills 55 to 65. Nothing tall shows in the
// top-left 150 x 44 of a territory, where the nameplate hangs.
//
// Cost: createWorld walks about thirteen hundred sample routes (they stay in
// routeFor's cache) and bakes the ground, 24 frames of each river and some
// 170 small sprites: about half a second, once. A frame is one blit of the
// ground, two of the rivers and about 330 small ones for the items: under a
// millisecond (siege/lab/world.html?bench=1 measures it).

import { makeIso, poly, box, depthKey } from './iso.js';
import { routeFor, seedOf, rand } from './board.js';

const TW = 480, TH = 270; // one territory, stage pixels
const VISITORS = ['scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult', 'villager', 'festival'];
const CROWD = { swarm: true, festival: true };
const SAMPLE_IDS = 32, SAMPLE_BODIES = 16, SOFT_IDS = 5;

// ---------------------------------------------------------------- small maths

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const mod = (a, n) => ((a % n) + n) % n;

function hash2(i, j) {
  let h = Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------- river
//
// The river runs down the right edge of every territory and a few pixels into
// its neighbour. Local x (pixels from the territory's left edge) may therefore
// pass 480. It narrows at the landing, where visitors start right at the bank.

const RIVER_X0 = 440, RIVER_W = 54; // the strip of the stage that is redrawn every frame
const FRAMES = 24, RIVER_FPS = 12; // the water loops every two seconds

// The river does not run straight. Its course is pinned in two places of every
// territory, and they are the same in all four: at the landing (local y 104 to
// 190), where visitors step off the boats, and at the crossing (238 to 268),
// where a bridge, a ferry or a ford has to reach both banks. Between those it
// swings by a dozen pixels, differently in every stretch, so the eye does not
// find the same bend twice and the border between two territories is no ruled
// line. One list per river (0 between the columns, 1 on the right edge of the
// stage): [stage y, left bank in local x, width].
const LANDING = [463.5, 21], CROSSING = [455, 28];
const pinned = (oy) => [[oy + 104, ...LANDING], [oy + 190, ...LANDING], [oy + 240, ...CROSSING], [oy + 268, ...CROSSING]];
const COURSES = [
  [[-20, 461, 22], [38, 448, 27], [84, 459, 23], ...pinned(0), [214, 461, 26],
    [298, 450, 31], [338, 464, 21], ...pinned(TH), [484, 466, 19], [560, 452, 28]],
  [[-20, 452, 30], [34, 447, 31], [78, 457, 24], ...pinned(0), [208, 462, 22], [226, 458, 24],
    [292, 449, 30], [326, 461, 23], [356, 458, 24], ...pinned(TH), [482, 463, 25], [560, 458, 26]],
].map((list) => list.sort((a, b) => a[0] - b[0]));

function course(k, y, which) {
  const list = COURSES[k] || COURSES[0];
  if (y <= list[0][0]) return list[0][which];
  for (let i = 1; i < list.length; i++) {
    if (y <= list[i][0]) {
      const a = list[i - 1], b = list[i], f = smooth((y - a[0]) / (b[0] - a[0] || 1));
      return a[which] + (b[which] - a[which]) * f;
    }
  }
  return list[list.length - 1][which];
}

/**
 * The left bank in local x (pixels from the left edge of the territory the river runs down the right
 * side of). `ly` alone gives the course in the top row of river 0; with a river (0 | 1) and a stage y
 * it is that river's bank at that height.
 */
export function bankLeft(ly, river = 0, sy = mod(ly, TH)) {
  return course(river, sy, 1) + 0.8 * Math.sin(sy * 0.21 + river * 2);
}

export function bankRight(ly, river = 0, sy = mod(ly, TH)) {
  return course(river, sy, 1) + course(river, sy, 2) + 0.8 * Math.sin(sy * 0.17 + 2.1 + river);
}

// ------------------------------------------------------- where visitors walk

function stampLine(mask, x0, y0, x1, y1) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    if (x0 >= 0 && x0 < TW && y0 >= 0 && y0 < TH) mask[y0 * TW + x0] = 1;
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

/** Pixels to the nearest marked pixel (chamfer distance, good to a few percent). */
function distance(mask) {
  const d = new Float32Array(TW * TH), far = 1e4, diag = Math.SQRT2;
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : far;
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
    const i = y * TW + x;
    let v = d[i];
    if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
    if (y > 0) {
      if (d[i - TW] + 1 < v) v = d[i - TW] + 1;
      if (x > 0 && d[i - TW - 1] + diag < v) v = d[i - TW - 1] + diag;
      if (x < TW - 1 && d[i - TW + 1] + diag < v) v = d[i - TW + 1] + diag;
    }
    d[i] = v;
  }
  for (let y = TH - 1; y >= 0; y--) for (let x = TW - 1; x >= 0; x--) {
    const i = y * TW + x;
    let v = d[i];
    if (x < TW - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
    if (y < TH - 1) {
      if (d[i + TW] + 1 < v) v = d[i + TW] + 1;
      if (x < TW - 1 && d[i + TW + 1] + diag < v) v = d[i + TW + 1] + diag;
      if (x > 0 && d[i + TW - 1] + diag < v) v = d[i + TW - 1] + diag;
    }
    d[i] = v;
  }
  return d;
}

/**
 * Two maps of one territory (they are all alike), as distance in pixels:
 *   hard  to the nearest sample route, moat or wall: open ground has a big number
 *   soft  to the nearest route the show itself uses (keepClear), for the few
 *         places where things have to stand among the routes
 */
function walkMaps(board, keepClear) {
  const iso = makeIso(board.iso), t0 = board.territories[0];
  const hard = new Uint8Array(TW * TH), soft = new Uint8Array(TW * TH);
  const stamp = (masks, unit, id, body) => {
    const pts = routeFor(board, 0, unit, id, body).points;
    let ax = 0, ay = 0;
    for (let k = 0; k < pts.length; k++) {
      const [sx, sy] = iso.toScreen(pts[k].x, pts[k].y);
      const x = Math.round(sx - t0.rect.sx0), y = Math.round(sy - t0.rect.sy0);
      if (k) for (const m of masks) stampLine(m, ax, ay, x, y);
      ax = x; ay = y;
    }
  };
  const walk = (masks, unit, id, bodies) => {
    if (!CROWD[unit]) stamp(masks, unit, id);
    else for (let b = 0; b < bodies; b++) stamp(masks, unit, id, b);
  };
  for (const unit of VISITORS) for (let k = 0; k < SAMPLE_IDS; k++) {
    walk(keepClear.length || k >= SOFT_IDS ? [hard] : [hard, soft], unit, `world-${k}`, SAMPLE_BODIES);
  }
  for (const e of keepClear) if (VISITORS.includes(e.unit)) walk([hard, soft], e.unit, e.id, e.bodies || 16);
  // the castle with its moat
  const f = t0.castle.footprint;
  const [cx, cy] = iso.toScreen((f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2);
  const rx = (f.x1 - f.x0) * board.iso.half + 3, ry = (f.y1 - f.y0) * board.iso.quarter + 1.5;
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
    if (Math.abs(x + 0.5 - (cx - t0.rect.sx0)) / rx + Math.abs(y + 0.5 - (cy - t0.rect.sy0)) / ry <= 1) hard[y * TW + x] = 1;
  }
  const lookup = (d) => (lx, ly) => {
    const x = lx < 0 ? 0 : lx > TW - 1 ? TW - 1 : Math.round(lx), y = ly < 0 ? 0 : ly > TH - 1 ? TH - 1 : Math.round(ly);
    return d[y * TW + x] + Math.max(0, -lx, lx - (TW - 1)) + Math.max(0, -ly, ly - (TH - 1));
  };
  return { hard: lookup(distance(hard)), soft: lookup(distance(soft)) };
}

// --------------------------------------------------------------------- layout
//
// Everything below is in local pixels: (lx, ly) from a territory's top-left
// corner, the same numbers in all four. What a territory is dressed with is
// picked from these tables by its index.

/** Which trees grow in a territory's wood (drawn from at random, so repeats weigh). */
const WOODS = [
  ['oak', 'oak', 'oak', 'birch'],
  ['pine', 'pine', 'pine', 'oak'],
  ['birch', 'oak', 'birch', 'birch'],
  ['pine', 'pine', 'snag', 'pine'],
];

/**
 * The camp along the bottom edge. Where visitors step out is the same in all four (board.js); what
 * stands there is not: three tents each, in another order and another place, and one thing that only
 * this camp has (a palisade, a wagon park, a horse line), so the four camps do not tile into a stripe.
 * tents: [lx, kind]; props: [type, lx, ly, options].
 */
const CAMPS = [
  {
    tents: [[186, 'ax'], [218, 'bell'], [270, 'pav']], fire: 243, banners: [172, 296],
    props: [['palisade', 322, 274, { n: 8, r: 16, clear: 1 }], ['stakes', 365, 266, { r: 12, h: 12, v: 0 }], ['rack', 384, 268, { r: 8, h: 16 }]],
  },
  {
    tents: [[262, 'ay'], [296, 'pav'], [331, 'ax']], fire: 236, banners: [246, 352],
    props: [['wagon', 188, 269, { r: 13, h: 14, v: 0 }], ['wagon', 216, 271, { r: 13, h: 14, v: 1 }], ['barrel', 203, 266, { r: 3, h: 10 }], ['rack', 374, 268, { r: 8, h: 16 }]],
  },
  {
    tents: [[198, 'pav'], [231, 'ax'], [336, 'bell']], fire: 256, banners: [176, 318],
    props: [['horseline', 288, 274, { r: 16, h: 16, clear: 1 }], ['hay', 268, 270, { r: 7, h: 17 }], ['stakes', 368, 266, { r: 12, h: 12, v: 1 }]],
  },
  {
    tents: [[264, 'bell'], [296, 'ax'], [329, 'ay']], fire: 232, banners: [248, 350],
    props: [['palisade', 198, 276, { n: 10, r: 20, clear: 1 }], ['crate', 364, 268, { r: 4, h: 9 }], ['crate', 373, 270, { r: 4, h: 9 }], ['rack', 386, 268, { r: 8, h: 16 }]],
  },
];
const CAMP_Y = 273;
const LAMP = [135, 57]; // where the lookout's lamp shows, local pixels

/** The village: huts [lx, ly, kind] and what stands between them. */
const VILLAGES = [
  { huts: [[74, 262, 'y'], [117, 257, 'x']], props: [['well', 143, 267, { r: 5, h: 20 }], ['hay', 157, 263, { r: 7, h: 17 }]] },
  { huts: [[78, 263, 'x'], [118, 257, 'y'], [154, 262, 'x']], props: [['well', 98, 269, { r: 5, h: 20 }]] },
  { huts: [[71, 262, 'y'], [112, 258, 'round'], [149, 262, 'x']], props: [['hay', 130, 268, { r: 7, h: 17 }], ['crate', 92, 268, { r: 4, h: 9 }]] },
  { huts: [[112, 257, 'x'], [150, 262, 'y']], props: [['hut', 76, 263, { kind: 'round', r: 12, h: 24, v: 9 }], ['well', 95, 269, { r: 5, h: 20 }], ['rack', 132, 268, { r: 8, h: 14, nets: true }]] },
];

/** Fields: o = top corner, a tiles down-right, b tiles down-left. */
const FIELDS = [
  [{ o: [388, 4], a: 3.6, b: 4.2, kind: 'furrow-x' }, { o: [420, 204], a: 1.5, b: 2.6, kind: 'dots' }, { o: [88, 58], a: 1.5, b: 1.7, kind: 'pasture' }],
  [{ o: [398, 6], a: 3.2, b: 3.8, kind: 'orchard' }, { o: [318, 4], a: 1.4, b: 1.5, kind: 'dots' }],
  [{ o: [432, 8], a: 1.3, b: 3.4, kind: 'wheat' }, { o: [440, 62], a: 0.8, b: 2.6, kind: 'furrow-y' }, { o: [414, 206], a: 1.8, b: 2.4, kind: 'furrow-x' }],
  [{ o: [400, 6], a: 2.6, b: 4.4, kind: 'vines' }, { o: [424, 208], a: 1.2, b: 2.2, kind: 'dots' }],
];

const EX = [15, 7.5], EY = [-15, 7.5]; // one tile down-right, one tile down-left
const fieldPoint = (f, u, v) => [f.o[0] + u * EX[0] + v * EY[0], f.o[1] + u * EX[1] + v * EY[1]];
function fieldCoords(f, lx, ly) {
  const a = (lx - f.o[0]) / 15, b = (ly - f.o[1]) / 7.5;
  return [(a + b) / 2, (b - a) / 2];
}

function dress(t, M, notes) {
  const index = t.index, odd = index % 2 === 1, low = index >= 2;
  const seed = seedOf(`world|${index}`);
  let draws = 0;
  const R = () => rand(seed, draws++);
  const things = [], flats = [], smokes = [];
  const fields = FIELDS[index];

  // the river down this territory's right side, and (odd ones) the far bank of the one down its left
  const oy = (index >> 1) * TH, river = index % 2;
  const left = (ly) => bankLeft(ly, river, oy + ly), farBank = (ly) => bankRight(ly, 0, oy + ly) - TW;
  const wet = (lx, ly) => lx > left(ly) - 3 || (odd && lx < farBank(ly) + 3);
  const inField = (lx, ly, grow = 0.15) => fields.some((f) => {
    const [u, v] = fieldCoords(f, lx, ly);
    return u > -grow && v > -grow && u < f.a + grow && v < f.b + grow;
  });
  // how tall a thing standing here may be before it shows in the nameplate's
  // strip (top-left 150 x 44) or, in a lower territory, in the camp above
  const room = (lx, ly) => (lx < 164 ? ly - 47 : low && lx < 376 ? ly + 4 : 99);
  // The lookout's lamp hangs 70 px up the castle's west tower, just under the
  // plate's corner. The show turns on it: nothing may stand next to it.
  // (A tree's crown is well above its foot, so the ground below the lamp is kept clear too.)
  const lamp = (lx, ly) => Math.abs(lx - LAMP[0]) < 34 && ly > LAMP[1] - 16 && ly < LAMP[1] + 62;
  // too near another thing, or standing right in front of one that wants to be seen (`front` pixels below it)
  const crowded = (lx, ly, r) => lamp(lx, ly) || things.some((o) => {
    const dx = o.lx - lx, dy = (o.ly - ly) * 2, rr = r + (o.keep || o.r);
    return dx * dx + dy * dy < rr * rr || (o.front && Math.abs(dx) < 22 && ly > o.ly && ly - o.ly < o.front);
  });
  const put = (type, lx, ly, o = {}) => {
    const th = { type, lx: Math.round(lx), ly: Math.round(ly), r: 3, h: 10, ...o };
    things.push(th);
    return th;
  };
  // a set piece with a foot r pixels wide: it has to be `clear` pixels off every sample route
  const set = (type, lx, ly, o = {}) => {
    const r = o.r || 3, clear = o.clear ?? 3;
    const d = Math.min(M.hard(lx, ly), M.hard(lx - r, ly), M.hard(lx + r, ly), M.hard(lx, ly - r / 2), M.hard(lx, ly + r / 2));
    if (d < clear) { notes.push(`territory ${index}: no ${type} at ${lx},${ly} (${d.toFixed(1)} px from a route)`); return null; }
    return put(type, lx, ly, o);
  };
  const SPECIES = WOODS[index];
  const tree = (lx, ly, limit, big) => {
    const sp = SPECIES[Math.floor(R() * SPECIES.length)], v = Math.floor(R() * 4), want = (big ? 34 : 26) + R() * 12;
    const h = Math.min(want, limit, room(lx, ly));
    if (h < 6) return null;
    if (h < 14) return put('bush', lx, ly, { r: 5, h: Math.min(12, Math.floor(h)), v });
    return put('tree', lx, ly, { r: 4, h: 14 + 6 * Math.floor((h - 14) / 6), sp, v });
  };

  // ---- set pieces first, so the scatter grows round them

  // the camp: tents along the bottom edge, visitors step out from behind and between them
  const camp = CAMPS[index];
  for (const [lx, kind] of camp.tents) {
    set('tent', lx, CAMP_Y, { kind, r: kind === 'bell' ? 14 : 17, h: kind === 'pav' ? 38 : 30, clear: 1, v: lx });
  }
  set('fire', camp.fire, 268, { r: 5, h: 13 });
  smokes.push({ lx: camp.fire, ly: 253, rate: 0.3, rise: 46, wide: 1 });
  set('torch', camp.fire - 11, 267, { r: 1, h: 16, v: 1 });
  set('torch', camp.fire + 11, 267, { r: 1, h: 16, v: 2 });
  camp.banners.forEach((lx, k) => set('banner', lx, 269 - k, { r: 1, h: 36, v: index + 4 * k }));
  for (const [type, lx, ly, o] of camp.props) set(type, lx, ly, o);

  // the village: houses between the road's mouth and the camp
  let chimneys = 0;
  for (const [lx, ly, kind] of VILLAGES[index].huts) {
    const hut = set('hut', lx, ly, { kind, r: kind === 'round' ? 12 : 19, h: kind === 'round' ? 24 : 38, clear: 2.5, v: lx });
    if (hut && kind !== 'round' && chimneys++ < 2) smokes.push({ lx: lx + (kind === 'y' ? 4 : 5), ly: ly - (kind === 'y' ? 36 : 33), rate: 0.22, rise: 30 });
  }
  for (const [type, lx, ly, o] of VILLAGES[index].props) set(type, lx, ly, o);

  // the landing: two boats at a jetty, goods on the bank
  set('boat', 473, 141, { r: 2, h: 24, mast: index !== 1, flip: false, v: 1, clear: 0 });
  set('boat', 473, 165, { r: 2, h: 24, mast: index === 1 || index === 3, flip: true, v: 2, clear: 0 });
  set('crate', 449, 191, { r: 4, h: 9 });
  set('barrel', 457, 195, { r: 3, h: 10 });
  if (index % 3 === 0) set('crate', 442, 196, { r: 4, h: 9 });

  // the mill
  if (index === 0) set('mill', 426, 88, { r: 10, h: 66, keep: 34, front: 46 });
  if (index === 2) set('postmill', 372, 64, { r: 10, h: 58, keep: 34, front: 46 });
  if (index === 1) set('watermill', 444, 226, { r: 19, h: 36, keep: 26, front: 30 });
  if (index === 3) set('watermill', 444, 96, { r: 19, h: 36, keep: 26, front: 30 });

  // the corner below the plate
  if (index === 0) {
    for (const [u, v] of [[0.45, 0.5], [1.05, 1.2]]) { const [x, y] = fieldPoint(fields[2], u, v); set('hay', x, y, { r: 7, h: 17 }); }
  } else if (index === 1) {
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2 + 0.4;
      set('stone', 82 + Math.cos(a) * 17, 79 + Math.sin(a) * 8.5, { r: 3, h: 14 + ((k * 5) % 8), v: k });
    }
  } else if (index === 2) {
    for (const [x, y, sz] of [[74, 66, 11], [92, 76, 8], [60, 79, 6], [84, 88, 7], [98, 64, 5]]) set('rock', x, y, { r: sz, h: sz, s: sz, v: x });
    flats.push({ kind: 'scree', at: [80, 74] });
  } else {
    flats.push({ kind: 'fold', at: [90, 79], rx: 16, ry: 8 });
    set('hut', 62, 72, { kind: 'round', r: 12, h: 24, v: 3 });
  }

  // the bank below the landing
  if (index === 0) {
    const hut = set('hut', 426, 230, { kind: 'y', r: 19, h: 38, v: 5 });
    if (hut) smokes.push({ lx: 430, ly: 194, rate: 0.2, rise: 26 });
    set('rack', 438, 252, { r: 8, h: 14, nets: true });
  } else if (index === 2) {
    set('hut', 422, 236, { kind: 'long', r: 26, h: 38, v: 8 });
    set('hay', 392, 254, { r: 7, h: 17 });
  } else if (index === 3) {
    set('hut', 430, 231, { kind: 'round', r: 12, h: 24, v: 6 });
    set('rack', 410, 250, { r: 8, h: 14, nets: true });
    set('crate', 444, 248, { r: 4, h: 9 });
  }

  // an orchard is a field of small trees
  for (const f of fields) if (f.kind === 'orchard') {
    for (let u = 0.4; u < f.a; u += 0.95) for (let v = 0.4; v < f.b; v += 0.95) {
      const [x, y] = fieldPoint(f, u, v);
      if (M.hard(x, y) >= 10 && !wet(x + 6, y)) put('tree', x, y, { r: 3, h: 17, sp: 'apple', v: Math.floor(R() * 4) });
    }
  }

  // ---- the wood: down the left edge, thick above and below the place visitors step out

  for (let gy = 52, row = 0; gy < 246; gy += 9, row++) for (let gx = 2; gx < 64; gx += 12) {
    const lx = gx + (R() - 0.5) * 7 + (row & 1 ? 6 : 0), ly = gy + (R() - 0.5) * 5, chance = R();
    if (odd && lx < farBank(ly) + 9) continue;
    const dh = M.hard(lx, ly);
    if (dh < 5) {
      // where visitors walk: only between the ways the show's own visitors take
      if (ly > 160 || lx > 50 || M.soft(lx, ly) < 3.5 || chance > (lx < 18 ? 0.55 : 0.32)) continue;
    } else if (chance > 0.52) continue;
    if (crowded(lx, ly, 6)) continue;
    tree(lx, ly, dh >= 5 && dh < 9 ? 20 : 99, true);
  }

  // ---- the ridge along the top and the country right of the castle

  for (let gy = 6; gy < 124; gy += 10) for (let gx = 156; gx < 452; gx += 14) {
    const lx = gx + (R() - 0.5) * 10, ly = gy + (R() - 0.5) * 7, chance = R(), kind = R();
    if (M.hard(lx, ly) < 11 || wet(lx + 7, ly) || inField(lx, ly) || crowded(lx, ly, 9)) continue;
    const behindKeep = lx > 186 && lx < 294;
    if (chance > (behindKeep ? 0.06 : 0.23)) continue;
    if (kind < 0.2) { const sz = 4 + Math.floor(R() * 5); if (room(lx - sz, ly) >= sz + 2) put('rock', lx, ly, { r: sz, h: sz, s: sz, v: gx + gy }); }
    else tree(lx, ly, kind < 0.4 || behindKeep ? 9 : 99, true);
  }
  // scrub in the corner below the plate
  for (let gy = 50; gy < 108; gy += 9) for (let gx = 52; gx < 168; gx += 13) {
    const lx = gx + (R() - 0.5) * 9, ly = gy + (R() - 0.5) * 6, chance = R();
    if (M.hard(lx, ly) < 10 || crowded(lx, ly, 8) || chance > (inField(lx, ly) ? 0 : 0.22)) continue;
    tree(lx, ly, chance < 0.08 ? 99 : 9, false);
  }
  // the bank below the landing
  for (let gy = 186; gy < 264; gy += 10) for (let gx = 352; gx < 452; gx += 13) {
    const lx = gx + (R() - 0.5) * 9, ly = gy + (R() - 0.5) * 6, chance = R();
    if (M.hard(lx, ly) < 11 || wet(lx + 7, ly) || inField(lx, ly) || crowded(lx, ly, 9) || chance > 0.18) continue;
    if (!odd && ly > 250 && lx > 430) continue; // the bridge comes ashore here
    tree(lx, ly, chance < 0.1 ? 99 : 9, true);
  }
  // the hedgerow along the bottom, between the camp and the river
  for (let lx = 392; lx < (odd ? 450 : 436); lx += 9) {
    const ly = 267 + Math.round(R() * 2), skip = R();
    if (skip < 0.4 || M.hard(lx, ly) < 4 || crowded(lx, ly, 4)) continue;
    put('bush', lx, ly, { r: 5, h: 8 + Math.floor(R() * 4), v: lx });
  }

  return {
    index, rect: t.rect, things, flats, fields, smokes, wet, inField,
    birds: [[398, 46, 44, 13], [34, 196, 26, 12], [424, 214, 30, 11], [392, 60, 40, 14]][index],
  };
}

/**
 * Where everything stands. Plain data: `territories[i].things` are the
 * standing things ({ type, lx, ly, r, h, ... } in local pixels, r the half
 * width of the foot), `hard(lx, ly)` and `soft(lx, ly)` the distance maps
 * they were placed with, `notes` what did not fit.
 */
export function layoutWorld(board, { keepClear = [] } = {}) {
  const M = walkMaps(board, keepClear), notes = [];
  return { hard: M.hard, soft: M.soft, notes, territories: board.territories.map((t) => dress(t, M, notes)) };
}

// ------------------------------------------------------------- hard pixels

const TONE_CSS = new Map();
/** A grey that the stage's dither turns into that share of white pixels. */
function T(v) {
  let s = TONE_CSS.get(v);
  if (!s) { const c = Math.round(clamp01(v) * 255); TONE_CSS.set(v, (s = `rgb(${c},${c},${c})`)); }
  return s;
}
function px(g, v, x, y, w = 1, h = 1) {
  w = Math.round(w); h = Math.round(h);
  if (w <= 0 || h <= 0) return;
  g.fillStyle = T(v);
  g.fillRect(Math.round(x), Math.round(y), w, h);
}
function ln(g, v, x0, y0, x1, y1, on = 1, off = 0) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy, k = 0;
  g.fillStyle = T(v);
  for (;;) {
    if (off === 0 || k % (on + off) < on) g.fillRect(x0, y0, 1, 1);
    k++;
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
const lnP = (g, v, a, b, on, off) => ln(g, v, a[0], a[1], b[0], b[1], on, off);
const mix = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
/** A filled ellipse; a pixel is in when its centre is. */
function disc(g, v, cx, cy, rx, ry = rx) {
  g.fillStyle = T(v);
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    const f = (y + 0.5 - cy) / ry;
    if (f <= -1 || f >= 1) continue;
    const hw = rx * Math.sqrt(1 - f * f), xa = Math.ceil(cx - hw - 0.5), xb = Math.ceil(cx + hw - 0.5);
    if (xb > xa) g.fillRect(xa, y, xb - xa, 1);
  }
}

// A small isometric frame for buildings: its origin is the middle of the foot.
const MI = makeIso({ ox: 0, oy: 0, half: 15, quarter: 7.5 });
const P = (x, y, z = 0) => MI.toScreen(x, y, z);

// -------------------------------------------------------------------- sprites
//
// Every painter draws round (0, 0), the middle of the thing's foot on the
// ground, y up being negative. Light comes from the upper left: what faces
// left is white, what faces right a checker or dots.

/** One clump of leaves: a checker with a white rim towards the light and a thin one away from it. */
function lobe(g, x, y, r, ry = r) {
  disc(g, 0.19, x + 1, y + 1, r, ry);
  disc(g, 1, x - 1, y - 1, r, ry);
  disc(g, 0.5, x, y, r - 0.3, ry - 0.3);
}

function paintOak(g, s, h) {
  const r = Math.max(5, h * 0.31), cy = -h + r;
  px(g, 1, -1, cy, 2, -cy);
  px(g, 1, -2, -1, 4, 1);
  if (h > 24) ln(g, 1, 0, cy + r * 1.3, -4, cy + r * 0.8);
  const lobes = [[0.05, -0.42, 0.62], [-0.52, 0.02, 0.56], [0.5, 0.05, 0.58], [-0.12, 0.3, 0.6], [0.3, 0.42, 0.5]]
    .map(([ox, oy, rr], k) => [(ox + (rand(s, k) - 0.5) * 0.24) * r, cy + (oy + (rand(s, k + 9) - 0.5) * 0.2) * r, rr * r]);
  for (const [x, y, rr] of lobes) disc(g, 0, x, y, rr + 1.6);
  for (const [x, y, rr] of lobes) lobe(g, x, y, rr, rr * 0.9);
}

function paintApple(g, s, h) {
  const r = h * 0.33, cy = -h + r;
  px(g, 1, 0, cy, 1, -cy);
  lobe(g, 0, cy, r, r * 0.9);
  px(g, 1, 1, cy + (s & 2 ? 0 : 1), 1, 1);
}

function paintPine(g, s, h) {
  const tiers = h >= 24 ? 4 : 3, body = h - 3, tierH = body * (tiers === 4 ? 0.4 : 0.48), step = (body - tierH) / (tiers - 1);
  const w0 = Math.max(4.5, h * 0.27) + (rand(s, 1) - 0.5) * 1.5;
  px(g, 1, -1, -3, 2, 3);
  for (let j = tiers - 1; j >= 0; j--) {
    const apex = -h + j * step, hw0 = w0 * (0.42 + 0.58 * (j / (tiers - 1)));
    const rows = Math.round(tierH);
    for (let k = 0; k < rows; k++) {
      const y = Math.round(apex) + k, hw = Math.max(0.6, (hw0 * (k + 1)) / rows), xa = Math.round(-hw), xb = Math.round(hw);
      if (xb <= xa) { px(g, 1, 0, y, 1, 1); continue; }
      px(g, 0.5, xa, y, xb - xa, 1);
      px(g, 0.19, xb - Math.min(2, xb), y, Math.min(2, xb), 1);
      px(g, 1, xa, y, hw > 3 ? 2 : 1, 1);
    }
    px(g, 0, Math.round(-hw0) + 1, Math.round(apex) + rows, Math.round(hw0) * 2 - 1, 1);
  }
}

function paintBirch(g, s, h) {
  const half = Math.round(h * 0.5);
  px(g, 1, 0, -h + 4, 1, h - 4);
  px(g, 1, -1, -half, 1, half);
  for (let y = -3, k = 0; y > -half; y -= 4, k++) px(g, 0, -1 + (k & 1), y, 1, 1);
  const n = h > 26 ? 6 : 5;
  for (let k = 0; k < n; k++) {
    const f = k / (n - 1), x = (k & 1 ? 1 : -1) * (1.5 + rand(s, k) * 2.5) * (1 - f * 0.5), y = -h * 0.45 - f * h * 0.5;
    lobe(g, x, y, 3.1 - f * 0.8, 2.6 - f * 0.5);
  }
}

function paintSnag(g, s, h) {
  const top = -Math.round(h * 0.72);
  px(g, 1, -1, top, 2, -top);
  px(g, 1, -2, -1, 4, 1);
  ln(g, 1, 0, top + 7, -5, top - 3);
  ln(g, 1, 0, top + 3, 5, top - 6);
  ln(g, 1, -3, top + 1, -7, top + 1);
  ln(g, 1, 3, top - 3, 7, top - 3);
  if (s & 1) ln(g, 1, 0, top, 1, top - 7);
}

function paintBush(g, s, h) {
  const r = h * 0.55;
  lobe(g, 2, -r * 0.8, r, r * 0.8);
  lobe(g, -3, -r * 0.75, r * 0.85, r * 0.7);
  if (s & 1) lobe(g, 0, -r * 1.2, r * 0.6, r * 0.5);
}

function paintRock(g, seed, s) {
  const k = 0.8 + rand(seed, 1) * 0.4, top = [-s * 0.2, -s * 0.95 * k], notch = [s * 0.1, -s * 0.3];
  poly(g, [top, [s * 0.55, -s * 0.7 * k], [s, -s * 0.15], [s * 0.8, 0], [0, 0]], T(0.375));
  poly(g, [[-s, 0], [-s * 0.85, -s * 0.5 * k], top, notch, [0, 0]], T(1));
  lnP(g, 0, top, notch);
}

function paintStone(g, s, h) {
  const w = 3 + (s % 2);
  poly(g, [[0, 0], [0, -h + 1], [w * 0.5, -h + 2], [w, -h + 5], [w, -1]], T(0.375));
  poly(g, [[-w, 0], [-w, -h + 3], [-w * 0.5, -h], [0, -h + 1], [0, 0]], T(1));
  if (s % 3 === 0) px(g, 0, -w + 1, -h + 6, 1, 3);
}

function paintHay(g) {
  disc(g, 0.5, 0, -6.5, 7, 6.5);
  px(g, 0.5, -7, -6, 14, 6);
  disc(g, 1, -2.2, -8, 4.4, 5);
  px(g, 1, -7, -6, 5, 6);
  for (const [x, y] of [[-3, -4], [1, -8], [3, -3], [-1, -11]]) px(g, 0, x, y, 1, 2);
  px(g, 1, 0, -17, 1, 4);
}

function paintTentA(g, along) {
  const a = 0.62, b = 0.5, h = 24;
  if (along === 'x') {
    // the ridge runs down-right: a white slope towards the viewer's left, the door in the gable on the right
    poly(g, [P(a, -b), P(a, b), P(a, 0, h)], T(0.375));
    poly(g, [P(-a, b), P(a, b), P(a, 0, h), P(-a, 0, h)], T(1));
    for (const u of [-0.3, 0, 0.3]) lnP(g, 0, P(u, b), P(u, 0, h));
    poly(g, [P(a, 0, h - 7), P(a, 0.13, 0), P(a, -0.1, 0)], T(0));
    lnP(g, 1, P(-a, 0, h), P(-a, 0, h + 4));
    lnP(g, 1, P(a, 0, h), P(a, 0, h + 4));
    lnP(g, 0.5, P(-a, 0, h), P(-a - 0.3, 0.1, 0), 1, 1);
  } else {
    // the ridge runs down-left: a white gable with the door in it
    poly(g, [P(a, -b), P(a, b), P(0, b, h), P(0, -b, h)], T(0.375));
    poly(g, [P(-a, b), P(a, b), P(0, b, h)], T(1));
    poly(g, [P(0, b, h - 8), P(-0.14, b, 0), P(0.12, b, 0)], T(0));
    for (const v of [-0.17, 0.17]) lnP(g, 0, P(a, v), P(0, v, h));
    lnP(g, 1, P(0, b, h), P(0, b, h + 4));
    lnP(g, 1, P(0, -b, h), P(0, -b, h + 4));
    lnP(g, 0.5, P(0, b, h), P(-a - 0.25, b + 0.1, 0), 1, 1);
  }
}

function paintRound(g, R, wallH, coneH, { thatch = false, flap = true } = {}) {
  const ry = R / 2, Re = R + 1, apex = -wallH - coneH;
  for (let x = -R; x < R; x++) {
    const f = (x + 0.5) / R, yb = Math.round(ry * Math.sqrt(1 - f * f));
    px(g, x < -R * 0.15 ? 1 : thatch ? 0.31 : 0.5, x, yb - wallH, 1, wallH);
  }
  for (let y = apex; y < -wallH + ry; y++) {
    let hw;
    if (y < -wallH) hw = (Re * (y + 0.5 - apex)) / coneH;
    else { const f = (y + 0.5 + wallH) / (ry + 0.5); hw = f < 1 ? Re * Math.sqrt(1 - f * f) : 0; }
    const xa = Math.round(-hw), xb = Math.round(hw), sp = Math.round(-hw * 0.1);
    if (xb <= xa) continue;
    px(g, thatch ? 0.5 : 1, xa, y, sp - xa, 1);
    px(g, thatch ? 0.25 : 0.375, sp, y, xb - sp, 1);
    if (thatch) px(g, 1, xa, y, 1, 1);
  }
  if (thatch) {
    // courses of thatch round the cone
    for (const f of [0.4, 0.7, 1]) for (let x = -R; x <= R; x++) {
      const w = Re * f;
      if (Math.abs(x) < w && (x & 1)) px(g, 0, x, apex + coneH * f + ry * f * Math.sqrt(1 - (x / w) ** 2) - 1, 1, 1);
    }
  } else {
    for (const a of [-1.1, -0.6, -0.1, 0.45, 1.0]) ln(g, 0, 0, apex + 2, Re * Math.sin(a), -wallH + (ry + 0.5) * Math.cos(a) - 1);
    // a scalloped valance under the eave
    for (let x = -R; x <= R; x++) {
      const y = -wallH + Math.round((ry + 0.5) * Math.sqrt(Math.max(0, 1 - (x / Re) ** 2)));
      px(g, 0, x, y, 1, 1);
      if ((x + R) % 4 < 2) px(g, x < -R * 0.15 ? 0 : 1, x, y + 1, 1, 1);
    }
  }
  if (flap) px(g, 0, -4, Math.round(ry * 0.95) - wallH + 1, 3, wallH - 1);
  px(g, 1, 0, apex - 3, 1, 3);
}

function paintHut(g, { a = 0.72, b = 0.55, wall = 13, roof = 14, along = 'x', chimney = true, barn = false } = {}) {
  const e = 0.1, zr = wall + roof;
  box(g, MI, -a, -b, a, b, 0, wall, [0, 1, 0.31]);
  if (along === 'x') {
    // the ridge runs down-right: the big slope of thatch faces the viewer's left
    const e0 = P(-a - e, b + e, wall - 2), e1 = P(a + e, b + e, wall - 2), r0 = P(-a - e, 0, zr), r1 = P(a + e, 0, zr);
    poly(g, [P(a, -b, wall), P(a, b, wall), P(a, 0, zr)], T(0.31));
    poly(g, [e0, e1, r1, r0], T(0.5));
    lnP(g, 1, r0, r1);
    lnP(g, 1, [e0[0], e0[1] - 1], [e1[0], e1[1] - 1]);
    lnP(g, 0, e0, e1);
    lnP(g, 1, r1, [e1[0], e1[1] - 1]);
    for (const f of [0.36, 0.68]) lnP(g, 0, mix(e0, r0, f), mix(e1, r1, f), 2, 2);
    const d = P(barn ? 0.2 : -0.25, b, 0);
    px(g, 0, d[0] - 2, d[1] - 9, barn ? 8 : 4, 9);
    if (!barn) { const w = P(0.3, b, 6); px(g, 0, w[0] - 1, w[1] - 3, 3, 3); }
    else { const w = P(-0.6, b, 7); px(g, 0, w[0] - 1, w[1] - 2, 2, 2); }
    const w2 = P(a, -0.05, 6);
    px(g, 1, w2[0], w2[1] - 3, 2, 3);
  } else {
    // the ridge runs down-left: a white gable end with the door in it
    const e0 = P(a + e, -b - e, wall - 2), e1 = P(a + e, b + e, wall - 2), r0 = P(0, -b - e, zr), r1 = P(0, b + e, zr);
    poly(g, [P(-a, b, wall), P(a, b, wall), P(0, b, zr)], T(1));
    poly(g, [e0, e1, r1, r0], T(0.31));
    lnP(g, 1, r0, r1);
    lnP(g, 0, r1, e1);
    lnP(g, 0, [r1[0] - 1, r1[1] + 1], P(-a - e, b + e, wall - 2));
    for (const f of [0.36, 0.68]) lnP(g, 0, mix(e0, r0, f), mix(e1, r1, f), 2, 2);
    lnP(g, 0, P(-a, b, wall), P(a, b, wall), 3, 1);
    const d = P(0.05, b, 0);
    px(g, 0, d[0] - 2, d[1] - 9, 4, 9);
    const w = P(0, b, wall + 4);
    px(g, 0, w[0] - 1, w[1] - 3, 2, 3);
    const w2 = P(a, 0.1, 6);
    px(g, 1, w2[0], w2[1] - 3, 2, 3);
  }
  if (chimney) {
    const c = along === 'x' ? P(a * 0.45, 0, zr) : P(0, -b * 0.35, zr);
    px(g, 1, c[0] - 1, c[1] - 5, 2, 6);
    px(g, 0.5, c[0] + 1, c[1] - 5, 2, 6);
    px(g, 0, c[0] - 1, c[1] - 6, 4, 1);
  }
}

function paintMill(g) {
  const h = 40, wb = 10, wt = 6.5;
  for (let y = -h; y < 4; y++) {
    let hw = wb + (wt - wb) * Math.min(1, -y / h);
    if (y >= 0) hw *= Math.sqrt(1 - ((y + 0.5) / 4.4) ** 2);
    const xa = Math.round(-hw), xb = Math.round(hw), sp = Math.round(hw * 0.15);
    px(g, 1, xa, y, sp - xa, 1);
    px(g, 0.5, sp, y, xb - sp, 1);
  }
  px(g, 0, -5, -8, 4, 9);
  px(g, 0, -3, -24, 2, 4);
  px(g, 0, 3, -17, 2, 3);
  px(g, 0, -2, -34, 2, 3);
  // the gallery the miller turns the cap from
  for (let x = -11; x <= 11; x++) {
    const y = -12 + Math.round(2.4 * Math.sqrt(1 - (x / 11.5) ** 2));
    px(g, 0, x, y, 1, 1);
    px(g, 1, x, y - 3, 1, x % 3 === 0 ? 3 : 1);
  }
  px(g, 0, -7, -h + 1, 14, 1);
  for (let y = -h - 9; y < -h; y++) {
    const hw = ((wt + 2.5) * (y + 0.5 + h + 9)) / 9, xa = Math.round(-hw), xb = Math.round(hw);
    px(g, 0.25, xa, y, xb - xa, 1);
    px(g, 1, xa, y, Math.max(1, Math.round((xb - xa) * 0.35)), 1);
  }
  px(g, 1, 0, -h - 11, 1, 2);
}

function paintPostMill(g) {
  const q = 0.36;
  ln(g, 1, -10, 0, 0, -13); ln(g, 1, 10, -1, 0, -13); ln(g, 1, 0, 3, 0, -13);
  ln(g, 1, -10, 0, 0, 3); ln(g, 1, 0, 3, 10, -1);
  lnP(g, 1, P(q, -q, 12), P(1.1, -1.0, 0));
  box(g, MI, -q, -q, q, q, 11, 20, [0, 1, 0.5]);
  poly(g, [P(q + 0.05, -q - 0.05, 30), P(q + 0.05, q + 0.05, 30), P(0, q + 0.05, 41), P(0, -q - 0.05, 41)], T(0.31));
  poly(g, [P(-q, q, 31), P(q, q, 31), P(0, q, 41)], T(1));
  lnP(g, 0, P(-q - 0.05, q + 0.05, 30.5), P(q + 0.05, q + 0.05, 30.5));
  lnP(g, 1, P(0, q + 0.05, 41), P(0, -q - 0.05, 41));
  for (const u of [-0.18, 0.02, 0.22]) lnP(g, 0, P(u, q, 12), P(u, q, 30), 2, 2);
  const w = P(q, 0, 25);
  px(g, 0, w[0] - 1, w[1], 2, 3);
}

function paintSails(g, ang, R, squash) {
  // four blades, each a white lath frame four pixels wide with black between the laths: they read as sails, not as wires
  for (let k = 0; k < 4; k++) {
    const a = ang + (k * Math.PI) / 2, cx = Math.cos(a) * squash, cy = Math.sin(a), nx = -Math.sin(a) * squash, ny = Math.cos(a), w = 4.4;
    const at = (f, o) => [cx * R * f + nx * o, cy * R * f + ny * o];
    poly(g, [at(0.26, 0), at(1, 0), at(1, w), at(0.26, w)], T(1));
    for (let f = 0.26 + 4.2 / R; f < 0.99; f += 4.2 / R) lnP(g, 0, at(f, 1.2), at(f, w - 0.6));
    lnP(g, 1, [0, 0], at(1, 0));
    lnP(g, 1, at(0.26, 0.6), at(1, 0.6));
  }
  px(g, 1, -1, -1, 3, 3);
  px(g, 0, 0, 0, 1, 1);
}

/** A waterwheel on a wall that runs down-left, round (0, 0). */
function paintWheel(g, ang, R) {
  const pt = (a, r) => [-Math.cos(a) * r * 0.71, -Math.sin(a) * r + Math.cos(a) * r * 0.355];
  for (let k = 0; k < 24; k++) lnP(g, 1, pt((k / 24) * Math.PI * 2, R), pt(((k + 1) / 24) * Math.PI * 2, R));
  for (let k = 0; k < 8; k++) {
    const a = ang + (k * Math.PI) / 4;
    lnP(g, 1, pt(a, 1), pt(a, R));
    const tip = pt(a, R + 1.5);
    px(g, 1, tip[0], tip[1], 1, 1);
  }
  px(g, 0, -1, -1, 2, 2);
}

function paintBoat(g, mast, flip) {
  const dir = flip ? -1 : 1, slope = 0.3 * dir;
  for (let x = -11; x <= 11; x++) {
    const f = Math.abs(x) / 11, top = Math.round(x * slope) - 7 - Math.round(2 * f * f * f);
    const deep = f > 0.9 ? 3 : f > 0.7 ? 5 : 6;
    px(g, 1, x, top, 1, deep + Math.round(2 * f * f * f));
    if (f < 0.85) px(g, 0, x, top + 2, 1, 1);
  }
  if (mast) {
    px(g, 1, -1, -30, 1, 23);
    px(g, 1, 0, -30, 3, 2);
    // a small sail, half brailed up
    for (let k = 0; k < 11; k++) {
      const w = Math.round(1 + k * 0.75);
      px(g, 1, 1, -27 + k, w, 1);
      if (k % 4 === 3) px(g, 0, 1, -27 + k, w, 1);
    }
    px(g, 1, 1, -16, 10, 1);
  } else {
    ln(g, 1, -7, Math.round(-7 * slope) - 9, 5, Math.round(5 * slope) - 13);
    px(g, 1, -2, -12, 5, 4);
    px(g, 0, -1, -10, 3, 1);
  }
}

function paintWell(g) {
  for (let x = -5; x < 5; x++) {
    const yb = Math.round(2.5 * Math.sqrt(1 - ((x + 0.5) / 5) ** 2));
    px(g, x < -1 ? 1 : 0.5, x, yb - 6, 1, 6);
  }
  disc(g, 0, 0, -6, 4, 1.8);
  px(g, 1, -5, -17, 1, 12); px(g, 1, 4, -17, 1, 12);
  ln(g, 1, -7, -16, 0, -20); ln(g, 1, 0, -20, 6, -16);
  px(g, 1, 0, -17, 1, 7);
}

function paintStakes(g, s) {
  const dir = s ? -1 : 1;
  for (let k = -3; k <= 3; k++) {
    const x = k * 4 * dir, y = Math.round(k * 2);
    px(g, 1, x, y - 11, 1, 11);
    px(g, 0.5, x + 1, y - 9, 1, 9);
  }
  ln(g, 1, -12 * dir, -11, 12 * dir, 1, 1, 1);
}

function paintRack(g, nets) {
  px(g, 1, -8, -12, 1, 12); px(g, 1, 8, -11, 1, 12);
  ln(g, 1, -8, -11, 8, -10);
  if (nets) {
    for (let x = -7; x < 8; x++) for (let y = -9; y < -1; y++) if ((x + y) & 1) px(g, 1, x, y + Math.round(Math.abs(x) * 0.15), 1, 1);
  } else {
    ln(g, 1, -4, 1, -3, -16); ln(g, 1, 1, 1, 1, -16); ln(g, 1, 5, 1, 4, -15);
    px(g, 1, -4, -17, 3, 1); px(g, 1, 0, -17, 3, 1);
  }
}

function paintCrate(g) {
  box(g, MI, -0.24, -0.24, 0.24, 0.24, 0, 8, [1, 1, 0.5]);
  lnP(g, 0, P(-0.24, 0.24, 7), P(0.24, 0.24, 1));
  lnP(g, 0, P(-0.24, 0.24, 1), P(0.24, 0.24, 7));
}

function paintBarrel(g) {
  px(g, 1, -3, -9, 3, 9); px(g, 0.5, 0, -9, 3, 9);
  px(g, 0, -3, -6, 6, 1); px(g, 0, -3, -3, 6, 1);
  px(g, 1, -2, -10, 4, 1);
}

function paintTripod(g) {
  ln(g, 1, -6, 0, 0, -13); ln(g, 1, 6, 0, 0, -13); ln(g, 1, 0, -13, 0, -7);
  px(g, 1, -3, -7, 6, 3); px(g, 0.5, 0, -7, 3, 3);
  px(g, 1, -4, 0, 8, 1);
}

/** A row of pointed stakes running down-right: the camp's palisade. */
function paintPalisade(g, n) {
  for (let k = 0; k < n; k++) {
    const x = Math.round((k - (n - 1) / 2) * 4.4), y = Math.round(x * 0.5), tall = 13 + ((k * 5) % 3);
    px(g, 1, x - 1, y - tall, 2, tall);
    px(g, 0.5, x + 1, y - tall + 1, 2, tall - 1);
    px(g, 1, x, y - tall - 2, 1, 2);
    px(g, 0, x - 1, y - 5, 4, 1);
  }
  const x0 = Math.round(-(n - 1) * 2.2), x1 = Math.round((n - 1) * 2.2);
  ln(g, 1, x0, Math.round(x0 * 0.5) - 8, x1, Math.round(x1 * 0.5) - 8, 3, 1);
}

/** A baggage wagon: a boarded box on two spoked wheels, its shafts on the ground. */
function paintWagon(g, flip) {
  const d = flip ? -1 : 1;
  const wheel = (cx, cy, r) => {
    for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; px(g, 1, cx + Math.round(Math.cos(a) * r * 0.8), cy + Math.round(Math.sin(a) * r), 1, 1); }
    px(g, 1, cx, cy - r, 1, 2 * r); px(g, 1, cx - Math.round(r * 0.8), cy, Math.round(r * 1.6), 1);
  };
  wheel(8 * d, -6 + 2 * d, 5);
  box(g, MI, -0.5, -0.24, 0.5, 0.24, 6, 7, [0.5, 1, 0.31]);
  for (const u of [-0.25, 0, 0.25]) lnP(g, 0, P(u, 0.24, 6), P(u, 0.24, 13));
  lnP(g, 0, P(-0.5, 0.24, 10), P(0.5, 0.24, 10), 2, 1);
  wheel(-8 * d, -5 - 2 * d, 5);
  ln(g, 1, 14 * d, 1, 22 * d, 6);
  // a load under a sheet
  for (let x = -9; x <= 9; x++) { const hh = Math.round(4 * Math.sqrt(1 - (x / 10) ** 2)); px(g, x < -2 ? 1 : 0.5, x, -15 + Math.round(x * 0.5) - hh, 1, hh); }
}

/** Two horses tethered to a rail, heads down. Scenery: small, still, and never drawn bright. */
function paintHorseLine(g) {
  px(g, 1, -15, -11, 1, 11); px(g, 1, 15, -4, 1, 11);
  ln(g, 1, -15, -9, 15, -2);
  const horse = (x, y) => {
    px(g, 1, x - 6, y - 9, 11, 4);           // barrel
    px(g, 1, x - 6, y - 5, 1, 5); px(g, 1, x - 4, y - 5, 1, 5); px(g, 1, x + 2, y - 5, 1, 5); px(g, 1, x + 4, y - 5, 1, 5);
    px(g, 1, x + 4, y - 11, 3, 3);           // neck
    px(g, 1, x + 6, y - 9, 2, 5);            // head, down at the rail
    px(g, 1, x - 8, y - 9, 2, 1); px(g, 1, x - 8, y - 8, 1, 4); // tail
    px(g, 0, x - 1, y - 9, 3, 2);            // a blanket
  };
  horse(-6, 2); horse(6, 7);
}

/** Give everything that was drawn a black edge one pixel wide, so it stands off whatever is behind it. */
function halo(g, w, h) {
  const im = g.getImageData(0, 0, w, h), d = im.data, on = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) on[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (on[i]) { d[i * 4 + 3] = 255; continue; }
    const edge = (x > 0 && on[i - 1]) || (x < w - 1 && on[i + 1]) || (y > 0 && on[i - w]) || (y < h - 1 && on[i + w]);
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 0;
    d[i * 4 + 3] = edge ? 255 : 0;
  }
  g.putImageData(im, 0, 0);
}

/**
 * Take a freshly painted sprite down in tone: lit faces to a quarter dither, everything else
 * to a quarter of what it was, and only the pixels on a lit edge (nothing bright to their left
 * or above them) stay white. So a hut, a tent or a tree crown is a rim of light round a quiet grey,
 * and the only solid white masses on the stage are the castles and the figures.
 */
function dim(g, w, h) {
  const im = g.getImageData(0, 0, w, h), d = im.data, v = new Float32Array(w * h).fill(-1);
  for (let i = 0; i < w * h; i++) if (d[i * 4 + 3] > 127) v[i] = d[i * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (v[i] <= 0) continue;
    let level;
    if (v[i] > 0.9) {
      const leftDark = x === 0 || v[i - 1] < 0.1, topDark = y === 0 || v[i - w] < 0.1;
      level = leftDark || topDark ? 16 : 4;
    } else level = Math.max(1, Math.floor(v[i] * 4 + 0.5));
    const c = level >= 16 ? 255 : Math.round((level / 16) * 255);
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = c;
  }
  g.putImageData(im, 0, 0);
}

const TREES = { oak: paintOak, pine: paintPine, birch: paintBirch, snag: paintSnag, apple: paintApple };
const WIND_FRAMES = 16, WHEEL_FRAMES = 6;

// ----------------------------------------------------------------- the ground

function paintField(g, tr, f, L) {
  const { sx0, sy0 } = tr.rect, odd = tr.index % 2 === 1;
  const open = (lx, ly) => ly >= 1 && L.hard(lx, ly) >= 9 && !tr.wet(lx + 1, ly) && !(lx < 152 && ly < 46);
  const dot = (lx, ly, v = 1, w = 1, h = 1) => { lx = Math.round(lx); ly = Math.round(ly); if (open(lx, ly)) px(g, v, sx0 + lx, sy0 + ly, w, h); };
  const run = (u0, v0, u1, v1, on, off, v = 1) => {
    const n = Math.ceil(Math.max(Math.abs(u1 - u0), Math.abs(v1 - v0)) * 15);
    for (let k = 0; k <= n; k++) {
      if (off && k % (on + off) >= on) continue;
      const [x, y] = fieldPoint(f, u0 + ((u1 - u0) * k) / n, v0 + ((v1 - v0) * k) / n);
      dot(x, y, v);
    }
  };
  if (f.kind === 'furrow-x') for (let v = 0.15, k = 0; v < f.b; v += 0.3, k++) run(0.1 + (k & 1) * 0.1, v, f.a - 0.1, v, 3, 4);
  else if (f.kind === 'furrow-y') for (let u = 0.15, k = 0; u < f.a; u += 0.3, k++) run(u, 0.1 + (k & 1) * 0.1, u, f.b - 0.1, 3, 4);
  else if (f.kind === 'dots' || f.kind === 'orchard') {
    const step = f.kind === 'dots' ? 0.36 : 0.45;
    for (let u = 0.15, k = 0; u < f.a; u += step, k++) for (let v = 0.15 + (k & 1) * step * 0.5; v < f.b; v += step) { const [x, y] = fieldPoint(f, u, v); dot(x, y); }
  } else if (f.kind === 'wheat') {
    // stubble and stooks
    for (let u = 0.2, k = 0; u < f.a; u += 0.2, k++) for (let v = 0.2 + (k & 1) * 0.1; v < f.b; v += 0.2) { if ((k * 7 + Math.round(v * 10)) % 5 === 0) { const [x, y] = fieldPoint(f, u, v); dot(x, y); } }
    for (let u = 0.35; u < f.a; u += 0.6) for (let v = 0.4; v < f.b; v += 0.8) {
      const [x, y] = fieldPoint(f, u, v);
      dot(x, y - 5, 1, 1, 5); dot(x - 1, y - 3, 1, 1, 3); dot(x + 1, y - 3, 1, 1, 3); dot(x - 2, y - 1, 1, 1, 1); dot(x + 2, y - 1, 1, 1, 1);
    }
  } else if (f.kind === 'vines') {
    for (let v = 0.2; v < f.b; v += 0.5) {
      run(0.1, v, f.a - 0.1, v, 1, 3, 0.5);
      for (let u = 0.15; u < f.a; u += 0.33) { const [x, y] = fieldPoint(f, u, v); dot(x, y - 3, 1, 1, 3); dot(x + 1, y - 3, 1, 1, 1); }
    }
  }
  // the fence round it: a dotted rail and a post now and then
  const edge = (u0, v0, u1, v1) => {
    run(u0, v0, u1, v1, 1, 3);
    const n = Math.max(1, Math.round(Math.max(Math.abs(u1 - u0), Math.abs(v1 - v0)) / 0.6));
    for (let k = 0; k <= n; k++) { const [x, y] = fieldPoint(f, u0 + ((u1 - u0) * k) / n, v0 + ((v1 - v0) * k) / n); dot(x, y - 3, 1, 1, 3); }
  };
  edge(0, 0, f.a, 0); edge(f.a, 0, f.a, f.b); edge(f.a, f.b, 0, f.b); edge(0, f.b, 0, 0);
}

function paintGround(g, board, L) {
  const iso = makeIso(board.iso);
  g.fillStyle = '#000';
  g.fillRect(0, 0, board.width, board.height);
  for (const tr of L.territories) {
    const { sx0, sy0 } = tr.rect, i = tr.index, odd = i % 2 === 1, t = board.territories[i];
    const dot = (lx, ly, v = 1, w = 1, h = 1) => px(g, v, sx0 + lx, sy0 + ly, w, h);

    // meadow: thicker the further from where anyone walks
    for (let cy = 0; cy < TH; cy += 5) for (let cx = 0; cx < TW; cx += 6) {
      const lx = cx + Math.floor(hash2(cx + i * 977, cy) * 6), ly = cy + Math.floor(hash2(cy + 31, cx + i * 131) * 5);
      const d = L.hard(lx, ly);
      if (d < 9 || tr.wet(lx, ly) || tr.inField(lx, ly)) continue;
      let p = 0.03 + Math.min(1, (d - 9) / 50) * 0.2;
      if (lx < 154 && ly < 48) p *= 0.3;
      const c = hash2(cx * 7 + i, cy * 3 + 5);
      if (c > p) continue;
      const kind = c / p;
      if (kind < 0.5) dot(lx, ly);
      else if (kind < 0.8) dot(lx, ly - 1, 1, 1, 2);
      else { dot(lx - 1, ly - 1); dot(lx, ly); dot(lx + 1, ly - 1); }
    }

    for (const f of tr.fields) paintField(g, tr, f, L);

    // the ridge along the top: a crest line with hachures hanging from it
    for (let x = 153; x < 452; x++) {
      const yc = 8 + 3 * Math.sin(x * 0.043 + i * 1.7) + 1.5 * Math.sin(x * 0.13 + i * 2.9);
      if (hash2(x, i + 40) > 0.18) dot(x, yc);
      if (x % 3 === 0) { const len = 2 + Math.floor(hash2(x, i + 41) * 6); for (let k = 2; k < 2 + len; k += 2) dot(x + ((k >> 1) & 1), yc + k); }
      const y2 = 24 + 2.5 * Math.sin(x * 0.06 + i) + 1.5 * Math.sin(x * 0.17 + i * 3);
      if (Math.sin(x * 0.031 + i * 2.2) > 0.25 && (x < 186 || x > 294)) {
        if (hash2(x, i + 42) > 0.3) dot(x, y2);
        if (x % 4 === 0) dot(x, y2 + 2, 1, 1, 1 + Math.floor(hash2(x, i + 43) * 3));
      }
    }

    // the village road: two dotted kerbs with black between, pebbles here and there
    const road = t.road.map((p) => iso.toScreen(p.x, p.y)).map(([x, y]) => [x - sx0, y - sy0]);
    const lead = odd ? [[8, 245], [16, 247]] : [[-12, 262], [8, 256]];
    const line = [...lead, ...road];
    for (const side of [-1, 1]) {
      let k = 0;
      for (let j = 1; j < line.length; j++) {
        const a = line[j - 1], b = line[j], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
        // across the road on the ground: half as far up and down as left and right
        const nx = (-dy / len) * 2, ny = dx / len / 2, nl = Math.hypot(nx, ny / 0.5) || 1;
        const ox = (nx / nl) * 9 * side, oy = (ny / nl) * 9 * side;
        for (let s = 0; s < len; s += 1, k++) {
          if (k % 5 > 1) continue;
          dot(a[0] + (dx * s) / len + ox, a[1] + (dy * s) / len + oy);
        }
      }
    }
    for (let j = 1; j < line.length; j++) {
      const a = line[j - 1], b = line[j];
      if (hash2(j, i + 7) < 0.3) dot(mix(a, b, 0.5)[0] + (hash2(j, i + 8) - 0.5) * 10, mix(a, b, 0.5)[1] + (hash2(j, i + 9) - 0.5) * 4);
    }

    for (const fl of tr.flats) {
      if (fl.kind === 'fence') {
        for (let j = 1; j < fl.pts.length; j++) {
          const a = fl.pts[j - 1], b = fl.pts[j], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
          for (let k = 0; k <= n; k++) {
            const [x, y] = mix(a, b, k / n);
            if (L.hard(x, y) < 4) continue;
            if (k % 2 === 0) dot(x, y - 2);
            if (k % 7 === 0) dot(x, y - 4, 1, 1, 4);
          }
        }
      } else if (fl.kind === 'fold') {
        const [cx, cy] = fl.at;
        for (let k = 0; k < 64; k++) {
          const a = (k / 64) * Math.PI * 2;
          if (k > 20 && k < 25) continue; // the gate
          dot(cx + Math.cos(a) * fl.rx, cy + Math.sin(a) * fl.ry - 1, 1, 1, k % 3 ? 2 : 3);
        }
        for (let k = 0; k < 6; k++) {
          const x = cx + (hash2(k, 90) - 0.5) * fl.rx * 1.3, y = cy + (hash2(k, 91) - 0.5) * fl.ry * 1.1;
          dot(x - 1, y - 2, 1, 3, 2); dot(x + 2, y - 3); dot(x - 1, y); dot(x + 1, y);
        }
      } else if (fl.kind === 'scree') {
        const [cx, cy] = fl.at;
        for (let k = 0; k < 36; k++) dot(cx + (hash2(k, 70) - 0.5) * 48, cy + (hash2(k, 71) - 0.5) * 26, 1, 1 + (k % 3 === 0 ? 1 : 0), 1);
        for (let k = 0; k < 9; k++) { const x = cx - 20 + k * 5, y = cy - 13 + (k % 3); dot(x, y, 1, 1, 2 + (k & 1)); }
      }
    }
  }
}

// ------------------------------------------------------------------ the river

/**
 * The water itself is black, like the battlefield: what says "river" is the
 * bank line and the ripples. A ripple is a short flat dash that appears,
 * slides downstream (faster in midstream) and goes again; each has a place of
 * its own, so the pattern never lines up into bands, and all of them are back
 * where they began after FRAMES frames.
 */
function paintRipples(g, k, f, H, ox) {
  g.fillStyle = T(1);
  for (let y0 = 3; y0 < H; y0 += 4) {
    const pick = hash2(y0, 60 + k);
    if (pick > 0.72) continue;
    const ly = y0 % TH, bl = bankLeft(ly, k, y0), br = bankRight(ly, k, y0), wide = br - bl;
    const u = 0.14 + 0.72 * hash2(y0, 61 + k), mid = 1 - (2 * u - 1) * (2 * u - 1);
    const age = mod(f / FRAMES + hash2(y0, 62 + k), 1);
    if (age > 0.7) continue;
    const len = age < 0.12 || age > 0.58 ? 2 : pick < 0.25 ? 5 : 3;
    const y = Math.round(y0 + age * (5 + 9 * mid));
    // where it has slid to the river may be narrower: stay off the banks
    const yl = y % TH, x = Math.round(Math.max(bankLeft(yl, k, y) + 3, Math.min(bankRight(yl, k, y) - 3 - len, bl + u * wide - len / 2)));
    g.fillRect(ox + x - RIVER_X0, y, len, 1);
    if (len === 5 && age > 0.2 && age < 0.5) g.fillRect(ox + x - RIVER_X0 + 2, y + 2, 2, 1);
  }
}

/** Banks, reeds, jetties and what crosses the river. x is local, y is stage pixels. */
function paintRiverDressing(g, k, board) {
  const H = board.height;
  for (let y = 0; y < H; y++) {
    const ly = y % TH, landing = ly > 112 && ly < 184;
    const bl = Math.floor(bankLeft(ly, k, y)), br = Math.ceil(bankRight(ly, k, y));
    // the shore: the near bank a white line with a dark gap behind it, the far one broken; a little sand on the land side
    px(g, 0, bl - 1, y, 3, 1); px(g, 0, br - 1, y, 3, 1);
    px(g, 1, bl, y);
    if (y % 5 < 3) px(g, 1, br, y);
    if (hash2(y, 18 + k) < (landing ? 0.5 : 0.2)) px(g, 1, bl - 2 - (hash2(y, 19) * (landing ? 5 : 2) | 0), y);
    if (hash2(y, 21 + k) < 0.12) px(g, 1, br + 2 + (hash2(y, 22) * 2 | 0), y);
    if (landing || ly > 232) continue; // the landing, the crossing
    // reeds standing in the shallows, a clump here and there
    for (const [side, salt] of [[1, 13], [-1, 14]]) {
      if (y % 13 !== (side > 0 ? 2 : 8) || hash2(y, salt + k) > 0.4) continue;
      const x0 = (side > 0 ? bl : br) + side * (2 + (hash2(y, salt + 40) * 3 | 0));
      for (let j = 0; j < 3; j++) {
        const hh = 3 + (hash2(y, salt + 20 + j) * 4 | 0), x = x0 + side * j * 2, yy = y - hh + (j === 1 ? -1 : 1);
        px(g, 0, x - 1, yy - 1, 3, hh + 2);
        px(g, 1, x, yy, 1, hh);
        if (j !== 1) px(g, 1, x + side, yy, 1, 2);
      }
    }
  }
  for (let half = 0; half < 2; half++) {
    const oy = half * TH, index = half * 2 + k;
    // the jetty at the landing
    {
      const A = [460, oy + 146], B = [476, oy + 154], w = [-2.4, 1.2], z = 2;
      poly(g, [[A[0] + w[0], A[1] + w[1] - z], [B[0] + w[0], B[1] + w[1] - z], [B[0] + w[0], B[1] + w[1] + 1], [A[0] + w[0], A[1] + w[1] + 1]], T(0.5));
      poly(g, [[A[0] - w[0], A[1] - w[1] - z], [B[0] - w[0], B[1] - w[1] - z], [B[0] + w[0], B[1] + w[1] - z], [A[0] + w[0], A[1] + w[1] - z]], T(1));
      for (let f = 0.15; f < 1; f += 0.2) { const p = mix(A, B, f); ln(g, 0, p[0] - w[0], p[1] - w[1] - z, p[0] + w[0], p[1] + w[1] - z); }
      for (const f of [0.35, 1]) { const p = mix(A, B, f); px(g, 1, p[0] + w[0], p[1] + w[1] - z - 2, 1, 6); px(g, 1, p[0] - w[0], p[1] - w[1] - z - 3, 1, 3); }
    }
    if (index === 0 || index === 2) {
      // a bridge to the next territory's village: timber above, stone below
      const stone = index === 2;
      const A = [449, oy + 263.5], B = [491, oy + 242.5], w = [3.6, 1.8], z = stone ? 6 : 4;
      const near = (f, zz) => { const p = mix(A, B, f); return [p[0] + w[0], p[1] + w[1] - zz]; };
      const farS = (f, zz) => { const p = mix(A, B, f); return [p[0] - w[0], p[1] - w[1] - zz]; };
      if (stone) {
        poly(g, [near(0, z + 3), near(1, z + 3), near(1, -1), near(0, -1)], T(1));
        for (const c of [0.36, 0.64]) for (let dx = -5; dx <= 5; dx++) {
          const p = near(c + dx / 42, 0), hh = Math.round(Math.sqrt(27 - dx * dx) * 0.95);
          px(g, 0, p[0], p[1] - hh + 1, 1, hh + 1);
        }
        poly(g, [farS(0, z), farS(1, z), near(1, z), near(0, z)], T(0.5));
        lnP(g, 1, farS(0, z + 3), farS(1, z + 3));
        lnP(g, 0.5, farS(0, z + 2), farS(1, z + 2), 1, 1);
        poly(g, [near(0, z + 3), near(1, z + 3), near(1, z + 2), near(0, z + 2)], T(1));
        lnP(g, 0, near(0, z), near(1, z), 3, 1);
        for (const f of [0.07, 0.5, 0.93]) { const p = near(f, z + 3); px(g, 1, p[0], p[1] - 2, 2, 2); }
      } else {
        // a black bed under everything, so the water does not show through the rails
        poly(g, [farS(0, z + 6), farS(1, z + 6), near(1, z - 3), near(0, z - 3)], T(0));
        for (const f of [0.3, 0.5, 0.7]) { const p = near(f, z - 2); px(g, 1, p[0], p[1], 1, 5); const q = farS(f, z - 2); px(g, 1, q[0], q[1] + 3, 1, 3); }
        poly(g, [farS(0, z), farS(1, z), near(1, z), near(0, z)], T(0.5));
        lnP(g, 1, near(0, z - 1), near(1, z - 1));
        lnP(g, 1, farS(0, z + 4), farS(1, z + 4));
        for (let f = 0; f < 1.01; f += 0.2) { const p = farS(f, z + 4); px(g, 1, p[0], p[1], 1, 4); }
        lnP(g, 0, near(0, z + 3), near(1, z + 3));
        lnP(g, 1, near(0, z + 4), near(1, z + 4));
        for (let f = 0; f < 1.01; f += 0.2) { const p = near(f, z + 4); px(g, 0, p[0] - 1, p[1], 3, 5); px(g, 1, p[0], p[1], 1, 5); }
      }
    } else if (index === 1) {
      // a ferry on a rope
      for (let x = 452; x < 492; x += 2) px(g, 1, x, oy + 247 + Math.round(Math.sin((x - 452) * 0.11) * 2));
      px(g, 1, 452, oy + 240, 1, 8);
      poly(g, [[462, oy + 252], [474, oy + 250], [478, oy + 255], [466, oy + 257]], T(1));
      ln(g, 0, 466, oy + 252, 470, oy + 257); ln(g, 0, 470, oy + 251, 474, oy + 256);
      px(g, 0.5, 466, oy + 257, 12, 1);
      px(g, 1, 470, oy + 244, 1, 8);
    } else {
      // a ford: stepping stones
      for (let j = 0; j < 7; j++) {
        const x = 456 + j * 5 + (j & 1), y = oy + 251 + Math.round(Math.sin(j * 1.3) * 2);
        disc(g, 0.5, x + 1, y + 1, 2.2, 1.6);
        disc(g, 1, x, y, 2.2, 1.5);
      }
    }
  }
}

function bakeRiver(mk, base, board, k) {
  const H = board.height, W = RIVER_W * FRAMES, c = mk(W, H), g = c.getContext('2d', { willReadFrequently: true });
  const x0 = k * TW + RIVER_X0, visible = Math.min(RIVER_W, board.width - x0);
  // banks, jetties and crossings are the same in every frame: paint them once
  const still = mk(RIVER_W, H), sg = still.getContext('2d', { willReadFrequently: true });
  sg.translate(-RIVER_X0, 0);
  paintRiverDressing(sg, k, board);
  g.fillStyle = T(0);
  for (let f = 0; f < FRAMES; f++) {
    g.drawImage(base, x0, 0, visible, H, f * RIVER_W, 0, visible, H);
    for (let y = 0; y < H; y++) {
      const ly = y % TH, xa = Math.floor(bankLeft(ly, k, y)) + 1, xb = Math.min(RIVER_X0 + visible, Math.ceil(bankRight(ly, k, y)));
      if (xb > xa) g.fillRect(f * RIVER_W + xa - RIVER_X0, y, xb - xa, 1);
    }
    g.save();
    g.beginPath();
    g.rect(f * RIVER_W, 0, visible, H);
    g.clip();
    paintRipples(g, k, f, H, f * RIVER_W);
    g.restore();
    g.fillStyle = T(0);
  }
  for (let f = 0; f < FRAMES; f++) g.drawImage(still, 0, 0, visible, H, f * RIVER_W, 0, visible, H);
  return { c, x: x0, visible };
}

// ---------------------------------------------------------------------- world

// The stage's dither pattern (createStage of draw.js): a tone v lights the cells whose number is below 16 v.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// wings up, level, down: seven pixels across, so a bird is a bird from the back of the room
const BIRD = [
  [[-3, -2], [-2, -1], [-1, 0], [0, 0], [1, 0], [2, -1], [3, -2]],
  [[-3, 0], [-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0], [3, 0], [0, 1]],
  [[-3, 1], [-2, 1], [-1, 0], [0, -1], [1, 0], [2, 1], [3, 1]],
];

/**
 * Bake the world for a board (buildBoard of board.js).
 *   keepClear     the show's visitors, [{ unit, id, bodies? }]; see the top of this file
 *   createCanvas  (w, h) -> canvas, for where there is no document
 */
export function createWorld(board, { keepClear = [], createCanvas } = {}) {
  const mk = createCanvas || ((w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; });
  const iso = makeIso(board.iso), W = board.width, H = board.height;
  const L = layoutWorld(board, { keepClear });

  const base = mk(W, H);
  paintGround(base.getContext('2d', { willReadFrequently: true }), board, L);
  const rivers = [0, 1].map((k) => bakeRiver(mk, base, board, k));

  const sprites = new Map();
  const sprite = (key, w, h, ax, ay, paint, bright = false) => {
    let s = sprites.get(key);
    if (!s) {
      const c = mk(w, h), g = c.getContext('2d', { willReadFrequently: true });
      g.translate(ax, ay);
      paint(g);
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (!bright) dim(g, w, h);
      halo(g, w, h);
      sprites.set(key, (s = { c, ax, ay }));
    }
    return s;
  };
  const sails = (key, R, squash) => Array.from({ length: WIND_FRAMES }, (_, f) => sprite(`${key}:${f}`, 2 * R + 14, 2 * R + 14, R + 7, R + 7, (g) => paintSails(g, ((f / WIND_FRAMES) * Math.PI) / 2, R, squash), true));
  const wheel = Array.from({ length: WHEEL_FRAMES }, (_, f) => sprite(`wheel:${f}`, 30, 36, 15, 18, (g) => paintWheel(g, ((f / WHEEL_FRAMES) * Math.PI) / 4, 12)));

  let now = 0;
  const list = [];
  const keyAt = (sx, sy) => { const [x, y] = iso.toTile(sx, sy); return depthKey(x, y); };
  const still = (s, sx, sy) => { const x = sx - s.ax, y = sy - s.ay, c = s.c; return (ctx) => ctx.drawImage(c, x, y); };
  const white = T(1), black = T(0);
  const flag = (ctx, x, y, len, tall, phase) => {
    ctx.fillStyle = white;
    for (let c = 0; c < len; c++) {
      const dy = Math.round(Math.sin(now * 5.2 - c * 0.8 + phase) * (c / len) * 1.7);
      ctx.fillRect(x + c, y + dy, 1, c > len - 3 ? tall - 1 : tall);
    }
  };

  for (const tr of L.territories) {
    for (const th of tr.things) {
      const sx = tr.rect.sx0 + th.lx, sy = tr.rect.sy0 + th.ly, v = th.v | 0;
      let draw;
      switch (th.type) {
        case 'tree': {
          const paint = TREES[th.sp], seed = seedOf(`${th.sp}${v}`);
          draw = still(sprite(`tree:${th.sp}:${v}:${th.h}`, 52, th.h + 12, 26, th.h + 8, (g) => paint(g, seed, th.h)), sx, sy);
          break;
        }
        case 'bush': draw = still(sprite(`bush:${v & 1}:${th.h}`, 30, 24, 15, 20, (g) => paintBush(g, v, th.h)), sx, sy); break;
        case 'rock': draw = still(sprite(`rock:${v % 5}:${th.s}`, 30, 22, 15, 18, (g) => paintRock(g, v % 5, th.s)), sx, sy); break;
        case 'stone': draw = still(sprite(`stone:${v % 6}:${th.h}`, 14, 30, 7, 26, (g) => paintStone(g, v, th.h)), sx, sy); break;
        case 'hay': draw = still(sprite('hay', 20, 26, 10, 21, paintHay), sx, sy); break;
        case 'well': draw = still(sprite('well', 20, 30, 10, 24, paintWell), sx, sy); break;
        case 'stakes': draw = still(sprite(`stakes:${v}`, 32, 30, 16, 20, (g) => paintStakes(g, v)), sx, sy); break;
        case 'rack': draw = still(sprite(`rack:${th.nets ? 1 : 0}`, 22, 26, 11, 21, (g) => paintRack(g, th.nets)), sx, sy); break;
        case 'crate': draw = still(sprite('crate', 18, 20, 9, 14, paintCrate), sx, sy); break;
        case 'palisade': draw = still(sprite(`palisade:${th.n}`, th.n * 5 + 12, th.n * 3 + 30, Math.round(th.n * 2.5) + 6, Math.round(th.n * 1.5) + 22, (g) => paintPalisade(g, th.n)), sx, sy); break;
        case 'wagon': draw = still(sprite(`wagon:${v & 1}`, 56, 40, 28, 30, (g) => paintWagon(g, v & 1)), sx, sy); break;
        case 'horseline': draw = still(sprite('horseline', 40, 34, 20, 20, paintHorseLine), sx, sy); break;
        case 'barrel': draw = still(sprite('barrel', 10, 16, 5, 13, paintBarrel), sx, sy); break;
        case 'hut': {
          const k = th.kind;
          const s = k === 'round'
            ? sprite('hut:round', 32, 40, 16, 30, (g) => paintRound(g, 12, 8, 15, { thatch: true }))
            : k === 'long'
              ? sprite('hut:long', 60, 58, 30, 44, (g) => paintHut(g, { a: 1.0, along: 'x', barn: true, chimney: false }))
              : sprite(`hut:${k}`, 52, 56, 26, 43, (g) => paintHut(g, { along: k }));
          draw = still(s, sx, sy);
          break;
        }
        case 'tent': {
          const k = th.kind, phase = v * 0.7;
          const s = k === 'pav' ? sprite('tent:pav', 42, 56, 21, 44, (g) => paintRound(g, 17, 10, 24))
            : k === 'bell' ? sprite('tent:bell', 36, 48, 18, 38, (g) => paintRound(g, 14, 8, 20))
              : sprite(`tent:${k}`, 52, 52, 26, 38, (g) => paintTentA(g, k === 'ax' ? 'x' : 'y'));
          const body = still(s, sx, sy);
          const top = k === 'pav' ? 37 : k === 'bell' ? 31 : 0;
          draw = top ? (ctx) => { body(ctx); flag(ctx, sx + 1, sy - top, k === 'pav' ? 9 : 6, k === 'pav' ? 4 : 3, phase); } : body;
          break;
        }
        case 'banner': {
          const phase = v * 1.3;
          draw = (ctx) => {
            ctx.fillStyle = black;
            ctx.fillRect(sx - 1, sy - 35, 3, 35);
            ctx.fillStyle = white;
            ctx.fillRect(sx, sy - 34, 1, 34);
            ctx.fillRect(sx - 1, sy - 36, 3, 2);
            flag(ctx, sx + 1, sy - 33, 13, 8, phase);
          };
          break;
        }
        case 'torch': {
          const phase = v * 2.1;
          draw = (ctx) => {
            ctx.fillStyle = white;
            ctx.fillRect(sx, sy - 13, 1, 13);
            ctx.fillRect(sx - 1, sy - 15, 3, 2);
            const hh = 2 + Math.round(1.6 + 1.4 * Math.sin(now * 13 + phase) + 0.8 * Math.sin(now * 23.7 + phase));
            ctx.fillRect(sx + (Math.sin(now * 7 + phase) > 0 ? 0 : -1), sy - 15 - hh, 2, hh);
          };
          break;
        }
        case 'fire': {
          const body = still(sprite('tripod', 18, 20, 9, 16, paintTripod), sx, sy);
          draw = (ctx) => {
            body(ctx);
            ctx.fillStyle = white;
            for (let c = -3; c <= 3; c++) {
              const hh = Math.max(1, Math.round(6.2 - Math.abs(c) * 1.5 + 2.2 * Math.sin(now * 11 + c * 2.1) + 1.3 * Math.sin(now * 17.3 + c)));
              ctx.fillRect(sx + c, sy - hh, 1, hh);
            }
            ctx.fillStyle = black;
            ctx.fillRect(sx, sy - 2, 1, 2);
            ctx.fillStyle = white;
            for (let k = 0; k < 3; k++) {
              const u = mod(now * 1.3 + k * 0.37, 1);
              ctx.fillRect(sx + Math.round(Math.sin(now * 3 + k * 2) * 4), sy - 9 - Math.round(u * 14), 1, 1);
            }
          };
          break;
        }
        case 'mill': {
          // the sails turn behind the tower, so its outline stays whole
          const body = still(sprite('mill', 32, 62, 16, 54, paintMill), sx, sy), fr = sails('sails', 23, 0.9);
          draw = (ctx) => { const s = fr[mod(Math.floor(now * 5), WIND_FRAMES)]; ctx.drawImage(s.c, sx + 3 - s.ax, sy - 44 - s.ay); body(ctx); };
          break;
        }
        case 'postmill': {
          const body = still(sprite('postmill', 46, 60, 21, 52, paintPostMill), sx, sy), fr = sails('sails-post', 24, 0.85);
          draw = (ctx) => { const s = fr[mod(Math.floor(now * 3.6 + 5), WIND_FRAMES)]; ctx.drawImage(s.c, sx + 6 - s.ax, sy - 32 - s.ay); body(ctx); };
          break;
        }
        case 'watermill': {
          const body = still(sprite('hut:mill', 52, 58, 26, 45, (g) => paintHut(g, { along: 'y', wall: 15, roof: 14, chimney: false })), sx, sy);
          draw = (ctx) => {
            body(ctx);
            const s = wheel[mod(Math.floor(now * 5), WHEEL_FRAMES)];
            ctx.drawImage(s.c, sx + 14 - s.ax, sy - 4 - s.ay);
            ctx.fillStyle = white;
            const u = mod(Math.floor(now * 6), 3);
            ctx.fillRect(sx + 11 + u * 2, sy + 9, 2, 1);
            ctx.fillRect(sx + 17 - u, sy + 11 + (u & 1), 2, 1);
            ctx.fillRect(sx + 8 + u, sy + 12, 1, 1);
          };
          break;
        }
        case 'boat': {
          const s = sprite(`boat:${th.mast ? 1 : 0}:${th.flip ? 1 : 0}`, 30, 48, 15, 34, (g) => paintBoat(g, th.mast, th.flip));
          const phase = v * 1.9, x = sx - s.ax, y = sy - s.ay, c = s.c;
          draw = (ctx) => ctx.drawImage(c, x, y + (Math.sin(now * 1.4 + phase) > 0.3 ? 1 : 0));
          break;
        }
        default: continue;
      }
      list.push({ key: keyAt(sx, sy), draw });
    }
  }

  // smoke and birds
  const puffs = new Map();
  /** A round puff of radius r as white stipple: `level` sixteenths of its pixels, for a puff whose corner is at (px0, py0) mod 4. */
  const puff = (r, level, px0, py0) => {
    const key = (((r << 5) | level) << 4) | (py0 << 2) | px0;
    let c = puffs.get(key);
    if (!c) {
      const n = 2 * r + 1;
      c = mk(n, n);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.fillStyle = white;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const dx = x - r, dy = y - r;
        if (dx * dx + dy * dy <= r * r + r && BAYER[(((y + py0) & 3) << 2) | ((x + px0) & 3)] < level) g.fillRect(x, y, 1, 1);
      }
      puffs.set(key, c);
    }
    return c;
  };
  const smokes = L.territories.flatMap((tr) => tr.smokes.map((s, k) => ({ sx: tr.rect.sx0 + s.lx, sy: tr.rect.sy0 + s.ly, rate: s.rate, rise: s.rise, wide: s.wide || 0, phase: hash2(tr.index, k) })));
  // a skein over every territory, each in its own time and at its own height, left to right or back
  const skeins = L.territories.map((tr) => ({ x0: tr.rect.sx0, y0: tr.rect.sy0, index: tr.index, every: 19 + tr.index * 3.7, off: hash2(tr.index, 77), n: 4 + (tr.index & 1), back: tr.index === 1 || tr.index === 2 }));
  const flocks = L.territories.map((tr) => ({ cx: tr.rect.sx0 + tr.birds[0], cy: tr.rect.sy0 + tr.birds[1], rx: tr.birds[2], ry: tr.birds[3], n: 2 + (tr.index % 2), index: tr.index }));
  const ducks = [];
  for (let k = 0; k < 2; k++) for (let half = 0; half < 2; half++) for (const ly of [60, 214]) ducks.push({ k, y: half * TH + ly, phase: k * 2.3 + half * 1.1 + ly });

  return {
    layout: L,
    width: W,
    height: H,

    drawGround(ctx, t = 0) {
      ctx.drawImage(base, 0, 0);
      const f = mod(Math.floor(t * RIVER_FPS), FRAMES);
      for (const r of rivers) ctx.drawImage(r.c, f * RIVER_W, 0, r.visible, H, r.x, 0, r.visible, H);
      ctx.fillStyle = white;
      for (const d of ducks) {
        const y = Math.round(d.y + Math.sin(t * 0.13 + d.phase * 2) * 14), yl = mod(y, TH);
        const x = Math.round(d.k * TW + (bankLeft(yl, d.k, y) + bankRight(yl, d.k, y)) / 2 + Math.sin(t * 0.21 + d.phase) * 4);
        if (x > W - 4) continue;
        const heading = Math.cos(t * 0.13 + d.phase * 2) > 0 ? 1 : -1;
        ctx.fillRect(x - 1, y, 3, 2);
        ctx.fillRect(x, y + heading * 2 - (heading < 0 ? 0 : -1) - 1, 1, 1);
        ctx.fillRect(x + 4, y + 1 - heading * 2, 1, 1);
      }
    },

    items(t = 0) {
      now = t;
      return list;
    },

    drawOver(ctx, t = 0) {
      // smoke: puffs that rise, drift, grow and thin out. Only white pixels
      // are drawn, in the dither's own pattern, so a puff never punches black
      // holes into a figure it drifts across.
      for (const s of smokes) {
        // a plume four to five pixels wide that billows: seven puffs, swelling as they rise and leaning with the wind
        for (let k = 0; k < 7; k++) {
          const u = mod(t * s.rate + k / 7 + s.phase, 1);
          const r = 2 + s.wide + Math.floor(u * 3.2), level = Math.round((0.12 + 0.6 * (1 - u) * (1 - u)) * 16);
          const x = Math.round(s.sx + u * u * 14 + Math.sin(u * 7 + k * 2 + s.phase * 9 + t * 0.6) * (1.5 + 2.5 * u)) - r, y = Math.round(s.sy - u * s.rise) - r;
          ctx.drawImage(puff(r, level, x & 3, y & 3), x, y);
        }
      }
      // birds: a few circling over each territory's quiet corner, and now and then a skein right across it
      ctx.fillStyle = white;
      const bird = (x, y, wing) => { for (const [dx, dy] of BIRD[wing]) ctx.fillRect(x + dx, y + dy, 1, 1); };
      const beat = (p) => { const k = mod(Math.floor(p), 4); return k === 3 ? 1 : k; };
      for (const fl of flocks) {
        for (let k = 0; k < fl.n; k++) {
          const a = t * (0.42 + k * 0.05) * (fl.index & 1 ? -1 : 1) + k * 2.2 + fl.index;
          bird(Math.round(fl.cx + Math.cos(a) * fl.rx * (1 - k * 0.2)), Math.round(fl.cy + Math.sin(a) * fl.ry - k * 4), beat(t * 6 + k * 1.7));
        }
      }
      for (const sk of skeins) {
        const lap = mod(t / sk.every + sk.off, 1);
        if (lap > 0.5) continue;
        const q = lap / 0.5, lead = sk.back ? TW + 30 - q * (TW + 90) : -30 + q * (TW + 90);
        for (let k = 0; k < sk.n; k++) {
          // a loose V behind the leader
          const row = (k + 1) >> 1, side = k & 1 ? 1 : -1;
          const lx = lead - (sk.back ? -1 : 1) * row * 9, ly = 58 + sk.index * 5 - 26 * Math.sin(q * Math.PI) + side * row * 5 + Math.sin(t * 1.3 + k) * 1.5;
          if (lx < 2 || lx > TW - 2 || ly < 2) continue;
          bird(Math.round(sk.x0 + lx), Math.round(sk.y0 + ly), beat(t * 7 + k * 1.3));
        }
      }
    },
  };
}
