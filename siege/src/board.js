// The board: where everything is, and which way each visitor comes.
//
// anim.js says WHEN things happen and how far along each actor is; it knows
// nothing about places. This file is the places: four territories on one
// stage, a castle in each, four sites visitors come out of, the spots they go
// for, and a route of its own for every visitor. No clock, no randomness, no
// DOM: variety comes from a hash of the event id, so the same event takes the
// same way every time and in every territory.
//
//   buildBoard({width = 960, height = 540}) -> board   (deep-frozen)
//   routeFor(board, index, unit, eventId, body?, avoid?) -> route
//   pointOnRoute(route, s) -> {x, y, dx, dy}
//   territoryAt(board, sx, sy) -> index | -1
//   seedOf(text) -> integer, rand(seed, n) -> [0, 1)
//
// Tiles and pixels. One tile is 30 x 15 stage pixels (iso.half = 15, quarter
// = 7.5; pass board.iso to makeIso() of iso.js). x runs down-right, y runs
// down-left. That size lets one foot soldier (SCALE.soldier px tall) stand on
// one tile, puts the shooting range (5 to 6 tiles) about three soldiers away
// from the moat, and makes the step from one territory to the next a whole
// number of tiles: 16 right and 16 up-left for 480 px across, 18 and 18 for
// 270 px down. Tile corners whose x + y is odd land on half pixels; poly() of
// iso.js fills by pixel centres, so that is harmless, and all four castles
// get exactly the same pixels.
//
//   board = {width, height, iso: {ox, oy, half, quarter}, scale: SCALE,
//            bounds: {x0, y0, x1, y1},        tiles that cover the stage
//            territories: [territory x 4]}    top-left, top-right, bottom-left, bottom-right
//
//   territory = {
//     index, rect: {sx0, sy0, sx1, sy1},      stage pixels, 480 x 270
//     plate: {sx, sy},                        top-left of the free PLATE strip (150 x 44)
//     castle: {index, x, y, size, gateSide: "sw", design: "a".."d",
//              footprint: {x0, y0, x1, y1},   walls plus one tile of moat all round
//              gate: {x, y},                  middle of the gate passage, in the wall
//              court: {x, y},                 a spot in the court behind the gate
//              keep: {x0, y0, x1, y1}},       where the 95 px keep may stand (see below)
//     sites: {wood, camp, landing, village},  {x, y} each: where visitors come out
//     spans: {wood, camp, landing, village},  [{x, y}, {x, y}] each: the two ends of the line that
//                                             site's visitors come out along (the site is its middle)
//     targets: {gate: {x, y},                 outer end of the drawbridge
//               swWall: [{x, y} x 4],         spots a ladder goes up from, either side of the gatehouse
//               seWall: [{x, y} x 5],
//               corner: {x, y}},              before the corner between the two visible faces
//     range: [{x, y} x 10],                   5.5 tiles out, west end round to east end
//     orbit: [{x, y} x 64],                   closed loop one tile outside the moat; starts
//                                             before the gate, runs clockwise on the stage
//     road: [{x, y}, ...],                    centre line of the village road, village to gate;
//                                             single walkers keep within 0.9 tile of it
//     battlefield: {x0, y0, x1, y1}}          see below
//
// The picture one territory makes (stage pixels from its top-left corner):
// the castle's centre is at (240, 127.5); its walls reach from x 135 to 345
// and y 75 to 180 on the ground, the moat 15 px further. The gate is in the
// middle of the lower-left face. The wood is on the left edge (x < 45, y 60 to
// 160), the river landing on the right edge (x > 440, y 115 to 185), the camp
// along the bottom (x 170 to 340, y > 240) and the village in the bottom-left
// corner; the road runs from there straight up to the gate.
//
// castle.keep: any part SCALE.keep px tall has to stand inside this
// rectangle, or its top leaves the territory (10 px of air are left above it
// for a mast). A tower of SCALE.tower px fits on every corner of the walls.
//
// battlefield: a tile rectangle, the footprint plus 1.5 tiles behind and 6
// in front of each visible face. Keep it plain: every target, range spot and
// the orbit are in it. Its south and east corners stick out of the
// territory's rect; clip it to the rect. Routes also cross the ground between
// it and the sites, so keep that open as well and put trees, tents, boats and
// huts at the sites themselves and along the edges of the rect.
//
//   route = {site, target, points, length, haltAt, slot, orbit}
//     site     "wood" | "camp" | "landing" | "village"
//     target   "gate" | "swWall" | "seWall" | "range": which list of the
//              territory the end spot is in; slot is its index there (0 for
//              the gate)
//     points   [{x, y}, ...] tile points about 0.2 tile apart. Smooth: a figure on
//              it never steps back. Each route sways to its own side of the
//              straight way, so two routes between the same ends are two lines.
//              No point is inside a moat; away from its target a walker keeps
//              0.8 tile off the moat, archers and the catapult 2.5 tiles and more.
//     length   in tiles
//     haltAt   1: every route ends where its unit stops. Archers and the
//              catapult end on their range spot, short of the walls.
//     orbit    scouts only: [s0, s1], the stretch of the route that is the
//              loop round the walls; null for everyone else
//
// Who comes from where (the choice depends on unit and event id only):
//   villager, impostor          the village road
//   ram, knights, catapult      camp or landing
//   scouts, ladder_crew, archers  wood (5 in 10), camp, landing
//   swarm                       per body: all four sites in turn
//   festival                    per body: even bodies the village road, odd
//                               bodies one other site, never one that a
//                               ladder crew on the board with it comes from
//                               (routeFor's `avoid`)
// A crowd without `body` gets one route to the gate itself (the swarm from
// one site, the festival up the road); with a body number each body gets its
// own start, its own sway and its own place in a fan before the gate (the
// swarm's fan right at the bridge, the festival's a tile further out, so the
// gate and its keeper stay in sight).
//
// Lanes. Events that follow one another get lanes well apart (laneOf: the
// event's running number times the golden ratio): where along its site's
// mouth a squad or an engine steps out, which side of the road a walker
// keeps to (one in three leaves the road's bends and cuts across the grass),
// and from which angle a ram comes at the gate. So nobody walks in a queue,
// three rams do not make a train, and two parties do not appear on one spot.
// The catapult takes only range spots on open black ground (not among the
// tents, not at the water's edge).

