// Moves: one actor of the schedule in, the bodies the canvas draws out.
//
// anim.js says WHEN and how far along (it knows no places). board.js says
// WHERE the ways are. This file puts every single body on its way and makes
// it behave like what it is: scouts run round the walls and dart in, the
// swarm closes in from all four sites at once, knights charge, wheel away and
// charge again, archers and the catapult stop at range and shoot, and the
// castle's own people go where their job is. No clock, no randomness, no DOM.
//
//   bodiesFor(board, index, actor, t, castleLayout = null, against = null) -> { bodies, shots }
//   centreOf(result) -> { x, y } | null
//   placeEffect(board, index, effect, visitor = null, castleLayout = null) -> { x, y, z } | null
//   STRIDE, OPPONENT
//
// A frame, as the page would draw it (unitOf: the unit that walks for an
// event's truth label, as anim.js has it; the page knows it from show.events):
//
//   for (const actor of frame.actors) {
//     const { bodies, shots } = bodiesFor(board, i, actor, t, layout[i], unitOf.get(actor.eventId));
//     ... draw each body at iso.toScreen(b.x, b.y, b.z), sorted by castleDepth(castle, b.x, b.y, b.z)
//   }
//   for (const effect of frame.effects) {
//     const at = placeEffect(board, i, effect, resultOfItsVisitor ?? unitOf.get(effect.eventId), layout[i]);
//   }
//
// bodiesFor
//   actor    one entry of frameAt(show, t).actors. Read: key, unit, eventId,
//            phase, along, p, flagged, count.
//   index    which territory of the board (0..3).
//   t        seconds, for idle life only (a crowd shifting its weight, a head
//            turning, a horse stamping). Where a body is on its way comes
//            from along, phase and p alone: pause the show and it stands,
//            jump to any moment and it is in the right place. A body that
//            walks ignores t altogether.
//   castleLayout   what castleLayout() of siege/src/castles.js returns for this
//            territory's castle, when the caller has it: tile points with z in
//            pixels. Read: gate, outside, inside, gateFace, king,
//            barracksDoor, court ({x0, y0, x1, y1}: how far the court
//            reaches), yards, wallWalk.sw / .se (or one list of spots with a
//            `side`), breach, wallTop, walk. Whatever is missing is derived
//            from board.territories[index], so null works. Treated as
//            read-only and as the same castle for as long as it is the same
//            object.
//   against  optional: the unit of the VISITOR this defender was sent out
//            for ("scouts", ..., "villager", "festival"), which the defender's
//            own actor does not say. With it, riders go to where that visitor
//            really is met and the wall archers stand above the wall it really
//            goes for. Without it a defender assumes the kind it is the
//            counter of (OPPONENT). Give the same value for an actor's whole
//            life. Ignored for visitors.
//
//   bodies   [{ key, unit, x, y, z, dir, walkT, flagged, pose, act }]
//     key      actor.key + "#" + n: the same body keeps its key for its life
//     x, y     tiles (feet); z pixels above the ground (up on a wall-walk)
//     dir      1 faces right on the screen, -1 left
//     walkT    seconds of walk cycle to show: screen pixels covered so far
//              divided by STRIDE[unit], so feet do not slide whichever way the
//              body goes on the iso ground. Constant while it stands.
//     pose     "walk" | "stand" | "act" | "carry" | "ride"
//     act      0..1 through the body's own action when that is tied to the
//              show and not to the clock: the ram's swing, a bowman's draw
//              and loose (0 = the moment of release), the portcullis coming
//              down (0 up, 1 down). 0 otherwise. A drawing that animates
//              "act" from a time can use act instead and will stay in step
//              with the shots.
//   shots    [{ kind: "arrow" | "boulder", from: {x, y, z}, to: {x, y, z}, p, rise, len? }]
//     what is in the air this instant. p 0..1 along its arc, rise the height
//     of the arc's top above the straight line, in pixels; len (arrows) the
//     length of the shaft to draw, in stage pixels. Only archers, the
//     catapult and the archers on the wall shoot. An archer may have two
//     volleys in the air at once.
//
// Who is how many, and what they do (the audience tells the kinds apart by this):
//   villager, impostor   one walker up the village road, each at a pace of
//                        its own by a good deal, one in four stopping on the
//                        way for a look at the castle: those who follow one
//                        another close up and string out, nobody keeps step;
//                        in through the gate ("enter"; the impostor on
//                        "strike", and inside he does what he came for)
//   festival             twelve bodies, half up the road, half from one other
//                        site, each on its own route, setting out and
//                        arriving in its own time; in through the gate one
//                        after another
//   swarm                the same crowd from all four sites; at the gate they
//                        have at it
//   ram                  one engine, steady, straight to the gate; on
//                        "strike" onto the bridge, swinging
//   knights              two or three riders abreast: to a rally point, a
//                        first charge that gets home at 0.7 of the way,
//                        a wheel away, and a second charge that lands with
//                        the blow; on "strike" they wheel and charge again
//   scouts               two runners from different sides, each once round
//                        the walls, a stop to look (at 1 - DEFENDER_REACH,
//                        where a patrol meets them), then the dart at a wall
//   ladder_crew          two ladders in file as one crew, side by side at the
//                        wall, raised on "strike"
//   archers              three or four in a loose file to their range spot,
//                        there in a line; from 0.68 of the way they shoot
//                        volleys into the court, the last landing with the blow
//   catapult             rolls to its range spot (there at 0.7) and throws so
//                        that the boulder lands with the blow; one stopped by
//                        a sortie at 1 - DEFENDER_REACH has not thrown yet
// Defenders: "out" on the way, "hold" in place, "back" returning; a "hold" at
// along 0 (too late) is the way out during the blow. count bodies each; one
// grille for the portcullis, one rider for the lone scout. The schedule gives
// them 0.6 s out and 0.8 s back whatever the distance, so whoever leaves by
// the gate forms up in the court right behind it, and only those whose job is
// inside the walls come from the barracks door.
//   patrol, sortie       riders: gate, bridge, round the moat to just short
//                        of where the visitor is met (at 1 - DEFENDER_REACH)
//   lone_scout           one rider out beside the visitor's way
//   gatekeeper           out of the gate to either side of the road
//   barricade            carried out, set in an arc before the bridge
//   brace                from the barracks to the inside of the gate
//   portcullis           the grille in the gate (act = how far down)
//   def_archers          from the barracks up onto the wall-walk above the
//                        threatened section; they shoot at the visitor
//   shields              from the barracks into the court where the arrows
//                        come down (a yard the camera sees into, if the
//                        layout names them)
//   mason                from the barracks up onto the wall at the breach
//                        (the layout's; else the wall the visitor goes for)
//   king                 on his balcony (not an actor of the schedule; here
//                        for callers that draw him the same way)

import { DEFENDER_OUT_S, DEFENDER_REACH, TAIL_S } from "./anim.js";
import { rand, routeFor, seedOf } from "./board.js";
import { FIGURES } from "./figures.js";

// ---------------------------------------------------------------- constants

const REACH = DEFENDER_REACH;

/**
 * Screen pixels a unit covers in one second of its walk cycle: the stride the
 * figure itself publishes (FIGURES[unit].poses.walk.stride), so feet, hooves
 * and wheels stick to the ground. walkT = pixels covered / STRIDE[unit]. It is
 * also the unit's ordinary pace on the board; see PACE below for how far above
 * it each kind may go.
 */
export const STRIDE = Object.freeze(Object.fromEntries(
  ["scouts", "swarm", "ram", "knights", "ladder_crew", "archers", "impostor", "catapult", "villager", "festival",
    "patrol", "barricade", "brace", "portcullis", "def_archers", "shields", "mason", "gatekeeper", "sortie", "lone_scout", "king"]
    .map((id) => {
      const stride = FIGURES[id] && FIGURES[id].poses.walk && FIGURES[id].poses.walk.stride;
      if (!(Number.isFinite(stride) && stride > 0)) throw new Error(`figures.js publishes no walk stride for "${id}"`);
      return [id, stride];
    }),
));

/** The visitor a defender is the counter of: who it is assumed to be out for when `against` is not given. */
export const OPPONENT = Object.freeze({
  patrol: "scouts", barricade: "swarm", brace: "ram", portcullis: "knights", def_archers: "ladder_crew",
  shields: "archers", mason: "ladder_crew", gatekeeper: "impostor", sortie: "catapult", lone_scout: "villager",
  king: "villager",
});

const VISITOR = Object.freeze({
  scouts: "walk", swarm: "walk", ram: "walk", knights: "ride", ladder_crew: "carry", archers: "walk",
  impostor: "walk", catapult: "walk", villager: "walk", festival: "walk",
});
const DEFENDER = Object.freeze({
  patrol: "ride", barricade: "carry", brace: "walk", portcullis: "act", def_archers: "walk", shields: "walk",
  mason: "walk", gatekeeper: "walk", sortie: "ride", lone_scout: "ride", king: "stand",
});
// Who goes out to meet the visitor, and at how many strides (STRIDE) a second: riders at a canter, the
// rest at a brisk walk. They do not stand about in the field: they come out in time to be in place 0.6 s
// (the lone scout 1 s) before the visitor is, and are inside, off the board, until then (see meetPlan).
const MEET_PACE = Object.freeze({ patrol: 1.4, sortie: 1.4, lone_scout: 1.4, barricade: 1.5, gatekeeper: 1.5, brace: 1.5 });
// Where a squad of slot 0, 1, 2, ... stands on the wall or in a row, against slot 0: [along, back] in
// tiles. Every two differ by a third of a tile or more.
const SLOT_STEP = [[0, 0], [0.27, 0.26], [0, 0.52], [0.27, 0.78], [-0.27, 0.26], [-0.27, 0.78]];
const RAM_FAN = 2.6; // tiles beside the way in a second ram comes up (a third twice as far): their boxes overlap by a quarter at most
const CROWD = 12; // bodies of a swarm or a festival (a body of theirs is drawn as a knot of people)

// Along the way (fractions of the visitor's approach).
const SCOUT_ARC = 0.25; // how much of the loop round the walls a scout runs: a quarter
const SCOUT_LOOP_END = 0.87; // the arc is run; the runner stops and looks
const SCOUT_DART = 0.92; // and goes for the wall
// Archers stop at range at ARCHER_STOP of their way; on the way up, two volleys each, ARROW_EVERY apart,
// each in the air for ARROW_FLIGHT of the way (about half a second at 3 s): long enough to be seen.
const ARCHER_STOP = 0.68, ARROW_FLIGHT = 0.16, ARROW_EVERY = 0.11;
// on "strike", and the archers on the wall, by the clock of the phase
const ARROW_FLIGHT_S = 0.48, ARROW_EVERY_S = 0.42, WALL_FLIGHT_S = 0.55, WALL_EVERY_S = 0.9;
// how long a drawing may make an arrow, in stage pixels: long enough to read in flight at 1x
const ARROW_LEN = 12;
const CATAPULT_STOP = 0.7, BOULDER_FLIGHT = 0.115;
// Knights: ride in to a rally point KNIGHT_CHARGE of the way short of the gate, charge home from there (the
// fastest stretch of their way), then wheel away in a loop and charge back, landing with the blow. Of the
// loop, the turn away takes KNIGHT_TURN of the time and the charge back the rest.
const KNIGHT_RALLY = 0.59, KNIGHT_HOME = 0.7, KNIGHT_CHARGE = 0.2, KNIGHT_DEPTH = 2.3, KNIGHT_TURN = 0.6;
// on "strike" a loop takes this long at full size; a shorter strike rides a smaller one
const KNIGHT_STRIKE_LOOP_S = 1;
const LOOP_STEPS = 64;
const ARROW_RISE = 46, BOULDER_RISE = 120;
const STANDOFF = 1.9; // riders stop this far short of the visitor
const CLIMB = 20; // pixels up a ladder that take as long as one tile of walking
const BODY_Z = 14, COIN_Z = 24;

