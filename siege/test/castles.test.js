// The four castles: places the movement code needs, and the picture itself.
// There is no canvas in node, so the castle is drawn straight into a small
// pixel recorder (fillRect only) and the tests look at those pixels.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { makeIso } from "../src/iso.js";
import { buildBoard, SCALE, PLATE } from "../src/board.js";
import { drawCastle, castleLayout, castleDepth, drawMoat, castleStats, wallStands, DESIGNS } from "../src/castles.js";

const board = buildBoard();
const iso = makeIso(board.iso);
const W = board.width, H = board.height;
const T = board.territories;

/** A stand-in for a 2D context: remembers the brightness (0..255) and pinkness of every pixel. */
function recorder() {
  const lum = new Uint8Array(W * H), pink = new Uint8Array(W * H);
  const parsed = new Map();
  let value = 0, isPink = 0, style = "#000";
  const ctx = {
    get fillStyle() { return style; },
    set fillStyle(s) {
      style = s;
      let p = parsed.get(s);
      if (!p) {
        let r, g, b;
        const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(s);
        if (m) [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
        else if (/^#[0-9a-f]{3}$/i.test(s)) [r, g, b] = [1, 2, 3].map((k) => parseInt(s[k] + s[k], 16));
        else if (/^#[0-9a-f]{6}$/i.test(s)) [r, g, b] = [1, 3, 5].map((k) => parseInt(s.slice(k, k + 2), 16));
        else throw new Error(`unexpected fillStyle ${s}`);
        // the same rule the stage's dither pass uses to tell pink from grey
        p = { v: Math.round((r + g + b) / 3), pink: r > 24 && g < r * 0.72 && b < r * 0.82 ? 1 : 0 };
        parsed.set(s, p);
      }
      value = p.v;
      isPink = p.pink;
    },
    fillRect(x, y, w, h) {
      assert.ok(Number.isFinite(x + y + w + h), "fillRect got a number that is not finite");
      x = Math.round(x); y = Math.round(y);
      for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) {
        for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) {
          lum[j * W + i] = value;
          pink[j * W + i] = isPink;
        }
      }
      if (x < 0 || y < 0 || x + w > W || y + h > H) ctx.spill++;
    },
    drawImage() { throw new Error("no images in node: the castle has to draw itself"); },
    spill: 0,
  };
  return { ctx, lum, pink };
}

/** Draw one castle (moat, then its items in key order) and return the pixels. */
function picture(castle, state = {}, t = 0, { moat = false } = {}) {
  const r = recorder();
  if (moat) drawMoat(r.ctx, iso, castle, t);
  const items = drawCastle(r.ctx, iso, castle, state, t);
  items.sort((a, b) => a.key - b.key);
  for (const it of items) it.draw(r.ctx);
  return r;
}
const withDesign = (index, design) => ({ ...T[index].castle, design });
const lit = (p) => { let n = 0; for (let k = 0; k < p.lum.length; k++) if (p.lum[k] > 0) n++; return n; };
const pinks = (p) => { let n = 0; for (let k = 0; k < p.pink.length; k++) n += p.pink[k]; return n; };
const differs = (a, b) => { let n = 0; for (let k = 0; k < a.lum.length; k++) if (a.lum[k] !== b.lum[k] || a.pink[k] !== b.pink[k]) n++; return n; };
/** Top lit row per stage column inside a territory (its bottom edge where the column is empty). */
function skyline(p, rect) {
  const out = [];
  for (let x = rect.sx0; x < rect.sx1; x++) {
    let y = rect.sy0;
    while (y < rect.sy1 && p.lum[y * W + x] === 0) y++;
    out.push(y);
  }
  return out;
}
function bounds(p) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (p.lum[y * W + x] > 0) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}
const NAMES = ["a", "b", "c", "d"];
const INTACT = { wallHp: 1, kingHp: 1, alive: true, lamp: "idle" };

// ------------------------------------------------------------------- layout

test("there are four designs, and the board's castles name them", () => {
  assert.deepEqual(Object.keys(DESIGNS).sort(), NAMES);
  assert.deepEqual(T.map((t) => t.castle.design), NAMES);
});

