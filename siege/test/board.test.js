// The board: where things are. Places only; when things happen is anim.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { makeIso } from "../src/iso.js";
import { KINDS } from "../src/rules.js";
import {
  buildBoard, routeFor, pointOnRoute, territoryAt, seedOf, rand, SCALE, SITES, PLATE,
} from "../src/board.js";

const board = buildBoard();
const iso = makeIso(board.iso);
const UNITS = [...KINDS, "villager", "festival"];
const CROWDS = ["swarm", "festival"];
const SINGLES = UNITS.filter((u) => !CROWDS.includes(u));
const IDS = Array.from({ length: 60 }, (_, k) => `e${String(k * 7 + 1).padStart(4, "0")}`);
const EPS = 1e-9;

const scenario = readFileSync(fileURLToPath(new URL("../../scenarios/siege-v1.jsonl", import.meta.url)), "utf8")
  .split("\n").filter(Boolean).map((line) => JSON.parse(line));

const screen = (p, z = 0) => iso.toScreen(p.x, p.y, z);
const inRect = (r, sx, sy, slack = 0) => sx >= r.sx0 - slack && sx <= r.sx1 + slack && sy >= r.sy0 - slack && sy <= r.sy1 + slack;
const strictlyInside = (f, p) => p.x > f.x0 + EPS && p.x < f.x1 - EPS && p.y > f.y0 + EPS && p.y < f.y1 - EPS;
/** Distance from a point to a tile rectangle (0 inside). */
const distTo = (f, p) => Math.hypot(Math.max(f.x0 - p.x, 0, p.x - f.x1), Math.max(f.y0 - p.y, 0, p.y - f.y1));
const polyLength = (pts) => pts.slice(1).reduce((sum, p, k) => sum + Math.hypot(p.x - pts[k].x, p.y - pts[k].y), 0);
/** Total signed angle a path turns round a centre, in turns. */
function turnsRound(pts, c) {
  let total = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = Math.atan2(pts[k - 1].y - c.y, pts[k - 1].x - c.x), b = Math.atan2(pts[k].y - c.y, pts[k].x - c.x);
    let d = b - a;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    total += d;
  }
  return total / (2 * Math.PI);
}
const centreOf = (t) => ({ x: t.castle.x + t.castle.size / 2, y: t.castle.y + t.castle.size / 2 });
/** Every route this file looks at for one territory: singles for each id, crowds for a few ids and twelve bodies. */
function allRoutes(index, ids = IDS) {
  const out = [];
  for (const unit of SINGLES) for (const id of ids) out.push({ unit, id, route: routeFor(board, index, unit, id) });
  for (const unit of CROWDS) {
    for (const id of ids.slice(0, 12)) {
      out.push({ unit, id, route: routeFor(board, index, unit, id) });
      for (let body = 0; body < 16; body++) out.push({ unit, id, body, route: routeFor(board, index, unit, id, body) });
    }
  }
  return out;
}

// ------------------------------------------------------------------ the board

test("buildBoard gives a 960 x 540 stage of four territories in reading order", () => {
  assert.equal(board.width, 960);
  assert.equal(board.height, 540);
  assert.equal(board.iso.quarter, board.iso.half / 2);
  assert.equal(board.territories.length, 4);
  const rects = board.territories.map((t) => t.rect);
  assert.deepEqual(rects, [
    { sx0: 0, sy0: 0, sx1: 480, sy1: 270 },
    { sx0: 480, sy0: 0, sx1: 960, sy1: 270 },
    { sx0: 0, sy0: 270, sx1: 480, sy1: 540 },
    { sx0: 480, sy0: 270, sx1: 960, sy1: 540 },
  ]);
  board.territories.forEach((t, k) => {
    assert.equal(t.index, k);
    assert.equal(t.castle.index, k);
    assert.equal(t.castle.gateSide, "sw");
    assert.deepEqual(t.plate, { sx: t.rect.sx0, sy: t.rect.sy0 });
  });
  assert.deepEqual(board.territories.map((t) => t.castle.design), ["a", "b", "c", "d"]);
});

test("the board is deterministic and deep-frozen", () => {
  assert.deepEqual(buildBoard(), board);
  assert.deepEqual(buildBoard({ width: 960, height: 540 }), board);
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    assert.ok(Object.isFrozen(v), "every object of the board is frozen");
    Object.values(v).forEach(walk);
  };
  walk(board);
  assert.throws(() => buildBoard({ width: 800, height: 600 }), RangeError);
});

test("castles stand on whole tiles, all the same size, the footprint one tile of moat larger", () => {
  const sizes = new Set(board.territories.map((t) => t.castle.size));
  assert.equal(sizes.size, 1, "equals: same footprint, same wall length");
  for (const t of board.territories) {
    const c = t.castle;
    assert.ok(Number.isInteger(c.x) && Number.isInteger(c.y) && Number.isInteger(c.size));
    assert.deepEqual(c.footprint, { x0: c.x - 1, y0: c.y - 1, x1: c.x + c.size + 1, y1: c.y + c.size + 1 });
  }
});