// ------------------------------------------------------------- small things

const clamp01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0); // NaN counts as 0
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const TAU = Math.PI * 2;

// What the samplers below leave behind (no objects are made on the way).
let _x = 0, _y = 0, _z = 0, _hx = 0, _hy = 0, _w = 0;
let _l = 0, _v = 0, _d = 0;

// ------------------------------------------------------------------- tracks
//
// A track is a way as arrays: xs, ys (tiles), zs (pixels, or null on the
// ground), cum (tiles walked; a climb counts as CLIMB pixels a tile) and scr
// (screen pixels covered).

function makeTrack(xs, ys, zs, half, quarter) {
  const n = xs.length;
  const cum = new Float64Array(n), scr = new Float64Array(n);
  for (let k = 1; k < n; k++) {
    const dx = xs[k] - xs[k - 1], dy = ys[k] - ys[k - 1], dz = zs ? zs[k] - zs[k - 1] : 0;
    cum[k] = cum[k - 1] + Math.hypot(dx, dy, dz / CLIMB);
    scr[k] = scr[k - 1] + Math.hypot((dx - dy) * half, (dx + dy) * quarter - dz);
  }
  return { n, xs, ys, zs, cum, scr, len: cum[n - 1], slen: scr[n - 1] };
}

const routeTracks = new WeakMap();

/** Screen pixels to one unit of length on a track that is measured on the screen. */
const SCREEN_UNIT = 16;
const evenTracks = new WeakMap();

/** The same way, measured in screen pixels (over SCREEN_UNIT) instead of tiles: an even pace on it is an even pace on the screen. */
function evenOnScreen(tr) {
  let even = evenTracks.get(tr);
  if (!even) {
    const cum = new Float64Array(tr.n);
    for (let k = 0; k < tr.n; k++) cum[k] = tr.scr[k] / SCREEN_UNIT;
    even = { n: tr.n, xs: tr.xs, ys: tr.ys, zs: tr.zs, cum, scr: tr.scr, len: cum[tr.n - 1], slen: tr.slen };
    evenTracks.set(tr, even);
  }
  return even;
}

/** A route of board.js as a track. */
function routeTrack(route, iso) {
  let tr = routeTracks.get(route);
  if (!tr) {
    const pts = route.points, n = pts.length;
    const xs = new Float64Array(n), ys = new Float64Array(n);
    for (let k = 0; k < n; k++) { xs[k] = pts[k].x; ys[k] = pts[k].y; }
    tr = makeTrack(xs, ys, null, iso.half, iso.quarter);
    routeTracks.set(route, tr);
  }
  return tr;
}

/**
 * A track through way points [x, y, z?]: corners on the ground are rounded
 * (never by more than `cut` tiles), then a point every quarter tile.
 */
function pathTrack(way, iso, cut = 0.3) {
  const pts = [];
  for (const p of way) {
    const q = [p[0], p[1], p[2] || 0], last = pts[pts.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1], (q[2] - last[2]) / CLIMB) > 1e-6) pts.push(q);
  }
  const round = [pts[0]];
  for (let k = 1; k < pts.length - 1; k++) {
    const a = pts[k - 1], p = pts[k], b = pts[k + 1];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const c = Math.min(cut, la / 2, lb / 2);
    if (c < 1e-3 || a[2] !== p[2] || b[2] !== p[2]) { round.push(p); continue; }
    const p0 = [p[0] + ((a[0] - p[0]) * c) / la, p[1] + ((a[1] - p[1]) * c) / la];
    const p1 = [p[0] + ((b[0] - p[0]) * c) / lb, p[1] + ((b[1] - p[1]) * c) / lb];
    for (let s = 0; s <= 4; s++) {
      const f = s / 4, g = 1 - f;
      round.push([g * g * p0[0] + 2 * g * f * p[0] + f * f * p1[0], g * g * p0[1] + 2 * g * f * p[1] + f * f * p1[1], p[2]]);
    }
  }
  if (pts.length > 1) round.push(pts[pts.length - 1]);
  const xs = [round[0][0]], ys = [round[0][1]], zs = [round[0][2]];
  let high = round[0][2] !== 0;
  for (let k = 1; k < round.length; k++) {
    const a = round[k - 1], b = round[k];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] - a[2]) / CLIMB) / 0.25));
    for (let s = 1; s <= n; s++) {
      const f = s / n;
      xs.push(a[0] + (b[0] - a[0]) * f); ys.push(a[1] + (b[1] - a[1]) * f); zs.push(a[2] + (b[2] - a[2]) * f);
    }
    if (b[2] !== 0) high = true;
  }
  return makeTrack(Float64Array.from(xs), Float64Array.from(ys), high ? Float64Array.from(zs) : null, iso.half, iso.quarter);
}

/** Where a track is l tiles along: sets _x, _y, _z, the heading _hx, _hy and the screen pixels covered _w. */
function at(tr, l) {
  const n = tr.n, xs = tr.xs, ys = tr.ys;
  if (n < 2 || !(tr.len > 0)) { _x = xs[0]; _y = ys[0]; _z = tr.zs ? tr.zs[0] : 0; _hx = 0; _hy = -1; _w = 0; return; }
  const cum = tr.cum, len = tr.len;
  if (!(l > 0)) l = 0; else if (l > len) l = len;
  let i = ((l / len) * (n - 1)) | 0;
  if (i > n - 2) i = n - 2;
  while (i > 0 && cum[i] > l) i--;
  while (i < n - 2 && cum[i + 1] < l) i++;
  const span = cum[i + 1] - cum[i], f = span > 0 ? (l - cum[i]) / span : 0;
  _x = xs[i] + (xs[i + 1] - xs[i]) * f;
  _y = ys[i] + (ys[i + 1] - ys[i]) * f;
  _z = tr.zs ? tr.zs[i] + (tr.zs[i + 1] - tr.zs[i]) * f : 0;
  _w = tr.scr[i] + (tr.scr[i + 1] - tr.scr[i]) * f;
  // the heading over three steps, so it turns smoothly through a bend
  const a = i > 0 ? i - 1 : 0, b = i + 2 < n ? i + 2 : n - 1;
  let hx = xs[b] - xs[a], hy = ys[b] - ys[a], h = Math.hypot(hx, hy);
  if (h < 1e-9) { hx = xs[i + 1] - xs[i]; hy = ys[i + 1] - ys[i]; h = Math.hypot(hx, hy); }
  if (h < 1e-9) { _hx = 0; _hy = -1; } else { _hx = hx / h; _hy = hy / h; }
}

// ----------------------------------------------------------------- profiles
//
// A profile says how far along its track a body is at each moment of the
// approach: knots A (along) and L (tiles), eased between by E. It may go
// back (knights wheel away), so it also keeps what has been covered: S is the
// screen distance of the track at each knot, D the pixels covered up to it.

const LINEAR = 0, SMOOTH = 1, OWN = 2, RUSH = 3;

function profile(m, tr, A, L, E) {
  m.tr = tr; m.A = A; m.L = L; m.E = E;
  m.S = A.map((_, k) => { at(tr, L[k]); return _w; });
  m.D = [0];
  for (let k = 1; k < A.length; k++) m.D.push(m.D[k - 1] + Math.abs(m.S[k] - m.S[k - 1]));
  return m;
}

/** A profile at `a`: sets _l (tiles along the track), _v (1 forward, -1 back, 0 standing), and the knot before in _d. */
function run(m, a) {
  const A = m.A, L = m.L, last = A.length - 1;
  if (!(a > A[0])) { _l = L[0]; _v = 0; _d = 0; return; }
  if (a >= A[last]) { _l = L[last]; _v = 0; _d = last; return; }
  let i = 0;
  while (a > A[i + 1]) i++;
  let x = (a - A[i]) / (A[i + 1] - A[i]);
  const e = m.E[i];
  if (e === SMOOTH) x = x * x * (3 - 2 * x);
  else if (e === OWN) x += m.k1 * Math.sin(Math.PI * x) + m.k2 * Math.sin(TAU * x);
  else if (e === RUSH) x *= x;
  _l = L[i] + (L[i + 1] - L[i]) * x;
  _v = L[i + 1] > L[i] ? 1 : L[i + 1] < L[i] ? -1 : 0;
  _d = i;
}

/** Pixels covered by a profile body that run() and at() have just placed. */
const covered = (m) => m.D[_d] + Math.abs(_w - m.S[_d]);

// ----------------------------------------------------------------- geometry
//
// Everything about one castle that bodies need, in tiles from its centre
// (u along x, v along y; the gate is in the +v wall).

const pt = (v) => (v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null);

const geos = new WeakMap();

function geoFor(board, index, layout) {
  const terr = board.territories[index];
  if (!terr) throw new RangeError(`no territory ${index}`);
  let mine = geos.get(board);
  if (!mine) geos.set(board, (mine = [0, 1, 2, 3].map(() => ({ plain: null, last: null, byLayout: new WeakMap() }))));
  // one per layout it has been asked with (and one for none), so a caller may mix them freely
  const kept = mine[index];
  if (kept.last && kept.last.layout === layout) return kept.last;
  let G = layout ? kept.byLayout.get(layout) : kept.plain;
  if (G) { kept.last = G; return G; }
  const castle = terr.castle;
  const cx = castle.x + castle.size / 2, cy = castle.y + castle.size / 2;
  const wall = castle.size / 2, foot = (castle.footprint.x1 - castle.footprint.x0) / 2;
  const lay = layout || {};
  const R = (v, fallback) => { const p = pt(v); return p ? [p.x - cx, p.y - cy] : fallback; };
  const gate = R(lay.gate, [castle.gate.x - cx, castle.gate.y - cy]);
  const top = Number.isFinite(lay.wallTop) ? lay.wallTop
    : lay.wallTop && Number.isFinite(lay.wallTop.z) ? lay.wallTop.z
      : Number.isFinite(lay.wallHeight) ? lay.wallHeight : board.scale.wall;
  // the wall-walk is a little lower than the top of the battlements
  const walkZ = Number.isFinite(lay.walk) ? lay.walk : Number.isFinite(lay.wallTop) || Number.isFinite(lay.wallHeight) ? top : top - 6;
  const spots = (side) => {
    const given = lay.wallWalk;
    const list = Array.isArray(given) ? given.filter((s) => s && s.side === side) : given && Array.isArray(given[side]) ? given[side] : [];
    const out = list.filter(pt).map((s) => [s.x - cx, s.y - cy, Number.isFinite(s.z) ? s.z : walkZ]);
    if (out.length > 0) return out;
    // none given: along the middle of the wall, clear of the gatehouse and the corner towers
    const at = side === "sw" ? [-2.3, -1.5, 1.5, 2.3] : [-2.2, -1.1, 0, 1.1, 2.2];
    return at.map((s) => (side === "sw" ? [s, wall - 0.35, walkZ] : [wall - 0.35, s, walkZ]));
  };
  // how far from the middle the court reaches: to the inner face of the walls
  const rect = lay.court && Number.isFinite(lay.court.x0) && Number.isFinite(lay.court.x1) ? lay.court : null;
  const inner = rect ? Math.min(wall - 0.3, Math.max(COURT_RING + 0.4, (rect.x1 - rect.x0) / 2)) : wall - 1;
  let breach = null;
  if (pt(lay.breach)) breach = [lay.breach.x - cx, lay.breach.y - cy];
  const king = pt(lay.king) ? [lay.king.x - cx, lay.king.y - cy, Number.isFinite(lay.king.z) ? lay.king.z : board.scale.keep * 0.6]
    : [0, 1.45, Math.round(board.scale.keep * 0.6)];
  const court = pt(lay.court) ? [lay.court.x - cx, lay.court.y - cy] : [castle.court.x - cx, castle.court.y - cy];
  const bridge = [terr.targets.gate.x - cx, terr.targets.gate.y - cy];
  const span = Math.hypot(gate[0] - bridge[0], gate[1] - bridge[1]) || 1;
  G = {
    layout, terr, cx, cy, wall, foot, top, inner, iso: board.iso, rect: terr.rect, ox: board.iso.ox, oy: board.iso.oy,
    gate,
    // on the drawbridge, 0.9 tile in from its outer end: as far as the ram goes
    ramSpot: [bridge[0] + ((gate[0] - bridge[0]) / span) * 0.9, bridge[1] + ((gate[1] - bridge[1]) / span) * 0.9],
    // open court the camera sees into, if the castle says where: [west, east]
    yards: Array.isArray(lay.yards) ? lay.yards.filter(pt).map((y) => [y.x - cx, y.y - cy]) : [],
    inside: R(lay.inside, [gate[0], gate[1] - 0.8]),
    outside: R(lay.outside, [gate[0], gate[1] + 1]),
    bridge,
    gateFace: R(lay.gateFace, [gate[0], gate[1] + 0.4]),
    door: R(lay.barracksDoor, [-1.9, 2]),
    court, king, breach,
    breachBySide: lay.breach && !breach ? { sw: R(lay.breach.sw, null), se: R(lay.breach.se, null) } : null,
    walk: { sw: spots("sw"), se: spots("se") },
    casts: new Map(),
  };
  if (layout) kept.byLayout.set(layout, G); else kept.plain = G;
  kept.last = G;
  return G;
}

