// pick.js: a click on the stage in, the figure it meant out.
//
// The geometry is asked with hand-built bodies and a hand-built figure table,
// so every expected number below is worked out here and not by the code under
// test. The rest asks the real thing: the fixture round, placed exactly as
// siege/lab/scene.js places it, and a click on every body on the board.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/config.js";
import { isAttack } from "../src/rules.js";
import { buildRound } from "../src/load.js";
import { buildShow, frameAt } from "../src/anim.js";
import { makeIso } from "../src/iso.js";
import { buildBoard, territoryAt } from "../src/board.js";
import { bodiesFor } from "../src/moves.js";
import { castleDepth, castleLayout, wallStands } from "../src/castles.js";
import { FIGURES } from "../src/figures.js";
import { boxOf, nearest, pickAt, toStage } from "../src/pick.js";

// ---------------------------------------------------------------------------
// Hand-built figures and bodies.
//
// pawn    11 wide, 21 high, its feet in the middle of the bottom row
// lancer  30 wide, 20 high, its feet 8 columns in: most of it is in front of him
// giant   41 wide, 41 high, feet in the middle: a big loose box, as the real crowds have
const FIG = Object.freeze({
  pawn: { w: 11, h: 21, ax: 5, ay: 20 },
  lancer: { w: 30, h: 20, ax: 8, ay: 19 },
  giant: { w: 41, h: 41, ax: 20, ay: 40, tall: 28 },
});

const visitor = (eventId, unit = "pawn", castle = "keep") => ({ key: `${castle}|${eventId}|${unit}`, castle, eventId, role: "visitor", unit });
const defender = (eventId, unit = "pawn", castle = "keep", role = "defender") => ({ key: `${castle}|${eventId}|${unit}`, castle, eventId, role, unit });
/** One body of an actor, feet on stage pixel (sx, sy). */
const body = (actor, sx, sy, more = {}) => ({ key: `${actor.key}#0`, unit: actor.unit, sx, sy, dir: 1, ...more });
const one = (actor, sx, sy, more) => ({ actor, bodies: [body(actor, sx, sy, more)] });
const hitOf = (actor, n = 0) => ({ castle: actor.castle, eventId: actor.eventId, role: actor.role, unit: actor.unit, key: `${actor.key}#${n}` });
const pick = (placed, sx, sy, options = {}) => pickAt(placed, sx, sy, { figures: FIG, ...options });

test("pick.js needs no page: it was imported here without a document", () => {
  assert.equal(typeof document, "undefined");
  for (const f of [boxOf, pickAt, toStage, nearest]) assert.equal(typeof f, "function");
});

// ------------------------------------------------------------------- boxOf

test("a figure's box is where drawFigure puts it: column ax on sx, row ay on sy", () => {
  const a = visitor("e1");
  // 11 x 21 with the feet at (100, 200): columns 95..105, rows 180..200
  assert.deepEqual(boxOf(body(a, 100, 200), FIG), { x0: 95, y0: 180, x1: 105, y1: 200 });
  // the feet are rounded to whole pixels the way drawFigure rounds them
  assert.deepEqual(boxOf(body(a, 100.4, 199.6), FIG), { x0: 95, y0: 180, x1: 105, y1: 200 });
});

test("a figure facing left has its box mirrored about its feet", () => {
  const a = visitor("e1", "lancer");
  // facing right: 8 columns behind the feet, 21 in front
  assert.deepEqual(boxOf(body(a, 100, 200, { dir: 1 }), FIG), { x0: 92, y0: 181, x1: 121, y1: 200 });
  // facing left: 21 columns to the left of the feet, 8 to the right
  assert.deepEqual(boxOf(body(a, 100, 200, { dir: -1 }), FIG), { x0: 79, y0: 181, x1: 108, y1: 200 });
  // a figure with its feet in the middle looks the same both ways
  const p = visitor("e2");
  assert.deepEqual(boxOf(body(p, 100, 200, { dir: -1 }), FIG), boxOf(body(p, 100, 200, { dir: 1 }), FIG));
});

test("a body as moves.js gives it (tiles, z pixels up) is put on the stage, lifted by z", () => {
  const board = buildBoard();
  const iso = makeIso(board.iso);
  const a = visitor("e1");
  const tile = { key: "k#0", unit: "pawn", x: 31.25, y: 22.5, z: 0, dir: 1 };
  const [gx, gy] = iso.toScreen(tile.x, tile.y, 0);
  const ground = boxOf(tile, FIG, iso);
  assert.deepEqual(ground, { x0: Math.round(gx) - 5, y0: Math.round(gy) - 20, x1: Math.round(gx) + 5, y1: Math.round(gy) });
  // 28 pixels up on a wall-walk the same body is 28 rows higher on the stage
  const up = boxOf({ ...tile, z: 28 }, FIG, iso);
  assert.deepEqual(up, { x0: ground.x0, y0: ground.y0 - 28, x1: ground.x1, y1: ground.y1 - 28 });
  // with no iso given it is the board's own, the only one there is
  assert.deepEqual(boxOf(tile, FIG), ground);
  // where the page drew it wins over where the tiles say: sx, sy are what was on screen
  assert.deepEqual(boxOf({ ...tile, sx: 100, sy: 200 }, FIG, iso), { x0: 95, y0: 180, x1: 105, y1: 200 });
  assert.equal(pick([{ actor: a, bodies: [tile] }], Math.round(gx), Math.round(gy) - 10).eventId, "e1");
});