import { makeIso } from "./iso.js";

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

// ---------------------------------------------------------------- constants

/** Heights in stage pixels every castle is built to, so the four are equals. */
export const SCALE = Object.freeze({ soldier: 28, wall: 34, gate: 42, tower: 56, keep: 95 });
/** The strip in the top-left corner of every territory that stays free of tall things. */
export const PLATE = Object.freeze({ width: 150, height: 44 });
/** The four sites, in the order swarm bodies are dealt to them. */
export const SITES = Object.freeze(["wood", "camp", "landing", "village"]);

const HALF = 15, QUARTER = 7.5;
const TW = 480, TH = 270;
// The castle's centre inside its territory, stage pixels.
const CX = 240, CY = 127.5;
const SIZE = 7;
const WALL = SIZE / 2; // 3.5: walls reach this far from the centre
const FOOT = WALL + 1; // 4.5: the moat's outer edge
// Feet stay inside this part of a territory (pixels from its top-left corner).
const WALK = Object.freeze({ sx0: 6, sy0: 40, sx1: 474, sy1: 264 });

// Everything below is laid out in tiles from the castle's centre (u along x, v along y).
const R_GATE = [0, FOOT + 0.4];
const R_SW = [[-2.3, FOOT + 0.3], [-1.5, FOOT + 0.3], [1.5, FOOT + 0.3], [2.3, FOOT + 0.3]];
const R_SE = [[FOOT + 0.3, -2.2], [FOOT + 0.3, -1.1], [FOOT + 0.3, 0], [FOOT + 0.3, 1.1], [FOOT + 0.3, 2.2]];
const R_CORNER = [FOOT + 0.35, FOOT + 0.35];
const RANGE_OUT = 5.5;
const arcSpot = (deg) => [FOOT + RANGE_OUT * Math.cos((deg * Math.PI) / 180), FOOT + RANGE_OUT * Math.sin((deg * Math.PI) / 180)];
const R_RANGE = [
  [-2.5, FOOT + RANGE_OUT], [-0.75, FOOT + RANGE_OUT], [1, FOOT + RANGE_OUT], [2.75, FOOT + RANGE_OUT],
  arcSpot(75), arcSpot(15),
  [FOOT + RANGE_OUT, 2.75], [FOOT + RANGE_OUT, 1], [FOOT + RANGE_OUT, -0.75], [FOOT + RANGE_OUT, -2.5],
];
// at: where visitors come out. along / across: the line they are spread on (tiles either way).
const R_SITES = {
  wood: { at: [-8, 6], along: [1, 1], reach: 2.2, across: [1, -1], lo: -0.35, hi: 0.3 },
  camp: { at: [9.2, 8.2], along: [1, -1], reach: 2.4, across: [1, 1], lo: -0.3, hi: 0.25 },
  landing: { at: [8.5, -5.5], along: [1, 1], reach: 1.4, across: [1, -1], lo: -0.3, hi: 0.2 },
  village: { at: [1.1, 15.2], along: [1, -1], reach: 0.45, across: [1, 1], lo: -0.1, hi: 0.3 },
};
const VILLAGE_WIDE = 0.9; // a crowd fills the road's mouth, one walker keeps to its middle
const ROAD_HALF = 0.62; // how far to either side of the road's centre line one walker's own line may lie
// The engines are wide and brown: they do not park among the tents, nor at the water's edge where the
// goods of the landing stand. These range spots (indices of R_RANGE) are left to the archers.
const NO_ENGINE = [4, 5, 9];
const R_ROAD = [[1.1, 15.2], [1.25, 12.4], [0.3, 9.3], [0, 7], R_GATE];
const R_BATTLEFIELD = [-(FOOT + 1.5), FOOT + 6];
const R_KEEP = [-1.5, 1.5];

const ORBIT_OUT = 1, ORBIT_R = 1.5, ORBIT_N = 64;
const ORBIT_H = FOOT + ORBIT_OUT; // 5.5
const ORBIT_SIDE = 2 * (ORBIT_H - ORBIT_R); // 8: the straight part of one side
const ORBIT_ARC = (Math.PI / 2) * ORBIT_R;
const ORBIT_LEN = 4 * (ORBIT_SIDE + ORBIT_ARC);