test("castleLayout gives the places the movement code needs, where the board says they are", () => {
  for (const t of T) {
    const c = t.castle, L = castleLayout(c);
    const cx = c.x + c.size / 2, cy = c.y + c.size / 2;
    for (const k of ["gate", "outside", "inside", "gateFace", "barracksDoor", "breach"]) {
      assert.ok(Number.isFinite(L[k].x) && Number.isFinite(L[k].y), `${c.design}.${k}`);
    }
    // the gate is in the middle of the sw face; the way in is the board's
    assert.ok(Math.abs(L.gate.x - cx) < 1e-9);
    assert.ok(Math.abs(L.gate.x - c.gate.x) < 1e-9 && Math.abs(L.gate.y - c.gate.y) <= 0.75, `${c.design} gate`);
    assert.deepEqual([L.outside.x, L.outside.y], [t.targets.gate.x, t.targets.gate.y]);
    assert.deepEqual([L.inside.x, L.inside.y], [c.court.x, c.court.y]);
    assert.ok(L.outside.y > L.gateFace.y && L.gateFace.y > L.gate.y && L.gate.y > L.inside.y, `${c.design}: outside, face, passage, court in a row`);
    // the court is inside the walls
    assert.ok(L.court.x0 > c.x && L.court.y0 > c.y && L.court.x1 < c.x + c.size && L.court.y1 < c.y + c.size);
    assert.ok(L.barracksDoor.x >= L.court.x0 - 1e-9 && L.barracksDoor.x <= L.court.x1 && L.barracksDoor.y >= L.court.y0 - 1e-9 && L.barracksDoor.y <= L.court.y1);
    // the lamp and the king are up high, the lamp on the corner to the left of the gate
    assert.ok(L.beacon.z > SCALE.tower && L.beacon.z < SCALE.keep);
    assert.ok(L.beacon.x < cx - 2.5 && L.beacon.y > cy + 2.5);
    assert.ok(L.king.z > SCALE.wall && L.king.z < SCALE.keep - SCALE.soldier, `${c.design}: the king stands above the walls and under the keep's top`);
    assert.ok(L.king.x >= c.keep.x0 - 0.01 && L.king.x <= c.keep.x1 + 0.01 && L.king.y >= c.keep.y0 && L.king.y <= c.keep.y1 + 0.01, `${c.design}: the king is on the keep`);
    assert.ok(Number.isFinite(L.king.key));
    assert.equal(L.wallTop, SCALE.wall);
  }
});

test("a wall-walk spot and a ladder foot for every ladder slot of the board", () => {
  for (const t of T) {
    const L = castleLayout(t.castle);
    for (const [face, spots] of [["sw", t.targets.swWall], ["se", t.targets.seWall]]) {
      assert.equal(L.wallWalk[face].length, spots.length);
      assert.equal(L.ladderFoot[face].length, spots.length);
      spots.forEach((s, k) => {
        const walk = L.wallWalk[face][k], foot = L.ladderFoot[face][k];
        assert.ok(Math.hypot(foot.x - s.x, foot.y - s.y) < 0.75, `${face} ${k}: the ladder stands where its crew stops`);
        // along the wall the spot is the slot's; across it, it is on the wall
        if (face === "sw") assert.ok(Math.abs(walk.x - s.x) < 1e-9 && walk.y > t.castle.y + t.castle.size - 1 && walk.y < t.castle.y + t.castle.size);
        else assert.ok(Math.abs(walk.y - s.y) < 1e-9 && walk.x > t.castle.x + t.castle.size - 1 && walk.x < t.castle.x + t.castle.size);
        assert.ok(walk.z > 20 && walk.z <= SCALE.wall);
        assert.ok(Number.isFinite(walk.key));
      });
    }
  }
});

test("castleDepth sorts a body on the ground by x + y and a body on the stone after the stone it is on", () => {
  for (const t of T) {
    const c = t.castle, L = castleLayout(c), r = recorder();
    const keys = drawCastle(r.ctx, iso, c, INTACT, 0).map((it) => it.key);
    // on the ground: anywhere, in the court too
    for (const p of [t.targets.gate, t.sites.wood, t.range[3], c.court, L.barracksDoor, t.targets.swWall[0]]) assert.equal(castleDepth(c, p.x, p.y), p.x + p.y);
    assert.equal(castleDepth(c, t.sites.camp.x, t.sites.camp.y, 20), t.sites.camp.x + t.sites.camp.y, "a boulder in flight far from the walls is no part of the castle");
    for (const face of ["sw", "se"]) {
      L.wallWalk[face].forEach((w, k) => {
        const key = castleDepth(c, w.x, w.y, w.z);
        assert.ok(Math.abs(key - w.key) < 1e-9, `${c.design} ${face} ${k}: the spot's key is castleDepth of the spot`);
        // a piece of the castle has a key just under it: the wall it stands on
        assert.ok(keys.some((q) => q < key && key - q < 0.07), `${c.design} ${face} ${k}`);
        // half-way up the ladder of that slot: same piece, same key
        const f = L.ladderFoot[face][k];
        assert.ok(Math.abs(castleDepth(c, (w.x + f.x) / 2, (w.y + f.y) / 2, 17) - key) < 1e-9);
        // at the foot, on the ground, a body sorts after the ladder all the same
        assert.ok(f.x + f.y > key || f.key >= key);
      });
    }
    assert.equal(castleDepth(c, L.king.x, L.king.y, L.king.z), L.king.key);
    assert.ok(keys.every((q) => q < L.king.key || q - L.king.key > 0.5 || Math.abs(q - L.king.key) < 0.04), "the king sorts after his keep");
  }
});