test("the four territories are translations of one another", () => {
  const t0 = board.territories[0];
  for (const t of board.territories) {
    const dx = t.castle.x - t0.castle.x, dy = t.castle.y - t0.castle.y;
    assert.ok(Number.isInteger(dx) && Number.isInteger(dy), "a whole number of tiles apart");
    // the tile shift is the pixel shift of the rect
    const [ax, ay] = iso.toScreen(dx, dy), [bx, by] = iso.toScreen(0, 0);
    assert.equal(ax - bx, t.rect.sx0 - t0.rect.sx0);
    assert.equal(ay - by, t.rect.sy0 - t0.rect.sy0);
    const same = (a, b, what) => {
      assert.ok(Math.abs(a.x - dx - b.x) < EPS && Math.abs(a.y - dy - b.y) < EPS, `${what} is shifted with the castle`);
    };
    const sameList = (a, b, what) => {
      assert.equal(a.length, b.length, what);
      a.forEach((p, k) => same(p, b[k], what));
    };
    for (const s of SITES) same(t.sites[s], t0.sites[s], `site ${s}`);
    for (const s of SITES) sameList(t.spans[s], t0.spans[s], `span ${s}`);
    same(t.targets.gate, t0.targets.gate, "gate");
    same(t.targets.corner, t0.targets.corner, "corner");
    sameList(t.targets.swWall, t0.targets.swWall, "swWall");
    sameList(t.targets.seWall, t0.targets.seWall, "seWall");
    sameList(t.range, t0.range, "range");
    sameList(t.orbit, t0.orbit, "orbit");
    sameList(t.road, t0.road, "road");
    same(t.castle.gate, t0.castle.gate, "castle.gate");
    same(t.castle.court, t0.castle.court, "castle.court");
    for (const [a, b] of [[t.battlefield, t0.battlefield], [t.castle.footprint, t0.castle.footprint], [t.castle.keep, t0.castle.keep]]) {
      same({ x: a.x0, y: a.y0 }, { x: b.x0, y: b.y0 }, "rect");
      same({ x: a.x1, y: a.y1 }, { x: b.x1, y: b.y1 }, "rect");
    }
  }
});

test("the same visitor takes the same route in all four territories", () => {
  const t0 = board.territories[0];
  for (const unit of UNITS) {
    for (const id of IDS.slice(0, 10)) {
      for (const body of CROWDS.includes(unit) ? [undefined, 0, 1, 2, 3, 7] : [undefined]) {
        const r0 = routeFor(board, 0, unit, id, body);
        for (const t of board.territories) {
          const dx = t.castle.x - t0.castle.x, dy = t.castle.y - t0.castle.y;
          const r = routeFor(board, t.index, unit, id, body);
          assert.equal(r.site, r0.site);
          assert.equal(r.target, r0.target);
          assert.equal(r.slot, r0.slot);
          assert.equal(r.haltAt, r0.haltAt);
          assert.equal(r.points.length, r0.points.length);
          assert.ok(Math.abs(r.length - r0.length) < EPS);
          r.points.forEach((p, k) => {
            assert.ok(Math.abs(p.x - dx - r0.points[k].x) < EPS && Math.abs(p.y - dy - r0.points[k].y) < EPS);
          });
        }
      }
    }
  }
});

