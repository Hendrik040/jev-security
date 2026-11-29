// Pick: a click on the stage in, the figure it meant out.
//
// The presenter clicks a figure and the page opens the lookout's report for
// that visitor. This file answers one question: which body is under this
// stage pixel, and whose is it? It knows no clock, no DOM and no canvas; the
// page hands it what it drew and where the click was.
//
//   boxOf(body, figures = FIGURES, iso = the board's) -> { x0, y0, x1, y1 } | null
//   pickAt(placed, sx, sy, { slop = 3, core = 9, castle, figures, iso } = {}) -> hit | null
//   nearest(placed, sx, sy, maxDistance = 24, { castle, figures, iso } = {}) -> hit | null
//   toStage(rect, clientX, clientY, stageWidth, stageHeight) -> { sx, sy } | null
//   SLOP, CORE, NEAR   the three defaults above
//
// A click handler, as the page would write it:
//
//   canvas.addEventListener("click", (e) => {
//     const at = toStage(canvas.getBoundingClientRect(), e.clientX, e.clientY, board.width, board.height);
//     if (!at) return;
//     const castle = names[territoryAt(board, at.sx, at.sy)];   // optional: keep a near miss in the castle clicked
//     const hit = pickAt(placed, at.sx, at.sy) ?? nearest(placed, at.sx, at.sy, 24, { castle });
//     if (hit) open(reportFor(loaded, hit.castle, hit.eventId));
//   });
//
// placed   what the board drew this frame, in drawing order. Either shape, or
//          both mixed; anything else in the list (a castle piece, a tree,
//          null) is passed over, so the page may hand over its whole sorted
//          list of items:
//            { actor, bodies }       actor from frameAt, bodies from bodiesFor
//            { actor, body, sx, sy } one body and the stage pixel its feet
//                                    were drawn at (what scene.js keeps for
//                                    every body it draws)
//          Where a body is on the stage: sx, sy of the item if it has them,
//          else sx, sy on the body itself, else its tiles x, y and its height
//          z put through the board's iso, rounded as the scene rounds them.
//          The scene does not always draw a body at its own z (the archers on
//          the wall stand on the wall's top, and whoever was up on a wall
//          that is down stands on the ground), so give the pixel the body was
//          really drawn at when you have it.
//
// hit      { castle, eventId, role, unit, key }: the actor's castle, event and
//          role, the body's unit and the body's key. A defender or the lone
//          scout carries the event of the visitor it was sent out for (anim.js
//          gives its actor that eventId), so a click on either opens the same
//          report as a click on the visitor.
//
// WHO WINS. A figure's box (FIGURES[id].w x h) holds every pose, prop and halo
// it can ever show, so it is a good deal larger than the body: a man of the
// swarm is 27 tall in a box 40 wide. On a full road half the bodies stand
// inside some other figure's box. So a click is tried three ways, and the
// first way that finds anybody decides:
//   1. on a body:   within `core` columns of the feet, between the feet and
//                   the top of the head (FIGURES[id].tall, else the box top)
//   2. in a box:    anywhere in the figure's box
//   3. near a box:  within `slop` pixels of it, because the figures are small
//                   and the audience watches a presenter click
// Among those found the same way the one drawn in front wins: the one whose
// feet are further down the ground (the larger y, which is how the stage
// sorts). At the same depth a visitor wins over a defender, and of two of a
// kind the one later in the list, which was drawn on top.
// core: -1 switches the first way off and leaves the boxes alone.
//
// Why bodies first: measured on 28 Nov on the fixture round against the
// sprites as they are drawn (53 moments of the show, about 3,800 bodies), a
// click on the middle of what shows of a figure opens that figure's visitor
// 87 times in 100 this way and 78 times in 100 with boxes alone; a click on
// any pixel of a figure, 87 in 100 either way. Of the widths tried, 3 to 14
// columns, 8 to 12 did best and about as well as each other. The clicks that
// still go wrong are in crowds where one body covers another, which no box
// can tell apart. siege/test/pick.test.js keeps a smaller version of that
// measurement.
//
// nearest is for the click that missed everything: the figure whose box is
// closest, up to maxDistance stage pixels away, with the same order of
// winning among figures that are equally close.
//
// Pixels: a box is given by its first and last column and row, both inside it.
// A point anywhere inside a stage pixel belongs to that pixel (it is cut, not
// rounded).