// How far off the moat a walking figure keeps, and how close the planner lets a straight leg pass.
const CLEAR = 0.8, PLAN_CLEAR = 0.7, PLAN_ROUND = 1.3, ROUND_SPREAD = 1.5;
// Ranged units keep well out all the way. (More would not leave them a way down from the wood.)
const RANGED_CLEAR = 2.6, RANGED_PLAN = 2.5, RANGED_ROUND = 3.3;
const STEP = 0.2; // spacing of route points, tiles
const STEEP = 0.5; // the most a path's sideways sway may change, tiles per tile walked
// Stirred into every route's hash. Any text will do; this one was picked
// because with it the 72 attacks of scenarios/siege-v1.jsonl spread well:
// scouts, ladder crews and archers each come out of all three of wood, camp
// and landing, the heavy kinds out of both camp and landing, and both visible
// faces get their share of ladders, scouts and arrows.
const SALT = "261";
const SCOUT_LEAD = 1.6; // a scout meets the loop this far upstream of where it will leave it

const LIGHT = [["wood", 0.5], ["camp", 0.75], ["landing", 1]];
const HEAVY = [["camp", 0.5], ["landing", 1]];
const ROAD = [["village", 1]];
// sway: how far a route may bulge sideways, tiles. tail: the last straight bit, square on to the target.
const KIND = Object.freeze({
  scouts: { from: LIGHT, to: "wall", sway: 1.1 },
  swarm: { from: LIGHT, to: "gate", sway: 1.7, tail: 0.9, crowd: true },
  ram: { from: HEAVY, to: "gate", sway: 0.4, tail: 1.8 },
  knights: { from: HEAVY, to: "gate", sway: 1.1, tail: 2.6 },
  ladder_crew: { from: LIGHT, to: "wall", sway: 0.8, tail: 1.6 },
  archers: { from: LIGHT, to: "range", sway: 1.2 },
  impostor: { from: ROAD, to: "gate", sway: 0.12 },
  catapult: { from: HEAVY, to: "range", sway: 0.45 },
  villager: { from: ROAD, to: "gate", sway: 0.12 },
  festival: { from: ROAD, to: "gate", sway: 0.7, tail: 0.9, crowd: true },
});

// --------------------------------------------------------------------- hash