/** A point nearer than c tiles (largest of |u|, |v|) to the castle's middle, moved straight out to c. */
function pushOut(p, c) {
  const au = Math.abs(p[0]), av = Math.abs(p[1]);
  if (au >= c || av >= c) return p;
  if (au > av) return [(p[0] < 0 ? -1 : 1) * c, p[1]];
  return [p[0], (p[1] < 0 ? -1 : 1) * c];
}

/** Does the segment a-b pass through the inside of the square of half-size B round the castle's middle? */
function blocked(a, b, B) {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 2; k++) {
    const d = b[k] - a[k];
    if (Math.abs(d) < 1e-12) {
      if (a[k] <= -B || a[k] >= B) return false;
    } else {
      let ta = (-B - a[k]) / d, tb = (B - a[k]) / d;
      if (ta > tb) { const s = ta; ta = tb; tb = s; }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
    }
  }
  return t1 - t0 > 1e-9;
}

const lengthOf = (pts) => {
  let sum = 0;
  for (let k = 1; k < pts.length; k++) sum += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  return sum;
};

/** The shortest way from a to b outside the moat, by its corners where the straight line is barred. */
function around(G, a, b) {
  const B = G.foot + 0.25, C = G.foot + 0.7;
  if (!blocked(a, b, B)) return [a, b];
  const ring = [[C, C], [-C, C], [-C, -C], [C, -C]];
  let best = null, bestLen = Infinity;
  for (let from = 0; from < 4; from++) for (const step of [1, 3]) for (let count = 1; count <= 3; count++) {
    const way = [a];
    for (let k = 0; k < count; k++) way.push(ring[(from + k * step) % 4]);
    way.push(b);
    let ok = true;
    for (let k = 1; k < way.length && ok; k++) ok = !blocked(way[k - 1], way[k], B);
    const len = ok ? lengthOf(way) : Infinity;
    if (len < bestLen) { best = way; bestLen = len; }
  }
  return best || [a, b];
}

/** The same way, ending `short` tiles before its end (never before `least` tiles from its start). */
function cutShort(way, short, least = 0.5) {
  const total = lengthOf(way), keep = Math.max(Math.min(total, least), total - short);
  const out = [way[0]];
  let done = 0;
  for (let k = 1; k < way.length; k++) {
    const seg = Math.hypot(way[k][0] - way[k - 1][0], way[k][1] - way[k - 1][1]);
    if (done + seg >= keep - 1e-9) {
      const f = seg > 0 ? (keep - done) / seg : 0;
      out.push([way[k - 1][0] + (way[k][0] - way[k - 1][0]) * f, way[k - 1][1] + (way[k][1] - way[k - 1][1]) * f]);
      return out;
    }
    out.push(way[k]);
    done += seg;
  }
  return out;
}

const COURT_RING = 2; // the middle of the court, between the walls and the keep

/** Which coordinate of a point in the court is square to the nearest wall: 0 (u) or 1 (v). */
const wallSide = (p) => (Math.abs(p[0]) > Math.abs(p[1]) ? 0 : 1);

/**
 * A way through the court from a to b, round the keep. It keeps the distance
 * from the walls that a has (its lane), so people who set out side by side
 * walk side by side and nobody steps into another's way.
 */
function courtWay(a, b, side = wallSide(a)) {
  const r = Math.max(COURT_RING - 0.3, Math.min(COURT_RING + 0.3, Math.abs(a[side])));
  const onRing = (p, s) => {
    const q = [Math.max(-r, Math.min(r, p[0])), Math.max(-r, Math.min(r, p[1]))];
    q[s] = p[s] < 0 ? -r : r;
    return q;
  };
  // how far round the ring a point is: from (r, r) along +v, the -u side, -v, the +u side
  const round = (q) => (q[1] >= r ? r - q[0] : q[0] <= -r ? 2 * r + (r - q[1]) : q[1] <= -r ? 4 * r + (q[0] + r) : 6 * r + (q[1] + r));
  const corners = [[r, r], [-r, r], [-r, -r], [r, -r]];
  const pa = onRing(a, side), pb = onRing(b, wallSide(b)), sa = round(pa), sb = round(pb), all = 8 * r, quarter = 2 * r;
  const ahead = (sb - sa + all) % all;
  const way = [a, pa];
  if (ahead <= all / 2) {
    for (let k = 1; k <= 4; k++) {
      const c = Math.floor(sa / quarter + 1e-9) + k;
      if (c * quarter - sa < ahead - 1e-9) way.push(corners[c % 4]);
    }
  } else {
    for (let k = 0; k < 4; k++) {
      const c = Math.ceil(sa / quarter - 1e-9) - k;
      if (sa - c * quarter < all - ahead - 1e-9 && sa - c * quarter > 1e-9) way.push(corners[((c % 4) + 4) % 4]);
    }
  }
  way.push(pb, b);
  return way;
}

const absolute = (G, way) => way.map((p) => [p[0] + G.cx, p[1] + G.cy, p[2] || 0]);

/** Which face a visitor threatens, and where along it (u for "sw", v for "se"). */
function sectionOf(G, route) {
  const terr = G.terr;
  if (route.target === "swWall") return { face: "sw", sec: terr.targets.swWall[route.slot].x - G.cx };
  if (route.target === "seWall") return { face: "se", sec: terr.targets.seWall[route.slot].y - G.cy };
  if (route.target === "range") {
    const spot = terr.range[route.slot], u = spot.x - G.cx, v = spot.y - G.cy;
    const lim = G.wall - 1;
    return v >= u ? { face: "sw", sec: Math.max(-lim, Math.min(lim, u)) } : { face: "se", sec: Math.max(-lim, Math.min(lim, v)) };
  }
  return { face: "sw", sec: 0 };
}

const onFace = (face, along, depth) => (face === "sw" ? [along, depth] : [depth, along]);

/** Where in the court the arrows shot over a face come down, and the shield-bearers stand. */
function underArrows(G, section) {
  if (G.yards.length >= 2) return G.yards[section.face === "sw" ? 0 : 1];
  return onFace(section.face, section.sec * 0.6, COURT_RING - 0.05);
}

// -------------------------------------------------------------------- casts
//
// A cast is everything about one actor that does not change while it lives:
// who its bodies are and the way each takes. Built once, kept per board,
// territory and layout.

function castFor(board, index, actor, layout, against) {
  const G = geoFor(board, index, layout);
  const unit = actor.unit;
  const visitor = Object.hasOwn(VISITOR, unit);
  if (!visitor && !Object.hasOwn(DEFENDER, unit)) throw new RangeError(`no moves for unit "${unit}"`);
  let count = 1, versus = "", slot = 0;
  if (!visitor) {
    count = Number.isFinite(actor.count) ? Math.max(1, Math.min(8, Math.round(actor.count))) : 1;
    versus = typeof against === "string" && Object.hasOwn(VISITOR, against) ? against : OPPONENT[unit];
    slot = Number.isInteger(actor.slot) && actor.slot > 0 ? Math.min(actor.slot, 12) : 0;
  }
  // a festival's way depends on the ladder crews it keeps clear of as well
  const clear = unit === "festival" && Array.isArray(actor.keepClearOf) ? "|" + actor.keepClearOf.join(",") : "";
  const id = unit + "|" + actor.eventId + "|" + count + "|" + versus + "|" + slot + clear;
  let cast = G.casts.get(id);
  if (!cast) {
    if (G.casts.size >= 4000) G.casts.clear();
    cast = visitor ? visitorCast(board, index, G, unit, String(actor.eventId), actor.keepClearOf) : defenderCast(board, index, G, unit, String(actor.eventId), count, versus, slot);
    cast.keyOf = null;
    cast.keys = [];
    G.casts.set(id, cast);
  }
  if (cast.keyOf !== actor.key) {
    cast.keyOf = actor.key;
    cast.keys = cast.members.map((_, k) => actor.key + "#" + k);
  }
  return cast;
}

const member = (seed) => ({
  seed, tr: null, A: null, L: null, E: null, S: null, D: null, k1: 0, k2: 0,
  lag: 0, lat: 0, latFrom: 0, latTo: 0, aside: 0, ex: 0, ey: 0, bulge: 0, phi: rand(seed, 1), slot: 0, order: 0, enter: null, inLen: 0,
});

/** The pace of its own every walker has: a little ahead or behind an even pace, never standing, never back. */
function ownPace(m, lead = 0.05, wave = 0.02) {
  const a = rand(m.seed, 2) * 2 - 1;
  m.k1 = (a < 0 ? -1 : 1) * (0.012 + Math.abs(a) * (lead - 0.012));
  m.k2 = (rand(m.seed, 3) * 2 - 1) * wave;
  return m;
}

/**
 * Where a knight is q of the way round his wheel (0 and 1 at the gate), the loop `size` of its full size:
 * sets _x, _y and the way he is going on the ground, _hx, _hy. The loop is round: out to his side, away
 * from the gate, across, and back at it; every rider of the squad to the same side, the outer one on
 * the wider loop, so no two ways cross.
 */