test("castle, 95 pixels of keep, the towers and the plate strip all lie inside the territory", () => {
  assert.equal(SCALE.keep, 95);
  assert.ok(SCALE.soldier >= 26 && SCALE.soldier <= 30);
  assert.ok(SCALE.wall >= 1.1 * SCALE.soldier && SCALE.wall <= 1.3 * SCALE.soldier, "walls about 1.2 soldiers high");
  assert.ok(SCALE.gate > SCALE.wall && SCALE.tower > SCALE.gate && SCALE.keep > SCALE.tower);
  assert.deepEqual(PLATE, { width: 150, height: 44 });
  for (const t of board.territories) {
    const f = t.castle.footprint, c = t.castle, k = c.keep;
    const corners = (r) => [{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 }, { x: r.x0, y: r.y1 }, { x: r.x1, y: r.y1 }];
    for (const p of corners(f)) assert.ok(inRect(t.rect, ...screen(p)), "the moat is inside the territory");
    // the keep may stand anywhere in castle.keep, 95 px tall
    assert.ok(k.x1 - k.x0 >= 2.5 && k.y1 - k.y0 >= 2.5, "room for a keep");
    assert.ok(k.x0 >= c.x + 1 && k.y0 >= c.y + 1 && k.x1 <= c.x + c.size - 1 && k.y1 <= c.y + c.size - 1, "the keep stands in the court");
    for (const p of corners(k)) {
      assert.ok(inRect(t.rect, ...screen(p, SCALE.keep)), "the top of the keep is inside the territory");
      assert.ok(inRect(t.rect, ...screen(p)));
    }
    // a tower of full height on any corner of the walls
    const walls = { x0: c.x, y0: c.y, x1: c.x + c.size, y1: c.y + c.size };
    for (const p of corners(walls)) assert.ok(inRect(t.rect, ...screen(p, SCALE.tower)), "towers fit");
    // the keep is the tallest thing: no tower top reaches as high on the stage
    const keepTop = Math.min(...corners(k).map((p) => screen(p, SCALE.keep)[1]));
    assert.ok(keepTop - t.rect.sy0 >= 4, "a little air above the keep");
    // the plate strip is inside the territory and nothing tall reaches into it
    const plate = { sx0: t.plate.sx, sy0: t.plate.sy, sx1: t.plate.sx + PLATE.width, sy1: t.plate.sy + PLATE.height };
    assert.ok(inRect(t.rect, plate.sx0, plate.sy0) && inRect(t.rect, plate.sx1, plate.sy1));
    for (let s = 0; s <= 1; s += 1 / 56) {
      for (const [a, b] of [[0, 1], [1, 3], [3, 2], [2, 0]]) {
        const w = corners(walls), m = corners(f);
        const on = (r) => ({ x: r[a].x + (r[b].x - r[a].x) * s, y: r[a].y + (r[b].y - r[a].y) * s });
        for (const [sx, sy] of [screen(on(w), SCALE.tower), screen(on(m))]) {
          assert.ok(!(sx < plate.sx1 && sy < plate.sy1), "walls, towers and moat stay out of the plate strip");
        }
      }
    }
    for (const p of corners(k)) {
      const [sx, sy] = screen(p, SCALE.keep);
      assert.ok(!(sx < plate.sx1 && sy < plate.sy1), "the keep stays out of the plate strip");
    }
  }
});

test("targets are spots just outside the moat, on the two faces the camera sees", () => {
  for (const t of board.territories) {
    const f = t.castle.footprint, c = t.castle;
    const near = (p) => distTo(f, p) > 0.05 && distTo(f, p) <= 1;
    assert.ok(near(t.targets.gate));
    assert.ok(t.targets.gate.y > f.y1 && Math.abs(t.targets.gate.x - (c.x + c.size / 2)) < 0.01, "the gate is in the middle of the sw face");
    assert.ok(t.targets.swWall.length >= 3 && t.targets.seWall.length >= 3);
    for (const p of t.targets.swWall) {
      assert.ok(near(p) && p.y > f.y1 && p.x > c.x && p.x < c.x + c.size, "sw spots face the sw wall");
      assert.ok(Math.abs(p.x - t.targets.gate.x) >= 1, "a ladder does not go up at the gate");
    }
    for (const p of t.targets.seWall) assert.ok(near(p) && p.x > f.x1 && p.y > c.y && p.y < c.y + c.size, "se spots face the se wall");
    assert.ok(near(t.targets.corner) && t.targets.corner.x > f.x1 && t.targets.corner.y > f.y1);
    // the gate sill and the court behind it
    assert.ok(Math.abs(c.gate.x - t.targets.gate.x) < 0.01 && c.gate.y > c.y + c.size - 1 && c.gate.y <= c.y + c.size);
    assert.ok(c.court.y < c.gate.y && c.court.y > c.y + 1);
  }
});

test("range spots stand 5 to 6 tiles out, in an arc in front of both visible faces", () => {
  for (const t of board.territories) {
    const f = t.castle.footprint;
    assert.ok(t.range.length >= 6);
    for (const p of t.range) {
      const d = distTo(f, p);
      assert.ok(d >= 5 - EPS && d <= 6 + EPS, `range spot ${d.toFixed(2)} tiles out`);
      assert.ok(p.x > f.x1 || p.y > f.y1, "in front of a visible face");
      assert.ok(inRect(t.rect, ...screen(p)), "inside the territory");
      assert.ok(inRect(t.rect, ...screen(p, 40)), "with room for an engine");
    }
    assert.ok(t.range.filter((p) => p.y > f.y1 && p.x >= f.x0 && p.x <= f.x1).length >= 3, "three or more before the sw face");
    assert.ok(t.range.filter((p) => p.x > f.x1 && p.y >= f.y0 && p.y <= f.y1).length >= 3, "three or more before the se face");
    // an arc: in order, each spot is further round the castle than the one before
    const c = centreOf(t);
    const angles = t.range.map((p) => Math.atan2(p.y - c.y, p.x - c.x));
    for (let k = 1; k < angles.length; k++) assert.ok(angles[k] < angles[k - 1], "ordered from the west end round to the east end");
    // spots are not on top of each other
    for (let a = 0; a < t.range.length; a++) for (let b = a + 1; b < t.range.length; b++) {
      assert.ok(Math.hypot(t.range[a].x - t.range[b].x, t.range[a].y - t.range[b].y) >= 1.5);
    }
  }
});