/** A 32-bit seed from a text (FNV-1a). */
export function seedOf(text) {
  const s = String(text);
  let h = 0x811c9dc5;
  for (let k = 0; k < s.length; k++) {
    h ^= s.charCodeAt(k);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The n-th number in [0, 1) of a seed. Different n are independent draws. */
export function rand(seed, n = 0) {
  let h = (seed ^ Math.imul((n | 0) + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// -------------------------------------------------------------------- orbit

/** The point l tiles along the scouts' loop (from the spot before the gate, clockwise on the stage). */
function orbitAt(l) {
  l = ((l % ORBIT_LEN) + ORBIT_LEN) % ORBIT_LEN;
  const H = ORBIT_H, R = ORBIT_R, half = ORBIT_SIDE / 2, C = H - R;
  // four sides in turn: sw (heading -u), nw (heading -v), ne (heading +u), se (heading +v);
  // the walk starts in the middle of the sw side
  const sides = [
    { from: [half, H], dir: [-1, 0], centre: [-C, C], a0: 90 },
    { from: [-H, half], dir: [0, -1], centre: [-C, -C], a0: 180 },
    { from: [-half, -H], dir: [1, 0], centre: [C, -C], a0: 270 },
    { from: [H, -half], dir: [0, 1], centre: [C, C], a0: 0 },
  ];
  let rest = l + half; // measured from the start of the sw side
  for (let k = 0; k < 5; k++) {
    const s = sides[k % 4];
    if (rest <= ORBIT_SIDE) return [s.from[0] + s.dir[0] * rest, s.from[1] + s.dir[1] * rest];
    rest -= ORBIT_SIDE;
    if (rest <= ORBIT_ARC) {
      const a = ((s.a0 + (rest / ORBIT_ARC) * 90) * Math.PI) / 180;
      return [s.centre[0] + R * Math.cos(a), s.centre[1] + R * Math.sin(a)];
    }
    rest -= ORBIT_ARC;
  }
  return [0, H];
}

/** Where on the loop (tiles along it) the spot nearest a wall target is. */
function orbitNear(target, spot) {
  if (target === "swWall") return -spot[0];
  // the se side starts after sw half, corner, nw side, corner, ne side, corner
  return ORBIT_SIDE / 2 + 3 * ORBIT_ARC + 2 * ORBIT_SIDE + (spot[1] + ORBIT_SIDE / 2);
}

// ------------------------------------------------------------- path geometry

const toPx = (p) => [CX + (p[0] - p[1]) * HALF, CY + (p[0] + p[1]) * QUARTER];

/** Bring a point back into the part of the territory feet may stand on. */
function keepIn(p) {
  const [sx, sy] = toPx(p);
  if (sx >= WALK.sx0 && sx <= WALK.sx1 && sy >= WALK.sy0 && sy <= WALK.sy1) return p;
  const a = (Math.min(WALK.sx1, Math.max(WALK.sx0, sx)) - CX) / HALF;
  const b = (Math.min(WALK.sy1, Math.max(WALK.sy0, sy)) - CY) / QUARTER;
  return [(a + b) / 2, (b - a) / 2];
}

/** Move a point that is nearer than c tiles to the moat straight out to c tiles. */
function pushOut(p, c) {
  const qx = Math.max(-FOOT, Math.min(FOOT, p[0])), qy = Math.max(-FOOT, Math.min(FOOT, p[1]));
  const dx = p[0] - qx, dy = p[1] - qy, d = Math.hypot(dx, dy);
  if (d >= c) return p;
  if (d > 1e-9) return [qx + (dx * c) / d, qy + (dy * c) / d];
  // in the moat or the castle: leave by the nearest edge
  const ex = FOOT - Math.abs(p[0]), ey = FOOT - Math.abs(p[1]);
  if (ex < ey) return [(p[0] < 0 ? -1 : 1) * (FOOT + c), p[1]];
  return [p[0], (p[1] < 0 ? -1 : 1) * (FOOT + c)];
}

/** Does the segment a-b pass through the inside of the square of half-size B round the castle? */
function blocked(a, b, B) {
  let t0 = 0, t1 = 1;
  const d = [b[0] - a[0], b[1] - a[1]];
  for (let k = 0; k < 2; k++) {
    if (Math.abs(d[k]) < 1e-12) {
      if (a[k] <= -B || a[k] >= B) return false;
    } else {
      let ta = (-B - a[k]) / d[k], tb = (B - a[k]) / d[k];
      if (ta > tb) [ta, tb] = [tb, ta];
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
    }
  }
  return t1 - t0 > 1e-9;
}

/** The shortest way from a to b that keeps `plan` tiles off the moat, rounding corners at `round` tiles. */
function wayRound(a, b, plan, round) {
  const B = FOOT + plan, C = FOOT + round;
  if (!blocked(a, b, B)) return [a, b];
  const nodes = [a, [C, C], [-C, C], [-C, -C], [C, -C], b];
  const n = nodes.length, dist = new Array(n).fill(Infinity), prev = new Array(n).fill(-1), done = new Array(n).fill(false);
  dist[0] = 0;
  for (let round2 = 0; round2 < n; round2++) {
    let i = -1;
    for (let k = 0; k < n; k++) if (!done[k] && (i < 0 || dist[k] < dist[i])) i = k;
    if (i < 0 || dist[i] === Infinity) break;
    done[i] = true;
    for (let j = 0; j < n; j++) {
      if (done[j] || blocked(nodes[i], nodes[j], B)) continue;
      const d = dist[i] + Math.hypot(nodes[j][0] - nodes[i][0], nodes[j][1] - nodes[i][1]);
      if (d < dist[j]) { dist[j] = d; prev[j] = i; }
    }
  }
  const out = [];
  for (let k = n - 1; k >= 0; k = prev[k]) out.unshift(nodes[k]);
  return out[0] === a ? out : [a, b];
}

/** Put a point every `step` tiles (or closer) along a polyline. */
function densify(pts, step = 0.25) {
  const out = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let i = 1; i <= n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  }
  return out;
}

/** Round the corners of a polyline; both ends stay where they are. */
function smooth(pts, passes) {
  let cur = pts;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Array(cur.length);
    next[0] = cur[0];
    next[cur.length - 1] = cur[cur.length - 1];
    for (let k = 1; k < cur.length - 1; k++) {
      next[k] = [(cur[k - 1][0] + 2 * cur[k][0] + cur[k + 1][0]) / 4, (cur[k - 1][1] + 2 * cur[k][1] + cur[k + 1][1]) / 4];
    }
    cur = next;
  }
  return cur;
}

function lengths(pts) {
  const cum = new Float64Array(pts.length);
  for (let k = 1; k < pts.length; k++) cum[k] = cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  return cum;
}

/** The same polyline as points one even step apart. */
function resample(pts, step = STEP) {
  const cum = lengths(pts), total = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(total / step));
  const out = [pts[0]];
  let k = 1;
  for (let i = 1; i < n; i++) {
    const l = (total * i) / n;
    while (k < pts.length - 1 && cum[k] < l) k++;
    const span = cum[k] - cum[k - 1], f = span > 0 ? (l - cum[k - 1]) / span : 0;
    out.push([pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * f, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * f]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

const smoothstep = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** How close to the moat a point `rest` tiles before the end of its path may be. */
const clearAt = (clear, taper, rest) => (taper ? Math.min(clear, 0.2 + 0.45 * rest) : clear);

function allowed(p, c) {
  const dx = Math.max(-FOOT - p[0], 0, p[0] - FOOT), dy = Math.max(-FOOT - p[1], 0, p[1] - FOOT);
  if (Math.hypot(dx, dy) < c - 1e-9) return false;
  const [sx, sy] = toPx(p);
  return sx >= WALK.sx0 && sx <= WALK.sx1 && sy >= WALK.sy0 && sy <= WALK.sy1;
}

/**
 * Hold a path off the moat and inside the territory. `clear` is the distance
 * kept; when `taper` is set the last tiles may come as close as the target is.
 */
function fence(pts, clear, taper) {
  const cum = lengths(pts), total = cum[cum.length - 1];
  return pts.map((p, k) => keepIn(pushOut(keepIn(p), clearAt(clear, taper, total - cum[k]))));
}

/**
 * Give a path a sideways sway of its own: up to three slow waves across its
 * length, nothing at either end. `calm` is the length of the last stretch
 * (tiles) that is walked straight.
 *
 * Every point is shifted the same way, square to the line from the path's
 * start to its end, and the shift never changes faster than STEEP tiles a
 * tile. So a bend keeps its shape and the path cannot fold over itself: a
 * figure on it never steps back. (Shifting each point square to the path
 * itself folds the path wherever the shift is larger than a bend's radius.)
 *
 * Where the sway would take a point into the moat's margin or off the
 * territory it is held back to what fits, eased over a tile either way, so
 * the path slides along the limit instead of crossing it.
 */
function sway(pts, { amp, seed, slot, calm, clear, taper }) {
  const n = pts.length, cum = lengths(pts), total = cum[n - 1];
  if (total < 1e-6 || amp <= 0) return pts;
  const scale = amp * Math.min(1, total / 9);
  const a1 = (rand(seed, slot) * 2 - 1) * scale;
  const a2 = (rand(seed, slot + 1) * 2 - 1) * scale * 0.6;
  const a3 = (rand(seed, slot + 2) * 2 - 1) * scale * 0.3;
  const fade = Math.min(0.6, (calm + 2.5) / total);
  let cx = pts[n - 1][0] - pts[0][0], cy = pts[n - 1][1] - pts[0][1];
  if (Math.hypot(cx, cy) < 1e-6) { cx = pts[1][0] - pts[0][0]; cy = pts[1][1] - pts[0][1]; }
  const cl = Math.hypot(cx, cy) || 1, nx = -cy / cl, ny = cx / cl;

  const w = new Float64Array(n);
  let steep = 0;
  for (let k = 0; k < n; k++) {
    const s = cum[k] / total;
    w[k] = smoothstep(s / 0.25) * smoothstep((1 - s) / fade)
      * (a1 * Math.sin(Math.PI * s) + a2 * Math.sin(2 * Math.PI * s) + a3 * Math.sin(3 * Math.PI * s));
    if (k > 0 && cum[k] > cum[k - 1]) steep = Math.max(steep, Math.abs(w[k] - w[k - 1]) / (cum[k] - cum[k - 1]));
  }
  const ease = steep > STEEP ? STEEP / steep : 1;

  // how much of its shift each point may take
  const moved = (k, f) => [pts[k][0] + nx * w[k] * ease * f, pts[k][1] + ny * w[k] * ease * f];
  const fits = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const c = clearAt(clear, taper, total - cum[k]);
    fits[k] = 1;
    if (!allowed(moved(k, 1), c)) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (allowed(moved(k, mid), c)) lo = mid; else hi = mid;
      }
      fits[k] = lo;
    }
  }
  // the least within four points either way, then rounded off across two: still no more than fits
  let held = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let least = 1;
    for (let j = Math.max(0, k - 4); j <= Math.min(n - 1, k + 4); j++) if (fits[j] < least) least = fits[j];
    held[k] = least;
  }
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float64Array(n);
    for (let k = 0; k < n; k++) next[k] = (held[Math.max(0, k - 1)] + 2 * held[k] + held[Math.min(n - 1, k + 1)]) / 4;
    held = next;
  }
  return pts.map((_, k) => moved(k, held[k]));
}