test("a body that cannot be placed has no box, and a unit without a figure still has one to click", () => {
  assert.equal(boxOf({ key: "k", unit: "pawn" }, FIG), null);
  assert.equal(boxOf({ key: "k", unit: "pawn", sx: NaN, sy: 5 }, FIG), null);
  assert.equal(boxOf(null, FIG), null);
  const box = boxOf({ key: "k", unit: "nobody", sx: 100, sy: 200 }, FIG);
  assert.ok(box.x0 < 100 && box.x1 > 100 && box.y1 >= 200 && box.y0 < 190, JSON.stringify(box));
});

// ------------------------------------------------------------------ pickAt

test("a click inside a figure's box gives who it is: castle, event, role, unit and the body's key", () => {
  const a = visitor("e0007", "pawn", "fixture-steady");
  assert.deepEqual(pick([one(a, 100, 200)], 100, 190), { castle: "fixture-steady", eventId: "e0007", role: "visitor", unit: "pawn", key: "fixture-steady|e0007|pawn#0" });
  // the second body of the same actor answers with its own key
  const two = { actor: a, bodies: [body(a, 100, 200), { ...body(a, 300, 200), key: `${a.key}#1` }] };
  assert.deepEqual(pick([two], 300, 190), hitOf(a, 1));
});

test("the edge of the box is in, one pixel past it is out", () => {
  const a = visitor("e1");
  const placed = [one(a, 100, 200)]; // columns 95..105, rows 180..200
  const exact = { slop: 0 };
  for (const [x, y] of [[95, 180], [105, 180], [95, 200], [105, 200], [100, 190]]) assert.deepEqual(pick(placed, x, y, exact), hitOf(a), `${x},${y}`);
  for (const [x, y] of [[94, 190], [106, 190], [100, 179], [100, 201], [94, 179], [106, 201]]) assert.equal(pick(placed, x, y, exact), null, `${x},${y}`);
  // a click somewhere inside a pixel belongs to that pixel
  assert.deepEqual(pick(placed, 105.9, 200.9, exact), hitOf(a));
  assert.equal(pick(placed, 106.01, 190, exact), null);
  assert.equal(pick(placed, 94.99, 190, exact), null);
});

test("the box is grown by three pixels of slop, and by no more", () => {
  const a = visitor("e1");
  const placed = [one(a, 100, 200)]; // columns 95..105, rows 180..200
  for (const [x, y] of [[92, 190], [108, 190], [100, 177], [100, 203], [92, 177], [108, 203]]) assert.deepEqual(pick(placed, x, y), hitOf(a), `${x},${y}`);
  for (const [x, y] of [[91, 190], [109, 190], [100, 176], [100, 204]]) assert.equal(pick(placed, x, y), null, `${x},${y}`);
  // the slop can be set
  assert.deepEqual(pick(placed, 89, 190, { slop: 6 }), hitOf(a));
  assert.equal(pick(placed, 88, 190, { slop: 6 }), null);
  // a slop that is no number is no slop, not a box without end
  assert.equal(pick(placed, 94, 190, { slop: NaN }), null);
  assert.equal(pick(placed, 94, 190, { slop: -5 }), null);
});

test("where two figures overlap, the one drawn in front wins, whichever came first in the list", () => {
  const back = visitor("e1"), front = visitor("e2");
  // feet 4 rows apart: both boxes and both bodies hold (101, 192)
  const a = one(back, 100, 198), b = one(front, 102, 202);
  assert.deepEqual(pick([a, b], 101, 192), hitOf(front));
  assert.deepEqual(pick([b, a], 101, 192), hitOf(front));
  // above the front one's head only the one behind is there
  assert.deepEqual(pick([a, b], 101, 179, { slop: 0 }), hitOf(back));
});

test("a visitor and a defender at the same depth: the visitor wins", () => {
  const guest = visitor("e1"), guard = defender("e2", "pawn"), rider = defender("e3", "pawn", "keep", "scout");
  for (const other of [guard, rider]) {
    const v = one(guest, 100, 200), d = one(other, 102, 200);
    assert.deepEqual(pick([v, d], 101, 190), hitOf(guest));
    assert.deepEqual(pick([d, v], 101, 190), hitOf(guest));
  }
  // further forward the defender is in front, and then it is the defender
  assert.deepEqual(pick([one(guest, 100, 200), one(guard, 102, 201)], 101, 190), hitOf(guard));
});

test("two of a kind at the same depth: the one drawn later is on top", () => {
  const first = visitor("e1"), second = visitor("e2");
  assert.deepEqual(pick([one(first, 100, 200), one(second, 102, 200)], 101, 190), hitOf(second));
  assert.deepEqual(pick([one(second, 102, 200), one(first, 100, 200)], 101, 190), hitOf(first));
});

test("depth is where the feet are on the ground, not how high the body stands", () => {
  // an archer 28 pixels up on a wall whose foot is further back than the man in front of the wall
  const onWall = visitor("e1"), below = visitor("e2");
  const up = { actor: onWall, bodies: [body(onWall, 100, 172, { z: 28 })] }; // ground row 200
  const low = one(below, 100, 190); // ground row 190, box rows 170..190
  // both bodies hold (100, 171): the one whose ground is nearer the viewer wins
  assert.deepEqual(pick([low, up], 100, 171), hitOf(onWall));
  assert.deepEqual(pick([up, low], 100, 171), hitOf(onWall));
});