import { FIGURES } from "./figures.js";
import { SCALE, buildBoard } from "./board.js";
import { makeIso } from "./iso.js";

/** Stage pixels a figure's box is grown by for a click. */
export const SLOP = 3;
/** Columns either side of the feet that count as the body itself. */
export const CORE = 9;
/** Stage pixels from a figure's box within which a miss still finds it. */
export const NEAR = 24;

// A unit the figure table does not know is still drawn (as a marker or by an
// older set of sprites), so it still gets something to click: a foot soldier.
const SPARE = Object.freeze({ w: 15, h: SCALE.soldier + 1, ax: 7, ay: SCALE.soldier });

const num = Number.isFinite;

let boardIso = null;
/** The board has one size and so one iso; made the first time a body comes in tiles. */
function stageIso() {
  return boardIso || (boardIso = makeIso(buildBoard().iso));
}

function figureOf(unit, figures) {
  const f = figures && typeof unit === "string" && Object.hasOwn(figures, unit) ? figures[unit] : null;
  return f && num(f.w) && num(f.h) && num(f.ax) && num(f.ay) && f.w > 0 && f.h > 0 ? f : SPARE;
}

/**
 * Everything the search needs to know of one drawn body, or null when nothing
 * says where it is: its box, its feet, the top of its head and its depth.
 */
function shapeOf(body, figures, iso, drawnX, drawnY) {
  if (!body || typeof body !== "object") return null;
  const tiles = num(body.x) && num(body.y);
  const z = num(body.z) ? body.z : 0;
  let sx, sy;
  if (num(drawnX) && num(drawnY)) { sx = drawnX; sy = drawnY; }
  else if (num(body.sx) && num(body.sy)) { sx = body.sx; sy = body.sy; }
  else if (tiles) [sx, sy] = (iso || stageIso()).toScreen(body.x, body.y, z);
  else return null;
  // drawFigure rounds the feet to whole pixels
  sx = Math.round(sx);
  sy = Math.round(sy);
  const f = figureOf(body.unit, figures);
  // facing left the figure is mirrored about the column of its feet
  const x0 = body.dir < 0 ? sx - (f.w - 1 - f.ax) : sx - f.ax;
  const y0 = sy - f.ay;
  return {
    x0, y0, x1: x0 + f.w - 1, y1: y0 + f.h - 1,
    sx, sy,
    top: num(f.tall) && f.tall > 0 ? Math.max(y0, sy - f.tall) : y0,
    // the ground row under the feet: from the tiles when there are any, else the feet let down by z
    depth: tiles ? (iso || stageIso()).toScreen(body.x, body.y, 0)[1] : sy + z,
  };
}

/**
 * The box a body's figure can fill on the stage: first and last column and
 * row, both inside it. drawFigure puts the figure's column ax on the feet's
 * column and its row ay on the feet's row; facing left (dir -1) the box is
 * mirrored about the feet. A body up on a wall is that much higher on the
 * stage. null when the body says nowhere it could be.
 */
export function boxOf(body, figures = FIGURES, iso = null) {
  const s = shapeOf(body, figures, iso);
  return s ? { x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 } : null;
}

/** Every drawn body of the list, in drawing order: fn(actor, body, sx, sy, order). */
function eachBody(placed, castle, fn) {
  if (!placed || typeof placed !== "object" || typeof placed[Symbol.iterator] !== "function") return;
  const only = typeof castle === "string";
  let order = 0;
  for (const entry of placed) {
    if (!entry || typeof entry !== "object") continue;
    const actor = entry.actor;
    if (!actor || typeof actor !== "object") continue;
    if (only && actor.castle !== castle) continue;
    if (Array.isArray(entry.bodies)) {
      for (const body of entry.bodies) fn(actor, body, undefined, undefined, order++);
    } else if (entry.body) {
      fn(actor, entry.body, entry.sx, entry.sy, order++);
    }
  }
}

/**
 * The best body by `rank` (smaller is better; null: not in the running), and
 * among equals the one in front: deeper down the ground, then the visitor,
 * then the one drawn later.
 */