/** From rough way points to a smooth, legal path: round, fence, sway, round, fence. */
function shape(way, { amp, seed, slot, calm = 0, clear = CLEAR, taper = true, round = 24 }) {
  let pts = fence(smooth(densify(way), round), clear, taper);
  pts = sway(pts, { amp, seed, slot, calm, clear, taper });
  pts = fence(smooth(pts, 4), clear, taper);
  pts[pts.length - 1] = way[way.length - 1];
  return pts;
}

// ------------------------------------------------------------------- routes

const pick = (table, r) => table.find(([, upTo]) => r < upTo)[0];

/**
 * A number in [0, 1) for an event that is far from the numbers of the events just before and after
 * it: its running number (the digits its id ends in) times the golden ratio, the fraction of that.
 * Events that come close together in time have neighbouring numbers, so they get lanes well apart:
 * three rams in a row do not form a train, two crews do not step off the same boat on one spot.
 * An id without a number gets its lane from the hash, like everything else.
 */
function laneOf(eventId, seed) {
  const m = /(\d+)\D*$/.exec(String(eventId));
  if (!m) return rand(seed, 77);
  // (one minus the golden ratio's fraction: as even as the ratio itself, and of the two the one with
  // which the attacks of scenarios/siege-v1.jsonl get in each other's way least; see SALT)
  const x = (Number(m[1]) % 100003) * 0.3819660112501051;
  return x - Math.floor(x);
}

function startAt(site, seed, slot, wide, lane = null) {
  const s = R_SITES[site];
  const reach = site === "village" && wide ? VILLAGE_WIDE : s.reach;
  // one who comes alone or with a squad takes the event's lane along the site's mouth, give or take a step
  const k = lane === null ? (rand(seed, slot) * 2 - 1) * reach : ((lane * 2 - 1) * 0.72 + (rand(seed, slot) - 0.5) * 0.2) * reach;
  const c = s.lo + rand(seed, slot + 1) * (s.hi - s.lo);
  return keepIn([s.at[0] + s.along[0] * k + s.across[0] * c, s.at[1] + s.along[1] * k + s.across[1] * c]);
}

/** The two ends of the line a site's visitors come out along (the widest it gets, for a crowd). */
function mouth(site) {
  const s = R_SITES[site], reach = site === "village" ? VILLAGE_WIDE : s.reach;
  return [-1, 1].map((k) => keepIn([s.at[0] + s.along[0] * k * reach, s.at[1] + s.along[1] * k * reach]));
}