test("a click inside one box beats a box in front that it only falls near", () => {
  const back = visitor("e1"), front = visitor("e2");
  // back: columns 95..105. front: columns 108..118, so column 105 is 3 short of it
  const placed = [one(back, 100, 198), one(front, 113, 202)];
  assert.deepEqual(pick(placed, 105, 190), hitOf(back));
  // between the two, in neither box, the slop of both reaches: the front one
  assert.deepEqual(pick([one(back, 100, 198), one(front, 114, 202)], 107, 190), hitOf(front));
});

test("a click on a body beats a loose box in front of it that merely covers the spot", () => {
  // a giant's box is 41 x 41 round a body 28 tall; 9 columns either side of the feet count as the body
  const back = visitor("e1", "giant"), front = visitor("e2", "giant");
  // back:  box columns 80..120, rows 160..200; body columns 91..109, rows 172..200
  // front: box columns 100..140, rows 164..204; body columns 111..129, rows 176..204
  const placed = [one(back, 100, 200), one(front, 120, 204)];
  // on the back one's body, which the front one's box covers
  assert.deepEqual(pick(placed, 103, 190), hitOf(back));
  assert.deepEqual(pick([placed[1], placed[0]], 103, 190), hitOf(back));
  assert.deepEqual(pick(placed, 109, 190), hitOf(back));
  // on the front one's body, which the back one's box covers
  assert.deepEqual(pick(placed, 118, 190), hitOf(front));
  assert.deepEqual(pick(placed, 111, 190), hitOf(front));
  // in both boxes and on neither body: the one in front
  assert.deepEqual(pick(placed, 110, 190), hitOf(front));
  // above the back one's head (it is 28 tall, the box 41) his box is only a box again
  assert.deepEqual(pick(placed, 103, 165), hitOf(front));
  assert.deepEqual(pick(placed, 103, 172), hitOf(back));
  // with the bodies switched off it is boxes alone, and the front box takes the back one's body too
  assert.deepEqual(pick(placed, 103, 190, { core: -1 }), hitOf(front));
  assert.deepEqual(pick(placed, 103, 190, { core: null }), hitOf(front));
  // a narrower or a wider body can be asked for
  assert.deepEqual(pick(placed, 107, 190, { core: 5 }), hitOf(front));
  assert.deepEqual(pick(placed, 110, 190, { core: 10 }), hitOf(front));
  assert.deepEqual(pick([one(back, 100, 204), one(front, 120, 200)], 110, 190, { core: 10 }), hitOf(back));
});

test("defenders and the lone scout answer with the event of the visitor they were sent for", () => {
  const guest = visitor("e0042", "pawn"), guard = defender("e0042", "lancer"), rider = defender("e0042", "giant", "keep", "scout");
  const placed = [one(guest, 100, 200), one(guard, 300, 200), one(rider, 500, 200)];
  assert.deepEqual(pick(placed, 300, 190), { castle: "keep", eventId: "e0042", role: "defender", unit: "lancer", key: "keep|e0042|lancer#0" });
  assert.deepEqual(pick(placed, 500, 190), { castle: "keep", eventId: "e0042", role: "scout", unit: "giant", key: "keep|e0042|giant#0" });
});

test("the list may be the page's own drawn items: one body each, with the pixel it was drawn at", () => {
  const a = visitor("e1"), b = visitor("e2", "lancer");
  // sx, sy on the item win over anything the body says
  const items = [
    { actor: a, body: { key: `${a.key}#0`, unit: "pawn", x: 3, y: 4, z: 0, dir: 1 }, sx: 100, sy: 200 },
    { actor: b, body: { key: `${b.key}#0`, unit: "lancer", x: 3, y: 4, z: 0, dir: -1 }, sx: 300, sy: 200 },
    { key: 12.5, draw() {} }, // a castle piece or a tree in the same list: not a figure
    null,
  ];
  assert.deepEqual(pick(items, 100, 190), hitOf(a));
  // the lancer faces left: his box is columns 279..308, not 292..321
  assert.deepEqual(pick(items, 281, 190, { slop: 0 }), hitOf(b));
  assert.equal(pick(items, 315, 190, { slop: 0 }), null);
  assert.equal(pick(items, 600, 400), null);
});

test("only one castle's figures answer when the page says which castle was clicked", () => {
  const here = visitor("e1", "pawn", "north"), there = visitor("e1", "pawn", "south");
  const placed = [one(here, 100, 200), one(there, 102, 203)];
  assert.deepEqual(pick(placed, 101, 192), hitOf(there));
  assert.deepEqual(pick(placed, 101, 192, { castle: "north" }), hitOf(here));
  assert.equal(pick(placed, 101, 192, { castle: "east" }), null);
});

test("nothing there, nothing given, or no real point: null", () => {
  const a = visitor("e1");
  assert.equal(pick([], 100, 190), null);
  assert.equal(pickAt(null, 100, 190), null);
  assert.equal(pickAt(undefined, 100, 190), null);
  assert.equal(pick([one(a, 100, 200)], NaN, 190), null);
  assert.equal(pick([one(a, 100, 200)], 100, undefined), null);
  assert.equal(pick([{ actor: a, bodies: [] }], 100, 190), null);
  assert.equal(pick([{ actor: null, bodies: [body(a, 100, 200)] }], 100, 190), null);
  assert.equal(pick([one(a, 100, 200)], 400, 400), null);
});

// ----------------------------------------------------------------- toStage