test("the layout is the same in every territory, moved with the castle", () => {
  for (const design of NAMES) {
    const a = castleLayout(withDesign(0, design)), b = castleLayout(withDesign(3, design));
    const dx = T[3].castle.x - T[0].castle.x, dy = T[3].castle.y - T[0].castle.y;
    for (const k of ["gate", "outside", "inside", "gateFace", "beacon", "king", "barracksDoor", "breach"]) {
      assert.ok(Math.abs(b[k].x - a[k].x - dx) < 1e-9 && Math.abs(b[k].y - a[k].y - dy) < 1e-9, `${design}.${k}`);
    }
    assert.equal(a.beacon.z, b.beacon.z);
  }
});

test("all four lookouts hang their lamp at the same height and the kings stand in sight", () => {
  const Ls = T.map((t) => castleLayout(t.castle));
  assert.equal(new Set(Ls.map((L) => L.beacon.z)).size, 1);
  assert.equal(new Set(Ls.map((L) => L.wallTop)).size, 1);
});

// ------------------------------------------------------------------ drawing

test("drawCastle returns items to sort by key, each with a draw function", () => {
  for (const t of T) {
    const r = recorder();
    const items = drawCastle(r.ctx, iso, t.castle, INTACT, 0);
    assert.ok(Array.isArray(items) && items.length >= 6, "walls, towers, gate and keep come as separate pieces");
    for (const it of items) {
      assert.ok(Number.isFinite(it.key));
      assert.equal(typeof it.draw, "function");
    }
    // the list is the caller's to sort and add to
    const again = drawCastle(r.ctx, iso, t.castle, INTACT, 0);
    assert.notEqual(items, again);
  }
});

test("the default state is an intact, living castle with an idle lamp", () => {
  for (const t of T) assert.equal(differs(picture(t.castle, undefined, 1), picture(t.castle, INTACT, 1)), 0);
});

