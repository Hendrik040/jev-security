// The Siege, the whole board on one stage: four territories, four castles, and
// everybody on the roads, drawn from the recorded round at the show's second t.
//
// This is where the pieces meet. Each of them is a pure function of its
// arguments, and so is a frame here: draw(t) draws the moment t of the show and
// nothing else. The page (siege/src/main.js) owns the clock; the lab page
// (siege/scene.html, siege/lab/scene.js) uses the same stage.
//
//   load.js    loadRound("", round)        the recorded round, resolved
//   anim.js    frameAt(show, t)            who is on the board and how far along
//   board.js   buildBoard                  four territories, the same geometry in each
//   moves.js   bodiesFor, placeEffect      every single body and where an effect goes
//   world.js   createWorld                 land, river, sites, mills, smoke, birds
//   castles.js drawMoat, drawCastle        the four castles in sortable pieces
//   figures.js drawFigure, present         the bodies and the stage's final pass
//
//   createBoardStage(canvas, loaded, show, { figures }) -> stage
//     stage.draw(t, { present = true })  draw that moment; returns frameAt(show, t)
//     stage.placed()        the bodies the last draw drew: [{ actor, body, sx, sy }],
//                           sx, sy the stage pixel of the feet (what pick.js takes)
//     stage.placedAt(t)     the same for the moment t (drawn first when it was not the last)
//     stage.setShow(show)   another show of the same round (after the latency dial)
//     stage.setMark(mark)   { castle, eventId } gets the white marker; null takes it away
//     stage.resize(k)       show the canvas at k screen pixels a stage pixel; returns k
//     stage.warm()          bake every sprite now, so none is baked mid-show
//     stage.stats()         { bodies, items } of the last draw
//     stage.board, iso, width, height, names (the castle of each territory), canvas, ctx
//
// One frame: ground, the four moats, then world items, castle pieces and
// bodies sorted together by depth key, then what is in the air (arrows,
// boulders), the effects (ring and burst of draw.js; the alarm beam, the
// lamp's flash, coin and hit here), the world's smoke and birds, the picked
// marker, and last the dither.
//
// Two things the figures bring that the stage leaves out, because the castle
// has them already: the ladder crew's castle-side ladder and the portcullis
// (the castle's own are drawn), and the wall archers' stretch of parapet (they
// are drawn from the chest up behind the castle's battlements).
//
// Castles in show.castles order sit in territories 0..3 (top-left, top-right,
// bottom-left, bottom-right).
//
// Pink is the lookout's alarm and nothing else: its lamp (castles.js), its beam
// and ring (here) and the body it called out (figures.js). Bursts, hits, coins,
// arrows, boulders and the picked marker are white, and so is the skip mark: the
// crossed-out lamp, small, over a visitor its castle could not pay to look at.
//
// A figure set draws the bodies and does the final pass, because the dither has
// to know that set's colours. The board's own is finalSet(figures.js, units.js);
// the lab page brings older sets for comparison. A set is
//   { name, draw(ctx, sx, sy, body, actor, air, t, slope), king(ctx, sx, sy, step, t),
//     present(ctx, width, height, kitPresent), warm(), onWallTop: { [unit]: true } }
//
// The pure parts at the end of the file (scale, state of a castle, where a body
// is drawn, the marker's box, the plates, the captions) are tested in
// siege/test/stage.test.js.

import { createStage, drawRing, drawBurst, grey } from "./draw.js";
import { makeIso } from "./iso.js";
import { buildBoard, routeFor, seedOf, rand } from "./board.js";
import { createWorld } from "./world.js";
import { drawCastle, drawMoat, castleLayout, castleDepth, wallStands } from "./castles.js";
import { bodiesFor, placeEffect, STRIDE } from "./moves.js";
import { frameAt } from "./anim.js";
import { isAttack } from "./rules.js";
import { dialLabel } from "./controls.js";
import * as FIGURE_MODULE from "./figures.js";
import * as UNIT_MODULE from "./units.js";

const { FIGURES } = FIGURE_MODULE;

/** The castle stands, shaking, this long after its last blow; its dust has blown away COLLAPSE_S after. */
export const SWAP_S = 0.45;
export const COLLAPSE_S = 2.4;

const WHITE = grey(1), BLACK = grey(0);
const PINK = "rgb(243,134,161)"; // the kit's alarm pink: lamp, beam, ring, and nothing else drawn here

// ================================================================ pure parts

/** The largest whole multiple of the stage that fits the room given; 1 at the least. */
export function fitScale(availWidth, availHeight, width = 960, height = 540) {
  const k = Math.floor(Math.min(availWidth / width, availHeight / height));
  return Number.isFinite(k) && k >= 1 ? k : 1;
}

/** The unit that walks for a visitor of this truth label. */
export function visitorUnit(truth) {
  return isAttack(truth) ? truth : truth === "festival" ? "festival" : "villager";
}