const rect = (left, top, width, height) => ({ left, top, width, height });

test("a click on a canvas shown at its own size is the stage pixel under it", () => {
  assert.deepEqual(toStage(rect(0, 0, 960, 540), 0, 0, 960, 540), { sx: 0, sy: 0 });
  assert.deepEqual(toStage(rect(0, 0, 960, 540), 959, 539, 960, 540), { sx: 959, sy: 539 });
  assert.deepEqual(toStage(rect(10, 20, 960, 540), 110, 220, 960, 540), { sx: 100, sy: 200 });
});

test("a canvas scaled by CSS: every screen pixel of a stage pixel gives that stage pixel", () => {
  const twice = rect(40, 30, 1920, 1080);
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1], [1.9, 1.9]]) {
    assert.deepEqual(toStage(twice, 40 + 200 + dx, 30 + 400 + dy, 960, 540), { sx: 100, sy: 200 }, `${dx},${dy}`);
  }
  assert.deepEqual(toStage(twice, 40 + 202, 30 + 402, 960, 540), { sx: 101, sy: 201 });
  // three times, and a scale that is no whole number
  assert.deepEqual(toStage(rect(0, 0, 2880, 1620), 302, 601, 960, 540), { sx: 100, sy: 200 });
  assert.deepEqual(toStage(rect(0, 0, 1440, 810), 150, 300, 960, 540), { sx: 100, sy: 200 });
  assert.deepEqual(toStage(rect(0, 0, 1440, 810), 149.9, 299.9, 960, 540), { sx: 99, sy: 199 });
  // panned for a close look: the canvas starts left of and above the window
  assert.deepEqual(toStage(rect(-800, -400, 3840, 2160), 0, 0, 960, 540), { sx: 200, sy: 100 });
});

test("outside the stage there is no stage pixel", () => {
  const twice = rect(40, 30, 1920, 1080);
  assert.equal(toStage(twice, 39.9, 500, 960, 540), null);
  assert.equal(toStage(twice, 500, 29.9, 960, 540), null);
  assert.equal(toStage(twice, 40 + 1920, 500, 960, 540), null); // the right edge is the first pixel outside
  assert.equal(toStage(twice, 500, 30 + 1080, 960, 540), null);
  assert.deepEqual(toStage(twice, 40 + 1919.9, 30 + 1079.9, 960, 540), { sx: 959, sy: 539 });
});

test("an element of another shape shows the stage whole and in the middle: the bars are not stage", () => {
  // 2000 x 1080 for a 960 x 540 stage: twice the size, 40 pixels of bar left and right
  const wide = rect(0, 0, 2000, 1080);
  assert.equal(toStage(wide, 39, 500, 960, 540), null);
  assert.deepEqual(toStage(wide, 40, 500, 960, 540), { sx: 0, sy: 250 });
  assert.deepEqual(toStage(wide, 40 + 1919, 1079, 960, 540), { sx: 959, sy: 539 });
  assert.equal(toStage(wide, 40 + 1920, 500, 960, 540), null);
  // 1920 x 1200: twice the size, 60 pixels of bar above and below
  const tall = rect(100, 0, 1920, 1200);
  assert.equal(toStage(tall, 500, 59, 960, 540), null);
  assert.deepEqual(toStage(tall, 100 + 200, 60 + 400, 960, 540), { sx: 100, sy: 200 });
  assert.equal(toStage(tall, 500, 60 + 1080, 960, 540), null);
});

test("no rectangle, no size or no real point: null, never a made-up pixel", () => {
  assert.equal(toStage(null, 10, 10, 960, 540), null);
  assert.equal(toStage(rect(0, 0, 0, 0), 0, 0, 960, 540), null);
  assert.equal(toStage(rect(0, 0, 960, 0), 10, 0, 960, 540), null);
  assert.equal(toStage(rect(0, 0, 960, 540), NaN, 10, 960, 540), null);
  assert.equal(toStage(rect(0, 0, 960, 540), 10, undefined, 960, 540), null);
  assert.equal(toStage(rect(0, 0, 960, 540), 10, 10, 0, 540), null);
  assert.equal(toStage(rect(0, 0, 960, 540), 10, 10), null);
});

// ----------------------------------------------------------------- nearest

const near = (placed, sx, sy, max, options = {}) => nearest(placed, sx, sy, max, { figures: FIG, ...options });

test("a near miss finds the closest figure, up to 24 pixels from its box", () => {
  const a = visitor("e1");
  const placed = [one(a, 100, 200)]; // columns 95..105, rows 180..200
  assert.equal(pick(placed, 85, 190), null);
  assert.deepEqual(near(placed, 85, 190), hitOf(a));
  // 24 pixels left of column 95 is column 71
  assert.deepEqual(near(placed, 71, 190), hitOf(a));
  assert.equal(near(placed, 70, 190), null);
  // 24 below row 200
  assert.deepEqual(near(placed, 100, 224), hitOf(a));
  assert.equal(near(placed, 100, 225), null);
  // off a corner it is the straight distance: 17 across and 17 up is just over 24
  assert.deepEqual(near(placed, 95 - 16, 180 - 16), hitOf(a));
  assert.equal(near(placed, 95 - 17, 180 - 17), null);
  // the reach can be set, and inside the box the figure is nearest of all
  assert.deepEqual(near(placed, 60, 190, 40), hitOf(a));
  assert.equal(near(placed, 85, 190, 5), null);
  assert.deepEqual(near(placed, 100, 190, 0), hitOf(a));
});