const NONE = Object.freeze([]);
const FESTIVAL_OTHER = Object.freeze(["wood", "camp", "landing"]);
const CROWD_HALF = 6; // moves.js draws a crowd as 12 bodies: 6 of them the festival's other half

/** One route in tiles from the castle's centre. The same for every territory. */
function plan(unit, eventId, body, avoid = NONE) {
  const kind = KIND[unit];
  const event = seedOf(`${SALT}|${unit}|${eventId}`);
  let own = body === undefined ? event : seedOf(`${SALT}|${unit}|${eventId}|${body}`);

  // where from
  let site, resited = false;
  if (unit === "swarm" && body !== undefined) site = SITES[(body + Math.floor(rand(event, 0) * 4)) % 4];
  else if (unit === "festival") {
    // the other half comes from a site no ladder crew on the board with it comes from; the road if there is none
    const free = FESTIVAL_OTHER.filter((s) => !avoid.includes(s));
    const other = body !== undefined && body % 2 === 1;
    site = other && free.length > 0 ? free[Math.floor(rand(event, 0) * free.length)] : "village";
    if (other && avoid.length > 0) {
      resited = true;
      own = seedOf(`${SALT}|${unit}|${eventId}|${body}|${avoid.join(",")}`);
    }
  } else site = pick(kind.from, rand(event, 0));
  const lane = laneOf(eventId, event);
  // (on the road the lane is the line a walker keeps to, below; where he steps out of the village is his own)
  let start = startAt(site, own, 10, kind.crowd && body !== undefined, body === undefined && site !== "village" ? lane : null);
  if (resited) {
    // sent elsewhere than it would have gone: the other half steps out spread evenly along the site's
    // mouth, one place each, and on the road it comes up behind the first half rather than among it
    const s = R_SITES[site], reach = site === "village" ? VILLAGE_WIDE : s.reach;
    const k = (((body - 1) / 2 + 0.5) / (CROWD_HALF) * 2 - 1) * reach;
    const c = s.lo + rand(own, 11) * (s.hi - s.lo) + (site === "village" ? 0.6 : 0);
    start = keepIn([s.at[0] + s.along[0] * k + s.across[0] * c, s.at[1] + s.along[1] * k + s.across[1] * c]);
  }

  // where to
  let target = "gate", slot = 0, spot = R_GATE, out = [0, 1];
  if (kind.to === "wall") {
    const sw = site === "wood" ? 0.75 : site === "landing" ? 0.25 : 0.5;
    // a scout has a loop to run as well: it takes the face on its own side
    const face = unit === "scouts" && site !== "camp" ? (site === "wood" ? 0 : 1) : rand(event, 1) < sw ? 0 : 1;
    target = face === 0 ? "swWall" : "seWall";
    const list = face === 0 ? R_SW : R_SE;
    slot = Math.floor(rand(event, 2) * list.length);
    spot = list[slot];
    out = face === 0 ? [0, 1] : [1, 0];
  } else if (kind.to === "range") {
    // one of the five nearest spots that are a walk away
    const order = R_RANGE.map((p, k) => ({ k, d: Math.hypot(p[0] - start[0], p[1] - start[1]) }))
      .filter((o) => o.d >= 5 && !(unit === "catapult" && NO_ENGINE.includes(o.k))).sort((a, b) => a.d - b.d).slice(0, 5);
    target = "range";
    slot = order[Math.floor(rand(event, 2) * order.length)].k;
    spot = R_RANGE[slot];
  }

  let pts, orbit = null;
  if (unit === "scouts") {
    // in to the loop a little upstream of where it will leave it, once round, then at the wall
    // Which way round: the way the scout is already running when it gets
    // there. It joins the loop from upstream, so it never runs past its wall
    // and turns back; only a scout that comes square on to the wall tosses.
    const at = orbitNear(target, spot);
    const leadOf = (d) => {
      const b = orbitAt(at - d * SCOUT_LEAD);
      return [b[0] + out[0] * 1.3, b[1] + out[1] * 1.3];
    };
    const far = (p) => Math.hypot(p[0] - start[0], p[1] - start[1]);
    const gap = far(leadOf(1)) - far(leadOf(-1));
    const dir = Math.abs(gap) < 0.4 ? (rand(event, 3) < 0.5 ? 1 : -1) : gap < 0 ? 1 : -1;
    const entry = orbitAt(at), lead = leadOf(dir);
    const way = wayRound(start, lead, PLAN_CLEAR, PLAN_ROUND);
    const run = shape([...way, entry], { amp: kind.sway, seed: own, slot: 20, calm: 1.5, taper: false, round: 16 });
    const loop = [];
    const n = Math.ceil(ORBIT_LEN / 0.25);
    for (let k = 1; k <= n; k++) loop.push(orbitAt(at + (dir * ORBIT_LEN * k) / n));
    const dart = densify([entry, spot]).slice(1);
    const all = [...run, ...loop, ...dart];
    // ease the two joints, leave the loop itself alone
    const a = run.length - 1, b = run.length + loop.length - 1;
    let eased = all;
    for (let pass = 0; pass < 3; pass++) {
      const next = eased.slice();
      for (const j of [a, b]) for (let k = Math.max(1, j - 3); k <= Math.min(all.length - 2, j + 3); k++) {
        next[k] = [(eased[k - 1][0] + 2 * eased[k][0] + eased[k + 1][0]) / 4, (eased[k - 1][1] + 2 * eased[k][1] + eased[k + 1][1]) / 4];
      }
      eased = next;
    }
    pts = fence(eased, CLEAR, true);
    pts[pts.length - 1] = spot;
    const cum = lengths(pts), total = cum[cum.length - 1];
    orbit = [cum[a] / total, cum[b] / total];
  } else if (kind.to === "range") {
    const way = wayRound(start, spot, RANGED_PLAN, RANGED_ROUND);
    pts = shape(way, { amp: kind.sway, seed: own, slot: 20, calm: 1, clear: RANGED_CLEAR, taper: false });
  } else {
    // a body of a crowd ends in a fan before the gate, not on the one spot
    let end = spot;
    if (kind.crowd && body !== undefined) {
      // sixteen places, dealt so that bodies next to each other stand in different rows. The swarm
      // presses right up to the bridge; the festival waits a tile further out, where it leaves the
      // gate, its grille and the gatekeeper in sight.
      const du = (((body * 7) % 16) + 0.5) * (3.6 / 16) - 1.8, back = unit === "festival" ? 1.1 : 0;
      end = [spot[0] + du + (rand(own, 30) - 0.5) * 0.06, spot[1] + back + Math.abs(du) * 0.3 + ((body * 3) % 4) * 0.3 + rand(own, 31) * 0.06];
    }
    let way, calm;
    if (site === "village") {
      // up the road, each on a line of their own within it
      const wide = kind.crowd && body !== undefined;
      if (wide) {
        const off = (rand(own, 32) * 2 - 1) * 0.8;
        way = [start, ...R_ROAD.slice(1, 4).map((p, k) => [p[0] + off * [1, 0.8, 0.4][k], p[1]]), end];
      } else {
        // One walker. Nobody walks in a queue: the event's lane puts him to the left or the right of
        // the road's middle, as far as its verge, so two who follow each other walk on different
        // lines; and one in three does not keep to the road's bends at all but cuts across the
        // grass, straight from the last houses to the bridge.
        const off = (lane * 2 - 1) * ROAD_HALF, cut = rand(own, 34) < 0.34;
        // (how far out he still is at the second and the third bend is his own as well)
        const hold = [1, 1 - 0.5 * rand(own, 35), 0.75 - 0.5 * rand(own, 36)];
        const through = cut ? [[R_ROAD[1][0] + off, R_ROAD[1][1] - 0.6]] : R_ROAD.slice(1, 4).map((p, k) => [p[0] + off * hold[k], p[1]]);
        way = [start, ...through, end];
      }
      calm = 2;
    } else {
      const tail = kind.tail ?? 1.5;
      let lead = [end[0] + out[0] * tail, end[1] + out[1] * tail];
      if (unit === "ram") {
        // every ram has its own line of attack on the gate, fanned out on the side the camps are: one
        // that is stopped short stands beside the last one, not behind it
        const turn = ((8 + lane * 70) * Math.PI) / 180, far = tail + 1.2 * Math.sin(turn);
        lead = [end[0] + Math.sin(turn) * far, end[1] + Math.cos(turn) * far];
      }
      // how wide it takes a corner of the moat is its own as well
      way = [...wayRound(start, lead, PLAN_CLEAR, PLAN_ROUND + rand(own, 33) * ROUND_SPREAD), end];
      calm = tail;
    }
    pts = shape(way, { amp: kind.sway, seed: own, slot: 20, calm });
  }

  pts = resample(pts); // by distance walked, so the loop's fractions hold
  const cum = lengths(pts);
  return { site, target, slot, orbit, pts, length: cum[cum.length - 1] };
}