function wheelAt(cast, m, q, size) {
  const e = cast.end, A = cast.away * size, B = m.bulge * size;
  const off = A * Math.sin(Math.PI * q) ** 2, side = B * Math.sin(TAU * q);
  const doff = A * Math.PI * Math.sin(TAU * q), dside = B * TAU * Math.cos(TAU * q);
  _x = e[0] - e[2] * off - e[3] * side + m.ex;
  _y = e[1] - e[3] * off + e[2] * side + m.ey;
  _hx = -e[2] * doff - e[3] * dside;
  _hy = -e[3] * doff + e[2] * dside;
}

/** How far round his loop a knight is u of the way through the time of his wheel: the turn away is unhurried, the charge back fast. */
const knightTurn = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u < KNIGHT_TURN ? (0.5 * u) / KNIGHT_TURN : 0.5 + (0.5 * (u - KNIGHT_TURN)) / (1 - KNIGHT_TURN));

/** Screen pixels covered q of the way round a knight's loop of `size`. */
function loopPx(cum, q, size) {
  const f = clamp01(q) * LOOP_STEPS, i = Math.min(LOOP_STEPS - 1, Math.floor(f));
  return size * (cum[i] + (cum[i + 1] - cum[i]) * (f - i));
}

function visitorCast(board, index, G, unit, eventId, keepClearOf) {
  const iso = board.iso;
  const cast = { visitor: true, unit, G, pose: VISITOR[unit], stride: STRIDE[unit], loose: false, crowd: false, members: [], zone: 0, closeBy: 0, end: null, lead: null, route: null, stop: 2, section: null };
  const seedOfBody = (k) => seedOf(eventId + "#" + k);

  if (unit === "swarm" || unit === "festival") {
    // each body its own route, its own start and its own pace
    cast.loose = true;
    cast.crowd = true;
    const n = CROWD;
    const routes = [];
    // a festival's other half keeps off the sites the ladder crews on the board with it come from
    const avoid = unit === "festival" && Array.isArray(keepClearOf)
      ? keepClearOf.map((id) => routeFor(board, index, "ladder_crew", String(id)).site)
      : undefined;
    for (let k = 0; k < n; k++) routes.push(routeFor(board, index, unit, eventId, k, avoid));
    const times = crowdTimes(board, unit, eventId, n);
    for (let k = 0; k < n; k++) {
      const tr = routeTrack(routes[k], iso);
      const m = ownPace(member(seedOfBody(k)), 0.016, 0.008);
      profile(m, tr, [times[3 * k], 1 - times[3 * k + 1]], [0, tr.len], [OWN]);
      m.aside = times[3 * k + 2];
      m.slot = k;
      cast.members.push(m);
    }
    cast.route = routeFor(board, index, unit, eventId, 0);
    // who goes in first: the nearest to the gate
    const ends = cast.members.map((m, k) => [Math.round(Math.hypot(m.tr.xs[m.tr.n - 1] - G.cx - G.bridge[0], m.tr.ys[m.tr.n - 1] - G.cy - G.bridge[1]) * 1e6), k]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    ends.forEach(([, k], rank) => { cast.members[k].order = n > 1 ? rank / (n - 1) : 0; });
    return cast;
  }

  if (unit === "scouts") {
    // two runners, each with a route of its own: the event's, and one from another side
    cast.loose = true;
    const first = routeFor(board, index, unit, eventId);
    let second = null;
    for (let pass = 0; pass < 2 && !second; pass++) {
      // from another site if there is one among the first ten; never to the same spot of the wall
      for (let tryK = 2; tryK < (pass === 0 ? 12 : 60) && !second; tryK++) {
        const r = routeFor(board, index, unit, eventId + "~" + tryK);
        if ((pass === 1 || r.site !== first.site) && (r.target !== first.target || r.slot !== first.slot)) second = r;
      }
    }
    if (!second) second = routeFor(board, index, unit, eventId + "~2");
    [first, second].forEach((route, k) => {
      const tr = routeTrack(route, iso);
      const m = ownPace(member(seedOfBody(k)), 0.012, 0.004); // nearly even: a scout has no time to dawdle
      // The board's route comes from a site, runs once round the whole loop and darts at the wall:
      // far more than two seconds of running. A scout is seen only for the last of it: he comes out
      // of cover on the loop a quarter of the way round from where he will leave it, runs that arc,
      // stops to look and darts. So his pace is a runner's, not a streak's.
      // (He runs the arc at an even pace on the screen, not on the ground: a stretch that runs
      // across the screen is twice as many pixels a tile as one that runs up it.)
      const loopEndTiles = route.orbit ? route.orbit[1] * tr.len : tr.len * 0.97;
      const fromTiles = route.orbit ? loopEndTiles - SCOUT_ARC * (route.orbit[1] - route.orbit[0]) * tr.len : 0;
      const even = evenOnScreen(tr);
      at(tr, loopEndTiles);
      const loopEnd = _w / SCREEN_UNIT;
      at(tr, fromTiles);
      const from = _w / SCREEN_UNIT;
      const shift = k === 0 ? 0 : rand(m.seed, 6) * 0.012;
      profile(m, even, [0, SCOUT_LOOP_END - shift, SCOUT_DART - shift, 1], [from, loopEnd, loopEnd, even.len], [OWN, LINEAR, LINEAR]);
      m.section = sectionOf(G, route);
      if (k === 1 && route.orbit) {
        // both run the same loop round the walls: the second keeps a step to the inside of it
        // (the inside, so the bends make him no faster), from the moment he is seen
        at(even, from + 1);
        const hx = _hx, hy = _hy, x0 = _x, y0 = _y;
        m.lat = 0.22 * (hx * (G.cy - y0) - hy * (G.cx - x0) >= 0 ? 1 : -1);
        m.latFrom = from - 2;
        // and back on the loop itself before he stops: the dart turns him square to the wall
        m.latTo = loopEnd;
      }
      cast.members.push(m);
    });
    cast.route = first;
    return cast;
  }

  // everyone else: one route, and the bodies keep a formation on it
  const route = routeFor(board, index, unit, eventId);
  const tr = routeTrack(route, iso);
  const len = tr.len;
  cast.route = route;
  cast.section = sectionOf(G, route);
  const lead = ownPace(member(seedOf(eventId)));
  cast.lead = lead;
  const add = (k, lag, lat, ex, ey) => {
    const m = member(seedOfBody(k));
    m.tr = tr; m.lag = lag; m.lat = lat; m.ex = ex; m.ey = ey;
    cast.members.push(m);
    return m;
  };

  if (unit === "knights") {
    const n = 2 + (rand(seedOf(eventId), 5) < 0.5 ? 1 : 0);
    // ride in to the rally point, charge home from there: the last fifth of the way (and never less
    // than three tiles) in a ninth of the time, a third again as fast as the ride in
    // (at an even pace on the screen, not on the ground: see evenOnScreen)
    const even = evenOnScreen(tr), units = even.len, perTile = units / len;
    ownPace(lead, 0.02, 0.005); // a squad rides at an even pace: the charge is what stands out
    const rally = Math.max(units * 0.4, units - Math.max(3 * perTile, KNIGHT_CHARGE * units));
    profile(lead, even, [0, KNIGHT_RALLY, KNIGHT_HOME], [0, rally, units], [OWN, LINEAR]);
    // they close up abreast on the last two tiles before the rally, and charge as a line
    cast.zone = units - rally + 2 * perTile;
    cast.closeBy = units - rally;
    // how far from the gate the wheel takes them, in tiles
    cast.away = Math.min(KNIGHT_DEPTH, len * 0.5);
    // abreast at the gate, square to the way in
    at(tr, len);
    const nx = -_hy, ny = _hx;
    const turn = rand(seedOf(eventId), 9) < 0.5 ? 1 : -1;
    cast.end = [_x, _y, _hx, _hy];
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) * 0.5;
      // they wheel as one, all to the same side, the outer rider on the wider loop: no two ways cross
      const m = add(k, 0.25 * k * perTile, off, nx * off, ny * off);
      m.tr = even;
      m.bulge = turn * (0.85 + turn * off * 0.5);
    }
    // screen pixels each rider covers on his loop, q of the way round: his legs keep to his own way
    cast.loops = cast.members.map((m) => {
      const cum = new Float64Array(LOOP_STEPS + 1);
      let px = 0, py = 0;
      for (let i = 0; i <= LOOP_STEPS; i++) {
        wheelAt(cast, m, i / LOOP_STEPS, 1);
        const sx = (_x - _y) * iso.half, sy = (_x + _y) * iso.quarter;
        if (i > 0) cum[i] = cum[i - 1] + Math.hypot(sx - px, sy - py);
        px = sx; py = sy;
      }
      return cum;
    });
    return cast;
  }

  if (unit === "ladder_crew") {
    profile(lead, tr, [0, 1], [0, len], [OWN]);
    cast.zone = 3;
    const wallDir = route.target === "seWall" ? [0, 1] : [1, 0];
    // each on the side of the file it will stand on at the wall, so their ways do not cross
    at(tr, len);
    const across = wallDir[0] * -_hy + wallDir[1] * _hx >= 0 ? 1 : -1;
    for (let k = 0; k < 2; k++) {
      const off = (k === 0 ? -1 : 1) * 0.42;
      add(k, 1.7 * k, off * 0.6 * across, wallDir[0] * off, wallDir[1] * off);
    }
    return cast;
  }

  if (unit === "archers") {
    const n = 3 + (rand(seedOf(eventId), 5) < 0.4 ? 1 : 0);
    lead.k1 = 0.1; lead.k2 = 0;
    profile(lead, tr, [0, ARCHER_STOP, 1], [0, len, len], [OWN, LINEAR]);
    cast.zone = 2.5;
    cast.stop = ARCHER_STOP;
    // in a line along the range: square to the way to the castle
    const spot = G.terr.range[route.slot];
    let tx = 1, ty = 0;
    if (route.slot >= 6) { tx = 0; ty = 1; } else if (route.slot >= 4) {
      const ru = spot.x - G.cx - G.foot, rv = spot.y - G.cy - G.foot, rl = Math.hypot(ru, rv) || 1;
      tx = -rv / rl; ty = ru / rl;
    }
    // the first of the file takes the far end of the line, and each walks on the side he will stand on:
    // nobody crosses anybody's way
    at(tr, len);
    // (square on to the line either is as good: then always the same, in every territory)
    const forward = tx * _hx + ty * _hy < -1e-6 ? -1 : 1, across = tx * -_hy + ty * _hx < -1e-6 ? -1 : 1;
    for (let k = 0; k < n; k++) {
      const off = forward * ((n - 1) / 2 - k) * 0.72;
      add(k, 0.6 * k, off * 0.45 * across, tx * off, ty * off);
    }
    return cast;
  }

  if (unit === "catapult") {
    lead.k1 = 0.08; lead.k2 = 0;
    profile(lead, tr, [0, CATAPULT_STOP, 1], [0, len, len], [OWN, LINEAR]);
    cast.stop = CATAPULT_STOP;
    add(0, 0, 0, 0, 0);
    return cast;
  }

  // the ram: one body, one steady way
  if (unit === "ram") {
    ownPace(lead, 0.03, 0.01);
    profile(lead, tr, [0, 1], [0, len], [OWN]);
    // square to the way in at the gate: the side a second ram comes up on
    // square to the way in at the gate, on the side away from the castle: where a second ram comes up
    at(tr, len);
    const away = -_hy * (_x - G.cx) + _hx * (_y - G.cy) >= 0 ? 1 : -1;
    cast.endN = [-_hy * away, _hx * away];
    add(0, 0, 0, 0, 0);
    return cast;
  }
  // villager, impostor: a stroller. His pace is his own by a good deal (well ahead of an even pace
  // or well behind it half way up the road), and one in four stops somewhere on the upper half of
  // the road to look at the castle before he walks on. So those who follow one another up the road
  // close up and string out and never keep step: nobody walks in a queue.
  ownPace(lead, 0.13, 0.03);
  if (rand(lead.seed, 12) < 0.27) {
    const at = 0.42 + rand(lead.seed, 13) * 0.3, rest = 0.05 + rand(lead.seed, 14) * 0.04;
    const there = len * Math.min(0.92, at * 1.1);
    profile(lead, tr, [0, at, at + rest, 1], [0, there, there, len], [OWN, LINEAR, OWN]);
  } else profile(lead, tr, [0, 1], [0, len], [OWN]);
  add(0, 0, 0, 0, 0);
  return cast;
}