test("of two figures near the click the closer one answers, and of two as close the one in front", () => {
  const left = visitor("e1"), right = visitor("e2");
  // left: columns 95..105. right: columns 135..145. Column 118 is 13 from the left one and 17 from the right one
  const placed = [one(left, 100, 200), one(right, 140, 204)];
  assert.deepEqual(near(placed, 118, 190), hitOf(left));
  assert.deepEqual(near(placed, 123, 190), hitOf(right));
  // column 120 is 15 from both: the right one stands further forward
  assert.deepEqual(near(placed, 120, 190), hitOf(right));
  assert.deepEqual(near([placed[1], placed[0]], 120, 190), hitOf(right));
  // as close and as far forward: the visitor before the defender
  const guard = defender("e3");
  for (const list of [[one(left, 100, 200), one(guard, 140, 200)], [one(guard, 140, 200), one(left, 100, 200)]]) {
    assert.deepEqual(near(list, 120, 190), hitOf(left));
  }
});

test("a near miss stays in the castle that was clicked when the page says which", () => {
  const here = visitor("e1", "pawn", "north"), there = visitor("e2", "pawn", "south");
  const placed = [one(here, 100, 200), one(there, 130, 200)]; // columns 95..105 and 125..135
  assert.deepEqual(near(placed, 118, 190), hitOf(there));
  assert.deepEqual(near(placed, 118, 190, 24, { castle: "north" }), hitOf(here));
  assert.equal(near(placed, 118, 190, 24, { castle: "east" }), null);
});

test("nothing near, nothing given or no real point: null", () => {
  const a = visitor("e1");
  assert.equal(near([], 100, 190), null);
  assert.equal(nearest(null, 100, 190), null);
  assert.equal(near([one(a, 100, 200)], NaN, 190), null);
  assert.equal(near([one(a, 100, 200)], 400, 400), null);
  // a reach that is no number is no reach at all
  assert.equal(near([one(a, 100, 200)], 85, 190, NaN), null);
  assert.equal(near([one(a, 100, 200)], 85, 190, -3), null);
});

// ---------------------------------------------------------------------------
// The real thing: the fixture round, loaded from disk (see moves.test.js) and
// placed on the board exactly as siege/lab/scene.js places it for a frame.

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(resolvePath(REPO, ...parts), "utf8");

const meta = JSON.parse(read("recordings", "fixture", "meta.json"));
const recordings = {};
for (const model of meta.models) recordings[model.file] = read("recordings", "fixture", model.file);
const round = await buildRound(meta, read("scenarios", "siege-v1.jsonl"), recordings, CONFIG);
const show = buildShow(round, CONFIG);

const board = buildBoard();
const iso = makeIso(board.iso);
const TERR = board.territories;
const names = show.castles.slice(0, TERR.length);
const castleIndex = new Map(names.map((name, i) => [name, i]));
const layouts = TERR.map((tr) => castleLayout(tr.castle));
const visitorUnit = (truth) => (isAttack(truth) ? truth : truth === "festival" ? "festival" : "villager");
const unitOf = new Map(show.events.map((e) => [e.eventId, visitorUnit(e.truth)]));

/**
 * One frame as the scene draws its bodies: the grille is the castle's own, and
 * a body up on a wall is drawn on the wall's top (the wall archers), at its
 * own height, or on the ground where that wall is down.
 *   groups  [{ actor, bodies }] as bodiesFor gave them
 *   items   [{ actor, body, sx, sy }] one for each drawn body, sx, sy the pixel its feet were drawn at
 */
function sceneAt(t) {
  const frame = frameAt(show, t);
  const groups = [], items = [];
  for (const actor of frame.actors) {
    const i = castleIndex.get(actor.castle);
    if (i === undefined || actor.unit === "portcullis") continue;
    const castle = frame.castles[actor.castle];
    const result = bodiesFor(board, i, actor, t, layouts[i], unitOf.get(actor.eventId));
    groups.push({ actor, bodies: result.bodies });
    for (const b of result.bodies) {
      let z = b.z;
      if (z > 3) z = !castle.alive || !wallStands(TERR[i].castle, castle.wallHp / show.start.wallHp, b.x, b.y) ? 0 : b.unit === "def_archers" ? layouts[i].wallTop : z;
      const s = iso.toScreen(b.x, b.y, z);
      items.push({ actor, body: b, sx: Math.round(s[0]), sy: Math.round(s[1]), drawnZ: z });
    }
  }
  return { frame, groups, items };
}

const hitFor = (item) => ({ castle: item.actor.castle, eventId: item.actor.eventId, role: item.actor.role, unit: item.body.unit, key: item.body.key });
const drawn = (item) => ({ ...item.body, sx: item.sx, sy: item.sy });
const middle = (box) => [(box.x0 + box.x1) >> 1, (box.y0 + box.y1) >> 1];
const groundRow = (item) => iso.toScreen(item.body.x, item.body.y, 0)[1];
const sameEvent = (hit, item) => hit !== null && hit.castle === item.actor.castle && hit.eventId === item.actor.eventId;

// The moment with the most visitors on their way up the road.
let BUSY = 0, most = -1;
for (let t = 0; t <= show.duration; t += 0.5) {
  const n = frameAt(show, t).actors.filter((a) => a.role === "visitor" && a.phase === "approach").length;
  if (n > most) { most = n; BUSY = t; }
}
const busy = sceneAt(BUSY);