/** Per castle name: the moments a blow landed, ascending. */
export function hitTimesOf(show, names) {
  return names.map((name) => {
    const list = [];
    const plan = name ? show.plans[name] : null;
    if (plan) for (const beat of plan.beats) for (const e of beat.effects) if (e.type === "hit") list.push(e.t);
    return Float64Array.from(list.sort((a, b) => a - b));
  });
}

/** The latest value of an ascending list at or before t, or null. */
export function lastAtOrBefore(list, t) {
  if (!list || list.length === 0 || !(t >= list[0])) return null;
  let lo = 0, hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid] <= t) lo = mid; else hi = mid - 1;
  }
  return list[lo];
}

/**
 * How a castle is drawn at t: the frame's castle c with its hit points as
 * fractions of the start. The stone does not turn into a ruin between two
 * frames: for SWAP_S after the fall it stands and shakes, its lamp already out.
 */
export function shownState(c, start, deathT, lastHit, t) {
  const state = { wallHp: c.wallHp / start.wallHp, kingHp: c.kingHp / start.kingHp, alive: c.alive, lamp: c.lamp, hitAt: lastHit };
  if (!c.alive && deathT !== null && deathT !== undefined && t < deathT + SWAP_S) {
    state.alive = true;
    state.wallHp = 0;
    state.kingHp = 0;
    state.lamp = "dark";
    state.hitAt = deathT;
  }
  return state;
}

/** On his balcony: upright above two thirds of his hit points, on his knees above a third, down below. */
export function kingStep(kingFraction) {
  return kingFraction > 2 / 3 ? 0 : kingFraction > 1 / 3 ? 2 : 3;
}

/**
 * Where one body is drawn and how it sorts: { key, sx, sy, slope }.
 * Up on a wall: where that piece of wall is down, or the castle has fallen, he
 * stands on the ground in the breach, so nobody stands on air. On his way up
 * the inner stair he stays behind the wall (sorted by his feet) until he is
 * nearly at the walk; only then does he sort with the stone he stands on. A
 * unit drawn on the wall's top (the wall archers) stands on the battlements'
 * top, which runs down to the right on the gate's face and up on the other.
 */
export function placeBody(iso, tr, lay, alive, wallFraction, b, onWallTop) {
  let z = b.z, key = b.x + b.y, bx = b.x, by = b.y, slope = 0;
  if (z > 3) {
    if (!alive || !wallStands(tr.castle, wallFraction, b.x, b.y)) {
      z = 0;
      key = castleDepth(tr.castle, b.x, b.y, b.z);
    } else if (z >= 0.7 * lay.walk) {
      key = castleDepth(tr.castle, b.x, b.y, z);
      if (onWallTop[b.unit]) {
        const u = b.x - (tr.castle.x + tr.castle.size / 2), v = b.y - (tr.castle.y + tr.castle.size / 2);
        slope = v >= Math.abs(u) ? 0.5 : -0.5;
        bx += 0.35; by += 0.35; z = lay.wallTop;
      }
    }
  }
  const s = iso.toScreen(bx, by, z);
  return { key, sx: Math.round(s[0]), sy: Math.round(s[1]), slope };
}

/** The drawn bodies of the picked visitor at its castle; when it is not on the board, those sent out for it. */
export function markedOf(placed, mark) {
  if (!mark || !placed) return [];
  const own = [], sent = [];
  for (const entry of placed) {
    const a = entry && entry.actor;
    if (!a || !entry.body || a.castle !== mark.castle || a.eventId !== mark.eventId) continue;
    (a.role === "visitor" ? own : sent).push(entry);
  }
  return own.length > 0 ? own : sent;
}

const SPARE = { w: 15, h: 29, ax: 7, ay: 28, tall: 27 };

/** One box round the drawn bodies: from the top of the head to the feet, as wide as the figure. */
export function markBox(items, figures = FIGURES) {
  let box = null;
  for (const it of items) {
    const f = figures && Object.hasOwn(figures, it.body.unit) ? figures[it.body.unit] : SPARE;
    const x0 = it.body.dir < 0 ? it.sx - (f.w - 1 - f.ax) : it.sx - f.ax, x1 = x0 + f.w - 1;
    const y0 = it.sy - (Number.isFinite(f.tall) && f.tall > 0 ? f.tall : f.ay), y1 = it.sy;
    if (box === null) box = { x0, y0, x1, y1 };
    else box = { x0: Math.min(box.x0, x0), y0: Math.min(box.y0, y0), x1: Math.max(box.x1, x1), y1: Math.max(box.y1, y1) };
  }
  return box;
}

/**
 * The lamp as the board draws it. For the moment of a skip (the "dark" effect) a standing
 * castle's lamp is crossed out, whatever look is still open: it could not pay for this one.
 */
export function shownLamp(lamp, alive, skipping) {
  return skipping && alive ? "broke" : lamp;
}