test("the orbit is a closed loop round the castle, outside the moat", () => {
  for (const t of board.territories) {
    const f = t.castle.footprint;
    assert.ok(t.orbit.length >= 16);
    for (const p of t.orbit) {
      assert.ok(distTo(f, p) >= 0.5 && distTo(f, p) <= 2, "close to the moat, never in it");
      assert.ok(inRect(t.rect, ...screen(p)) && inRect(t.rect, ...screen(p, SCALE.soldier)), "a runner on it is inside the territory");
    }
    const closed = [...t.orbit, t.orbit[0]];
    for (let k = 1; k < closed.length; k++) {
      assert.ok(Math.hypot(closed[k].x - closed[k - 1].x, closed[k].y - closed[k - 1].y) <= 1, "no long jumps, the last point joins the first");
    }
    assert.ok(Math.abs(Math.abs(turnsRound(closed, centreOf(t))) - 1) < 1e-6, "goes round exactly once");
    assert.ok(polyLength(closed) < 46, "short enough for a scout to run it and still reach a wall");
  }
});

test("the battlefield has five tiles or more of open ground in front of each visible face", () => {
  for (const t of board.territories) {
    const f = t.castle.footprint, b = t.battlefield;
    assert.ok(b.x0 <= f.x0 && b.y0 <= f.y0 && b.x1 >= f.x1 + 5 && b.y1 >= f.y1 + 5);
    const inside = (p) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1;
    for (const p of [t.targets.gate, t.targets.corner, ...t.targets.swWall, ...t.targets.seWall, ...t.range, ...t.orbit]) {
      assert.ok(inside(p), "targets, range and orbit are on the battlefield");
    }
    // five tiles straight out from every point of both faces is still on the stage, in this territory
    for (let k = 0; k <= 18; k++) {
      const s = k / 18;
      assert.ok(inRect(t.rect, ...screen({ x: f.x0 + (f.x1 - f.x0) * s, y: f.y1 + 5 })), "sw face");
      assert.ok(inRect(t.rect, ...screen({ x: f.x1 + 5, y: f.y0 + (f.y1 - f.y0) * s })), "se face");
    }
  }
});

test("four sites at the edges: wood on the left, camp in front, landing on the right, the village road", () => {
  assert.deepEqual([...SITES], ["wood", "camp", "landing", "village"]);
  for (const t of board.territories) {
    const f = t.castle.footprint, c = centreOf(t), [cx] = screen(c);
    const south = screen({ x: f.x1, y: f.y1 })[1];
    assert.deepEqual(Object.keys(t.sites), [...SITES]);
    // each site is the middle of the line its visitors come out along
    for (const s of SITES) {
      const [a, b] = t.spans[s];
      assert.equal(t.spans[s].length, 2);
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 1, `${s}: room to come out side by side`);
      assert.ok(Math.hypot((a.x + b.x) / 2 - t.sites[s].x, (a.y + b.y) / 2 - t.sites[s].y) <= 1.5);
      for (const p of [a, b]) assert.ok(inRect(t.rect, ...screen(p)));
    }
    const at = Object.fromEntries(SITES.map((s) => [s, screen(t.sites[s])]));
    for (const s of SITES) {
      assert.ok(inRect(t.rect, ...at[s]), `${s} is inside the territory`);
      assert.ok(distTo(f, t.sites[s]) >= 3.5, `${s} is well away from the moat`);
    }
    assert.ok(at.wood[0] - t.rect.sx0 < 60 && at.wood[1] < south, "wood: left edge, beside the castle");
    assert.ok(t.rect.sx1 - at.landing[0] < 60 && at.landing[1] < south, "landing: right edge, beside the castle");
    assert.ok(Math.abs(at.camp[0] - cx) < 60 && t.rect.sy1 - at.camp[1] < 40, "camp: bottom, in front of the castle");
    assert.ok(at.village[0] - t.rect.sx0 < 60 && t.rect.sy1 - at.village[1] < 40, "village: the bottom-left corner");
    // the wood's figures do not come out under the nameplate
    assert.ok(at.wood[1] - SCALE.soldier > t.plate.sy + PLATE.height + 20);
    // the road runs from the village to the gate
    const road = t.road;
    assert.ok(road.length >= 8);
    assert.ok(Math.hypot(road[0].x - t.sites.village.x, road[0].y - t.sites.village.y) < EPS);
    assert.ok(Math.hypot(road.at(-1).x - t.targets.gate.x, road.at(-1).y - t.targets.gate.y) < EPS);
    for (const p of road) assert.ok(!strictlyInside(f, p) && inRect(t.rect, ...screen(p)));
  }
});

// ---------------------------------------------------------------------- hash