const crowdClocks = new WeakMap();

/**
 * When each body of a crowd sets out and how long before the blow it is
 * there, as fractions of the approach, and a step aside at the start for one
 * who would appear on another's spot: [from0, early0, aside0, from1, ...].
 *
 * Those of one site come out one after another and arrive in the same order,
 * so they are strung out along their ways. Their ways are the board's and may
 * still run together for a stretch, so each body in turn is checked against
 * those already placed and set out a little later or sooner until it walks
 * inside nobody for longer than it takes two ways to cross. Worked out once
 * per event, in the first territory's tiles, so all four castles get the same
 * crowd whichever is asked first.
 */
function crowdTimes(board, unit, eventId, n) {
  let mine = crowdClocks.get(board);
  if (!mine) crowdClocks.set(board, (mine = new Map()));
  const id = unit + "|" + eventId;
  let times = mine.get(id);
  if (times) return times;
  if (mine.size >= 2000) mine.clear();
  const iso = board.iso, SAMPLES = 100, NEAR = 0.17 * 0.17;
  const routes = [], fromSite = {}, depths = [], bridge = board.territories[0].targets.gate;
  for (let k = 0; k < n; k++) {
    const route = routeFor(board, 0, unit, eventId, k), end = route.points[route.points.length - 1];
    routes.push(route);
    depths.push(Math.hypot(end.x - bridge.x, end.y - bridge.y));
    (fromSite[route.site] ||= []).push(k);
  }
  // of one site, whoever will stand nearest the gate comes out first: nobody has to overtake on a shared way
  for (const group of Object.values(fromSite)) group.sort((a, b) => depths[a] - depths[b] || a - b);
  times = new Float64Array(3 * n);
  const placed = [];
  for (let k = 0; k < n; k++) {
    const tr = routeTrack(routes[k], iso);
    const m = ownPace(member(seedOf(eventId + "#" + k)), 0.016, 0.008);
    const group = fromSite[routes[k].site], rank = group.indexOf(k);
    const gap = Math.min(0.032, 0.15 / Math.max(1, group.length - 1));
    const from = (rank + rand(m.seed, 6) * 0.3) * gap;
    // whoever stands nearest the gate is there first, so nobody has to walk through those already standing
    const early = Math.max(0, 0.085 - depths[k] * 0.035) + rand(m.seed, 7) * 0.01;
    // two who would appear on one spot: the later one a step to the side, for his first tiles
    let aside = 0;
    at(tr, 0);
    for (const step of [0, 0.26, -0.26, 0.52, -0.52, 0.78, -0.78, 1.04]) {
      const sx = tr.xs[0] - _hy * step, sy = tr.ys[0] + _hx * step;
      aside = step;
      if (placed.every((other) => Math.hypot(sx - other[0], sy - other[1]) >= 0.24)) break;
    }
    let best = null, bestScore = Infinity, bestFrom = from, bestEarly = early;
    for (let attempt = 0; attempt < 45 && bestScore > 2; attempt++) {
      // a little later, a little sooner, further each time; and there a little sooner or later
      const step = Math.floor(attempt / 3);
      const shift = Math.ceil(step / 2) * (step % 2 === 1 ? 1 : -1) * 0.014;
      const f = Math.max(0, from + shift), e = Math.max(0, early + [0, 0.025, -0.025][attempt % 3]);
      profile(m, tr, [f, 1 - e], [0, tr.len], [OWN]);
      const pts = new Float64Array(2 * (SAMPLES + 1));
      for (let s = 0; s <= SAMPLES; s++) {
        run(m, s / SAMPLES);
        const side = aside * (1 - smooth(_l / 2));
        at(tr, _l);
        pts[2 * s] = _x - _hy * side; pts[2 * s + 1] = _y + _hx * side;
      }
      // the longest stretch it would walk inside one of those before it
      let score = 0;
      for (let j = 0; j < placed.length && score < bestScore; j++) {
        const other = placed[j];
        let together = 0;
        for (let s = 0; s <= SAMPLES; s++) {
          const dx = pts[2 * s] - other[2 * s], dy = pts[2 * s + 1] - other[2 * s + 1];
          together = dx * dx + dy * dy < NEAR ? together + 1 : 0;
          if (together > score) score = together;
        }
      }
      if (score < bestScore) { best = pts; bestScore = score; bestFrom = f; bestEarly = e; }
    }
    placed.push(best);
    times[3 * k] = bestFrom;
    times[3 * k + 1] = bestEarly;
    times[3 * k + 2] = aside;
  }
  mine.set(id, times);
  return times;
}

/** The way in: from where a body stands at the end of its approach, over the bridge, through the gate, to a place in the court. */
function enterTrack(cast, m, k, x, y) {
  const G = cast.G, n = cast.members.length;
  // places in the court, in two rows either side of the way in
  const col = k - (n - 1) / 2;
  const du = n === 1 ? (m.phi - 0.5) * 1.2 : col * 0.3, dv = n === 1 ? 0 : (k % 2 === 0 ? 0.16 : -0.16);
  const lim = COURT_RING + 0.3;
  const dest = [Math.max(-lim, Math.min(lim, G.court[0] + du)), G.court[1] + dv];
  const start = [x - G.cx, y - G.cy];
  const way = [start, G.bridge, G.outside, G.gate, G.inside, dest];
  m.enter = pathTrack(absolute(G, way), G.iso, 0.25);
  m.inLen = Math.hypot(start[0] - G.bridge[0], start[1] - G.bridge[1]);
}

// ---------------------------------------------------------------- defenders

const visitorAt = (unit, eventId, along) => ({ key: "", unit, eventId, phase: "approach", along, p: along, flagged: false, count: 1 });