/**
 * Where the skip mark goes over each visitor nobody looked at because its castle could not
 * pay (actor.skipped): one per visitor, centred over all its bodies, clear above the heads.
 */
export function skipMarks(placed, figures = FIGURES) {
  const byActor = new Map();
  for (const entry of placed || []) {
    const a = entry && entry.actor;
    if (!a || !entry.body || a.role !== "visitor" || a.skipped !== true) continue;
    const key = `${a.castle}|${a.eventId}`;
    if (!byActor.has(key)) byActor.set(key, []);
    byActor.get(key).push(entry);
  }
  const marks = [];
  for (const items of byActor.values()) {
    const box = markBox(items, figures);
    marks.push({ x: Math.round((box.x0 + box.x1) / 2), y: box.y0 - 9 });
  }
  return marks;
}

/** Which side of the screen a report about the castle in territory `index` opens on: away from it. */
export function sideAway(index) {
  return index % 2 === 0 ? "right" : "left";
}

/**
 * Where a castle's plate goes, in the pixels of the doubled stage (1920 x 1080):
 * where the board keeps it, but not under what lies over the stage's top edge
 * (the bar and the caption), which covers `cover` such pixels.
 */
export function plateAt(plate, cover) {
  return { left: plate.sx * 2, top: Math.max(plate.sy * 2, cover > 0 ? cover : 0) };
}

/** The caption on the stage while the latency dial is not at the recording; null when it is. */
export function dialCaption(step) {
  const label = dialLabel(step);
  return step === 1 ? null : `lookouts answer ${label} than recorded`;
}

/** Which round is playing, the day it was made, and that the test set is ours. */
export function roundCaption(meta) {
  const name = typeof meta?.round === "string" && meta.round.trim() !== "" ? meta.round : null;
  const day = typeof meta?.created === "string" && /^\d{4}-\d{2}-\d{2}/.test(meta.created) ? meta.created.slice(0, 10) : null;
  return `${name === null ? "round without a name" : `round ${name}`}${day === null ? "" : `, ${day}`}, our own test set, not the paper's`;
}

/** True on the tick that brings the clock to the end of the show. */
export function reachedEnd(before, after) {
  return !!before && !!after && before.t < before.duration && after.t >= after.duration;
}

// ============================================================ the figure set

/** A steady offset of 0..1.5 s per body, so that people standing about do not all move on the same beat. */
const offsets = new Map();
export function offsetOf(key) {
  let v = offsets.get(key);
  if (v === undefined) {
    if (offsets.size > 20000) offsets.clear();
    offsets.set(key, (v = rand(seedOf(key), 3) * 1.5));
  }
  return v;
}

export const WALKING = Object.freeze({ walk: true, carry: true, ride: true });

/**
 * Which frame of a shooter's looping "act" is the release: the one whose
 * arrowhead (steel) reaches furthest ahead. Measured, so the bodies stay in
 * step with the arrows in the air whatever the drawing does. 0 if it cannot be
 * measured (no document).
 */
function releaseFrame(mod, id) {
  try {
    const q = mod.FIGURES[id].poses.act, N = 128;
    const steel = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(mod.PALETTE.steel).slice(1).map((h) => parseInt(h, 16));
    const c = document.createElement("canvas");
    c.width = c.height = N;
    const g = c.getContext("2d", { willReadFrequently: true });
    let best = 0, far = -1;
    for (let f = 0; f < q.frames; f++) {
      g.clearRect(0, 0, N, N);
      mod.drawFigure(g, N / 2, N - 16, id, { t: (f + 0.5) / q.fps, pose: "act", dir: 1 });
      const d = g.getImageData(0, 0, N, N).data;
      let reach = -1;
      for (let k = 0; k < d.length; k += 4) {
        if (d[k + 3] && d[k] === steel[0] && d[k + 1] === steel[1] && d[k + 2] === steel[2]) { const x = (k >> 2) % N; if (x > reach) reach = x; }
      }
      if (reach > far) { far = reach; best = f; }
    }
    return best;
  } catch {
    return 0;
  }
}