test("seedOf and rand are one small deterministic hash", () => {
  assert.equal(seedOf("e0001"), seedOf("e0001"));
  assert.ok(Number.isInteger(seedOf("e0001")) && seedOf("e0001") >= 0 && seedOf("e0001") <= 0xffffffff);
  assert.notEqual(seedOf("e0001"), seedOf("e0002"));
  assert.notEqual(seedOf(""), seedOf(" "));
  assert.equal(new Set(IDS.map(seedOf)).size, IDS.length);
  const seed = seedOf("e0042");
  assert.equal(rand(seed, 3), rand(seed, 3));
  assert.notEqual(rand(seed, 3), rand(seed, 4));
  let sum = 0, low = 0;
  for (let n = 0; n < 4000; n++) {
    const v = rand(seedOf(`e${n}`), n % 7);
    assert.ok(v >= 0 && v < 1);
    sum += v;
    if (v < 0.25) low++;
  }
  assert.ok(Math.abs(sum / 4000 - 0.5) < 0.03, "evenly spread");
  assert.ok(Math.abs(low / 4000 - 0.25) < 0.03);
  // neighbouring slots of one seed are not tied to each other
  let both = 0;
  for (let n = 0; n < 4000; n++) if (rand(seedOf(`e${n}`), 0) < 0.5 && rand(seedOf(`e${n}`), 1) < 0.5) both++;
  assert.ok(Math.abs(both / 4000 - 0.25) < 0.03);
});

// -------------------------------------------------------------------- routes

test("a route is a path of tile points from a site to what the unit goes for", () => {
  for (const t of board.territories) {
    for (const { unit, body, route } of allRoutes(t.index, IDS.slice(0, 20))) {
      assert.deepEqual(Object.keys(route).slice(0, 5), ["site", "target", "points", "length", "haltAt"]);
      assert.ok(SITES.includes(route.site), `${unit} comes from a site`);
      assert.ok(["gate", "swWall", "seWall", "range"].includes(route.target));
      assert.ok(route.points.length >= 8);
      assert.ok(Math.abs(route.length - polyLength(route.points)) < 1e-6, "length is the length of the path");
      assert.ok(route.length < 58, "short enough to sample at ds = 0.005");
      assert.equal(route.haltAt, 1, "every route ends where its unit stops");
      const site = t.sites[route.site], first = route.points[0], last = route.points.at(-1);
      assert.ok(Math.hypot(first.x - site.x, first.y - site.y) <= 3.6, "it starts at its site, not on it: nobody queues");
      const spot = route.target === "gate" ? t.targets.gate : route.target === "range" ? t.range[route.slot] : t.targets[route.target][route.slot];
      assert.ok(spot, "the slot names a spot of the board");
      const off = Math.hypot(last.x - spot.x, last.y - spot.y);
      if (body === undefined) assert.ok(off < EPS, `${unit} ends on its spot`);
      // (the festival waits a tile further out than the swarm presses in: the gate and its keeper stay in sight)
      else assert.ok(off <= (unit === "festival" ? 3.6 : 2.6) && last.y >= spot.y - EPS, "a body of a crowd ends in a fan before the gate");
    }
  }
});

test("no route point is inside a castle footprint and every route stays in its own territory", () => {
  for (const t of board.territories) {
    const plate = { sx1: t.plate.sx + PLATE.width, sy1: t.plate.sy + PLATE.height };
    for (const { unit, id, route } of allRoutes(t.index)) {
      route.points.forEach((p, k) => {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
        for (const other of board.territories) {
          assert.ok(!strictlyInside(other.castle.footprint, p), `${unit} ${id} walks through a moat at point ${k}`);
        }
        const [sx, sy] = screen(p);
        assert.ok(inRect(t.rect, sx, sy), `${unit} ${id} leaves its territory at point ${k}: ${sx.toFixed(1)}, ${sy.toFixed(1)}`);
        assert.equal(territoryAt(board, sx, sy - 0.001), t.index);
        assert.ok(!(sx < plate.sx1 && sy - SCALE.soldier < plate.sy1), "no head under the nameplate");
        // away from its target a figure keeps off the moat's edge
        if (route.length * (1 - k / (route.points.length - 1)) > 2.5 && unit !== "scouts") {
          assert.ok(distTo(t.castle.footprint, p) >= 0.5, `${unit} ${id} hugs the moat at point ${k}`);
        }
      });
    }
  }
});