test("the picture depends on its arguments only", () => {
  for (const t of T) {
    const s = { wallHp: 0.5, kingHp: 0.66, alive: true, lamp: "looking", hitAt: 3.4 };
    assert.equal(differs(picture(t.castle, s, 3.7), picture(t.castle, s, 3.7)), 0);
    // drawing other moments and other states in between changes nothing
    const a = picture(t.castle, s, 3.7);
    picture(t.castle, { ...s, wallHp: 1 }, 9);
    picture(t.castle, { alive: false }, 2);
    assert.equal(differs(a, picture(t.castle, s, 3.7)), 0);
  }
  const src = readFileSync(fileURLToPath(new URL("../src/castles.js", import.meta.url)), "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/Math\.random|Date\.now|performance\.now|new Date|requestAnimationFrame|setTimeout|setInterval/.test(src), "no clock and no random source in castles.js");
});

test("a living castle moves with t (pennants, torches, smoke) and nothing else does", () => {
  for (const t of T) {
    const a = picture(t.castle, INTACT, 0.1), b = picture(t.castle, INTACT, 0.45);
    const n = differs(a, b);
    assert.ok(n > 0, `${t.castle.design}: something waves`);
    assert.ok(n < 0.08 * lit(a), `${t.castle.design}: the stone stands still (${n} of ${lit(a)} pixels changed)`);
  }
});

test("each castle stays inside its territory and clear of the nameplate strip, in every state", () => {
  const states = [
    INTACT, { ...INTACT, lamp: "alarm" }, { ...INTACT, lamp: "looking" }, { wallHp: 0.5, kingHp: 0.5, hitAt: 0.9, repair: true },
    { wallHp: 0.1, kingHp: 0.1, hitAt: 0.5 }, { alive: false },
    { ...INTACT, ladders: [{ face: "sw", slot: 0 }, { face: "se", slot: 4 }], portcullis: true },
  ];
  for (const t of T) {
    for (const s of states) {
      for (const time of [0, 1.3, 7.9]) {
        const p = picture(t.castle, s, time, { moat: true });
        const b = bounds(p), r = t.rect;
        const tag = `${t.castle.design} ${JSON.stringify(s)} t=${time}`;
        assert.ok(b.x0 >= r.sx0 && b.x1 < r.sx1 && b.y0 >= r.sy0 && b.y1 < r.sy1, `${tag}: drew at ${JSON.stringify(b)}, outside ${JSON.stringify(r)}`);
        for (let y = r.sy0; y < r.sy0 + PLATE.height; y++) for (let x = r.sx0; x < r.sx0 + PLATE.width; x++) {
          assert.equal(p.lum[y * W + x], 0, `${tag}: pixel ${x - r.sx0}, ${y - r.sy0} of the plate strip is taken`);
        }
      }
    }
  }
});

test("the same design gives the same pixels in every territory", () => {
  for (const design of NAMES) {
    const s = { wallHp: 0.75, kingHp: 0.66, lamp: "alarm", portcullis: true, ladders: [{ face: "se", slot: 2 }] };
    const a = picture(withDesign(0, design), s, 2.2, { moat: true }), b = picture(withDesign(3, design), s, 2.2, { moat: true });
    let bad = 0;
    for (let y = 0; y < 270; y++) for (let x = 0; x < 480; x++) {
      if (a.lum[y * W + x] !== b.lum[(y + 270) * W + x + 480] || a.pink[y * W + x] !== b.pink[(y + 270) * W + x + 480]) bad++;
    }
    assert.equal(bad, 0, design);
  }
});

// ------------------------------------------------------------------- equals

test("the four castles are equals: same footprint, same heights, about the same amount of stone", () => {
  const ps = T.map((t) => picture(withDesign(0, t.castle.design), INTACT, 0));
  const bs = ps.map(bounds), areas = ps.map(lit);
  const mean = areas.reduce((a, b) => a + b) / 4;
  ps.forEach((p, k) => {
    const b = bs[k], d = NAMES[k];
    // the walls reach from x 135 to 345; towers may stand a little proud of the corners
    assert.ok(b.x0 >= 135 - 20 && b.x0 <= 135 && b.x1 <= 345 + 20 && b.x1 >= 345 - 1, `${d}: ${b.x0}..${b.x1} across`);
    assert.ok(Math.abs(b.x0 - bs[0].x0) <= 6 && Math.abs(b.x1 - bs[0].x1) <= 6, `${d}: as wide as the others`);
    assert.ok(Math.abs(b.y0 - bs[0].y0) <= 8, `${d}: as tall as the others (top row ${b.y0} against ${bs[0].y0})`);
    assert.ok(b.y0 >= 2 && b.y0 <= 30, `${d}: the keep and its mast end just under the top of the territory (${b.y0})`);
    assert.ok(Math.abs(areas[k] - mean) < 0.2 * mean, `${d}: ${areas[k]} lit pixels against a mean of ${Math.round(mean)}`);
  });
});

test("the keep is the tallest thing: about 95 pixels of it, and it stands on the board's keep plot", () => {
  for (const t of T) {
    const c = t.castle, p = picture(c, INTACT, 0);
    const sky = skyline(p, t.rect);
    const top = Math.min(...sky), at = sky.indexOf(top) + t.rect.sx0;
    const [kx0] = iso.toScreen(c.keep.x0, c.keep.y1), [kx1] = iso.toScreen(c.keep.x1, c.keep.y0);
    assert.ok(at >= kx0 && at <= kx1, `${c.design}: the highest point (column ${at}) is over the keep`);
    // the ground under the keep's centre is at 127.5; masonry to about 95 above it, a mast on top
    const [, gy] = iso.toScreen(c.x + c.size / 2, c.y + c.size / 2);
    assert.ok(gy - top >= 95 && gy - top <= 125, `${c.design}: keep and mast rise ${gy - top} px over the court`);
  }
});

test("each castle is its own outline", () => {
  const sky = NAMES.map((d) => skyline(picture(withDesign(0, d), INTACT, 0), T[0].rect));
  for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
    let sum = 0, worst = 0, n = 0;
    for (let x = 120; x < 360; x++, n++) {
      const d = Math.abs(sky[a][x] - sky[b][x]);
      sum += d;
      if (d > worst) worst = d;
    }
    assert.ok(sum / n >= 2.5, `${NAMES[a]} and ${NAMES[b]}: skylines differ by ${(sum / n).toFixed(1)} px a column on average`);
    assert.ok(worst >= 12, `${NAMES[a]} and ${NAMES[b]}: somewhere the skylines are ${worst} px apart`);
  }
});

// ------------------------------------------------------------------- states