/** The board's own figures: siege/src/figures.js, all 21 ids with their poses and four material colours. */
export function finalSet(mod = FIGURE_MODULE, units = UNIT_MODULE) {
  const F = mod.FIGURES;
  /** The moment of a looping "act" that shows frame f. */
  const frameT = (id, f) => { const q = F[id].poses.act; return (((f % q.frames) + q.frames) % q.frames + 0.5) / q.fps; };
  // The looping acts tied to the show: their frame comes from body.act, and this is the frame at
  // act = 0 (the release for the bowmen, the blow for the ram, any for the two crowds).
  const TIED = { archers: releaseFrame(mod, "archers"), def_archers: releaseFrame(mod, "def_archers"), ram: 0, swarm: 0, festival: 0 };
  // moves.js counts a walk in seconds of ITS stride; where the figure publishes its own, the
  // pixels covered are turned into seconds of that one, so feet, hooves and wheels do not slide
  const pace = {};
  for (const id of Object.keys(F)) {
    const own = F[id].poses.walk && F[id].poses.walk.stride;
    pace[id] = Number.isFinite(own) && own > 0 && Number.isFinite(STRIDE[id]) ? STRIDE[id] / own : 1;
  }
  return {
    name: "final",
    draw(ctx, sx, sy, b, actor, air, t, slope = 0) {
      const id = b.unit, f = F[id];
      if (!f || f.placeholder) { units.drawUnit(ctx, sx, sy, id, { t: WALKING[b.pose] ? b.walkT : t, flagged: b.flagged, dir: b.dir }); return; }
      if (slope !== 0 && id === "def_archers" && !WALKING[b.pose]) {
        // Up on the wall. The figure brings a stretch of parapet of its own, level on the screen; the
        // castle's walls run on the diagonal and have battlements already. So the sprite's masonry is
        // left out (everything from its merlons down), and its two men are drawn one at a time, each
        // set at the height the wall's top has where he stands: head, shoulders and bow over the
        // castle's own merlons. (sx, sy) is the top of the battlements under the middle of the pair.
        const q = f.poses.act, ft = b.pose === "act" && id in TIED ? frameT(id, Math.floor(b.act * q.frames) + TIED[id]) : t + offsetOf(b.key);
        const o = { t: ft, walkT: 0, flagged: false, dir: b.dir, pose: b.pose };
        for (const half of [-1, 1]) {
          const top = Math.round(sy + slope * half * 10.5);
          ctx.save();
          ctx.beginPath();
          ctx.rect(half < 0 ? sx - 34 : sx, top - 40, 34, 40);
          ctx.clip();
          mod.drawFigure(ctx, sx, top + 14, id, o);
          ctx.restore();
        }
        return;
      }
      let ft = t + offsetOf(b.key);
      if (b.pose === "act") {
        const q = f.poses.act;
        if (q.clamp) ft = b.act;
        else if (id === "catapult") {
          // cocked and loaded while it winds up; frame 0 as the boulder leaves (the arm snapped up), then up and empty
          const thrown = actor.phase === "strike" ? b.act >= 0.08 : b.act === 0;
          ft = frameT(id, !thrown ? q.frames - 1 : air >= 0 && air < 0.14 ? 0 : 1);
        } else if (id in TIED) ft = frameT(id, Math.floor(b.act * q.frames) + TIED[id]);
      }
      mod.drawFigure(ctx, sx, sy, id, { t: ft, walkT: b.walkT * pace[id], flagged: b.flagged, dir: b.dir, pose: b.pose });
    },
    king(ctx, sx, sy, step, t) {
      mod.drawFigure(ctx, sx, sy, step >= 3 ? "king_down" : step === 2 ? "king_hurt" : "king", { t, pose: "stand" });
    },
    present(ctx, width, height) { mod.present(ctx, width, height); },
    // every sprite baked before the show starts, so none is rasterised in the middle of it
    warm() { if (typeof mod.warmFigures === "function") mod.warmFigures(); },
    // the wall archers are drawn behind the castle's own battlements: their row is the top of those
    onWallTop: { def_archers: true },
  };
}

// ============================================================ small drawings

function line(ctx, x0, y0, x1, y1) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let e = dx + dy;
  for (;;) {
    ctx.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * e;
    if (e2 >= dy) { e += dy; x0 += sx; }
    if (e2 <= dx) { e += dx; y0 += sy; }
  }
}

/** Where a shot is f of the way along its arc, in stage pixels. */
function onArc(a, b, rise, f, out) {
  out[0] = a[0] + (b[0] - a[0]) * f;
  out[1] = a[1] + (b[1] - a[1]) * f - rise * 4 * f * (1 - f);
  return out;
}
const P0 = [0, 0], P1 = [0, 0];