test("pointOnRoute is continuous, by arc length, and never NaN", () => {
  for (const { unit, id, body, route } of allRoutes(0)) {
    const first = pointOnRoute(route, 0), last = pointOnRoute(route, 1);
    assert.ok(Math.hypot(first.x - route.points[0].x, first.y - route.points[0].y) < EPS);
    assert.ok(Math.hypot(last.x - route.points.at(-1).x, last.y - route.points.at(-1).y) < EPS);
    assert.deepEqual(pointOnRoute(route, -3), first);
    assert.deepEqual(pointOnRoute(route, 7), last);
    assert.deepEqual(pointOnRoute(route, NaN), first);
    let prev = first, walked = 0;
    for (let k = 1; k <= 200; k++) {
      const p = pointOnRoute(route, k * 0.005);
      for (const v of [p.x, p.y, p.dx, p.dy]) assert.ok(Number.isFinite(v), `${unit} ${id} gives NaN at ${k}`);
      assert.ok(Math.abs(Math.hypot(p.dx, p.dy) - 1) < 1e-6, "direction is a unit vector");
      const step = Math.hypot(p.x - prev.x, p.y - prev.y);
      assert.ok(step <= 0.3, `${unit} ${id} jumps ${step.toFixed(3)} tiles at s = ${k * 0.005}`);
      assert.ok(step >= route.length * 0.005 * 0.6, "even speed: s is arc length");
      // it moves the way it says it is going
      // (a path that folds over itself would send its figure back a step: this is what catches it)
      if (step > 1e-6) assert.ok(((p.x - prev.x) * p.dx + (p.y - prev.y) * p.dy) / step > 0.5, `${unit} ${id} ${body ?? ""} faces away from its way at ${k}`);
      walked += step;
      prev = p;
    }
    assert.ok(Math.abs(walked - route.length) < route.length * 0.02);
  }
  // any polyline will do
  const line = { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }] };
  assert.deepEqual({ ...pointOnRoute(line, 0.5) }, { x: 3, y: 0, dx: 1, dy: 0 });
  const dot = pointOnRoute({ points: [{ x: 2, y: 3 }] }, 0.4);
  assert.ok(dot.x === 2 && dot.y === 3 && Math.abs(Math.hypot(dot.dx, dot.dy) - 1) < 1e-9);
});

test("each kind keeps to its sites and its kind of target", () => {
  const seen = Object.fromEntries(UNITS.map((u) => [u, { sites: new Set(), targets: new Set() }]));
  for (const { unit, body, route } of allRoutes(0)) {
    if (body !== undefined || !CROWDS.includes(unit)) seen[unit].sites.add(route.site);
    seen[unit].targets.add(route.target);
  }
  const sites = (u) => [...seen[u].sites].sort().join(" ");
  const targets = (u) => [...seen[u].targets].sort().join(" ");
  assert.equal(sites("villager"), "village");
  assert.equal(sites("impostor"), "village");
  for (const u of ["ram", "knights", "catapult"]) assert.equal(sites(u), "camp landing", u);
  for (const u of ["scouts", "ladder_crew", "archers"]) assert.equal(sites(u), "camp landing wood", u);
  assert.equal(sites("swarm"), "camp landing village wood");
  for (const u of ["ram", "knights", "impostor", "villager", "festival", "swarm"]) assert.equal(targets(u), "gate", u);
  for (const u of ["ladder_crew", "scouts"]) assert.equal(targets(u), "seWall swWall", u);
  for (const u of ["archers", "catapult"]) assert.equal(targets(u), "range", u);
});

test("crowds are routed per body: the swarm from all four sites, the festival from the village and one other", () => {
  for (const id of IDS) {
    const swarm = Array.from({ length: 12 }, (_, body) => routeFor(board, 0, "swarm", id, body));
    const from = new Set(swarm.map((r) => r.site));
    assert.equal(from.size, 4, "swarm bodies 0..11 use all four sites");
    for (const s of SITES) assert.equal(swarm.filter((r) => r.site === s).length, 3, "evenly");
    const festival = Array.from({ length: 10 }, (_, body) => routeFor(board, 0, "festival", id, body));
    const fsites = new Set(festival.map((r) => r.site));
    assert.equal(fsites.size, 2);
    assert.ok(fsites.has("village"));
    assert.ok(festival.filter((r) => r.site === "village").length >= 5, "most of the festival walks the road");
    // no two bodies of one crowd share a path
    for (const crowd of [swarm, festival]) {
      for (let a = 0; a < crowd.length; a++) for (let b = a + 1; b < crowd.length; b++) {
        let apart = 0;
        for (let s = 0; s <= 1; s += 0.05) {
          const p = pointOnRoute(crowd[a], s), q = pointOnRoute(crowd[b], s);
          apart = Math.max(apart, Math.hypot(p.x - q.x, p.y - q.y));
        }
        assert.ok(apart > 0.3);
      }
    }
  }
  // the festival's other site is not always the same one
  const others = new Set(IDS.map((id) => routeFor(board, 0, "festival", id, 1).site));
  assert.ok(others.size >= 2 && !others.has("village"));
  // without a body a crowd has one route of its own, to the gate itself
  assert.equal(routeFor(board, 0, "festival", "e0001").site, "village");
});