test("walls come down in steps a person can see, and never get tidier", () => {
  for (const t of T) {
    const c = t.castle, r = t.rect;
    const steps = [1, 0.75, 0.5, 0.25].map((wallHp) => picture(c, { wallHp, kingHp: 1, alive: true }, 0));
    const skies = steps.map((p) => skyline(p, r));
    for (let k = 1; k < steps.length; k++) {
      const changed = differs(steps[k - 1], steps[k]);
      assert.ok(changed > 350, `${c.design}: step ${k} changes ${changed} pixels`);
      // the front walls stand before the keep and the back walls, so the skyline barely tells: count the stone that is gone
      // (Slack for black outlines, which go with the stone they outlined: one that ran along the top of a
      // tower hid a few rows of the wall behind it, one that ran down its side hid a whole column.)
      const before = (x) => Math.min(skies[k - 1][Math.max(0, x - 1)], skies[k - 1][x], skies[k - 1][Math.min(skies[k].length - 1, x + 1)]);
      for (let x = 0; x < skies[k].length; x++) assert.ok(skies[k][x] >= before(x) - 6, `${c.design}: column ${x} got higher at step ${k}`);
      let gone = 0;
      for (let i = 0; i < steps[k].lum.length; i++) if (steps[k - 1].lum[i] > 0 && steps[k].lum[i] === 0) gone++;
      assert.ok(gone >= 250, `${c.design}: at step ${k} ${gone} pixels of stone are gone`);
    }
    // the keep still stands at a quarter
    assert.equal(Math.min(...skies[3]), Math.min(...skies[0]));
  }
});

test("the worst breach is where the layout says, on a face the camera sees", () => {
  for (const t of T) {
    const c = t.castle, L = castleLayout(c);
    const [bx, by] = iso.toScreen(L.breach.x, L.breach.y);
    const whole = picture(c, INTACT, 0), broken = picture(c, { wallHp: 0.7 }, 0);
    let near = 0;
    for (let y = Math.round(by) - 40; y < by + 8; y++) for (let x = Math.round(bx) - 16; x < bx + 16; x++) if (whole.lum[y * W + x] !== broken.lum[y * W + x]) near++;
    assert.ok(near > 60, `${c.design}: ${near} pixels changed at the breach`);
    assert.ok(L.breach.y >= c.y + c.size - 1e-9 || L.breach.x >= c.x + c.size - 1e-9, "outside the sw or se face");
  }
});

test("the king's pennant shortens and drops with kingHp; the walls do not care", () => {
  for (const t of T) {
    const c = t.castle;
    const ps = [1, 0.66, 0.33, 0.1].map((kingHp) => picture(c, { wallHp: 1, kingHp, alive: true }, 0.2));
    const [, gy] = iso.toScreen(c.x + c.size / 2, c.y + c.size / 2);
    // everything above the keep's masonry is mast and pennant
    const above = (p) => { let n = 0; for (let y = t.rect.sy0; y < gy - 96; y++) for (let x = t.rect.sx0; x < t.rect.sx1; x++) if (p.lum[y * W + x] > 0) n++; return n; };
    const flags = ps.map(above);
    for (let k = 1; k < ps.length; k++) {
      assert.ok(differs(ps[k - 1], ps[k]) > 10, `${c.design}: kingHp step ${k} shows`);
      assert.ok(flags[k] < flags[k - 1], `${c.design}: less cloth in the sky at step ${k} (${flags.join(", ")})`);
    }
    // the sw wall's far end, by the lookout's tower, is the same stone throughout
    const [wx, wy] = iso.toScreen(c.x + 1.6, c.y + c.size);
    for (const p of ps) for (let y = Math.round(wy) - 24; y < wy - 4; y++) for (let x = Math.round(wx) - 6; x < wx + 6; x++) assert.equal(p.lum[y * W + x], ps[0].lum[y * W + x]);
  }
});

test("a fallen castle is a burnt-out ruin: lamp out, no pennant, a jagged white outline, a column of thin smoke", () => {
  for (const t of T) {
    const c = t.castle;
    const whole = picture(c, INTACT, 0), dead = picture(c, { wallHp: 0.4, kingHp: 0, alive: false, lamp: "alarm" }, 0);
    assert.equal(pinks(dead), 0, "no pink on a ruin, whatever the lamp is told");
    let bright = 0, was = 0;
    for (let k = 0; k < dead.lum.length; k++) { if (dead.lum[k] > 200) bright++; if (whole.lum[k] > 200) was++; }
    assert.ok(bright < 0.5 * was, `${c.design}: ${bright} bright pixels left of ${was}`);
    // it is not a floor plan: stone still stands, white, at three heights or more, and none of it as high as the walls were
    assert.ok(bright > 0.12 * was, `${c.design}: only ${bright} bright pixels: a ruin has an outline`);
    const [, gy] = iso.toScreen(c.x + c.size / 2, c.y + c.size / 2);
    const stone = { lum: dead.lum.map((v) => (v > 200 ? v : 0)) };
    const sky = skyline(stone, t.rect).map((y) => (y >= t.rect.sy1 ? null : gy - y)).filter((v) => v !== null);
    assert.ok(Math.max(...sky) < 78, `${c.design}: the tallest stump is ${Math.max(...sky)} px up`);
    assert.ok(new Set(sky.map((v) => Math.round(v / 8))).size >= 4, `${c.design}: the ruin's outline is jagged`);
    // the smoke climbs well above the stumps, but no higher than the keep stood
    const top = gy - Math.min(...skyline(dead, t.rect));
    assert.ok(top > Math.max(...sky) + 8 && top < 100, `${c.design}: the smoke reaches ${top} px`);
    // and it moves (it is drawn in dither tones: whatever is white is stone, which is how the stumps were told from it above)
    assert.ok(differs(dead, picture(c, { alive: false }, 1.37)) > 20, `${c.design}: the smoke moves`);
    assert.ok(lit(dead) > 400, "and it is still there");
  }
});