function drawShots(ctx, iso, shots) {
  for (const s of shots) {
    const a = iso.toScreen(s.from.x, s.from.y, s.from.z), b = iso.toScreen(s.to.x, s.to.y, s.to.z);
    const f = s.p < 0 ? 0 : s.p > 1 ? 1 : s.p;
    onArc(a, b, s.rise, f, P0);
    if (s.kind === "boulder") {
      // a dotted trail behind it, then the stone with a black rim so it reads over a wall
      for (let k = 1; k <= 9; k++) {
        const g = f - k * 0.035;
        if (g <= 0) break;
        onArc(a, b, s.rise, g, P1);
        const w = k < 3 ? 3 : k < 6 ? 2 : 1;
        ctx.fillStyle = BLACK;
        ctx.fillRect(Math.round(P1[0]) - 1, Math.round(P1[1]) - 1, w + 2, w + 2);
        ctx.fillStyle = WHITE;
        ctx.fillRect(Math.round(P1[0]), Math.round(P1[1]), w, w);
      }
      const x = Math.round(P0[0]), y = Math.round(P0[1]);
      ctx.fillStyle = BLACK;
      ctx.fillRect(x - 4, y - 6, 9, 13);
      ctx.fillRect(x - 6, y - 4, 13, 9);
      ctx.fillRect(x - 5, y - 5, 11, 11);
      ctx.fillStyle = WHITE;
      ctx.fillRect(x - 3, y - 5, 7, 11);
      ctx.fillRect(x - 5, y - 3, 11, 7);
      ctx.fillRect(x - 4, y - 4, 9, 9);
      ctx.fillStyle = BLACK;
      ctx.fillRect(x + 1, y + 1, 2, 2);
      ctx.fillRect(x - 2, y - 2, 1, 1);
      ctx.fillRect(x + 2, y - 3, 1, 1);
    } else {
      // an arrow: seven pixels along the way it flies, black beside it
      onArc(a, b, s.rise, Math.max(0, f - 0.02), P1);
      let dx = P0[0] - P1[0], dy = P0[1] - P1[1];
      const d = Math.hypot(dx, dy) || 1;
      dx = (dx / d) * 7; dy = (dy / d) * 7;
      ctx.fillStyle = BLACK;
      line(ctx, P0[0] - dx, P0[1] - dy + 1, P0[0], P0[1] + 1);
      ctx.fillStyle = WHITE;
      line(ctx, P0[0] - dx, P0[1] - dy, P0[0], P0[1]);
    }
  }
}

/**
 * The lookout's call: a pink beam from the lamp to the body it called out. Two pixels wide with a
 * black line either side, so it reads where it crosses white stone; the gaps in it run from the
 * lamp to the target, so it points even in a still. It starts clear of the lamp and stops short of
 * the body, which is pink itself; four corner marks frame the spot.
 */
function drawAlarmBeam(ctx, from, to, t) {
  const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy);
  if (len > 24) {
    const ux = dx / len, uy = dy / len, a = 13, b = len - 9, run = Math.floor(t * 70);
    ctx.fillStyle = BLACK;
    for (let d = a; d <= b; d++) ctx.fillRect(Math.round(from[0] + ux * d) - 1, Math.round(from[1] + uy * d) - 1, 4, 4);
    ctx.fillStyle = PINK;
    for (let d = a; d <= b; d++) {
      if ((((d - run) % 13) + 13) % 13 >= 10) continue;
      ctx.fillRect(Math.round(from[0] + ux * d), Math.round(from[1] + uy * d), 2, 2);
    }
  }
  const X = Math.round(to[0]), Y = Math.round(to[1]);
  ctx.fillStyle = PINK;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    ctx.fillRect(X + sx * 7 - (sx > 0 ? 3 : 0), Y + sy * 6 - (sy > 0 ? 1 : 0), 4, 2);
    ctx.fillRect(X + sx * 7 - (sx > 0 ? 1 : 0), Y + sy * 6 - (sy > 0 ? 3 : 0), 2, 4);
  }
}

/** The first third of a second of an alarm: a pink ring bursts from the lamp, so the eye is on the lamp before it follows the beam. */
function drawLampFlash(ctx, at, p) {
  const q = p / 0.375;
  if (q >= 1) return;
  const r = 12 + 22 * q, n = Math.ceil(r * 5), skip = q > 0.6 ? 2 : 1;
  ctx.fillStyle = PINK;
  for (let k = 0; k < n; k += skip) {
    const a = (k / n) * Math.PI * 2;
    ctx.fillRect(Math.round(at[0] + Math.cos(a) * r), Math.round(at[1] + Math.sin(a) * r), q < 0.5 ? 2 : 1, q < 0.5 ? 2 : 1);
  }
}

/** A coin going up in the dark of the archway: the visitor paid. */
function drawCoin(ctx, at, p) {
  if (p > 0.8 && Math.floor(p * 30) % 2) return; // it flickers out
  const x = Math.round(at[0]), y = Math.round(at[1] - 18 * (1 - (1 - p) * (1 - p)));
  ctx.fillStyle = BLACK;
  ctx.fillRect(x - 3, y - 5, 7, 11);
  ctx.fillRect(x - 4, y - 4, 9, 9);
  ctx.fillRect(x - 5, y - 3, 11, 7);
  ctx.fillStyle = WHITE;
  ctx.fillRect(x - 2, y - 4, 5, 9);
  ctx.fillRect(x - 3, y - 3, 7, 7);
  ctx.fillRect(x - 4, y - 2, 9, 5);
  ctx.fillStyle = BLACK;
  ctx.fillRect(x - 1, y - 2, 3, 5);
  ctx.fillStyle = WHITE;
  ctx.fillRect(x, y - 1, 1, 3);
}