test("over the 72 attacks of siege-v1 the wood, the camp and the landing each send a fifth or more", () => {
  const attacks = scenario.filter((e) => KINDS.includes(e.truth));
  assert.equal(attacks.length, 72);
  const single = attacks.filter((e) => e.truth !== "swarm").map((e) => ({ unit: e.truth, route: routeFor(board, 0, e.truth, e.id) }));
  for (const s of ["wood", "camp", "landing"]) {
    const n = single.filter((r) => r.route.site === s).length;
    assert.ok(n >= single.length / 5, `${s} sends ${n} of ${single.length}`);
  }
  const walls = single.filter((r) => r.unit === "ladder_crew" || r.unit === "scouts").map((r) => r.route.target);
  assert.ok(walls.filter((w) => w === "swWall").length >= 4, "the sw face gets wall attacks");
  assert.ok(walls.filter((w) => w === "seWall").length >= 4, "the se face gets wall attacks");
  // and ranged attacks come at both faces too
  const f = board.territories[0].castle.footprint;
  const ranged = single.filter((r) => r.route.target === "range").map((r) => board.territories[0].range[r.route.slot]);
  assert.ok(ranged.some((p) => p.y > f.y1 && p.x <= f.x1) && ranged.some((p) => p.x > f.x1 && p.y <= f.y1));
  // every visitor of the scenario has a route
  for (const e of scenario) {
    const unit = KINDS.includes(e.truth) ? e.truth : e.truth === "festival" ? "festival" : "villager";
    assert.ok(routeFor(board, 3, unit, e.id).points.length > 1);
  }
});

