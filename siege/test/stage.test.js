// stage.js: the pure parts of the board's drawing and of the words on it.
//
// The drawing itself needs a canvas and is looked at in a browser. What is
// asked here is what decides where and when things are drawn: the whole-number
// scale, the moment a castle was last hit, how a castle stands in the moment
// after its last blow, where a body is drawn, which bodies the picked marker
// goes round and how big it is, which side the report opens on, where the
// plates go when the bar lies over the stage, and the captions.

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeIso } from "../src/iso.js";
import { buildBoard } from "../src/board.js";
import { castleDepth, castleLayout, wallStands } from "../src/castles.js";
import {
  COLLAPSE_S,
  SWAP_S,
  dialCaption,
  fitScale,
  hitTimesOf,
  kingStep,
  lastAtOrBefore,
  markBox,
  markedOf,
  placeBody,
  plateAt,
  reachedEnd,
  roundCaption,
  shownState,
  sideAway,
  visitorUnit,
} from "../src/stage.js";

// ------------------------------------------------------------------ the scale

test("fitScale: the largest whole multiple of 960 x 540 that fits, never under 1", () => {
  assert.equal(fitScale(1920, 1080), 2);
  assert.equal(fitScale(1440, 900), 1);
  assert.equal(fitScale(3840, 2160), 4);
  assert.equal(fitScale(2880, 1700), 3);
  // one pixel short of 2x in either direction is 1x, not 1.99x
  assert.equal(fitScale(1919, 1080), 1);
  assert.equal(fitScale(1920, 1079), 1);
  // a window smaller than the stage still shows it at 1x
  assert.equal(fitScale(500, 300), 1);
  assert.equal(fitScale(NaN, 1080), 1);
  assert.equal(fitScale(0, 0), 1);
  // another stage size
  assert.equal(fitScale(1000, 1000, 100, 200), 5);
});

// ------------------------------------------------------------------- visitors

test("visitorUnit: an attacker walks as itself, the festival as the festival, everyone else as a villager", () => {
  assert.equal(visitorUnit("swarm"), "swarm");
  assert.equal(visitorUnit("catapult"), "catapult");
  assert.equal(visitorUnit("festival"), "festival");
  assert.equal(visitorUnit("benign"), "villager");
  assert.equal(visitorUnit(undefined), "villager");
});

// ---------------------------------------------------------------- the blows

test("hitTimesOf: per castle, the moments a blow landed, ascending; other effects left out", () => {
  const show = {
    plans: {
      a: { beats: [{ effects: [{ type: "hit", t: 5 }, { type: "coin", t: 1 }] }, { effects: [{ type: "hit", t: 2 }] }] },
      b: { beats: [{ effects: [{ type: "beam", t: 3 }] }] },
    },
  };
  const [a, b, c] = hitTimesOf(show, ["a", "b", "nobody"]);
  assert.deepEqual([...a], [2, 5]);
  assert.deepEqual([...b], []);
  assert.deepEqual([...c], []);
});

test("lastAtOrBefore: the latest moment at or before t, null before the first", () => {
  const list = Float64Array.from([2, 5, 9]);
  assert.equal(lastAtOrBefore(list, 1.99), null);
  assert.equal(lastAtOrBefore(list, 2), 2);
  assert.equal(lastAtOrBefore(list, 4.9), 2);
  assert.equal(lastAtOrBefore(list, 5), 5);
  assert.equal(lastAtOrBefore(list, 100), 9);
  assert.equal(lastAtOrBefore(new Float64Array(0), 3), null);
  assert.equal(lastAtOrBefore(null, 3), null);
});

// --------------------------------------------------------- how a castle stands

const START = { wallHp: 300, kingHp: 100 };
const castle = (over) => ({ wallHp: 150, kingHp: 100, alive: true, lamp: "looking", ...over });

test("shownState: a standing castle as the frame has it, hit points as fractions of the start", () => {
  const s = shownState(castle(), START, null, 4, 6);
  assert.deepEqual(s, { wallHp: 0.5, kingHp: 1, alive: true, lamp: "looking", hitAt: 4 });
});

test("shownState: for SWAP_S after the last blow the castle still stands, shaking, its lamp out", () => {
  const fallen = castle({ wallHp: 0, kingHp: 0, alive: false, lamp: "dark" });
  const during = shownState(fallen, START, 10, 9.5, 10 + SWAP_S / 2);
  assert.deepEqual(during, { wallHp: 0, kingHp: 0, alive: true, lamp: "dark", hitAt: 10 });
  const after = shownState(fallen, START, 10, 10, 10 + SWAP_S);
  assert.equal(after.alive, false);
  assert.equal(after.lamp, "dark");
  assert.ok(COLLAPSE_S > SWAP_S, "the dust outlasts the swap");
});