const plans = new Map();
const PLAN_LIMIT = 6000;
const routes = new WeakMap();

/**
 * The way one visitor takes in territory `index`.
 *   unit     a visitor's sprite id: an attack kind, "villager" or "festival"
 *   eventId  what the variety is derived from
 *   body     for the two crowds: which body (0, 1, 2, ...)
 *   avoid    festival only: sites ("wood", "camp", "landing") that ladder crews
 *            on the board with it come from. Its other half takes a site not
 *            in the list, or the village road when all three are.
 * The result is frozen and remembered, so asking again every frame is cheap.
 */
export function routeFor(board, index, unit, eventId, body, avoid) {
  const t = board.territories[index];
  if (!t) throw new RangeError(`no territory ${index}`);
  if (!Object.hasOwn(KIND, unit)) throw new RangeError(`no route for unit "${unit}" (visitors only: ${Object.keys(KIND).join(", ")})`);
  if (body !== undefined && !(KIND[unit].crowd && Number.isInteger(body) && body >= 0)) body = undefined;
  const away = unit === "festival" && Array.isArray(avoid) ? FESTIVAL_OTHER.filter((s) => avoid.includes(s)) : NONE;
  const key = `${unit}|${eventId}|${body ?? ""}${away.length > 0 ? `|${away.join(",")}` : ""}`;
  let mine = routes.get(board);
  if (!mine) routes.set(board, (mine = [new Map(), new Map(), new Map(), new Map()]));
  let route = mine[index].get(key);
  if (route) return route;
  let rel = plans.get(key);
  if (!rel) {
    if (plans.size >= PLAN_LIMIT) plans.clear();
    plans.set(key, (rel = plan(unit, eventId, body, away)));
  }
  const cx = t.castle.x + t.castle.size / 2, cy = t.castle.y + t.castle.size / 2;
  route = deepFreeze({
    site: rel.site,
    target: rel.target,
    points: rel.pts.map((p) => ({ x: cx + p[0], y: cy + p[1] })),
    length: rel.length,
    haltAt: 1,
    slot: rel.slot,
    orbit: rel.orbit,
  });
  if (mine[index].size >= PLAN_LIMIT) mine[index].clear();
  mine[index].set(key, route);
  return route;
}