/** The furthest two routes are from each other at the same fraction of their way, tiles. */
function apartOf(a, b) {
  let apart = 0;
  for (let k = 0; k <= 50; k++) {
    const p = pointOnRoute(a, k / 50), q = pointOnRoute(b, k / 50);
    apart = Math.max(apart, Math.hypot(p.x - q.x, p.y - q.y));
  }
  return apart;
}
/** How far apart every two routes are that share site, target and slot, sorted. */
function gapsBetween(routes) {
  const groups = new Map();
  for (const r of routes) {
    const key = `${r.site}|${r.target}|${r.slot}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const gaps = [];
  for (const group of groups.values()) {
    for (let a = 0; a < group.length; a++) for (let b = a + 1; b < group.length; b++) gaps.push(apartOf(group[a], group[b]));
  }
  return gaps.sort((x, y) => x - y);
}

test("two events of the same kind from the same site to the same spot do not share a path", () => {
  // Sixty events of one kind is far more than a show has (nine), and with
  // sixty walkers on one road a few are bound to pick lines close to each
  // other. So: never the same line, hardly ever a near one, and as a rule well apart.
  const ROAD_WALKERS = ["villager", "impostor", "festival"];
  for (const unit of UNITS) {
    const gaps = gapsBetween(IDS.map((id) => routeFor(board, 0, unit, id)));
    assert.ok(gaps.length > 0, `${unit}: the sample has events that share both ends`);
    assert.ok(gaps[0] > 0.05, `${unit}: two events walk one line (${gaps[0].toFixed(3)} tiles apart at most)`);
    const near = gaps.filter((g) => g <= 0.2).length;
    assert.ok(near <= gaps.length * 0.05, `${unit}: ${near} of ${gaps.length} pairs keep within 0.2 tile of each other`);
    const median = gaps[gaps.length >> 1];
    assert.ok(median >= (ROAD_WALKERS.includes(unit) ? 0.4 : 1), `${unit}: as a rule only ${median.toFixed(2)} tiles apart`);
  }
  // the show itself: no two of its attacks or festivals come down one line
  for (const unit of [...KINDS, "festival"]) {
    const gaps = gapsBetween(scenario.filter((e) => e.truth === unit).map((e) => routeFor(board, 0, unit, e.id)));
    if (gaps.length) assert.ok(gaps[0] > 0.15, `${unit}: two events of siege-v1 are only ${gaps[0].toFixed(3)} tiles apart`);
  }
});

test("in the show every kind comes from more than one side", () => {
  const from = (unit) => {
    const n = { wood: 0, camp: 0, landing: 0, village: 0 };
    for (const e of scenario.filter((e) => e.truth === unit)) n[routeFor(board, 0, unit, e.id, unit === "festival" ? 1 : undefined).site]++;
    return n;
  };
  for (const unit of ["scouts", "ladder_crew", "archers"]) {
    const n = from(unit);
    for (const s of ["wood", "camp", "landing"]) assert.ok(n[s] >= 2, `${unit}: ${n[s]} from the ${s}`);
  }
  for (const unit of ["ram", "knights", "catapult"]) {
    const n = from(unit);
    for (const s of ["camp", "landing"]) assert.ok(n[s] >= 3, `${unit}: ${n[s]} from the ${s}`);
    assert.equal(n.wood + n.village, 0);
  }
  // the festival's second site is not always the same one
  const n = from("festival");
  for (const s of ["wood", "camp", "landing"]) assert.ok(n[s] >= 2, `festival: ${n[s]} times with the ${s}`);
  // both faces get ladders and scouts
  for (const unit of ["scouts", "ladder_crew"]) {
    const faces = scenario.filter((e) => e.truth === unit).map((e) => routeFor(board, 0, unit, e.id).target);
    for (const f of ["swWall", "seWall"]) assert.ok(faces.filter((x) => x === f).length >= 3, `${unit} at ${f}`);
  }
});

test("scouts run the loop round the walls once, then dart at a wall; nobody else circles the castle", () => {
  const t = board.territories[0], c = centreOf(t);
  for (const id of IDS) {
    const r = routeFor(board, 0, "scouts", id);
    assert.ok(Math.abs(turnsRound(r.points, c)) >= 0.97, "a full loop");
    assert.ok(Math.abs(turnsRound(r.points, c)) <= 1.5);
    assert.ok(r.orbit && r.orbit[0] > 0 && r.orbit[0] < r.orbit[1] && r.orbit[1] < 1, "the loop is marked on the route");
    for (let s = r.orbit[0] + 0.02; s < r.orbit[1] - 0.02; s += 0.02) {
      const d = distTo(t.castle.footprint, pointOnRoute(r, s));
      assert.ok(d >= 0.5 && d <= 2, "on the loop the scout keeps close to the moat");
    }
    const last = r.points.at(-1), before = pointOnRoute(r, r.orbit[1]);
    assert.ok(distTo(t.castle.footprint, last) < distTo(t.castle.footprint, before), "the dart goes in");
  }
  const ways = new Set(IDS.map((id) => Math.sign(turnsRound(routeFor(board, 0, "scouts", id).points, c))));
  assert.equal(ways.size, 2, "some run it clockwise, some the other way");
  for (const unit of SINGLES.filter((u) => u !== "scouts")) {
    for (const id of IDS) {
      const r = routeFor(board, 0, unit, id);
      assert.ok(Math.abs(turnsRound(r.points, c)) < 0.7, `${unit} ${id} goes round the castle`);
      assert.equal(r.orbit, null);
    }
  }
});

test("ranged units keep well out from the walls all the way; road users keep to the road", () => {
  const t = board.territories[0];
  for (const id of IDS) {
    for (const unit of ["archers", "catapult"]) {
      const r = routeFor(board, 0, unit, id);
      // 2.5 tiles off the moat, and the walls are a tile behind that: three soldiers' lengths and more
      for (const p of r.points) assert.ok(distTo(t.castle.footprint, p) >= 2.5, `${unit} ${id} walks in under the walls`);
      assert.ok(distTo(t.castle.footprint, r.points.at(-1)) >= 5, `${unit} stops at shooting distance`);
      assert.ok(r.length >= 4, `${unit} has a way to go before it stops`);
    }
    for (const unit of ["villager", "impostor"]) {
      const r = routeFor(board, 0, unit, id);
      for (const p of r.points) {
        const off = Math.min(...t.road.map((q) => Math.hypot(p.x - q.x, p.y - q.y)));
        assert.ok(off <= 0.9, `${unit} ${id} strays ${off.toFixed(2)} tiles from the road`);
      }
    }
    // the ram comes down in one sweep: hardly longer than the shortest way from where it starts
    const ram = routeFor(board, 0, "ram", id);
    const a = ram.points[0], b = ram.points.at(-1);
    if (ram.site === "camp") assert.ok(ram.length <= 1.25 * Math.hypot(a.x - b.x, a.y - b.y));
  }
});

test("routes are deterministic, cached or not, and unknown input is refused", () => {
  const fresh = buildBoard();
  for (const unit of UNITS) {
    const a = routeFor(board, 2, unit, "e0100", CROWDS.includes(unit) ? 5 : undefined);
    const b = routeFor(fresh, 2, unit, "e0100", CROWDS.includes(unit) ? 5 : undefined);
    assert.deepEqual(a, b);
    assert.ok(Object.isFrozen(a) && Object.isFrozen(a.points) && Object.isFrozen(a.points[0]));
  }
  assert.throws(() => routeFor(board, 4, "ram", "e0001"), RangeError);
  assert.throws(() => routeFor(board, 0, "dragon", "e0001"), RangeError);
});

test("territoryAt names the territory under a stage pixel", () => {
  assert.equal(territoryAt(board, 0, 0), 0);
  assert.equal(territoryAt(board, 479.9, 269.9), 0);
  assert.equal(territoryAt(board, 480, 0), 1);
  assert.equal(territoryAt(board, 100, 270), 2);
  assert.equal(territoryAt(board, 959, 539), 3);
  assert.equal(territoryAt(board, -1, 10), -1);
  assert.equal(territoryAt(board, 960, 10), -1);
  assert.equal(territoryAt(board, 10, 540), -1);
  assert.equal(territoryAt(board, NaN, 10), -1);
  for (const t of board.territories) {
    assert.equal(territoryAt(board, ...screen(centreOf(t))), t.index);
    for (const s of SITES) assert.equal(territoryAt(board, ...screen(t.sites[s])), t.index);
  }
});