test("the fixture round has a moment with a full road at every castle, defenders and a scout out", () => {
  const onRoad = busy.frame.actors.filter((a) => a.role === "visitor" && a.phase === "approach");
  assert.ok(onRoad.length >= 12, `${onRoad.length} visitors on the road at t = ${BUSY}`);
  assert.equal(new Set(onRoad.map((a) => a.castle)).size, names.length, "at every castle");
  assert.ok(busy.items.length >= 60, `${busy.items.length} bodies`);
  assert.ok(busy.items.some((it) => it.actor.role === "defender"), "a defender is out");
  assert.equal(new Set(busy.items.map((it) => it.body.key)).size, busy.items.length, "every body has a key of its own");
  for (const it of busy.items) assert.ok(Object.hasOwn(FIGURES, it.body.unit), `${it.body.unit} has a figure`);
});

test("fixture: every body, alone on the board, is found by a click on the middle of its box", () => {
  let lifted = 0;
  for (const it of busy.items) {
    // as the page drew it
    const box = boxOf(drawn(it));
    assert.ok(box.x0 <= it.sx && it.sx <= box.x1 && box.y0 < it.sy && it.sy <= box.y1, `${it.body.key}: its feet are in its box`);
    const F = FIGURES[it.body.unit];
    assert.equal(box.x1 - box.x0 + 1, F.w, it.body.key);
    assert.equal(box.y1 - box.y0 + 1, F.h, it.body.key);
    assert.equal(box.y0, it.sy - F.ay, it.body.key);
    assert.equal(it.body.dir < 0 ? box.x1 : box.x0, it.body.dir < 0 ? it.sx + F.ax : it.sx - F.ax, `${it.body.key}: column ax is on the feet, mirrored when it faces left`);
    const [cx, cy] = middle(box);
    assert.deepEqual(pickAt([it], cx, cy, { slop: 0 }), hitFor(it), it.body.key);
    for (const [x, y] of [[box.x0, box.y0], [box.x1, box.y0], [box.x0, box.y1], [box.x1, box.y1]]) assert.deepEqual(pickAt([it], x, y, { slop: 0 }), hitFor(it), it.body.key);
    assert.equal(pickAt([it], box.x0 - 1, cy, { slop: 0 }), null, it.body.key);
    assert.equal(pickAt([it], cx, box.y1 + 1, { slop: 0 }), null, it.body.key);

    // as bodiesFor gave it, put on the stage by the board's own iso
    const raw = boxOf(it.body);
    if (it.drawnZ === it.body.z) assert.deepEqual(raw, box, `${it.body.key}: drawn at its own height, the two agree`);
    else lifted += 1;
    const [rx, ry] = middle(raw);
    assert.deepEqual(pickAt([{ actor: it.actor, bodies: [it.body] }], rx, ry, { slop: 0 }), hitFor(it), it.body.key);
  }
  assert.ok(busy.items.some((it) => it.body.dir < 0) && busy.items.some((it) => it.body.dir > 0), "bodies face both ways at this moment");
  assert.ok(lifted < busy.items.length / 2);
});

test("fixture: on the full board a click on a body finds that body, or one that stands in front of it", () => {
  const byKey = new Map(busy.items.map((it) => [it.body.key, it]));
  const boxes = busy.items.map((it) => boxOf(drawn(it)));
  let own = 0, clear = 0;
  busy.items.forEach((it, k) => {
    // ten rows above the feet, in the column of the feet: on the body of every figure there is
    const px = it.sx, py = it.sy - 10;
    const hit = pickAt(busy.items, px, py);
    assert.ok(hit, `${it.body.key}: a click on a body always finds somebody`);
    assert.ok(byKey.has(hit.key), `${hit.key} is a body on the board`);
    const winner = byKey.get(hit.key);
    assert.deepEqual(hit, hitFor(winner));
    if (sameEvent(hit, it)) own += 1;
    else assert.ok(groundRow(winner) >= groundRow(it), `${hit.key} took the click on ${it.body.key} and stands behind it`);
    // nobody else's box reaches this spot: then there is no question whose it is
    const alone = busy.items.every((other, j) => j === k || other.actor === it.actor || px < boxes[j].x0 || px > boxes[j].x1 || py < boxes[j].y0 || py > boxes[j].y1);
    if (alone) {
      clear += 1;
      assert.equal(hit.key.startsWith(`${it.actor.key}#`), true, `${it.body.key} stands clear and was not found`);
    }
  });
  assert.ok(clear >= 10, `${clear} bodies stand clear of every other figure's box`);
  assert.ok(own > busy.items.length / 2, `${own} of ${busy.items.length}`);
});