test("pink is the alarm and nothing else", () => {
  for (const t of T) {
    const c = t.castle, L = castleLayout(c);
    for (const lamp of ["idle", "looking", "dark"]) {
      for (const s of [{ lamp }, { lamp, wallHp: 0.3, kingHp: 0.3, hitAt: 0.2, repair: true, portcullis: true, ladders: [{ face: "sw", slot: 1 }] }]) {
        for (const time of [0, 0.4, 1.1, 5]) assert.equal(pinks(picture(c, s, time, { moat: true })), 0, `${c.design} ${lamp}`);
      }
    }
    const alarm = picture(c, { lamp: "alarm" }, 0.3);
    assert.ok(pinks(alarm) >= 30, `${c.design}: an alarm lamp is ${pinks(alarm)} pink pixels`);
    const [bx, by] = iso.toScreen(L.beacon.x, L.beacon.y, L.beacon.z);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (alarm.pink[y * W + x]) assert.ok(Math.hypot(x - bx, y - by) < 20, "all of it round the lamp");
    assert.ok(alarm.pink[Math.round(by) * W + Math.round(bx)], "the beacon spot is the middle of the lamp");
  }
});

test("the four lamp states are four pictures, and only the lamp differs", () => {
  for (const t of T) {
    const c = t.castle, L = castleLayout(c);
    const [bx, by] = iso.toScreen(L.beacon.x, L.beacon.y, L.beacon.z);
    const ps = ["idle", "looking", "alarm", "dark"].map((lamp) => picture(c, { lamp }, 0.3));
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
      assert.ok(differs(ps[a], ps[b]) >= 8, `${c.design}: lamp states ${a} and ${b} look alike`);
      for (let k = 0; k < ps[a].lum.length; k++) {
        if (ps[a].lum[k] !== ps[b].lum[k]) assert.ok(Math.hypot((k % W) - bx, Math.floor(k / W) - by) < 22, "a lamp change stays at the lamp");
      }
    }
    // looking ticks
    assert.ok(differs(picture(c, { lamp: "looking" }, 0.05), picture(c, { lamp: "looking" }, 0.3)) > 0);
  }
});

test("portcullis, ladders and the mason's scaffold show where they belong", () => {
  for (const t of T) {
    const c = t.castle, L = castleLayout(c);
    const base = picture(c, INTACT, 0);
    const near = (p, at, z, rx, ry) => {
      const [sx, sy] = iso.toScreen(at.x, at.y, z);
      let n = 0, far = 0;
      for (let k = 0; k < p.lum.length; k++) if (p.lum[k] !== base.lum[k]) {
        if (Math.abs((k % W) - sx) <= rx && Math.abs(Math.floor(k / W) - sy) <= ry) n++; else far++;
      }
      return { n, far };
    };
    const gate = near(picture(c, { ...INTACT, portcullis: true }, 0), L.gateFace, 16, 22, 26);
    assert.ok(gate.n >= 25 && gate.far === 0, `${c.design}: the grille fills the arch (${gate.n} pixels, ${gate.far} elsewhere)`);
    for (const [face, slot] of [["sw", 0], ["sw", 3], ["se", 0], ["se", 4]]) {
      const lad = near(picture(c, { ...INTACT, ladders: [{ face, slot }] }, 0), L.ladderFoot[face][slot], 20, 30, 34);
      assert.ok(lad.n >= 30 && lad.far === 0, `${c.design}: ladder ${face} ${slot} (${lad.n} pixels, ${lad.far} elsewhere)`);
    }
    const hurt = { wallHp: 0.6, kingHp: 1 };
    const a = picture(c, hurt, 0), b = picture(c, { ...hurt, repair: true }, 0);
    const [sx, sy] = iso.toScreen(L.breach.x, L.breach.y, 16);
    let n = 0;
    for (let k = 0; k < a.lum.length; k++) if (a.lum[k] !== b.lum[k]) {
      n++;
      assert.ok(Math.abs((k % W) - sx) <= 30 && Math.abs(Math.floor(k / W) - sy) <= 36, `${c.design}: the scaffold stays at the breach`);
    }
    assert.ok(n >= 60, `${c.design}: a scaffold is ${n} pixels`);
  }
});