function defenderCast(board, index, G, unit, eventId, count, versus, slot = 0) {
  // Another squad of the same kind is out already (actor.slot > 0): this one takes places of its own,
  // a step further back (`back` tiles) and half a place to the side (`side`, every other slot).
  const back = 0.45 * Math.min(slot, 4), side = slot % 2 === 1 ? 1 : 0;
  // on the wall-walk and in a row in the court there is less room: a place along and a step back each
  const [slotAlong, slotDeep] = SLOT_STEP[slot % SLOT_STEP.length];
  const iso = board.iso;
  const cast = { visitor: false, unit, G, versus, pose: DEFENDER[unit], stride: STRIDE[unit], members: [], threat: null, shoots: unit === "def_archers" };
  const seed = seedOf(eventId + "|" + unit);
  const post = (way, face, extra) => {
    const m = { tr: pathTrack(absolute(G, way), iso), delay: 0, span: 1, rank: 0, gapTiles: 0, face, seed: seedOf(eventId + "|" + unit + "#" + cast.members.length), fixed: null, ...extra };
    m.phi = rand(m.seed, 1);
    cast.members.push(m);
    return m;
  };
  const fixed = (p, face) => cast.members.push({ tr: null, delay: 0, span: 1, face, seed, phi: 0, fixed: [p[0] + G.cx, p[1] + G.cy, p[2] || 0] });
  // one after another through a narrow place: `gap` tiles apart on the way
  // (whoever has furthest to go leaves first, so nobody is overtaken)
  const inFile = (gap) => {
    const n = cast.members.length;
    // (lengths to a millionth of a tile: the same order in every territory)
    const order = cast.members.map((m, k) => [Math.round(m.tr.len * 1e6), k]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    order.forEach(([, k], rank) => {
      const m = cast.members[k];
      const part = Math.min(gap / (m.tr.len || 1), 0.3 / Math.max(1, n - 1));
      m.delay = part * rank;
      m.span = 1 - part * (n - 1);
      m.rank = rank;
      m.gapTiles = gap;
    });
  };
  const facing = (from, to) => ((to[0] - from[0]) - (to[1] - from[1]) >= 0 ? 1 : -1);
  const spread = (k, n, step) => (k - (n - 1) / 2) * step;
  // Side by side across the court before the barracks door, each in a lane of his own round the keep.
  // Whoever has the shortest way takes the lane nearest the walls and the longest the one nearest the
  // keep, so nobody has to cross a lane that somebody is still walking in.
  const doorSide = wallSide(G.door);
  const doorsFor = (ends) => {
    const sign = G.door[doorSide] < 0 ? -1 : 1;
    const lane = (off) => {
      const spot = [G.door[0], G.door[1]];
      spot[doorSide] = sign * (COURT_RING + off);
      // (another squad there already: a step further from the corner, towards the middle of the court)
      spot[1 - doorSide] -= Math.sign(spot[1 - doorSide] || 1) * 0.3 * Math.min(slot, 4);
      return spot;
    };
    const order = ends.map((end, k) => [Math.round(lengthOf(courtWay(lane(0), end, doorSide)) * 1e6), k]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const doors = new Array(ends.length);
    order.forEach(([, k], rank) => { doors[k] = lane(spread(ends.length - 1 - rank, ends.length, Math.min(0.28, 0.56 / ends.length))); });
    return doors;
  };
  // (walk them: door, lane, the place itself; `up` when the place is on a wall)
  const fromBarracks = (ends, face, ups) => {
    const doors = doorsFor(ends);
    ends.forEach((end, k) => post(ups ? [...courtWay(doors[k], end, doorSide), [end[0], end[1], ups[k][2]], ups[k]] : courtWay(doors[k], end, doorSide), typeof face === "function" ? face(k) : face));
  };

  // Whoever goes out through the gate forms up in the court behind it. (The barracks door may be at the far
  // end of the court, and there are 0.6 s to be out and in place.)
  const musterOf = (k) => [G.inside[0] + spread(k, count, Math.min(0.3, 0.9 / count)) + side * 0.15, G.inside[1] - Math.min(0.5, 0.6 * back)];

  if (unit === "king") { fixed(G.king, -1); return cast; }
  if (unit === "portcullis") { fixed(G.gateFace, -1); return cast; }

  // what they are out for: where the visitor is met, and which wall it goes for
  const crowd = versus === "swarm" || versus === "festival";
  const route = routeFor(board, index, versus, eventId, crowd ? 0 : undefined);
  const section = sectionOf(G, route);
  const meetAt = (along) => {
    const c = centreOf(bodiesFor(board, index, visitorAt(versus, eventId, along), 0, G.layout));
    return [c.x - G.cx, c.y - G.cy];
  };
  const out = [G.gate, G.outside, G.bridge];

  if (unit === "patrol" || unit === "sortie") {
    const meet = meetAt(1 - REACH);
    cast.threat = meet;
    const way = cutShort(around(G, G.bridge, pushOut(meet, G.foot + 0.5)), STANDOFF + back);
    const end = way[way.length - 1], before = way[way.length - 2];
    const dl = Math.hypot(end[0] - before[0], end[1] - before[1]) || 1;
    const nx = -(end[1] - before[1]) / dl, ny = (end[0] - before[0]) / dl;
    for (let k = 0; k < count; k++) {
      const off = spread(k, count, 0.75) + side * 0.375;
      const mine = pushOut([end[0] + nx * off, end[1] + ny * off], G.foot + 0.4);
      post([musterOf(k), ...out, ...around(G, G.bridge, mine).slice(1)], facing(mine, meet), { moving: "ride" });
    }
    inFile(0.45);
    return cast;
  }

  if (unit === "lone_scout") {
    // out beside the visitor's way, where it will come by
    const meet = meetAt(1 - REACH);
    // three quarters of the way up, or earlier for a visitor who is so far ahead of an even pace that
    // he is nearly at the bridge by then: the rider goes out to look, he does not wait at the gate
    let there = meet;
    if (versus !== "scouts") {
      for (let along = 0.75; along >= 0.45; along -= 0.05) {
        there = meetAt(along);
        if (Math.hypot(there[0] - G.bridge[0], there[1] - G.bridge[1]) >= 3.4) break;
      }
    }
    cast.threat = meet;
    const dl = Math.hypot(there[0] - G.bridge[0], there[1] - G.bridge[1]) || 1;
    const nx = (-(there[1] - G.bridge[1]) / dl) * 0.9, ny = ((there[0] - G.bridge[0]) / dl) * 0.9;
    // on the side away from the walls; either side when it makes no difference
    const farther = Math.max(Math.abs(there[0] + nx), Math.abs(there[1] + ny)) - Math.max(Math.abs(there[0] - nx), Math.abs(there[1] - ny));
    const side = Math.abs(farther) < 0.05 ? (rand(seed, 2) < 0.5 ? 1 : -1) : farther > 0 ? 1 : -1;
    const out1 = side + (side >= 0 ? 1 : -1) * back;
    let beside = pushOut([there[0] + nx * out1, there[1] + ny * out1], G.foot + 0.6);
    // not where the visitor is met either
    const gap = Math.hypot(beside[0] - meet[0], beside[1] - meet[1]);
    if (gap < 1.1) beside = pushOut(gap > 1e-6 ? [meet[0] + ((beside[0] - meet[0]) / gap) * 1.1, meet[1] + ((beside[1] - meet[1]) / gap) * 1.1] : [meet[0] + 1.1, meet[1]], G.foot + 0.6);
    const full = around(G, G.bridge, beside);
    const way = cutShort(full, Math.max(0, lengthOf(full) - 6.5), 0);
    post([musterOf(0), ...out, ...way.slice(1)], facing(way[way.length - 1], there), { moving: "ride" });
    return cast;
  }

  if (unit === "gatekeeper") {
    const spots = [[-0.5, 0.7], [0.5, 0.7], [0, 0.35], [-1, 1], [1, 1], [-1.5, 0.6], [1.5, 0.6], [0, 1.4]];
    for (let k = 0; k < count; k++) {
      const s = spots[k % spots.length];
      const mine = [G.bridge[0] + s[0] + side * 0.25, G.bridge[1] + s[1] + back];
      post([musterOf(k), ...out, mine], facing(mine, [mine[0], mine[1] + 1]), { resting: "stand" });
    }
    inFile(0.5);
    return cast;
  }

  if (unit === "barricade") {
    // an arc before the end of the bridge
    for (let k = 0; k < count; k++) {
      const step = count > 1 ? Math.min(1.92 / (count - 1), 1.25) : 0.6;
      const turn = (count > 1 ? spread(k, count, step) : 0) + side * step * 0.5, r = 1.9 + back;
      const mine = [G.bridge[0] + r * Math.sin(turn), G.bridge[1] + r * Math.cos(turn)];
      post([musterOf(k), ...out, mine], facing(mine, [mine[0], mine[1] + 1]), { resting: "stand" });
    }
    inFile(0.5);
    return cast;
  }

  if (unit === "brace") {
    // shoulder to the gate from the inside, a second row behind
    const spots = [[-0.32, -0.55], [0.32, -0.55], [0, -0.9], [-0.64, -0.9], [0.64, -0.9], [-0.32, -1.25], [0.32, -1.25], [0, -1.6]];
    const ends = [];
    for (let k = 0; k < count; k++) {
      const s = spots[k % spots.length];
      // (another squad there already: a row further back, no further than the keep allows)
      ends.push([G.gate[0] + s[0] + side * 0.16, G.gate[1] + s[1] - 0.35 * Math.floor(k / spots.length) - 0.35 * Math.min(slot, 2)]);
    }
    fromBarracks(ends, (k) => facing(ends[k], G.gate));
    inFile(0.4);
    return cast;
  }

  const inward = G.inner - 0.15; // the court side of a wall: where the way up stands
  const under = (c) => Math.max(-inward, Math.min(inward, c));
  const fit = (first, n, step, lo, hi) => Math.max(lo, Math.min(hi - (n - 1) * step, first));

  if (unit === "def_archers") {
    // the spots of the wall-walk nearest the threatened section
    const meet = meetAt(1 - REACH);
    cast.threat = meet;
    // (on the gate's face only those on the same side of the gatehouse; more archers than spots stand between them)
    const along = section.face === "sw" ? 0 : 1, sec = section.sec;
    const near = G.walk[section.face].filter((s) => section.face !== "sw" || s[0] * sec >= 0)
      .map((s, k) => [Math.abs(s[along] - sec), k, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((e) => e[2]);
    const spots = (near.length > 0 ? near : G.walk[section.face]).map((s) => {
      // another squad up there already: between the spots, on the side away from the gatehouse
      if (slot === 0) return s;
      const moved = [s[0], s[1], s[2]], lim = G.wall - 0.9;
      moved[along] = Math.max(-lim, Math.min(lim, s[along] + slotAlong * 1.5 * (s[along] > 0 ? -1 : 1)));
      moved[1 - along] -= Math.min(0.55, slotDeep); // and a step back on the wall-walk
      return moved;
    });
    const places = spots.slice(0, count);
    for (let k = spots.length; k < count; k++) {
      // half way between two that are taken, then beyond the last
      const a = places[(k - spots.length) % spots.length], b = places[(k - spots.length + 1) % spots.length];
      const extra = [a[0], a[1], a[2]];
      extra[along] = spots.length > 1 && k - spots.length < spots.length - 1 ? (a[along] + b[along]) / 2 : a[along] + 0.4 * (k - spots.length + 1) * (a[along] < 0 ? 1 : -1);
      places.push(extra);
    }
    fromBarracks(places.map((mine) => onFace(section.face, under(mine[along]), inward)), (k) => facing(places[k], meet), places);
    inFile(0.4);
    return cast;
  }

  if (unit === "mason") {
    // on the wall at the breach, where the castle says it is; else on the wall the visitor goes for
    let face = section.face, sec = section.sec;
    const given = G.breach || (G.breachBySide && G.breachBySide[face]);
    if (given) {
      face = given[1] >= given[0] ? "sw" : "se";
      sec = face === "sw" ? given[0] : given[1];
    }
    // (another squad up there already: half a place along and a step back on the wall-walk, which is
    // all the room there is between the gatehouse and the corner tower)
    const walk = G.walk[face][0], depth = (face === "sw" ? walk[1] : walk[0]) - 0.2;
    const half = slotAlong, inner = depth - Math.min(0.55, slotDeep);
    // Clear of the corner: never as far along as the masons of the other face may stand back, so the
    // two faces' masons do not meet there. Closer together when that leaves too little room.
    const corner = depth - 0.55 - 0.4, low = face === "sw" ? 1.2 : -corner;
    let gap = 0.55;
    if (count > 1) gap = Math.max(0.3, Math.min(0.55, (corner - low - Math.abs(half)) / (count - 1)));
    let first = fit(sec - spread(count - 1, count, gap), count, gap, -corner + Math.abs(half), corner - Math.abs(half));
    if (face === "sw" && first < 1.2 && first + (count - 1) * gap > -1.2) {
      // not on top of the gatehouse
      first = sec >= 0 ? 1.2 : -1.2 - (count - 1) * gap;
    }
    const places = [];
    for (let k = 0; k < count; k++) places.push([...onFace(face, first + k * gap + (first >= 0 ? -half : half), inner), walk[2]]);
    fromBarracks(places.map((mine) => onFace(face, under(mine[face === "sw" ? 0 : 1]), inward)), face === "sw" ? -1 : 1, places);
    inFile(0.4);
    return cast;
  }

  // shields: in the court under the arrows, in a row along the nearest wall
  const fall = underArrows(G, section), row = 1 - wallSide(fall);
  // (another squad already there: half a place along and a step nearer the wall)
  const first = fit(fall[row] - spread(count - 1, count, 0.6), count, 0.6, -2.2, 2.2) + slotAlong;
  const ends = [];
  for (let k = 0; k < count; k++) {
    const mine = [fall[0], fall[1]];
    mine[row] = first + k * 0.6;
    mine[1 - row] += (fall[1 - row] >= 0 ? 1 : -1) * Math.min(0.5, slotDeep * 0.7);
    ends.push(mine);
  }
  fromBarracks(ends, section.face === "sw" ? -1 : 1);
  inFile(0.4);
  return cast;
}

// ---------------------------------------------------------------- the bodies

const body = (key, unit, x, y, z, dir, walkT, flagged, pose, act) => ({ key, unit, x, y, z, dir, walkT, flagged, pose, act });

/** Which way a body heading (hx, hy) looks on the screen; `other` when it goes straight up or down. */
const lookOf = (hx, hy, other) => (hx - hy > 0.18 ? 1 : hx - hy < -0.18 ? -1 : other);

/** A point just outside its territory's edge, brought back in (tiles in, tiles out through _x, _y). */
function keepIn(G, x, y) {
  const half = G.iso.half, quarter = G.iso.quarter, r = G.rect;
  const sx = G.ox + (x - y) * half, sy = G.oy + (x + y) * quarter;
  const cx = sx < r.sx0 + 3 ? r.sx0 + 3 : sx > r.sx1 - 3 ? r.sx1 - 3 : sx;
  const cy = sy < r.sy0 + 3 ? r.sy0 + 3 : sy > r.sy1 - 3 ? r.sy1 - 3 : sy;
  if (cx === sx && cy === sy) { _x = x; _y = y; return; }
  const a = (cx - G.ox) / half, b = (cy - G.oy) / quarter;
  _x = (a + b) / 2; _y = (b - a) / 2;
}

// What lane() leaves behind for one body.
let _bx = 0, _by = 0, _bhx = 0, _bhy = 0, _bd = 0, _bv = 0;

/**
 * One body of a visitor at `a` of its approach: position _bx, _by, heading
 * _bhx, _bhy, screen pixels covered _bd and whether it moves (_bv: 1 on, -1
 * back, 0 standing). A formation's bodies hang on their leader: leadL tiles
 * along the route, moving leadV, having covered leadD pixels and standing at
 * pixel leadW of the route. (Knights on their wheel: see wheelAt.)
 */
function lane(cast, m, a, leadL, leadV, leadD, leadW) {
  if (cast.loose) {
    run(m, a);
    const v = _v, l = _l;
    at(m.tr, l);
    _bx = _x; _by = _y; _bhx = _hx; _bhy = _hy; _bd = covered(m); _bv = v;
    // a runner who shares the loop with another keeps to the inside of it
    if (m.lat !== 0) {
      const side = m.lat * smooth((l - m.latFrom) / 2) * (m.latTo > 0 ? 1 - smooth((l - m.latTo + 2) / 2) : 1);
      _bx -= _hy * side; _by += _hx * side;
    }
    if (m.aside !== 0) {
      const side = m.aside * (1 - smooth(l / 2));
      keepIn(cast.G, _bx - _hy * side, _by + _hx * side);
      _bx = _x; _by = _y;
    }
    return;
  }
  const tr = m.tr, zone = cast.zone;
  // w: 0 on the march, 1 in place at the end; in between the file closes up and takes its places
  const w = zone > 0 ? smooth((leadL - (tr.len - zone)) / (zone - cast.closeBy)) : 1;
  let l = leadL - m.lag * (1 - w);
  if (l < 0) l = 0;
  at(tr, l);
  _bd = leadD - leadW + _w;
  if (_bd < 0) _bd = 0;
  _bv = l > 0 || m.lag === 0 ? leadV : 0;
  _bhx = _hx; _bhy = _hy;
  if (m.lat === 0 && m.ex === 0 && m.ey === 0) { _bx = _x; _by = _y; return; }
  // the formation opens up once it is out of its site
  const side = m.lat * (0.5 + 0.5 * smooth(l / 2)) * (1 - w);
  const x = _x - _hy * side + m.ex * w, y = _y + _hx * side + m.ey * w;
  // (a way may run along the very edge of the territory; whoever marches beside it stays inside too)
  keepIn(cast.G, x, y);
  _bx = _x; _by = _y;
}

function visitorBodies(cast, actor, t, bodies, shots) {
  const unit = cast.unit, G = cast.G, ms = cast.members, n = ms.length;
  const phase = actor.phase, flagged = actor.flagged === true, stride = cast.stride;
  const p = clamp01(actor.p);
  const strike = phase === "strike", leaving = phase === "leave";
  // the impostor's blow is that he gets in
  const enter = phase === "enter" || (strike && unit === "impostor");
  const a = strike || enter ? 1 : clamp01(actor.along);
  // where a leaving visitor turned round: its legs go on from there
  const turned = leaving ? (p < 1 - 1e-9 ? clamp01(a / (1 - p)) : 1) : 0;

  // the formation's leader, once for all its bodies
  const lead = cast.lead;
  let leadL = 0, leadV = 0, leadD = 0, leadW = 0, wheeling = false, turnL = 0, turnD = 0, turnW = 0;
  let wheelQ = 0, wheelSize = 1, wheelBefore = 0;
  if (lead) {
    if (leaving) { run(lead, turned); turnL = _l; at(lead.tr, _l); turnW = _w; turnD = covered(lead); }
    run(lead, a);
    leadL = _l; leadV = _v;
    at(lead.tr, _l);
    leadW = _w; leadD = covered(lead);
    if (unit === "knights") {
      if (strike) {
        // at the gate for a moment, away in a loop, and at it again: as big a loop as the time allows
        const u = p <= 0.12 ? 0 : (p - 0.12) / 0.88;
        wheelQ = knightTurn(u);
        wheelSize = Math.min(1, (0.88 * (Number.isFinite(actor.dur) && actor.dur > 0 ? actor.dur : TAIL_S)) / KNIGHT_STRIKE_LOOP_S);
        wheelBefore = 1;
        leadV = u <= 0 ? 0 : wheelQ < 0.5 ? -1 : 1;
        wheeling = true;
      } else if (a > KNIGHT_HOME) {
        wheelQ = knightTurn((a - KNIGHT_HOME) / (1 - KNIGHT_HOME));
        wheelSize = 1;
        wheelBefore = 0;
        leadV = wheelQ < 0.5 ? -1 : 1;
        wheeling = true;
      }
    }
  }

  // a ram with another on the road: how far beside the way in it comes up, in tiles
  const fan = unit === "ram" && Number.isInteger(actor.slot) && actor.slot > 0 ? Math.min(actor.slot, 3) * RAM_FAN : 0;

  for (let k = 0; k < n; k++) {
    const m = ms[k];

    if (enter) {
      lane(cast, m, 1, leadL, 0, leadD, leadW);
      const before = _bd;
      if (!m.enter) enterTrack(cast, m, k, _bx, _by);
      const tr = m.enter;
      let l;
      if (n === 1) {
        // one walker: in at a walk, and the impostor has time left for what he came for
        l = tr.len * smooth(unit === "impostor" ? p / 0.7 : p);
      } else {
        // a crowd: each in turn over the bridge, all at one pace
        // (they stand a tile back from the bridge, so the last of them has a way to go before his turn:
        // the turns are spread wide and the walk in is brisk, or all of them would be moving at once)
        const pace = (tr.len - m.inLen) / 0.36;
        l = (p - Math.max(0, 0.03 + 0.6 * m.order - m.inLen / pace)) * pace;
        if (l < 0) l = 0;
      }
      const moving = l > 0 && l < tr.len;
      at(tr, l);
      const inside = !moving && l > 0 && unit === "impostor";
      bodies.push(body(cast.keys[k], unit, _x, _y, 0, lookOf(_hx, _hy, 1), (before + _w) / stride, flagged,
        moving ? cast.pose : inside ? "act" : "stand", inside ? clamp01((p - 0.7) / 0.3) : 0));
      continue;
    }

    let turnedAt = 0;
    if (leaving) { lane(cast, m, turned, turnL, 0, turnD, turnW); turnedAt = _bd; }
    lane(cast, m, a, leadL, leadV, leadD, leadW);
    let x = _bx, y = _by;
    let hx = _bhx, hy = _bhy;
    const toCastle = (G.cx - x) - (G.cy - y) >= 0 ? 1 : -1;
    let moving = _bv !== 0 && phase !== "wait";
    let back = leaving || _bv < 0;
    let walkT = (leaving ? 2 * turnedAt - _bd : _bd) / stride;
    if (wheeling) {
      // round his own loop, facing the way he goes: a turn, not a reverse
      const cum = cast.loops[k];
      wheelAt(cast, m, wheelQ, wheelSize);
      x = _x; y = _y; hx = _hx; hy = _hy;
      moving = leadV !== 0;
      back = false;
      walkT = (lead.D[lead.D.length - 1] + (wheelBefore ? cum[LOOP_STEPS] : 0) + loopPx(cum, wheelQ, wheelSize)) / stride;
    }
    if (fan !== 0) {
      // a second ram on the road at once comes up beside the first at the gate, not into it
      // (actor.slot): over its last tiles it bears off to the side away from the castle
      const side = fan * smooth((leadL - (cast.lead.tr.len - 8)) / 5);
      keepIn(G, x + cast.endN[0] * side, y + cast.endN[1] * side);
      x = _x; y = _y;
    }
    let dir = moving ? lookOf(back ? -hx : hx, back ? -hy : hy, toCastle) : toCastle;
    let pose = cast.pose, act = 0;

    if (strike) {
      moving = false;
      pose = "act";
      if (unit === "swarm" || unit === "festival") {
        // a surge at the gate and back, each body in its own time
        const surge = 0.09 * Math.sin(Math.PI * (1.5 * p + m.phi)) ** 2 * Math.min(1, p * 8);
        x += hx * surge; y += hy * surge;
        act = (p * 2 + m.phi) % 1;
      } else if (unit === "ram") {
        // onto the bridge, then back and forth against the gate (one beside another swings where it is)
        const ox = fan !== 0 ? 0 : G.ramSpot[0] + G.cx - x, oy = fan !== 0 ? 0 : G.ramSpot[1] + G.cy - y;
        const on = p < 0.2 ? smooth(p / 0.2) : 1;
        const swing = p < 0.2 ? 0 : 2.5 * ((p - 0.2) / 0.8);
        const q = on - 0.3 * Math.sin(Math.PI * swing) ** 2;
        walkT += (Math.hypot((ox - oy) * G.iso.half, (ox + oy) * G.iso.quarter) * on) / stride;
        x += ox * q; y += oy * q;
        act = swing % 1;
        if (p < 0.2) { pose = "walk"; moving = true; }
      } else if (unit === "scouts") {
        // feeling along the wall for a way in
        const s = 0.25 * Math.sin(TAU * p) * (k === 0 ? 1 : -1);
        if (m.section.face === "sw") x += s; else y += s;
        act = p;
      } else if (unit === "knights") {
        moving = leadV !== 0;
        pose = moving ? "ride" : "act";
        act = moving ? 0 : clamp01(p / 0.12);
      } else {
        act = p;
      }
    } else if (!moving) {
      pose = "stand";
      if (a >= cast.stop) pose = "act"; // at range: shooting
      else if (unit === "ladder_crew" && a >= 1) pose = "act";
    }

    // idle life, by the clock: a crowd shifts its weight, someone waiting looks round
    if (!moving && cast.crowd && (phase === "wait" || strike)) {
      const much = 0.035 * Math.min(1, p * 8, (1 - p) * 8);
      x += much * Math.sin(t * (1.7 + m.phi) + m.phi * 40);
      y += much * Math.sin(t * (1.3 + m.phi) + m.phi * 17);
    }
    if (phase === "wait" && (t * 0.21 + m.phi) % 1 > 0.82) dir = -dir;

    const made = body(cast.keys[k], unit, x, y, 0, dir, walkT, flagged, pose, act);
    bodies.push(made);

    // ---- what is in the air
    if (unit === "archers" && (strike || a >= ARCHER_STOP)) {
      const hit = underArrows(G, cast.section);
      const arrow = (volley, sp) => {
        const hx2 = G.cx + hit[0] + (rand(m.seed, 40 + volley) - 0.5) * 1.2, hy2 = G.cy + hit[1] + (rand(m.seed, 70 + volley) - 0.5) * 1.2;
        shots.push({ kind: "arrow", from: { x, y, z: 20 }, to: { x: hx2, y: hy2, z: 0 }, p: clamp01(sp), rise: ARROW_RISE, len: ARROW_LEN });
      };
      if (strike) {
        // on in their own time, a volley every ARROW_EVERY_S, as long as it lands before they go
        const dur = Number.isFinite(actor.dur) && actor.dur > 0 ? actor.dur : TAIL_S;
        const every = ARROW_EVERY_S / dur, flight = ARROW_FLIGHT_S / dur, first = 0.05 * k;
        if (p >= first) made.act = ((p - first) % every) / every;
        for (let nth = 0; first + nth * every <= p; nth++) {
          const loose = first + nth * every;
          if (loose + flight > 1 + 1e-9) break;
          if (p < loose + flight) arrow(100 + nth, (p - loose) / flight);
        }
      } else {
        // the last volley lands with the blow, the one before it a breath earlier: both in the air at once
        const land = 1 - 0.012 * k;
        const nth = Math.max(0, Math.ceil((land - ARROW_FLIGHT - a) / ARROW_EVERY - 1e-9));
        made.act = clamp01((a - (land - ARROW_FLIGHT - nth * ARROW_EVERY)) / ARROW_EVERY);
        for (let v = 0; ; v++) {
          const loose = land - ARROW_FLIGHT - v * ARROW_EVERY;
          if (loose < ARCHER_STOP + 0.01) break;
          if (a >= loose && a < loose + ARROW_FLIGHT) arrow(v, (a - loose) / ARROW_FLIGHT);
        }
      }
    } else if (unit === "catapult" && (strike || a >= CATAPULT_STOP)) {
      const loose = 1 - BOULDER_FLIGHT;
      let sp, nth = 0;
      if (strike) { sp = (p - 0.08) / 0.85; nth = 1; made.act = p; } else {
        sp = (a - loose) / BOULDER_FLIGHT;
        // winding up from the moment it stands; it lets go at `loose`
        made.act = a < loose ? clamp01((a - CATAPULT_STOP) / (loose - CATAPULT_STOP)) * 0.999 : 0;
      }
      if (sp >= 0 && sp < 1) {
        const sec = cast.section;
        const hit = onFace(sec.face, sec.sec + (rand(m.seed, 40 + nth) - 0.5) * 0.8, G.wall - 0.3);
        shots.push({ kind: "boulder", from: { x, y, z: 30 }, to: { x: G.cx + hit[0], y: G.cy + hit[1], z: G.top }, p: sp, rise: BOULDER_RISE });
      }
    }
  }
}

/**
 * When each defender who goes out to meet a visitor leaves the gate court and how long his way takes,
 * as seconds before the visitor is due at the gate (actor.due counts them down): leave[k], ride[k].
 * One pace for the squad, so nobody catches up with the one ahead: theirs (MEET_PACE), or as much
 * faster as it takes to be in place by the time the visitor is. In place `ready` s before it (the
 * lone scout 1 s, the rest 0.6 s, less when time is short), one after another through the gate. They
 * appeared `since` s before the visitor is due, so nobody is anywhere but in the court when he appears.
 */
function meetPlan(cast, actor, pace) {
  const since = actor.due + (actor.phase === "out" ? actor.p * actor.dur : DEFENDER_OUT_S + actor.p * actor.dur);
  const key = Math.round(since * 1e6);
  if (cast.plan && cast.plan.key === key) return cast.plan;
  const ms = cast.members, n = ms.length;
  // the gap in the file: half a tile at their own pace
  const gapOf = (m) => (m.rank * m.gapTiles * (m.tr.slen / (m.tr.len || 1))) / pace;
  // (when time is short the moment to spare goes first)
  let need = 0;
  for (const m of ms) if (m.tr) need = Math.max(need, m.tr.slen / pace + Math.min(gapOf(m), 0.3 * since));
  const ready = Math.max(0, Math.min(cast.unit === "lone_scout" ? 1 : 0.6, since - need));
  let v = pace;
  for (const m of ms) if (m.tr) v = Math.max(v, m.tr.slen / Math.max(1e-3, since - ready - Math.min(gapOf(m), 0.3 * since)));
  const ride = ms.map((m) => (m.tr ? m.tr.slen / v : 0));
  // the first to leave goes as late as he can; each after him a gap later
  let first = 0;
  ms.forEach((m, k) => { if (m.tr) first = Math.max(first, ready + ride[k] + Math.min(gapOf(m), 0.3 * since)); });
  first = Math.min(first, since);
  const leave = ms.map((m) => (m.tr ? first - Math.min(gapOf(m), 0.3 * since) : 0));
  cast.plan = { key, leave, ride };
  return cast.plan;
}

function defenderBodies(cast, actor, t, bodies, shots) {
  const unit = cast.unit, G = cast.G, ms = cast.members;
  const phase = actor.phase, p = clamp01(actor.p), stride = cast.stride;
  const holding = phase === "hold", back = phase === "back";
  let g = clamp01(actor.along / REACH);
  // too late (a hold where they appear): they come out while the blow lands
  if (holding && g < p) g = p;
  // those who go out to meet the visitor keep a pace of their own when the schedule says how long they have
  const pace = (MEET_PACE[unit] || 0) * stride;
  const timed = pace > 0 && Number.isFinite(actor.dur) && actor.dur > 0 && Number.isFinite(actor.due)
    && (phase !== "hold" || actor.along >= REACH - 1e-9);

  for (let k = 0; k < ms.length; k++) {
    const m = ms[k];
    if (m.fixed) {
      const down = unit === "portcullis" ? g : 0;
      bodies.push(body(cast.keys[k], unit, m.fixed[0], m.fixed[1], m.fixed[2], m.face, 0, false, cast.pose, down));
      continue;
    }
    const tr = m.tr;
    let gk = clamp01((g - m.delay) / m.span);
    if (timed) {
      if (back) {
        // back from where they got to (all the way, after a hold; part of it, cut short by the blow)
        const from = p < 1 ? actor.along / (1 - p) / REACH : 1;
        if (from < 1 - 1e-6) gk = clamp01(g / from);
      } else {
        // Out and in place by a clock of their own: see meetPlan. Until it is time they are inside
        // (the barracks, the gatehouse) and not on the board; then they come out one after another,
        // whoever has furthest to go first.
        const plan = meetPlan(cast, actor, pace);
        const leave = plan.leave[k], ride = plan.ride[k];
        if (actor.due > leave) continue;
        gk = ride > 0 ? clamp01((leave - actor.due) / ride) : 1;
      }
    }
    at(tr, gk * tr.len);
    const there = gk >= 1, moving = gk > 0 && !there;
    let x = _x, y = _y, dir = m.face, pose, act = 0;
    const walkT = (back ? 2 * tr.slen - _w : _w) / stride;
    if (moving) {
      dir = lookOf(back ? -_hx : _hx, back ? -_hy : _hy, m.face);
      pose = m.moving || cast.pose;
    } else {
      pose = there ? m.resting || "act" : "stand";
      if (there && m.moving === "ride") {
        pose = "stand";
        // a horse does not stand like a post
        x += 0.04 * Math.sin(t * 2.3 + m.phi * 30);
      }
    }
    if (cast.shoots && there && holding) {
      // volleys through the hold, each archer in his own time: one every WALL_EVERY_S, in the air for
      // WALL_FLIGHT_S (by the hold's own length when the schedule gives it, else four to a hold)
      const timedHold = Number.isFinite(actor.dur) && actor.dur > 0;
      const u = timedHold ? (p * actor.dur) / WALL_EVERY_S + m.phi : p * 4 + m.phi;
      const cycle = u % 1, inAir = timedHold ? WALL_FLIGHT_S / WALL_EVERY_S : 0.5;
      act = cycle;
      if (cycle < inAir && u >= 1) {
        const volley = Math.floor(u);
        const aim = cast.threat;
        const tx = G.cx + aim[0] + (rand(m.seed, 20 + volley) - 0.5) * 0.6, ty = G.cy + aim[1] + (rand(m.seed, 50 + volley) - 0.5) * 0.6;
        shots.push({ kind: "arrow", from: { x, y, z: _z + 20 }, to: { x: tx, y: ty, z: 8 }, p: cycle / inAir, rise: ARROW_RISE * 0.6, len: ARROW_LEN });
      }
    }
    bodies.push(body(cast.keys[k], unit, x, y, _z, dir, walkT, false, pose, act));
  }
}

// ------------------------------------------------------------------- public

/**
 * The bodies of one actor at this instant, and what they have in the air.
 * See the top of this file.
 */
export function bodiesFor(board, index, actor, t, castleLayout = null, against = null) {
  const cast = castFor(board, index, actor, castleLayout || null, against);
  const bodies = [], shots = [];
  const time = Number.isFinite(t) ? t : 0;
  if (cast.visitor) visitorBodies(cast, actor, time, bodies, shots);
  else defenderBodies(cast, actor, time, bodies, shots);
  return { bodies, shots };
}

/**
 * Where a beam or a ring aimed at this actor should point: the middle of a
 * squad that keeps together; for bodies that come from all sides (the two
 * crowds, the scouts) the first of them, which is a body and not empty ground
 * between them. null when there is nobody.
 */
export function centreOf(result) {
  const bodies = result && result.bodies;
  if (!bodies || bodies.length === 0) return null;
  const unit = bodies[0].unit;
  if (unit === "swarm" || unit === "festival" || unit === "scouts") return { x: bodies[0].x, y: bodies[0].y };
  let x = 0, y = 0;
  for (let k = 0; k < bodies.length; k++) { x += bodies[k].x; y += bodies[k].y; }
  return { x: x / bodies.length, y: y / bodies.length };
}

/** The point `along` of the way up the village road. */
function onRoad(terr, along) {
  const road = terr.road;
  let total = 0;
  for (let k = 1; k < road.length; k++) total += Math.hypot(road[k].x - road[k - 1].x, road[k].y - road[k - 1].y);
  let rest = clamp01(along) * total;
  for (let k = 1; k < road.length; k++) {
    const seg = Math.hypot(road[k].x - road[k - 1].x, road[k].y - road[k - 1].y);
    if (rest <= seg || k === road.length - 1) {
      const f = seg > 0 ? Math.min(1, rest / seg) : 0;
      return { x: road[k - 1].x + (road[k].x - road[k - 1].x) * f, y: road[k - 1].y + (road[k].y - road[k - 1].y) * f };
    }
    rest -= seg;
  }
  return { x: road[0].x, y: road[0].y };
}

/**
 * Where an effect of the schedule goes, as a tile point with z in pixels.
 *   effect   one entry of frame.effects
 *   visitor  what is known of the visitor it belongs to: the result of
 *            bodiesFor for it, or just its unit ("scouts", ...) when it has
 *            already gone, or null
 * "beam", "ring", "burst": on the visitor (centreOf its bodies; from its unit
 * and effect.along when only the unit is known; on the village road when
 * nothing is). "coin": in the gate. "hit": where that kind's blow lands (the
 * gate, the wall it went for, the court for arrows, the wall top for a
 * boulder; the gate when the kind is not known). "dark": null, it is at the lamp.
 */
export function placeEffect(board, index, effect, visitor = null, castleLayout = null) {
  if (!effect || effect.type === "dark") return null;
  const G = geoFor(board, index, castleLayout || null);
  let unit = null, result = null;
  if (typeof visitor === "string") unit = visitor;
  else if (visitor && Array.isArray(visitor.bodies)) { result = visitor; unit = visitor.bodies.length > 0 ? visitor.bodies[0].unit : null; }
  else if (visitor && typeof visitor.unit === "string") unit = visitor.unit;
  if (unit !== null && !Object.hasOwn(VISITOR, unit)) unit = null;
  const P = (p, z) => ({ x: G.cx + p[0], y: G.cy + p[1], z });

  if (effect.type === "coin") return P(G.gate, COIN_Z);
  if (effect.type === "hit") {
    if (unit === null) return P(G.gateFace, board.scale.gate / 2);
    const crowd = unit === "swarm" || unit === "festival";
    const route = routeFor(board, index, unit, String(effect.eventId), crowd ? 0 : undefined);
    const s = sectionOf(G, route);
    if (route.target === "gate") return P(G.gateFace, board.scale.gate / 2);
    if (route.target === "range") {
      return unit === "archers" ? P(underArrows(G, s), 0) : P(onFace(s.face, s.sec, G.wall - 0.3), G.top);
    }
    return P(onFace(s.face, s.sec, G.wall - 0.05), Math.round(G.top * 0.6));
  }
  // on the visitor
  let c = result ? centreOf(result) : null;
  if (!c && unit !== null) {
    const along = Number.isFinite(effect.along) ? effect.along : 1;
    c = centreOf(bodiesFor(board, index, visitorAt(unit, String(effect.eventId), along), 0, castleLayout));
  }
  if (!c) c = onRoad(G.terr, Number.isFinite(effect.along) ? effect.along : 1);
  return { x: c.x, y: c.y, z: BODY_Z };
}