/** Over a visitor nobody looked at because the castle could not pay: the crossed-out lamp, small. */
function drawSkipMark(ctx, x, y) {
  for (let dy = -7; dy <= 7; dy++) {
    for (let dx = -7; dx <= 7; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 7.2) continue;
      const white = (d >= 4.6 && d <= 6.3) || (d < 4.6 && Math.abs(dx + dy) <= 1);
      ctx.fillStyle = white ? WHITE : BLACK;
      ctx.fillRect(x + dx, y + dy, 1, 1);
    }
  }
}

/** A filled disc with hard edges. */
function disc(ctx, cx, cy, r) {
  for (let y = -r; y <= r; y++) {
    const w = Math.floor(Math.sqrt(r * r - y * y));
    ctx.fillRect(cx - w, cy + y, 2 * w + 1, 1);
  }
}

/** The dust of a castle coming down: puffs that swell and rise off the whole footprint, and stones thrown clear. */
function drawCollapse(ctx, iso, tr, i, fell, t) {
  if (fell == null || t < fell || t >= fell + COLLAPSE_S) return;
  const age = t - fell, cx = tr.castle.x + tr.castle.size / 2, cy = tr.castle.y + tr.castle.size / 2;
  const seed = seedOf(`fall|${i}`);
  // back to front, so the near puffs lie over the far ones
  for (let k = 0; k < 30; k++) {
    const u = (k % 6) * 1.3 - 3.25 + (rand(seed, k) - 0.5) * 0.9, v = Math.floor(k / 6) * 1.5 - 3 + (rand(seed, k + 40) - 0.5) * 0.9;
    const born = rand(seed, k + 80) * 0.3, life = 1.3 + rand(seed, k + 120) * 0.8;
    const a = (age - born) / life;
    if (a <= 0 || a >= 1) continue;
    const [sx, sy] = iso.toScreen(cx + u, cy + v, 6 + 46 * a * (0.5 + rand(seed, k + 160)));
    const r = Math.round(5 + 12 * Math.sqrt(a) * (0.7 + 0.6 * rand(seed, k + 200)));
    // thick while it is young, thinning to nothing: the dither turns the tone into fewer and fewer dots
    const tone = a < 0.25 ? 0.85 : 0.85 * (1 - (a - 0.25) / 0.75) ** 1.4;
    if (tone < 0.04) continue;
    ctx.fillStyle = grey(tone);
    disc(ctx, Math.round(sx + (rand(seed, k + 240) - 0.5) * 30 * a), Math.round(sy), r);
  }
  if (age < 1) {
    for (let k = 0; k < 14; k++) {
      const ang = rand(seed, k + 300) * Math.PI * 2, far = 30 + rand(seed, k + 320) * 60, up = 30 + rand(seed, k + 340) * 40;
      const [sx, sy] = iso.toScreen(cx, cy, 20);
      const x = sx + Math.cos(ang) * far * age, y = sy + Math.sin(ang) * far * 0.5 * age - up * 4 * age * (1 - age) * 0.6 + 26 * age * age;
      ctx.fillStyle = BLACK;
      ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 5, 5);
      ctx.fillStyle = WHITE;
      ctx.fillRect(Math.round(x), Math.round(y), 3, 3);
    }
  }
}

/**
 * The picked visitor: four white corners round it and a white arrow over its
 * head, each with a black edge so it reads over white stone. White, not pink:
 * pink is only the alarm.
 */