test("a hit shakes the castle for a moment and raises dust, then it is still again", () => {
  for (const t of T) {
    const c = t.castle, s = { wallHp: 0.6, kingHp: 0.8 };
    const calm = picture(c, s, 5.05);
    assert.ok(differs(calm, picture(c, { ...s, hitAt: 5 }, 5.05)) > 200, `${c.design}: just hit`);
    // long after, only what burns or smokes may still differ, and that is over too
    assert.equal(differs(picture(c, s, 65), picture(c, { ...s, hitAt: 5 }, 65)), 0);
    // a hit that has not happened yet does nothing
    assert.equal(differs(calm, picture(c, { ...s, hitAt: 9 }, 5.05)), 0);
  }
});

test("the moat is a ring of moving water round the walls, flat, with the bridge at the gate", () => {
  for (const t of T) {
    const c = t.castle, f = c.footprint;
    const a = recorder(), b = recorder();
    drawMoat(a.ctx, iso, c, 0);
    drawMoat(b.ctx, iso, c, 0.6);
    assert.ok(lit(a) > 300);
    assert.ok(differs(a, b) > 20, "the water moves");
    assert.equal(pinks(a), 0);
    // nothing outside the footprint's diamond (one pixel of bank allowed)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a.lum[y * W + x] > 0) {
      const [tx, ty] = iso.toTile(x + 0.5, y + 0.5);
      assert.ok(tx > f.x0 - 0.2 && tx < f.x1 + 0.2 && ty > f.y0 - 0.2 && ty < f.y1 + 0.6, `${c.design}: moat pixel at tile ${tx.toFixed(2)}, ${ty.toFixed(2)}`);
    }
    // the bridge: bright planks between the gate and the far bank
    const [gx, gy] = iso.toScreen(c.gate.x, f.y1 - 0.5);
    let planks = 0;
    for (let y = Math.round(gy) - 5; y <= gy + 5; y++) for (let x = Math.round(gx) - 8; x <= gx + 8; x++) if (a.lum[y * W + x] > 200) planks++;
    assert.ok(planks > 40, `${c.design}: ${planks} bright pixels of bridge`);
  }
});

// -------------------------------------------------------------------- cache

test("an unchanged castle is not built again; states that look the same share one build", () => {
  const c = { ...T[1].castle };
  const r = recorder();
  const before = castleStats.builds;
  drawCastle(r.ctx, iso, c, { wallHp: 1, kingHp: 1 }, 0);
  const one = castleStats.builds;
  assert.equal(one, before + 1);
  for (let k = 0; k < 20; k++) drawCastle(r.ctx, iso, c, { wallHp: 1 - k * 0.0005, kingHp: 1, lamp: k % 2 ? "alarm" : "looking", hitAt: k }, k * 0.1);
  assert.equal(castleStats.builds, one, "time, lamp, a hit and a hair of damage do not rebuild");
  drawCastle(r.ctx, iso, c, { wallHp: 0.5 }, 0);
  assert.equal(castleStats.builds, one + 1);
  drawCastle(r.ctx, iso, c, { wallHp: 1 }, 0);
  drawCastle(r.ctx, iso, c, { wallHp: 0.5 }, 0);
  assert.equal(castleStats.builds, one + 1, "going back to a state seen before costs nothing");
});

test("out-of-range and missing values are taken as the nearest sensible state", () => {
  const c = T[2].castle;
  assert.equal(differs(picture(c, { wallHp: 7, kingHp: 2 }, 0), picture(c, INTACT, 0)), 0);
  assert.equal(differs(picture(c, { wallHp: -1, kingHp: -3 }, 0), picture(c, { wallHp: 0, kingHp: 0 }, 0)), 0);
  assert.equal(differs(picture(c, { lamp: "nonsense" }, 0), picture(c, INTACT, 0)), 0);
  assert.doesNotThrow(() => picture(c, { ladders: [{ face: "sw", slot: 99 }, { face: "up", slot: 0 }, null] }, 0));
  assert.throws(() => drawCastle(recorder().ctx, iso, { ...c, design: "z" }, {}, 0), RangeError);
});