test("fixture: bodies as bodiesFor gives them (tiles, no pixel) are picked like the drawn ones", () => {
  // a moment with a full road at which the scene draws every body at its own height
  let calm = null;
  for (let t = 0; t <= show.duration && calm === null; t += 0.5) {
    const scene = sceneAt(t);
    if (scene.items.length >= 60 && scene.items.every((it) => it.drawnZ === it.body.z)) calm = scene;
  }
  assert.ok(calm, "there is such a moment");
  for (const it of calm.items) {
    const box = boxOf(it.body);
    assert.deepEqual(box, boxOf(drawn(it)), it.body.key);
    for (const [px, py] of [[it.sx, it.sy - 10], middle(box), [box.x0 - 2, box.y0 + 5], [box.x1 + 9, box.y1]]) {
      assert.deepEqual(pickAt(calm.groups, px, py), pickAt(calm.items, px, py), `${it.body.key} at ${px},${py}`);
      assert.deepEqual(nearest(calm.groups, px, py), nearest(calm.items, px, py), `${it.body.key} near ${px},${py}`);
    }
  }
  // a body up on a wall-walk comes with its z: its box is that much higher than its ground
  let up = 0;
  for (let t = 0; t <= show.duration && up < 5; t += 2) {
    for (const it of sceneAt(t).items) {
      if (!(it.body.z > 3)) continue;
      up += 1;
      const box = boxOf(it.body), ground = boxOf({ ...it.body, z: 0 });
      assert.deepEqual(box, { x0: ground.x0, y0: ground.y0 - it.body.z, x1: ground.x1, y1: ground.y1 - it.body.z }, it.body.key);
    }
  }
  assert.ok(up >= 5, `${up} bodies up on a wall`);
});

// What is really on the screen: every body's sprite, drawn in the scene's
// order into a map of who owns which stage pixel. figures.js bakes its sprites
// on a canvas; this is enough of one for Node (as in figures.test.js).
function fakeCanvasDocument() {
  return {
    createElement() {
      const canvas = {
        width: 0, height: 0, image: null,
        getContext: () => ({
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (im) => { canvas.image = im; },
        }),
      };
      return canvas;
    },
  };
}

/** owner[y * width + x] = which item's sprite shows at that pixel, -1 where none does. */
function paintOwners(items, t, drawFigure) {
  const W = board.width, H = board.height;
  const owner = new Int32Array(W * H).fill(-1);
  const keys = items.map((it) => castleDepth(TERR[castleIndex.get(it.actor.castle)].castle, it.body.x, it.body.y, it.body.z));
  const order = items.map((_, k) => k).sort((a, b) => keys[a] - keys[b] || a - b);
  for (const k of order) {
    const it = items[k];
    const ctx = {
      drawImage(canvas, x, y) {
        const d = canvas.image.data;
        for (let j = 0; j < canvas.height; j++) {
          for (let i = 0; i < canvas.width; i++) {
            if (!d[(j * canvas.width + i) * 4 + 3]) continue;
            const X = x + i, Y = y + j;
            if (X >= 0 && X < W && Y >= 0 && Y < H) owner[Y * W + X] = k;
          }
        }
      },
    };
    drawFigure(ctx, it.sx, it.sy, it.body.unit, { t, walkT: it.body.walkT, flagged: it.body.flagged, dir: it.body.dir, pose: it.body.pose });
  }
  return owner;
}

test("fixture: against the drawn sprites, a click on the middle of what shows of a figure opens that figure's visitor", async () => {
  const { drawFigure } = await import("../src/figures.js");
  const W = board.width, H = board.height;
  let shots = 0, good = 0, goodBoxes = 0, pixels = 0, found = 0, right = 0;
  globalThis.document = fakeCanvasDocument();
  try {
    for (const t of [BUSY, 9, 20, 38.5, 54.5, 70, 100]) {
      const { items } = sceneAt(t);
      const owner = paintOwners(items, t, drawFigure);
      const seen = items.map(() => ({ n: 0, x: 0, y: 0 }));
      for (let p = 0; p < W * H; p++) {
        const k = owner[p];
        if (k < 0) continue;
        const x = p % W, y = (p - x) / W;
        seen[k].n += 1; seen[k].x += x; seen[k].y += y;
        // a sprite's pixel is inside its figure's box, so a click on any of them finds somebody, with no slop
        if ((x + 3 * y) % 11 !== 0) continue;
        pixels += 1;
        const hit = pickAt(items, x, y, { slop: 0 });
        if (hit) found += 1;
        if (sameEvent(hit, items[k])) right += 1;
      }
      items.forEach((it, k) => {
        // a body that shows less than a dozen pixels is not there to be clicked
        if (seen[k].n < 12) return;
        // the presenter aims at the middle of what shows: the visible pixel nearest to it
        const mx = seen[k].x / seen[k].n, my = seen[k].y / seen[k].n;
        const box = boxOf(drawn(it));
        let ax = -1, ay = -1, best = Infinity;
        for (let y = Math.max(0, box.y0); y <= Math.min(H - 1, box.y1); y++) {
          for (let x = Math.max(0, box.x0); x <= Math.min(W - 1, box.x1); x++) {
            if (owner[y * W + x] !== k) continue;
            const d = (x - mx) ** 2 + (y - my) ** 2;
            if (d < best) { best = d; ax = x; ay = y; }
          }
        }
        assert.ok(ax >= 0, `${it.body.key}: its sprite is inside its box`);
        shots += 1;
        if (sameEvent(pickAt(items, ax, ay), it)) good += 1;
        if (sameEvent(pickAt(items, ax, ay, { core: -1 }), it)) goodBoxes += 1;
      });
    }
  } finally {
    delete globalThis.document;
  }
  assert.ok(shots >= 400, `${shots} bodies showed`);
  assert.equal(found, pixels, "a click on a figure's pixel always finds somebody");
  // three in four at the least on these seven moments, most of them crowded (on 28 Nov: 85 and 82 in 100)
  assert.ok(right >= pixels * 0.75, `${right} of ${pixels} pixels of figures open the visitor whose figure shows there`);
  assert.ok(good >= shots * 0.75, `${good} of ${shots} aimed clicks opened the visitor aimed at`);
  // the reason pickAt looks for a body before it looks at boxes: boxes alone are right less often
  assert.ok(good > goodBoxes, `${good} with bodies first, ${goodBoxes} with boxes alone`);
});