function search(placed, options, rank) {
  const figures = options.figures || FIGURES, iso = options.iso || null;
  let best = null, bestRank = 0, bestDepth = 0, bestVisitor = false;
  eachBody(placed, options.castle, (actor, body, drawnX, drawnY) => {
    const s = shapeOf(body, figures, iso, drawnX, drawnY);
    if (!s) return;
    const r = rank(s);
    if (r === null) return;
    const visitor = actor.role === "visitor";
    if (best !== null) {
      if (r > bestRank) return;
      if (r === bestRank) {
        if (s.depth < bestDepth) return;
        // equal all the way down: this one was drawn later and is on top
        if (s.depth === bestDepth && bestVisitor && !visitor) return;
      }
    }
    best = { castle: actor.castle, eventId: actor.eventId, role: actor.role, unit: body.unit ?? actor.unit, key: body.key ?? actor.key };
    bestRank = r;
    bestDepth = s.depth;
    bestVisitor = visitor;
  });
  return best;
}

/** How far a pixel is outside a box along one axis; 0 inside. */
const outside = (p, lo, hi) => (p < lo ? lo - p : p > hi ? p - hi : 0);

/**
 * Who is under stage pixel (sx, sy): { castle, eventId, role, unit, key }, or
 * null when the click is on nobody and within `slop` pixels of nobody. See the
 * top of this file for the list and for who wins where figures overlap.
 */
export function pickAt(placed, sx, sy, options = {}) {
  if (!num(sx) || !num(sy)) return null;
  const o = options || {};
  const px = Math.floor(sx), py = Math.floor(sy);
  const slop = num(o.slop) ? Math.max(0, o.slop) : o.slop === undefined ? SLOP : 0;
  const core = num(o.core) ? o.core : o.core === undefined ? CORE : -1;
  return search(placed, o, (s) => {
    const dx = outside(px, s.x0, s.x1), dy = outside(py, s.y0, s.y1);
    if (dx === 0 && dy === 0) return Math.abs(px - s.sx) <= core && py >= s.top && py <= s.sy ? 0 : 1;
    return dx <= slop && dy <= slop ? 2 : null;
  });
}

/**
 * For a click that missed: the figure whose box is closest to stage pixel
 * (sx, sy), if that is no more than maxDistance pixels away, else null. A
 * click that is on somebody after all gives what pickAt gives.
 */
export function nearest(placed, sx, sy, maxDistance = NEAR, options = {}) {
  if (!num(sx) || !num(sy) || !(maxDistance >= 0)) return null;
  const o = options || {};
  const on = pickAt(placed, sx, sy, { ...o, slop: 0 });
  if (on) return on;
  const px = Math.floor(sx), py = Math.floor(sy), reach = maxDistance * maxDistance;
  return search(placed, o, (s) => {
    const dx = outside(px, s.x0, s.x1), dy = outside(py, s.y0, s.y1), d = dx * dx + dy * dy;
    return d <= reach ? d : null;
  });
}

/**
 * A pointer position to the stage pixel under it, for a canvas that CSS shows
 * at another size.
 *   rect   the canvas's getBoundingClientRect(): { left, top, width, height }
 *   clientX, clientY   the pointer, as the event has it
 *   stageWidth, stageHeight   the canvas's own size in stage pixels
 * If the element has another shape than the stage, the stage is taken to be
 * shown whole and in the middle (object-fit: contain); the bars beside it are
 * not stage. { sx, sy } in whole stage pixels, or null outside the stage.
 */
export function toStage(rect, clientX, clientY, stageWidth, stageHeight) {
  if (!rect || !num(clientX) || !num(clientY)) return null;
  const { left, top, width, height } = rect;
  if (!num(left) || !num(top) || !(width > 0) || !(height > 0) || !(stageWidth > 0) || !(stageHeight > 0)) return null;
  const k = Math.min(width / stageWidth, height / stageHeight);
  if (!(k > 0) || !num(k)) return null;
  const x = (clientX - (left + (width - stageWidth * k) / 2)) / k;
  const y = (clientY - (top + (height - stageHeight * k) / 2)) / k;
  if (!(x >= 0 && y >= 0 && x < stageWidth && y < stageHeight)) return null;
  return { sx: Math.floor(x), sy: Math.floor(y) };
}