// ------------------------------------------------ seams with the scene page

test("wallStands: a wall-walk carries people until its piece of wall is breached", () => {
  const steps = Array.from({ length: 17 }, (_, k) => 1 - k / 16);
  for (const t of T) {
    const c = t.castle, L = castleLayout(c);
    const spots = [...L.wallWalk.sw, ...L.wallWalk.se];
    for (const w of spots) {
      assert.equal(wallStands(c, 1, w.x, w.y), true, `${c.design}: whole walls carry their walk`);
      assert.equal(wallStands(c, 0, w.x, w.y), false, `${c.design}: walls that are down carry nobody`);
      // once a piece is down it stays down as the walls lose more
      let down = false;
      for (const hp of steps) {
        const up = wallStands(c, hp, w.x, w.y);
        assert.ok(!(down && up), `${c.design}: the wall at ${w.x},${w.y} stands again at wallHp ${hp}`);
        if (!up) down = true;
      }
    }
    // the piece that breaks first (right of the gate) is down while the last one still stands
    const first = L.wallWalk.sw[L.wallWalk.sw.length - 1], last = L.wallWalk.se[L.wallWalk.se.length - 1];
    assert.ok(steps.some((hp) => !wallStands(c, hp, first.x, first.y) && wallStands(c, hp, last.x, last.y)));
    // not wall at all: the court, the far bank, the gate's own passage counts as the gatehouse
    assert.equal(wallStands(c, 1, c.court.x, c.court.y - 1), false);
    assert.equal(wallStands(c, 1, t.targets.gate.x, t.targets.gate.y + 2), false);
    assert.equal(wallStands(c, 1, L.breach.x, L.breach.y), true);
    // it agrees with the picture: where it says the walk is gone, the wall's top is not what it was
    // (what shows there instead is whatever stands behind the breach, so only the change can be checked)
    for (const hp of [0.75, 0.5, 0.25]) {
      const whole = picture(c, INTACT, 0), hurt = picture(c, { wallHp: hp, kingHp: 1 }, 0);
      for (const w of spots) {
        if (wallStands(c, hp, w.x, w.y)) continue;
        const [sx, sy] = iso.toScreen(w.x, w.y, w.z).map(Math.round);
        let changed = 0;
        for (let j = sy - 8; j <= sy + 4; j++) for (let i = sx - 6; i <= sx + 6; i++) if (whole.lum[j * W + i] !== hurt.lum[j * W + i]) changed++;
        assert.ok(changed >= 8, `${c.design} wallHp ${hp}: the walk at ${w.x},${w.y} is said to be gone but only ${changed} pixels round it changed`);
      }
    }
  }
  assert.throws(() => wallStands({ ...T[0].castle, design: "z" }, 1, 0, 0), RangeError);
});

test("repair: \"scaffold\" puts up the scaffold and leaves the mason to the figures", () => {
  for (const t of T) {
    const c = t.castle;
    const none = picture(c, { wallHp: 0.6 }, 0), both = picture(c, { wallHp: 0.6, repair: true }, 0), bare = picture(c, { wallHp: 0.6, repair: "scaffold" }, 0);
    const scaffold = differs(none, bare), withMason = differs(none, both);
    assert.ok(scaffold > 30, `${c.design}: the scaffold alone changes ${scaffold} pixels`);
    assert.ok(withMason > scaffold, `${c.design}: the castle's own mason adds to it (${withMason} against ${scaffold})`);
  }
});

// ------------------------------------------------------- fix round: cannot pay

test("a lamp that cannot pay to look is crossed out: white, unlike quiet and unlike the king's fall", () => {
  for (const t of T) {
    const idle = picture(t.castle, INTACT, 0);
    const dark = picture(t.castle, { ...INTACT, lamp: "dark" }, 0);
    const broke = picture(t.castle, { ...INTACT, lamp: "broke" }, 0);
    assert.ok(differs(idle, broke) >= 12, `${t.castle.design}: the crossed lamp differs from a quiet one by ${differs(idle, broke)} pixels`);
    assert.ok(differs(dark, broke) >= 12, `${t.castle.design}: and from a dark one`);
    assert.equal(pinks(broke), 0, "pink is the alarm and nothing else");
    // Only around the lamp: the stone is the same.
    const L = castleLayout(t.castle);
    const [bx, by] = iso.toScreen(L.beacon.x, L.beacon.y, L.beacon.z);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x;
      if (idle.lum[k] !== broke.lum[k]) assert.ok(Math.abs(x - bx) <= 12 && Math.abs(y - by) <= 12, `${t.castle.design}: ${x}, ${y} changed`);
    }
  }
});