test("fixture: a click on a defender or the scout opens the report of the visitor it was sent for", () => {
  let defenders = 0, scouts = 0;
  for (let t = 0; t <= show.duration; t += 2.5) {
    const { items } = sceneAt(t);
    for (const it of items) {
      if (it.actor.role === "visitor") continue;
      const [cx, cy] = middle(boxOf(drawn(it)));
      const hit = pickAt([it], cx, cy);
      assert.deepEqual(hit, hitFor(it));
      assert.ok(hit.role === "defender" || hit.role === "scout");
      // the event is a visitor of the round, and it is not the defender's own unit that walks for it
      assert.ok(unitOf.has(hit.eventId), `${hit.eventId} is an event of the round`);
      assert.notEqual(unitOf.get(hit.eventId), hit.unit);
      assert.ok(round.lookouts.some((l) => l.name === hit.castle), `${hit.castle} is a lookout of the round`);
      if (hit.role === "scout") scouts += 1; else defenders += 1;
      // while the visitor is on the board too, a click on it gives the same castle and event
      const guest = items.find((other) => other.actor.role === "visitor" && other.actor.castle === it.actor.castle && other.actor.eventId === it.actor.eventId);
      if (guest) {
        const [gx, gy] = middle(boxOf(drawn(guest)));
        const same = pickAt([guest], gx, gy);
        assert.deepEqual([same.castle, same.eventId, same.role], [hit.castle, hit.eventId, "visitor"]);
      }
    }
  }
  assert.ok(defenders >= 20 && scouts >= 3, `${defenders} defenders and ${scouts} scouts were clicked`);
});

test("fixture: a click on the scaled canvas finds the same figure as the stage pixel under it", () => {
  // the stage at twice its size, 37 pixels in and 11 down, as on a 1920 x 1080 projector with a margin
  const canvas = { left: 37, top: 11, width: board.width * 2, height: board.height * 2 };
  let asked = 0;
  for (const it of busy.items) {
    const px = it.sx, py = it.sy - 10;
    if (territoryAt(board, px, py) < 0) continue;
    for (const [dx, dy] of [[0, 0], [1, 1], [1.5, 0.5]]) {
      const at = toStage(canvas, canvas.left + px * 2 + dx, canvas.top + py * 2 + dy, board.width, board.height);
      assert.deepEqual(at, { sx: px, sy: py });
      assert.deepEqual(pickAt(busy.items, at.sx, at.sy), pickAt(busy.items, px, py));
    }
    asked += 1;
  }
  assert.ok(asked >= 60, `${asked} bodies are on the stage`);
});

test("fixture: a click beside a figure that stands alone misses it, and the near miss still finds it", () => {
  let found = 0;
  for (let t = 1; t <= show.duration && found < 12; t += 1.5) {
    const { items } = sceneAt(t);
    const boxes = items.map((it) => boxOf(drawn(it)));
    items.forEach((it, k) => {
      const box = boxes[k];
      const px = box.x0 - 10, py = (box.y0 + box.y1) >> 1;
      const i = territoryAt(board, px, py);
      if (i !== castleIndex.get(it.actor.castle)) return;
      // nobody else's box within 40 pixels of the click
      const lonely = items.every((other, j) => j === k || px < boxes[j].x0 - 40 || px > boxes[j].x1 + 40 || py < boxes[j].y0 - 40 || py > boxes[j].y1 + 40);
      if (!lonely) return;
      found += 1;
      assert.equal(pickAt(items, px, py), null, `${it.body.key} at t = ${t}: ten pixels beside the box is a miss`);
      assert.deepEqual(nearest(items, px, py), hitFor(it), `${it.body.key} at t = ${t}`);
      assert.deepEqual(nearest(items, px, py, 24, { castle: names[i] }), hitFor(it));
      assert.equal(nearest(items, px, py, 24, { castle: names[(i + 1) % names.length] }), null);
      assert.equal(nearest(items, px, py, 9), null, "it is ten pixels away, not nine");
      assert.deepEqual(nearest(items, px, py, 10), hitFor(it));
    });
  }
  assert.ok(found >= 5, `${found} figures stood alone somewhere in the show`);
});

test("fixture: on empty ground far from everybody there is nobody to open", () => {
  // the corner of the stage, under the first castle's nameplate: no body ever walks there
  for (const t of [BUSY, 10, 60]) {
    const { items, groups } = sceneAt(t);
    assert.equal(pickAt(items, 2, 2), null);
    assert.equal(nearest(items, 2, 2), null);
    assert.equal(pickAt(groups, 2, 2), null);
  }
});

test("fixture: every hit names a castle and an event the report can be built for", async () => {
  const { reportFor } = await import("../src/report.js");
  const seen = new Set();
  for (const it of busy.items) {
    const hit = pickAt(busy.items, it.sx, it.sy - 10);
    const id = `${hit.castle}|${hit.eventId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const report = reportFor(round, hit.castle, hit.eventId);
    assert.equal(report.eventId, hit.eventId);
    assert.equal(report.lookout.name, hit.castle);
    // the fixture lookouts say what they are, in load.js's own words
    assert.equal(report.lookout.badge, round.lookouts.find((l) => l.name === hit.castle).badge);
  }
  assert.ok(seen.size >= 20, `${seen.size} reports`);
});