test("kingStep: upright above two thirds, on his knees above a third, down below", () => {
  assert.equal(kingStep(1), 0);
  assert.equal(kingStep(0.67), 0);
  assert.equal(kingStep(2 / 3), 2);
  assert.equal(kingStep(0.5), 2);
  assert.equal(kingStep(1 / 3), 3);
  assert.equal(kingStep(0), 3);
});

// ---------------------------------------------------------- where a body goes

const board = buildBoard();
const iso = makeIso(board.iso);
const TR = board.territories[0];
const LAY = castleLayout(TR.castle);

test("placeBody: a body on the ground is drawn at its feet, sorted by x + y", () => {
  const b = { x: 10.25, y: 30.5, z: 0, unit: "swarm" };
  const [sx, sy] = iso.toScreen(b.x, b.y, 0);
  assert.deepEqual(placeBody(iso, TR, LAY, true, 1, b, {}), { key: b.x + b.y, sx: Math.round(sx), sy: Math.round(sy), slope: 0 });
});

test("placeBody: up on a wall of a fallen castle the body stands on the ground, sorted with the stone", () => {
  const c = TR.castle;
  const b = { x: c.x + 3.5, y: c.y + c.size, z: LAY.walk, unit: "def_archers" };
  const placed = placeBody(iso, TR, LAY, false, 1, b, { def_archers: true });
  const [sx, sy] = iso.toScreen(b.x, b.y, 0);
  assert.deepEqual(placed, { key: castleDepth(c, b.x, b.y, b.z), sx: Math.round(sx), sy: Math.round(sy), slope: 0 });
});

test("placeBody: the wall archers on a standing gate wall stand on the battlements' top, sloping with the wall", () => {
  const c = TR.castle;
  const b = { x: c.x + 3.5, y: c.y + c.size, z: LAY.walk, unit: "def_archers" };
  assert.ok(wallStands(c, 1, b.x, b.y), "the spot is on a standing wall");
  const placed = placeBody(iso, TR, LAY, true, 1, b, { def_archers: true });
  const [sx, sy] = iso.toScreen(b.x + 0.35, b.y + 0.35, LAY.wallTop);
  assert.deepEqual(placed, { key: castleDepth(c, b.x, b.y, b.z), sx: Math.round(sx), sy: Math.round(sy), slope: 0.5 });
  // anybody else up there is drawn at his own height
  const other = placeBody(iso, TR, LAY, true, 1, { ...b, unit: "mason" }, { def_archers: true });
  const [ox, oy] = iso.toScreen(b.x, b.y, b.z);
  assert.deepEqual(other, { key: castleDepth(c, b.x, b.y, b.z), sx: Math.round(ox), sy: Math.round(oy), slope: 0 });
});

// ----------------------------------------------------------------- the marker

const actor = (castle, eventId, role) => ({ castle, eventId, role });
const item = (a, unit, sx, sy, dir = 1) => ({ actor: a, body: { unit, dir }, sx, sy });

test("markedOf: the picked visitor's own bodies; its defenders only when it is not on the board", () => {
  const visitor = actor("a", "e1", "visitor"), guard = actor("a", "e1", "defender"), elsewhere = actor("b", "e1", "visitor");
  const v = item(visitor, "swarm", 10, 10), d = item(guard, "def_archers", 20, 20), x = item(elsewhere, "swarm", 30, 30);
  const placed = [{ key: 1, draw() {} }, null, d, v, x];
  assert.deepEqual(markedOf(placed, { castle: "a", eventId: "e1" }), [v]);
  assert.deepEqual(markedOf([d, x], { castle: "a", eventId: "e1" }), [d]);
  assert.deepEqual(markedOf(placed, { castle: "a", eventId: "e9" }), []);
  assert.deepEqual(markedOf(placed, null), []);
});

test("markBox: from the top of the head to the feet, as wide as the figure, mirrored when it faces left; one box round several", () => {
  const figures = { pawn: { w: 11, h: 21, ax: 5, ay: 20, tall: 18 }, lancer: { w: 30, h: 20, ax: 8, ay: 19, tall: 16 } };
  assert.deepEqual(markBox([item(null, "pawn", 100, 200)], figures), { x0: 95, y0: 182, x1: 105, y1: 200 });
  assert.deepEqual(markBox([item(null, "lancer", 100, 200)], figures), { x0: 92, y0: 184, x1: 121, y1: 200 });
  assert.deepEqual(markBox([item(null, "lancer", 100, 200, -1)], figures), { x0: 79, y0: 184, x1: 108, y1: 200 });
  assert.deepEqual(markBox([item(null, "pawn", 100, 200), item(null, "lancer", 140, 190)], figures), { x0: 95, y0: 174, x1: 161, y1: 200 });
  // a figure the table does not know is a foot soldier's size; nothing to mark is null
  const unknown = markBox([item(null, "ghost", 50, 50)], figures);
  assert.ok(unknown.x1 > unknown.x0 && unknown.y1 > unknown.y0 && unknown.y1 === 50);
  assert.equal(markBox([], figures), null);
});