function drawMarker(ctx, box, width) {
  const x0 = box.x0 - 4, y0 = box.y0 - 4, x1 = box.x1 + 4, y1 = box.y1 + 3, arm = 10, th = 2;
  const corners = (pad, fill) => {
    ctx.fillStyle = fill;
    for (const [x, y, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      const hx = sx > 0 ? x : x - arm + 1, vy = sy > 0 ? y : y - arm + 1;
      const hy = sy > 0 ? y : y - th + 1, vx = sx > 0 ? x : x - th + 1;
      ctx.fillRect(hx - pad, hy - pad, arm + 2 * pad, th + 2 * pad);
      ctx.fillRect(vx - pad, vy - pad, th + 2 * pad, arm + 2 * pad);
    }
  };
  corners(1, BLACK);
  corners(0, WHITE);
  // the arrow, pointing down at the head: a stem 5 wide and a head 17 wide; kept on the stage
  const cx = Math.max(10, Math.min(width - 11, Math.round((x0 + x1) / 2))), tip = Math.max(22, y0 - 4);
  const rows = [];
  for (let r = 0; r < 7; r++) rows.push([tip - 15 + r, 2]); // the stem
  for (let r = 0; r < 9; r++) rows.push([tip - 8 + r, 8 - r]); // the head
  ctx.fillStyle = BLACK;
  for (const [y, half] of rows) ctx.fillRect(cx - half - 1, y - 1, 2 * half + 3, 3);
  ctx.fillStyle = WHITE;
  for (const [y, half] of rows) ctx.fillRect(cx - half, y, 2 * half + 1, 1);
}

// ================================================================= the stage

/** One body as a sortable item. Pooled: a frame makes no garbage for them. */
class BodyItem {
  constructor(owner) { this.owner = owner; this.key = 0; this.sx = 0; this.sy = 0; this.body = null; this.actor = null; this.air = -1; this.slope = 0; }
  draw(ctx) { this.owner.figures.draw(ctx, this.sx, this.sy, this.body, this.actor, this.air, this.owner.now, this.slope); }
}

export function createBoardStage(canvas, loaded, firstShow, options = {}) {
  const board = buildBoard();
  const iso = makeIso(board.iso);
  const W = board.width, H = board.height;
  const kit = createStage(canvas, { width: W, height: H });
  const ctx = kit.ctx;
  const TERR = board.territories;
  const layouts = TERR.map((tr) => castleLayout(tr.castle));
  const owner = { figures: options.figures || finalSet(), now: 0 };
  const world = createWorld(board, { keepClear: loaded.events.map((e) => ({ unit: visitorUnit(e.truth), id: e.id })) });

  let show = null, names = [], indexOf = new Map(), unitOf = new Map(), hitTimes = [], deathTimes = [];
  function setShow(next) {
    show = next;
    names = show.castles.slice(0, TERR.length);
    indexOf = new Map(names.map((name, i) => [name, i]));
    /** event id -> the unit that walks for it (a defender's actor does not say whom it was sent out for). */
    unitOf = new Map(show.events.map((e) => [e.eventId, visitorUnit(e.truth)]));
    hitTimes = hitTimesOf(show, names);
    deathTimes = TERR.map((tr, i) => (names[i] ? show.plans[names[i]].deathT ?? null : null));
  }
  setShow(firstShow);

  const pool = [];
  let used = 0;
  const items = [];
  const shots = [];
  const results = new Map(); // "territory|eventId" -> what bodiesFor returned for that visitor
  const byKey = (a, b) => a.key - b.key;
  let lastT = null, mark = null;

  const flags = TERR.map(() => ({ portcullis: false, repair: false, dark: false, ladders: [] }));
  const states = TERR.map(() => ({ wallHp: 1, kingHp: 1, alive: true, lamp: "idle", portcullis: false, repair: false, hitAt: null, ladders: null }));
  const kings = TERR.map((tr, i) => {
    const at = layouts[i].king, [sx, sy] = iso.toScreen(at.x, at.y, at.z || 0);
    const item = { key: at.key ?? castleDepth(tr.castle, at.x, at.y, at.z || 0), step: 0, draw(c) { owner.figures.king(c, Math.round(sx), Math.round(sy), item.step, owner.now + i * 0.37); } };
    return item;
  });

  function drawEffects(frame) {
    for (const e of frame.effects) {
      const i = indexOf.get(e.castle);
      if (i === undefined || e.type === "dark") continue;
      const lay = layouts[i];
      if (e.type === "coin") {
        // in the gateway, where it is white on black (the passage itself is behind the gatehouse's face)
        drawCoin(ctx, iso.toScreen(lay.gateFace.x, lay.gateFace.y, 10), e.p);
        continue;
      }
      const at = placeEffect(board, i, e, results.get(`${i}|${e.eventId}`) || unitOf.get(e.eventId) || null, lay);
      if (!at) continue;
      const to = iso.toScreen(at.x, at.y, at.z || 0);
      if (e.type === "beam") {
        const lamp = iso.toScreen(lay.beacon.x, lay.beacon.y, lay.beacon.z);
        drawAlarmBeam(ctx, lamp, to, owner.now);
        drawLampFlash(ctx, lamp, e.p);
      } else if (e.type === "ring") {
        const foot = iso.toScreen(at.x, at.y, 0);
        drawRing(ctx, foot, 9 + 15 * e.p, true, 1 - e.p * 0.8);
        if (e.p > 0.25) drawRing(ctx, foot, 9 + 15 * (e.p - 0.25), true, 0.6 - e.p * 0.5);
      } else if (e.type === "burst") {
        drawBurst(ctx, to, e.p, false);
        if (e.p > 0.12) drawBurst(ctx, [to[0], to[1] - 3], e.p - 0.12, false);
      } else if (e.type === "hit") {
        // stone flying off where the blow lands; the castle itself shakes and dusts (state.hitAt)
        drawBurst(ctx, to, e.p, false);
        ctx.fillStyle = WHITE;
        const seed = seedOf(e.eventId);
        for (let k = 0; k < 6; k++) {
          const vx = (rand(seed, k) - 0.5) * 34, up = 10 + rand(seed, k + 9) * 16;
          const x = to[0] + vx * e.p, y = to[1] - up * 4 * e.p * (1 - e.p) + 10 * e.p * e.p;
          ctx.fillRect(Math.round(x), Math.round(y), 2, 2);
        }
      }
    }
  }

  function draw(t, { present = true } = {}) {
    owner.now = t;
    lastT = t;
    const figures = owner.figures;
    const frame = frameAt(show, t);
    world.drawGround(ctx, t);
    for (const tr of TERR) drawMoat(ctx, iso, tr.castle, t);

    items.length = 0;
    shots.length = 0;
    results.clear();
    used = 0;
    for (const f of flags) { f.portcullis = false; f.repair = false; f.dark = false; f.ladders.length = 0; }
    for (let i = 0; i < TERR.length; i++) {
      const c = names[i] ? frame.castles[names[i]] : null;
      if (!c) continue;
      Object.assign(states[i], shownState(c, show.start, deathTimes[i], lastAtOrBefore(hitTimes[i], t), t));
    }

    for (const actor of frame.actors) {
      const i = indexOf.get(actor.castle);
      if (i === undefined) continue;
      const flag = flags[i], tr = TERR[i];
      if (actor.unit === "portcullis") {
        // the castle draws its own grille: down for the hold and the nearer half of the way there and back
        if (actor.phase === "hold" || (actor.phase === "out" && actor.p >= 0.5) || (actor.phase === "back" && actor.p < 0.5)) flag.portcullis = true;
        continue;
      }
      if (actor.unit === "mason" && actor.phase === "hold") flag.repair = true;
      const result = bodiesFor(board, i, actor, t, layouts[i], unitOf.get(actor.eventId));
      if (actor.role === "visitor") {
        results.set(`${i}|${actor.eventId}`, result);
        if (actor.unit === "ladder_crew" && actor.phase === "strike" && figures.name !== "final") {
          // the small stand-ins carry no ladder of their own up the wall, so the castle shows it
          const route = routeFor(board, i, "ladder_crew", actor.eventId);
          if (route.target === "swWall" || route.target === "seWall") flag.ladders.push({ face: route.target === "swWall" ? "sw" : "se", slot: route.slot });
        }
      }
      const air = result.shots.length > 0 ? result.shots[0].p : -1;
      for (const b of result.bodies) {
        const item = pool[used] || (pool[used] = new BodyItem(owner));
        used++;
        const at = placeBody(iso, tr, layouts[i], states[i].alive, states[i].wallHp, b, figures.onWallTop);
        item.slope = at.slope;
        item.key = at.key;
        item.sx = at.sx;
        item.sy = at.sy;
        item.body = b;
        item.actor = actor;
        item.air = air;
        items.push(item);
      }
      for (const s of result.shots) shots.push(s);
    }
    for (const e of frame.effects) {
      if (e.type !== "dark") continue;
      const i = indexOf.get(e.castle);
      if (i !== undefined) flags[i].dark = true;
    }

    for (let i = 0; i < TERR.length; i++) {
      const state = states[i], flag = flags[i];
      // a visitor the purse could not pay a look for: the lamp is crossed out while the "dark" effect lasts
      state.lamp = shownLamp(state.lamp, state.alive, flag.dark);
      state.portcullis = flag.portcullis;
      // the scaffold goes up while a mason is at work; the mason himself is a figure when the figures are drawn large
      state.repair = flag.repair ? (figures.name === "final" ? "scaffold" : true) : false;
      state.ladders = flag.ladders;
      for (const piece of drawCastle(ctx, iso, TERR[i].castle, state, t)) items.push(piece);
      if (state.alive) {
        kings[i].step = kingStep(state.kingHp);
        items.push(kings[i]);
      }
    }
    for (const item of world.items(t)) items.push(item);

    items.sort(byKey);
    for (const item of items) item.draw(ctx);
    for (let i = 0; i < TERR.length; i++) drawCollapse(ctx, iso, TERR[i], i, deathTimes[i], t);
    drawShots(ctx, iso, shots);
    drawEffects(frame);
    for (const m of skipMarks(pool.slice(0, used), FIGURES)) drawSkipMark(ctx, m.x, Math.max(8, m.y));
    world.drawOver(ctx, t);
    if (mark) {
      const box = markBox(markedOf(pool.slice(0, used), mark), FIGURES);
      if (box) drawMarker(ctx, box, W);
    }
    if (present) figures.present(ctx, W, H, kit.present);
    return frame;
  }

  return {
    board, iso, width: W, height: H, canvas, ctx, layouts,
    get names() { return names; },
    get show() { return show; },
    get figures() { return owner.figures; },
    draw,
    placed() { return pool.slice(0, used); },
    placedAt(t) { if (t !== lastT) draw(t); return pool.slice(0, used); },
    setShow,
    setMark(next) { mark = next && typeof next.castle === "string" ? { castle: next.castle, eventId: next.eventId } : null; },
    resize(k) {
      const scale = Math.max(1, Math.floor(k) || 1);
      canvas.style.width = `${W * scale}px`;
      canvas.style.height = `${H * scale}px`;
      return scale;
    },
    warm() { owner.figures.warm(); },
    stats() { return { bodies: used, items: items.length }; },
  };
}