const sums = new WeakMap();

function sumsOf(points) {
  let cum = sums.get(points);
  if (!cum) {
    cum = new Float64Array(points.length);
    for (let k = 1; k < points.length; k++) cum[k] = cum[k - 1] + Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y);
    sums.set(points, cum);
  }
  return cum;
}

function at(points, cum, l) {
  const n = points.length;
  if (l <= 0) return [points[0].x, points[0].y];
  if (l >= cum[n - 1]) return [points[n - 1].x, points[n - 1].y];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= l) lo = mid; else hi = mid;
  }
  const span = cum[hi] - cum[lo], f = span > 0 ? (l - cum[lo]) / span : 0;
  return [points[lo].x + (points[hi].x - points[lo].x) * f, points[lo].y + (points[hi].y - points[lo].y) * f];
}

/**
 * Where a route is at s (0 = its start, 1 = its end, by distance walked) and
 * which way it is heading there: {x, y} in tiles, {dx, dy} a unit vector.
 * Works on anything with a `points` list.
 */
export function pointOnRoute(route, s) {
  const points = route.points;
  const cum = sumsOf(points), total = cum[points.length - 1];
  const f = s > 0 ? (s < 1 ? s : 1) : 0; // NaN counts as 0
  const l = f * total;
  const [x, y] = at(points, cum, l);
  // heading: across a short stretch round the point, so it turns smoothly through a bend
  let dx = 0, dy = -1;
  for (const reach of [0.25, 1, total]) {
    const a = at(points, cum, l - reach), b = at(points, cum, l + reach);
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d > 1e-9) { dx = (b[0] - a[0]) / d; dy = (b[1] - a[1]) / d; break; }
  }
  return { x, y, dx, dy };
}

/** Which territory a stage pixel is in, or -1 off the stage. */
export function territoryAt(board, sx, sy) {
  if (!(sx >= 0 && sy >= 0 && sx < board.width && sy < board.height)) return -1;
  const tw = board.width / 2, th = board.height / 2;
  return (sx >= tw ? 1 : 0) + (sy >= th ? 2 : 0);
}

// -------------------------------------------------------------------- board

/**
 * The stage and its four territories. The layout is fitted by hand to four
 * territories of 480 x 270, so that is the only size there is.
 */
export function buildBoard({ width = 960, height = 540 } = {}) {
  if (width !== 2 * TW || height !== 2 * TH) throw new RangeError(`the board is laid out for ${2 * TW} x ${2 * TH}, not ${width} x ${height}`);
  // ox, oy put tile (0, 0) so that no tile on the stage has a negative coordinate
  const iso = { ox: width / 2, oy: -width / 4, half: HALF, quarter: QUARTER };
  const view = makeIso(iso);
  const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([sx, sy]) => view.toTile(sx, sy));
  const bounds = {
    x0: Math.floor(Math.min(...corners.map((c) => c[0]))), y0: Math.floor(Math.min(...corners.map((c) => c[1]))),
    x1: Math.ceil(Math.max(...corners.map((c) => c[0]))), y1: Math.ceil(Math.max(...corners.map((c) => c[1]))),
  };
  const road = resample(smooth(densify(R_ROAD), 24), 0.5);
  const orbit = Array.from({ length: ORBIT_N }, (_, k) => orbitAt((ORBIT_LEN * k) / ORBIT_N));

  const territories = [0, 1, 2, 3].map((index) => {
    const sx0 = (index % 2) * TW, sy0 = (index >> 1) * TH;
    const [cx, cy] = view.toTile(sx0 + CX, sy0 + CY);
    const P = (p) => ({ x: cx + p[0], y: cy + p[1] });
    const box = (lo, hi) => ({ x0: cx + lo, y0: cy + lo, x1: cx + hi, y1: cy + hi });
    return {
      index,
      rect: { sx0, sy0, sx1: sx0 + TW, sy1: sy0 + TH },
      plate: { sx: sx0, sy: sy0 },
      castle: {
        index,
        x: cx - WALL,
        y: cy - WALL,
        size: SIZE,
        gateSide: "sw",
        design: "abcd"[index],
        footprint: box(-FOOT, FOOT),
        gate: P([0, WALL - 0.5]),
        court: P([0, WALL - 1.7]),
        keep: box(R_KEEP[0], R_KEEP[1]),
      },
      sites: Object.fromEntries(SITES.map((s) => [s, P(R_SITES[s].at)])),
      spans: Object.fromEntries(SITES.map((s) => [s, mouth(s).map(P)])),
      targets: { gate: P(R_GATE), swWall: R_SW.map(P), seWall: R_SE.map(P), corner: P(R_CORNER) },
      range: R_RANGE.map(P),
      orbit: orbit.map(P),
      road: road.map(P),
      battlefield: box(R_BATTLEFIELD[0], R_BATTLEFIELD[1]),
    };
  });

  return deepFreeze({ width, height, iso, scale: SCALE, bounds, territories });
}