// ------------------------------------------------------------------ the layout

test("sideAway: the report opens on the side away from the castle it is about", () => {
  assert.equal(sideAway(0), "right");
  assert.equal(sideAway(2), "right");
  assert.equal(sideAway(1), "left");
  assert.equal(sideAway(3), "left");
});

test("plateAt: a plate goes where the board keeps it, in 2x pixels, pushed down below what lies over the top", () => {
  assert.deepEqual(plateAt({ sx: 0, sy: 0 }, 0), { left: 0, top: 0 });
  assert.deepEqual(plateAt({ sx: 480, sy: 0 }, 154), { left: 960, top: 154 });
  assert.deepEqual(plateAt({ sx: 480, sy: 270 }, 154), { left: 960, top: 540 });
  assert.deepEqual(plateAt({ sx: 0, sy: 270 }, 700), { left: 0, top: 700 });
  assert.deepEqual(plateAt({ sx: 0, sy: 0 }, -20), { left: 0, top: 0 });
});

// ------------------------------------------------------------------ the words

test("dialCaption: nothing while the lookouts answer as recorded, else how much slower or faster", () => {
  assert.equal(dialCaption(1), null);
  assert.equal(dialCaption(4), "lookouts answer 4x slower than recorded");
  assert.equal(dialCaption(2), "lookouts answer 2x slower than recorded");
  assert.equal(dialCaption(0.5), "lookouts answer 2x faster than recorded");
  assert.equal(dialCaption(0.25), "lookouts answer 4x faster than recorded");
  assert.throws(() => dialCaption(3));
});

test("roundCaption: which round, the day it was made, and that it is our own test set", () => {
  assert.equal(roundCaption({ round: "fixture", created: "2026-11-27T18:49:46-06:00" }), "round fixture, 2026-11-27, our own test set, not the paper's");
  assert.equal(roundCaption({ round: "live/2026-12-01" }), "round live/2026-12-01, our own test set, not the paper's");
  assert.equal(roundCaption({ round: "x", created: "yesterday" }), "round x, our own test set, not the paper's");
  assert.equal(roundCaption({}), "round without a name, our own test set, not the paper's");
  assert.equal(roundCaption(null), "round without a name, our own test set, not the paper's");
});

test("reachedEnd: true only on the tick that arrives at the end", () => {
  assert.equal(reachedEnd({ t: 9.9, duration: 10 }, { t: 10, duration: 10 }), true);
  assert.equal(reachedEnd({ t: 10, duration: 10 }, { t: 10, duration: 10 }), false);
  assert.equal(reachedEnd({ t: 5, duration: 10 }, { t: 6, duration: 10 }), false);
  assert.equal(reachedEnd(null, { t: 10, duration: 10 }), false);
});

// ------------------------------------------------------- fix round: cannot pay

import { skipMarks, shownLamp } from "../src/stage.js";

test("shownLamp: the moment a castle skips a visitor its lamp is crossed out, not put out as at the king's fall", () => {
  assert.equal(shownLamp("idle", true, true), "broke");
  assert.equal(shownLamp("looking", true, true), "broke");
  assert.equal(shownLamp("broke", true, false), "broke");
  assert.equal(shownLamp("alarm", true, false), "alarm");
  assert.equal(shownLamp("dark", false, true), "dark");
});

test("skipMarks: one mark over each visitor nobody looked at because the castle could not pay, above its head", () => {
  const figures = { pawn: { w: 11, h: 19, ax: 5, ay: 18, tall: 18 } };
  const skipped = { castle: "a", eventId: "e1", role: "visitor", skipped: true };
  const looked = { castle: "a", eventId: "e2", role: "visitor", skipped: false };
  const guard = { castle: "a", eventId: "e3", role: "defender", skipped: false };
  const placed = [
    { actor: skipped, body: { unit: "pawn", dir: 1 }, sx: 100, sy: 200 },
    { actor: skipped, body: { unit: "pawn", dir: 1 }, sx: 120, sy: 204 },
    { actor: looked, body: { unit: "pawn", dir: 1 }, sx: 300, sy: 200 },
    { actor: guard, body: { unit: "pawn", dir: 1 }, sx: 400, sy: 200 },
  ];
  const marks = skipMarks(placed, figures);
  assert.equal(marks.length, 1, "one per visitor, however many bodies it has");
  // box 95..125 wide, head at 182: the mark is centred over it, clear of the head
  assert.equal(marks[0].x, 110);
  assert.ok(marks[0].y < 182 - 5, `mark at ${marks[0].y} sits on the head`);
  assert.deepEqual(skipMarks([], figures), []);
});
