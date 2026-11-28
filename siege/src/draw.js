// The stage (low-resolution canvas + 1-bit ordered dither), the ground, the
// castle and the small effects. Everything is drawn in flat grey tones or
// pink; present() turns the picture into black, white and pink.
//
// Pink is reserved: the lantern of a lookout that has raised the alarm, its
// beam and its ring (and, in units.js, a body the lookout called out).
//
// Nothing here reads a clock or a random source: animation takes t (seconds).

import { box, poly, depthKey } from './iso.js';
import { drawUnit } from './units.js';

const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** A grey the dither pass turns into that share of white pixels (0 black, 1 white). */
export function grey(v) {
  const c = Math.round(clamp(v) * 255);
  return `rgb(${c},${c},${c})`;
}

/** A pink the dither pass keeps as pink, at that share of pink pixels. */
export function pink(v) {
  v = clamp(v);
  return `rgb(${Math.round(243 * v)},${Math.round(134 * v)},${Math.round(161 * v)})`;
}

/**
 * Named tones. Triples are [top, left face, right face] for box(). The values
 * sit in the middle of a Bayer step so flat areas dither to a steady pattern:
 * 1 = solid white, 0.5 = an even checker, 0.25 = dots, 0 = black.
 * Stone is spread as far apart as 1 bit allows: tops and left faces solid
 * white (told apart by a black line and by black line work on the face),
 * right faces an even checker. Open ground is the sparsest dot pattern there
 * is, three dither steps away from any stone, and a castle stands on a black
 * skirt so no wall ever fades into the ground. Whatever units walk or stand
 * on (road, court, skirt) is plain black, so white and pink bodies sit on
 * black the way they do in the deck. A dead castle is the same stone with
 * the light gone: ruin tones.
 */
export const TONE = Object.freeze({
  ink: grey(0),
  paper: grey(1),
  pink: pink(1),
  stone: [1, 1, 0.5],
  ruin: [0.25, 0.5, 0.25],
  ground: 0.0625,
  groundVary: 0,
  court: 0,
  road: 0,
});

// ---------------------------------------------------------------------- stage

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * Wrap a canvas as the low-resolution stage.
 *   ctx        draw here, in grey() and pink() colours
 *   present()  dither what was drawn to black / white / pink, in place
 *   fit(w)     size the canvas in CSS to the largest whole multiple that fits w
 */
export function createStage(canvas, { width = 576, height = 336 } = {}) {
  canvas.width = width;
  canvas.height = height;
  canvas.style.imageRendering = 'pixelated';
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;

  const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const pack = (r, g, b) => (little ? (255 << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
  const WHITE = pack(254, 254, 254), BLACK = pack(0, 0, 0), PINK = pack(243, 134, 161);
  const thGrey = new Float32Array(16), thPink = new Float32Array(16);
  for (let i = 0; i < 16; i++) {
    const th = (BAYER[i] + 0.5) / 16;
    thGrey[i] = th * 765;
    thPink[i] = th * 243;
  }

  function present() {
    const im = ctx.getImageData(0, 0, width, height);
    const d = im.data;
    const out = new Uint32Array(d.buffer);
    for (let y = 0, p = 0, q = 0; y < height; y++) {
      const row = (y & 3) << 2;
      for (let x = 0; x < width; x++, p += 4, q++) {
        const r = d[p], g = d[p + 1], b = d[p + 2];
        const k = row | (x & 3);
        if (r > 24 && g < r * 0.72 && b < r * 0.82) out[q] = r > thPink[k] ? PINK : BLACK;
        else out[q] = r + g + b > thGrey[k] ? WHITE : BLACK;
      }
    }
    ctx.putImageData(im, 0, 0);
  }

  function fit(availableWidth) {
    const k = Math.max(1, Math.floor(availableWidth / width));
    canvas.style.width = width * k + 'px';
    canvas.style.height = height * k + 'px';
    return k;
  }

  return { canvas, ctx, width, height, present, fit };
}

// --------------------------------------------------------------------- ground

function hash2(i, j) {
  let h = Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A 1 px white line along one edge of tile (i, j), just inside the tile. */
function kerb(ctx, S, i, j, edge) {
  let a, b, dy;
  if (edge === 'ne') { a = S(i, j); b = S(i + 1, j); dy = 1; }
  else if (edge === 'nw') { a = S(i, j); b = S(i, j + 1); dy = 1; }
  else if (edge === 'se') { a = S(i + 1, j); b = S(i + 1, j + 1); dy = -1; }
  else { a = S(i, j + 1); b = S(i + 1, j + 1); dy = -1; }
  poly(ctx, [a, b, [b[0], b[1] + dy], [a[0], a[1] + dy]], TONE.paper);
}

/**
 * Draw the board floor: board = { size, roads: [[x, y], ...], courts: [...] }.
 * size is a number of tiles (or [across x, across y]). A court is either a
 * tile [x, y] or a castle-like { x, y, size }. Open ground is one flat sparse
 * dot pattern. A road is a black band with a white kerb line wherever it
 * meets anything that is not road; a court is black and swallows any road
 * that runs into it. A castle-like court also clears a skirt one tile wide
 * all round, so the castle (alive or dead) stands in a black patch and its
 * walls have a foot; a road keeps its kerb lines across the skirt, right up
 * to the gate. Static, so draw it once to an offscreen canvas and blit that
 * every frame.
 */
export function drawGround(ctx, iso, board) {
  const [nx, ny] = Array.isArray(board.size) ? board.size : [board.size, board.size];
  const key = (x, y) => x * 4096 + y;
  const court = new Set(), skirt = new Set();
  for (const c of board.courts || []) {
    if (Array.isArray(c)) court.add(key(c[0], c[1]));
    else {
      const s = c.size || 6;
      for (let j = -1; j <= s; j++) for (let i = -1; i <= s; i++) {
        if (c.x + i < 0 || c.y + j < 0) continue;
        (i < 0 || j < 0 || i >= s || j >= s ? skirt : court).add(key(c.x + i, c.y + j));
      }
    }
  }
  const road = new Set();
  for (const [x, y] of board.roads || []) if (!court.has(key(x, y))) road.add(key(x, y));
  const S = (x, y, z) => iso.toScreen(x, y, z);
  // the board is a slab: two thin edges give it weight
  const edge = 4;
  poly(ctx, [S(0, ny), S(nx, ny), S(nx, ny, -edge), S(0, ny, -edge)], grey(0.31));
  poly(ctx, [S(nx, 0), S(nx, ny), S(nx, ny, -edge), S(nx, 0, -edge)], grey(0.12));
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = key(i, j);
      const v = court.has(k) || skirt.has(k) ? TONE.court : road.has(k) ? TONE.road : TONE.ground + TONE.groundVary * hash2(i >> 2, j >> 2);
      poly(ctx, [S(i, j), S(i + 1, j), S(i + 1, j + 1), S(i, j + 1)], grey(v));
    }
  }
  const sides = [[0, -1, 'ne'], [-1, 0, 'nw'], [1, 0, 'se'], [0, 1, 'sw']];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!road.has(key(i, j))) continue;
      for (const [di, dj, e] of sides) {
        const x = i + di, y = j + dj;
        if (x < 0 || y < 0 || x >= nx || y >= ny) continue; // a road runs off the board open-ended
        const k = key(x, y);
        if (!road.has(k) && !court.has(k)) kerb(ctx, S, i, j, e);
      }
    }
  }
}

// --------------------------------------------------------------------- castle
//
// The castle is built to be read by its outline against black:
//   walls     12 px, a comb of battlements along the outer edge
//   towers    20 px at three corners, battlements all round
//   gate      two taller flanking towers with a wide black arch between them
//   lookout   the fourth corner: a tower with a slim shaft and a lantern on top
//   keep      two tiers, the tallest thing on the board; the king stands on
//             the roof next to his pennant
// Stone is flat white with black line work on top and on the faces turned to
// the left, and an even checker on the faces turned to the right.
//
// Every state change is a change to that outline, in whole steps:
//   walls    a V-shaped breach to the ground with rubble in front of it, then
//            low broken stubs, then a black gap. The walls facing the camera
//            go first, nearest the gate first. A damaged wall never gets
//            tidier: battlements only ever give way to a ragged, stepped top.
//   towers   lose the top third on a slant, then fall to stumps
//   king     the pennant shortens, then hangs at half-mast, then the mast
//            snaps; the top of the keep is bitten away corner first; the king
//            himself bows, then goes down on his knees
//   lookout  one lantern outline, three fills: black idle, white (blinking)
//            while it is looking, pink with rays when it raises the alarm
//   dead     lights out: low dim stumps with a broken white line round the top

const SIDE_ALIASES = { sw: 'sw', se: 'se', nw: 'nw', ne: 'ne', 'y+': 'sw', 'x+': 'se', 'x-': 'nw', 'y-': 'ne' };
const WALL_H = 12, TOWER_H = 20, FLANK_H = 25, GATE_H = 17, LOOKOUT_H = 33;
const KEEP_BASE_H = 30, KEEP_TOP_H = 18, KEEP_H = KEEP_BASE_H + KEEP_TOP_H;
const LAMP_Z = LOOKOUT_H + 9; // centre of the lantern
const MAST_H = 14;
const WALL_T = 0.5; // walls are half a tile thick, so the towers stand proud of them
const GATE_T = 0.6;
const SIDES = ['ne', 'nw', 'se', 'sw'];
const FACES_CAMERA = { sw: true, se: true };
const OUTER_EDGE = { sw: 'fl', se: 'fr', nw: 'bl', ne: 'br' };

/** World rectangle on one side: u0..u1 tiles along it, a0..a1 tiles inward from the outer edge. */
function sideRect(c, S, side, u0, u1, a0, a1) {
  switch (side) {
    case 'sw': return [c.x + u0, c.y + S - a1, c.x + u1, c.y + S - a0];
    case 'ne': return [c.x + u0, c.y + a0, c.x + u1, c.y + a1];
    case 'se': return [c.x + S - a1, c.y + u0, c.x + S - a0, c.y + u1];
    default: return [c.x + a0, c.y + u0, c.x + a1, c.y + u1];
  }
}
function sidePoint(c, S, side, u, a) {
  const r = sideRect(c, S, side, u, u, a, a);
  return [r[0], r[1]];
}
/** A point on the long face the viewer can see of a piece `depth` tiles thick (outer face in front, inner at the back). */
function facePoint(c, S, side, u, z, depth) {
  switch (side) {
    case 'sw': return [c.x + u, c.y + S, z];
    case 'ne': return [c.x + u, c.y + depth, z];
    case 'se': return [c.x + S, c.y + u, z];
    default: return [c.x + depth, c.y + u, z];
  }
}

/** Where the big pieces go: gate tile, its flanking towers, the wall runs, the lookout corner. */
function planCastle(castle) {
  const S = castle.size || 6;
  const side = SIDE_ALIASES[castle.gateSide] || 'sw';
  const G = S >> 1;
  const flanked = G - 1 >= 1 && G + 1 <= S - 2;
  const flanks = flanked ? [[G - 0.7, G], [G + 1, G + 1.7]] : [];
  const runs = [];
  for (const s of SIDES) {
    for (let k = 1; k < S - 1; k++) {
      if (s === side && k === G) continue;
      if (s === side && flanked && k === G - 1) runs.push({ s, u0: k, u1: k + 0.3 });
      else if (s === side && flanked && k === G + 1) runs.push({ s, u0: k + 0.7, u1: k + 1 });
      else runs.push({ s, u0: k, u1: k + 1 });
    }
  }
  // the lookout takes the corner at the end of the gate side that is on the outline of the castle
  const look = side === 'sw' || side === 'nw' ? [0, S - 1] : [S - 1, 0];
  const corners = [[0, 0], [S - 1, 0], [0, S - 1], [S - 1, S - 1]].filter(([i, j]) => i !== look[0] || j !== look[1]);
  const kx = castle.x + (S >> 1) - 1, ky = castle.y + (S >> 1) - 1;
  return { S, side, G, flanks, runs, look: [castle.x + look[0], castle.y + look[1]], corners, kx, ky };
}

/**
 * Where things are on a castle, in tile coordinates (z in pixels), so the
 * board can route walkers and aim beams without knowing how it is built.
 * Spots that things get drawn at carry a `key`: use it as the sort key so the
 * thing lands in front of the stone it stands on.
 */
export function castleLayout(castle) {
  const { S, side, G, runs, look, kx, ky } = planCastle(castle);
  const gate = sidePoint(castle, S, side, G + 0.5, 0.5);
  const outside = sidePoint(castle, S, side, G + 0.5, -0.6);
  const inside = sidePoint(castle, S, side, G + 0.5, 1.5);
  const face = facePoint(castle, S, side, G + 0.5, 0, GATE_T);
  const walk = [];
  for (const g of runs) {
    if (g.u1 - g.u0 < 0.9) continue;
    const p = sidePoint(castle, S, g.s, (g.u0 + g.u1) / 2, WALL_T / 2);
    walk.push({ x: p[0], y: p[1], z: WALL_H, side: g.s, key: depthKey(p[0], p[1]) + 0.02 });
  }
  return {
    size: S,
    gateSide: side,
    /** centre of the gate tile, the tile just outside it and a spot in the court behind it */
    gate: { x: gate[0], y: gate[1] },
    outside: { x: outside[0], y: outside[1] },
    inside: { x: inside[0], y: inside[1] },
    /** foot of the doorway on the face you can see: draw 'portcullis' here with dir = gateDir */
    gateFace: { x: face[0], y: face[1], key: depthKey(face[0], face[1]) + 0.02 },
    gateDir: side === 'sw' || side === 'ne' ? 1 : -1,
    /** centre of the lookout's lantern: beams and rings start here */
    beacon: { x: look[0] + 0.5, y: look[1] + 0.5, z: LAMP_Z },
    /** the king's feet, on the roof of the keep */
    king: { x: kx + 0.65, y: ky + 1.35, z: KEEP_H },
    court: { x0: castle.x + 1, y0: castle.y + 1, x1: castle.x + S - 1, y1: castle.y + S - 1 },
    /** standing spots on top of the walls (for wall archers) */
    wallWalk: walk,
    wallHeight: WALL_H,
  };
}

/** Black notches, 2 px wide and about 5 px apart, along an edge `len` tiles long. Returns spans in tiles. */
function notchSpans(len) {
  const w = len * 10;
  const n = Math.max(1, Math.round(w / 5));
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = ((i + 0.5) * w) / n;
    out.push([(c - 1) / 10, (c + 1) / 10]);
  }
  return out;
}
function merlonSpans(len) {
  const out = [];
  let from = 0;
  for (const [a, b] of notchSpans(len)) {
    out.push([from, a]);
    from = b;
  }
  out.push([from, len]);
  return out;
}

/**
 * Describe one castle as static pieces (lists of boxes and flat polygons,
 * baked to small images once) and dynamic pieces (drawn every frame).
 */
function buildCastle(castle, sig, live) {
  const statics = [], dynamics = [];
  const { S, side, G, flanks, runs, look, corners, kx, ky } = planCastle(castle);
  const alive = sig.alive;
  const dmg = 1 - sig.wallHp;
  // king's health in four steps: 0 well, 1 hurt, 2 badly hurt, 3 nearly gone
  const ks = sig.kingHp > 0.75 ? 0 : sig.kingHp > 0.5 ? 1 : sig.kingHp > 0.25 ? 2 : 3;
  const seed = Math.round(castle.x * 7 + castle.y * 13);

  const item = (key) => {
    const it = { key, prims: [] };
    statics.push(it);
    return it;
  };
  const B = (it, r, z0, h, ink = 2, tones) => it.prims.push({ kind: 'box', box: r, z0, h, ink, tones });
  const R = (it, r, z0, h) => it.prims.push({ kind: 'ruin', box: r, z0, h });
  const P = (it, pts, fill = TONE.ink) => it.prims.push({ pts, fill });
  const keyOf = (r) => depthKey((r[0] + r[2]) / 2, (r[1] + r[3]) / 2);
  /** an arrow-slit: a black upright bar on a face; pick the face by giving x or y as a constant */
  const slitY = (it, x, y, z, h = 6) => P(it, [[x - 0.1, y, z + h], [x + 0.1, y, z + h], [x + 0.1, y, z], [x - 0.1, y, z]]);
  const slitX = (it, x, y, z, h = 6) => P(it, [[x, y - 0.1, z + h], [x, y + 0.1, z + h], [x, y + 0.1, z], [x, y - 0.1, z]]);
  /**
   * Battlements round the top of a box at height z. On the two edges turned
   * to the camera they are black notches cut into the top of the face; on
   * the two edges turned away they are white teeth standing against the sky.
   */
  const crenels = (it, r, z, edges = 'bl br fl fr') => {
    const [x0, y0, x1, y1] = r;
    const up = 3, down = 3;
    if (edges.includes('bl')) for (const [a, b] of merlonSpans(y1 - y0)) P(it, [[x0, y0 + a, z + up], [x0, y0 + b, z + up], [x0, y0 + b, z], [x0, y0 + a, z]], TONE.paper);
    if (edges.includes('br')) for (const [a, b] of merlonSpans(x1 - x0)) P(it, [[x0 + a, y0, z + up], [x0 + b, y0, z + up], [x0 + b, y0, z], [x0 + a, y0, z]], TONE.paper);
    if (edges.includes('fl')) for (const [a, b] of notchSpans(x1 - x0)) P(it, [[x0 + a, y1, z], [x0 + b, y1, z], [x0 + b, y1, z - down], [x0 + a, y1, z - down]]);
    if (edges.includes('fr')) for (const [a, b] of notchSpans(y1 - y0)) P(it, [[x1, y0 + a, z], [x1, y0 + b, z], [x1, y0 + b, z - down], [x1, y0 + a, z - down]]);
  };
  /** A square tower on rectangle r: whole with battlements, top knocked off on a slant, stump, or rubble. */
  const tower = (it, r, H, stage, hi, plain) => {
    const [x0, y0, x1, y1] = r;
    const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
    if (stage === 0) {
      B(it, r, 0, H);
      if (!plain) {
        slitY(it, xm, y1, H - 13);
        slitX(it, x1, ym, H - 13);
      }
      crenels(it, r, H);
      return;
    }
    const hs = stage === 1 ? [Math.round(H * 0.72), Math.round(H * 0.5)] : stage === 2 ? [8, 5] : [4, 2];
    B(it, [x0, y0, xm, y1], 0, hi ? hs[0] : hs[1]);
    B(it, [xm, y0, x1, y1], 0, hi ? hs[1] : hs[0]);
    if (stage === 1 && !plain) slitY(it, (hi ? x0 + xm : xm + x1) / 2, y1, 3, 5);
  };

  const gateXY = sidePoint(castle, S, side, G + 0.5, 0.5);
  const reach = S * 1.5;

  // ---- walls: one piece per run so walkers can be sorted between them.
  // Each run gets a place in the queue for falling down: the walls the
  // camera faces go first (their gaps show), nearest the gate first.
  for (const g of runs) {
    const c = sidePoint(castle, S, g.s, (g.u0 + g.u1) / 2, 0.5);
    g.hsh = hash2(seed + Math.round(g.u0 * 31), g.s.charCodeAt(0) * 7 + g.s.charCodeAt(1));
    const dist = Math.hypot(c[0] - gateXY[0], c[1] - gateXY[1]) / reach;
    g.score = (FACES_CAMERA[g.s] ? 0 : 1) + 0.8 * dist + 0.2 * g.hsh;
  }
  runs.slice().sort((a, b) => a.score - b.score).forEach((g, n, all) => { g.order = n / (all.length - 1); });

  // ---- corner towers. The one out on the side of the outline goes first, so the first
  // loss is a point missing from the skyline; then the front one; the back one, which
  // the keep hides, goes last.
  const towers = corners.map(([i, j], n) => {
    const x = castle.x + i, y = castle.y + j;
    return { x, y, n, score: i === 0 && j === 0 ? 2 : i === S - 1 && j === S - 1 ? 1 : 0 };
  });
  towers.slice().sort((a, b) => a.score - b.score).forEach((t, n) => { t.rank = n; });

  const keepKey = depthKey(kx + 1, ky + 1);
  const lookRect = [look[0], look[1], look[0] + 1, look[1] + 1];
  const lookKey = keyOf(lookRect);
  const lx = look[0] + 0.5, ly = look[1] + 0.5;
  const gateRect = sideRect(castle, S, side, G, G + 1, 0, GATE_T);

  if (!alive) {
    // ---- lights out: the same stone, gone dark. Low stumps, nothing bright but a broken line round each top.
    towers.forEach((t) => R(item(depthKey(t.x + 0.5, t.y + 0.5)), [t.x, t.y, t.x + 1, t.y + 1], 0, [6, 4, 5][t.n]));
    for (const g of runs) {
      // what is left of the walls: a broken ring of footings, so the ruin still has the shape of a castle
      if (g.u1 - g.u0 < 0.9) continue;
      const cut = g.hsh < 0.3 ? 0.5 : 0.25;
      const tile = sideRect(castle, S, g.s, g.u0 + (g.hsh > 0.6 ? 0 : cut), g.u1 - (g.hsh > 0.6 ? cut : 0), 0, WALL_T);
      R(item(keyOf(tile)), tile, 0, g.hsh > 0.6 ? 4 : 3);
    }
    flanks.forEach(([u0, u1], n) => {
      const r = sideRect(castle, S, side, u0, u1, -0.15, 0.8);
      R(item(keyOf(r)), r, 0, n ? 4 : 7);
    });
    {
      const it = item(lookKey);
      R(it, lookRect, 0, 8);
      R(it, [lx - 0.25, ly - 0.25, lx + 0.25, ly + 0.25], 8, 5);
    }
    {
      // the keep: one storey left, broken off on a slant, highest at the back
      const it = item(keepKey);
      R(it, [kx, ky, kx + 2, ky + 1], 0, 16);
      R(it, [kx, ky + 1, kx + 1, ky + 2], 0, 11);
      R(it, [kx + 1, ky + 1, kx + 2, ky + 2], 0, 6);
    }
    dynamics.push({
      key: keepKey + 0.01,
      draw(ctx, iso) {
        // the mast: a stub still leaning out of the highest step, the rest of it lying across the lowest
        const a = iso.toScreen(kx + 0.6, ky + 0.5, 16);
        crookedMast(ctx, Math.round(a[0]), Math.round(a[1]), 1, 7);
        const b = iso.toScreen(kx + 1.15, ky + 1.3, 6), c = iso.toScreen(kx + 1.9, ky + 1.75, 6);
        ctx.fillStyle = TONE.paper;
        plotLine(ctx, b[0], b[1], c[0], c[1], 0);
      },
    });
    dynamics.push({
      key: lookKey + 0.01,
      draw(ctx, iso) {
        const a = iso.toScreen(lx, ly, 13);
        crookedMast(ctx, Math.round(a[0]), Math.round(a[1]), -1, 5);
      },
    });
    return { statics, dynamics };
  }

  for (const g of runs) {
    const len = g.u1 - g.u0;
    const flip = g.hsh > 0.5;
    const rect = (a, b, d0 = 0, d1 = WALL_T) => {
      if (flip) [a, b] = [1 - b, 1 - a];
      return sideRect(castle, S, g.s, g.u0 + a * len, g.u0 + b * len, d0, d1);
    };
    const whole = rect(0, 1);
    const it = item(keyOf(whole));
    // how far this run has come down: 0 standing .. 1 gone
    const d = clamp((dmg - 0.08 - 0.5 * g.order) / 0.4);
    const stage = d <= 0 ? 0 : d <= 1 / 3 ? 1 : d <= 2 / 3 ? 2 : 3;
    if (stage === 0) {
      B(it, whole, 0, WALL_H);
      crenels(it, whole, WALL_H, OUTER_EDGE[g.s]);
      continue;
    }
    if (len < 0.9) {
      // the short runs that lean on the gate towers just get lower
      if (stage < 3) B(it, whole, 0, stage === 1 ? 7 : 3);
      continue;
    }
    // rubble lands where the camera can see it: outside a wall that faces us, inside one that does not
    const out = FACES_CAMERA[g.s] ? [-0.55, -0.3] : [0.7, 0.95];
    const pieces = stage === 1
      ? [[0, 0.3, 12], [0.3, 0.45, 7], [0.6, 0.75, 4], [0.75, 1, 10]] // a V-shaped breach to the ground
      : stage === 2 ? [[0, 0.35, 5], [0.35, 0.7, 2], [0.7, 1, 4]] : [[0.15, 0.4, 2]];
    const rubble = stage === 1 ? [[0.3, 0.55, 3], [0.6, 0.8, 2]] : stage === 2 ? [[0.5, 0.75, 2]] : [];
    if (flip) pieces.reverse();
    for (const [a, b, h] of pieces) B(it, rect(a, b), 0, h);
    for (const [a, b, h] of rubble) B(it, rect(a, b, out[0] + (h === 2 ? 0.1 : 0), out[1]), 0, h);
  }

  for (const t of towers) {
    const stage = dmg >= [0.7, 0.85, 0.95][t.rank] ? 3 : dmg >= [0.45, 0.6, 0.8][t.rank] ? 2 : dmg >= [0.2, 0.35, 0.5][t.rank] ? 1 : 0;
    tower(item(depthKey(t.x + 0.5, t.y + 0.5)), [t.x, t.y, t.x + 1, t.y + 1], TOWER_H, stage, hash2(seed + t.n, 77) > 0.5);
  }

  // ---- gate: two flanking towers and, between them, a lower wall with a wide black arch
  {
    const stage = dmg < 0.4 ? 0 : dmg < 0.7 ? 1 : 2;
    flanks.forEach(([u0, u1], n) => {
      const r = sideRect(castle, S, side, u0, u1, -0.15, 0.8);
      tower(item(keyOf(r)), r, FLANK_H, stage === 0 ? 0 : stage === 1 ? n : 2 + n, n === 0, true); // no slits: the arch is the only black shape at the gate
    });
    if (stage < 2) {
      const it = item(keyOf(gateRect));
      B(it, gateRect, 0, GATE_H);
      if (stage === 0) crenels(it, gateRect, GATE_H, FACES_CAMERA[side] ? OUTER_EDGE[side] : OUTER_EDGE[side] + (side === 'ne' ? ' fl' : ' fr'));
      const f = (u, z) => facePoint(castle, S, side, G + u, z, GATE_T);
      P(it, [f(0, 0), f(0, 11), f(0.2, 14), f(0.8, 14), f(1, 11), f(1, 0)], TONE.paper);
      P(it, [f(0.1, 0), f(0.1, 9), f(0.3, 12), f(0.7, 12), f(0.9, 9), f(0.9, 0)]);
    }
  }

  // ---- lookout: a corner tower with a slim shaft and a platform for the lantern. It stands as long as the castle lives.
  {
    const it = item(lookKey);
    tower(it, lookRect, TOWER_H, 0);
    const shaft = [lx - 0.25, ly - 0.25, lx + 0.25, ly + 0.25];
    B(it, shaft, TOWER_H, LOOKOUT_H - TOWER_H);
    slitY(it, lx, shaft[3], TOWER_H + 4, 5);
    slitX(it, shaft[2], ly, TOWER_H + 4, 5);
    B(it, [lx - 0.4, ly - 0.4, lx + 0.4, ly + 0.4], LOOKOUT_H, 2, 2, [1, 1, 1]);
    dynamics.push({
      key: lookKey + 0.01,
      draw(ctx, iso) {
        const [cx, cy] = iso.toScreen(lx, ly, LAMP_Z);
        const alarm = clamp(live.state.alarm || 0);
        const busy = clamp(live.state.lookoutBusy || 0);
        drawLamp(ctx, Math.round(cx), Math.round(cy), alarm > 0.05 ? 2 : busy > 0.02 ? 1 : 0, live.t, alarm);
      },
    });
  }

  // ---- keep: two tiers, the tallest thing on the board
  {
    const it = item(keepKey);
    const X = kx + 2, Y = ky + 2;
    const base = [kx, ky, X, Y];
    B(it, base, 0, KEEP_BASE_H);
    slitY(it, kx + 0.5, Y, 14, 7);
    slitY(it, kx + 1.5, Y, 14, 7);
    slitX(it, X, ky + 0.5, 14, 7);
    slitX(it, X, ky + 1.5, 14, 7);
    // a doorway at the foot of the keep, on the bright face
    P(it, [[kx + 0.8, Y, 0], [kx + 0.8, Y, 6], [kx + 0.9, Y, 8], [kx + 1.1, Y, 8], [kx + 1.2, Y, 6], [kx + 1.2, Y, 0]]);
    crenels(it, base, KEEP_BASE_H);
    // the upper stage, in quarters: back, right, left, front. Harm bites it away from the right-hand corner.
    const a0 = kx + 0.3, b0 = ky + 0.3, a1 = kx + 1.7, b1 = ky + 1.7, am = kx + 1, bm = ky + 1;
    const q = [[18, 18, 18, 18], [18, 14, 18, 18], [18, 9, 18, 13], [13, 4, 18, 8]][ks];
    if (ks === 0) {
      const top = [a0, b0, a1, b1];
      B(it, top, KEEP_BASE_H, KEEP_TOP_H);
      slitY(it, am, b1, KEEP_BASE_H + 5, 6);
      slitX(it, a1, bm, KEEP_BASE_H + 5, 6);
      crenels(it, top, KEEP_H);
    } else {
      B(it, [a0, b0, am, bm], KEEP_BASE_H, q[0]);
      B(it, [am, b0, a1, bm], KEEP_BASE_H, q[1]);
      B(it, [a0, bm, am, b1], KEEP_BASE_H, q[2]);
      B(it, [am, bm, a1, b1], KEEP_BASE_H, q[3]);
      slitY(it, (a0 + am) / 2, b1, KEEP_BASE_H + 5, 6);
    }
    const kingAt = [kx + 0.65, ky + 1.35, KEEP_BASE_H + q[2]];
    const mastAt = [kx + 1.35, ky + 0.65, KEEP_BASE_H + q[1]];
    dynamics.push({
      key: keepKey + 0.01,
      draw(ctx, iso) {
        const [fx, fy] = iso.toScreen(mastAt[0], mastAt[1], mastAt[2]);
        const PX = Math.round(fx), PY = Math.round(fy);
        if (ks === 3) {
          // the mast has snapped: a crooked stub, and the top of it lying beside it
          crookedMast(ctx, PX, PY + 1, 1, 4);
          ctx.fillStyle = TONE.paper;
          ctx.fillRect(PX - 9, PY + 2, 6, 1);
        } else {
          // the pennant: long and at the masthead when the king is well, shorter when he is hurt,
          // a plain small flag at half-mast when he is badly hurt
          const wave = Math.floor(live.t * 3) % 2;
          const rows = ks === 0 ? [10, 9 + wave, 7 - wave, 4] : ks === 1 ? [6, 5 + wave, 3 - wave] : [4, 4, 4];
          const top = PY - MAST_H + (ks === 2 ? 6 : 0);
          ctx.fillStyle = TONE.ink;
          ctx.fillRect(PX - 1, PY - MAST_H - 1, 3, MAST_H + 1);
          ctx.fillRect(PX + 1, top - 1, rows[0] + 1, rows.length + 2);
          ctx.fillStyle = TONE.paper;
          ctx.fillRect(PX, PY - MAST_H, 1, MAST_H);
          rows.forEach((w, n) => ctx.fillRect(PX + 1, top + n, w, 1));
        }
        const [sx, sy] = iso.toScreen(kingAt[0], kingAt[1], kingAt[2]);
        drawUnit(ctx, sx, sy + 1, ks <= 1 ? 'king' : ks === 2 ? 'king_hurt' : 'king_down', { t: live.t });
      },
    });
  }

  return { statics, dynamics };
}

/** A bare mast knocked crooked, foot at (X, Y), leaning to one side. */
function crookedMast(ctx, X, Y, lean, len = 9) {
  ctx.fillStyle = TONE.ink;
  for (let q = 0; q < len; q++) ctx.fillRect(X + lean * (q >> 1) - 1, Y - 2 - q, 3, 3);
  ctx.fillStyle = TONE.paper;
  for (let q = 0; q < len; q++) ctx.fillRect(X + lean * (q >> 1), Y - 1 - q, 1, 1);
}

/**
 * The lookout's lantern, centred on (X, Y): one rounded-square outline that
 * never changes, and three fills. mode 0 idle (black), 1 looking (white, with
 * a shutter that blinks), 2 alarm (solid pink, four straight rays).
 */
function drawLamp(ctx, X, Y, mode, t, alarm) {
  ctx.fillStyle = TONE.ink;
  ctx.fillRect(X - 5, Y - 4, 11, 9);
  ctx.fillRect(X - 4, Y - 5, 9, 11);
  ctx.fillRect(X - 1, Y + 5, 3, 3);
  ctx.fillStyle = TONE.paper;
  ctx.fillRect(X - 4, Y - 3, 9, 7);
  ctx.fillRect(X - 3, Y - 4, 7, 9);
  ctx.fillRect(X, Y + 5, 1, 3); // the post it stands on
  ctx.fillStyle = mode === 2 ? TONE.pink : mode === 1 ? TONE.paper : TONE.ink;
  ctx.fillRect(X - 3, Y - 2, 7, 5);
  ctx.fillRect(X - 2, Y - 3, 5, 7);
  if (mode === 1 && Math.floor(t * 4) % 2) {
    // the shutter half shut
    ctx.fillStyle = TONE.ink;
    ctx.fillRect(X - 3, Y - 1, 7, 3);
  }
  if (mode === 2 && alarm > 0.3) {
    const len = alarm > 0.65 ? 5 : 3;
    ctx.fillStyle = TONE.pink;
    ctx.fillRect(X, Y - 7 - len, 1, len);
    ctx.fillRect(X - 7 - len, Y, len, 1);
    ctx.fillRect(X + 8, Y, len, 1);
    for (let i = 0; i < len; i++) ctx.fillRect(X - 6 - i, Y + 6 + i, 1, 1);
  }
}

/** A box of dead stone: every face a step or two darker than live stone, and a broken white line along the top edges that face the camera. */
function ruinBox(ctx, iso, r, z0, h) {
  const z1 = z0 + h;
  const S = (x, y, z) => iso.toScreen(x, y, z);
  const back = S(r[0], r[1], z1), right = S(r[2], r[1], z1), front = S(r[2], r[3], z1), left = S(r[0], r[3], z1);
  const fl = S(r[0], r[3], z0), ff = S(r[2], r[3], z0), fr = S(r[2], r[1], z0);
  poly(ctx, [
    [back[0], back[1] - 1], [right[0] + 1, right[1] - 1], [fr[0] + 1, fr[1] + 1],
    [ff[0], ff[1] + 1], [fl[0] - 1, fl[1] + 1], [left[0] - 1, left[1] - 1],
  ], TONE.ink);
  poly(ctx, [left, front, ff, fl], grey(TONE.ruin[1]));
  poly(ctx, [right, front, ff, fr], grey(TONE.ruin[2]));
  poly(ctx, [back, right, front, left], grey(TONE.ruin[0]));
  ctx.fillStyle = TONE.paper;
  const edge = (a, b) => plotLine(ctx, a[0], a[1] - 0.5, b[0], b[1] - 0.5, 0, 5, 2);
  edge(left, front);
  edge(front, right);
}

/** Render one static piece to its own small canvas so drawing it later is a single blit. */
function bakePiece(it, iso) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const see = (p) => {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  };
  for (const pr of it.prims) {
    if (pr.box) {
      const r = pr.box;
      for (const z of [pr.z0, pr.z0 + pr.h]) {
        see(iso.toScreen(r[0], r[1], z)); see(iso.toScreen(r[2], r[1], z));
        see(iso.toScreen(r[0], r[3], z)); see(iso.toScreen(r[2], r[3], z));
      }
    } else for (const p of pr.pts) see(iso.toScreen(p[0], p[1], p[2]));
  }
  if (x0 === Infinity) return null;
  const bx = Math.floor(x0) - 2, by = Math.floor(y0) - 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(x1) + 3 - bx;
  canvas.height = Math.ceil(y1) + 3 - by;
  const c = canvas.getContext('2d');
  c.translate(-bx, -by);
  for (const pr of it.prims) {
    if (pr.kind === 'ruin') ruinBox(c, iso, pr.box, pr.z0, pr.h);
    else if (pr.box) box(c, iso, pr.box[0], pr.box[1], pr.box[2], pr.box[3], pr.z0, pr.h, pr.tones || TONE.stone, null, pr.ink);
    else poly(c, pr.pts.map((p) => iso.toScreen(p[0], p[1], p[2])), pr.fill);
  }
  return { key: it.key, canvas, bx, by };
}

const cache = new WeakMap();

/**
 * Build the draw list for one castle.
 *   castle = { x, y, size = 6, gateSide = 'sw' | 'se' | 'nw' | 'ne' }
 *   state  = { wallHp 0..1, kingHp 0..1, alive, alarm 0..1, lookoutBusy 0..1 }
 * Returns [{ key, draw() }]: concat with your unit items, sort by key
 * ascending and call each draw. The stonework is baked to small images per
 * castle object and only rebuilt when the damage changes, so a frame costs a
 * few dozen blits per castle.
 */
export function drawCastle(ctx, iso, castle, state = {}, t = 0) {
  const sig = {
    wallHp: Math.round(clamp(state.wallHp == null ? 1 : state.wallHp) * 50) / 50,
    kingHp: Math.round(clamp(state.kingHp == null ? 1 : state.kingHp) * 20) / 20,
    alive: state.alive !== false,
  };
  const tag = [sig.wallHp, sig.kingHp, sig.alive, castle.x, castle.y, castle.size, castle.gateSide, iso.ox, iso.oy, iso.half, iso.quarter].join('|');
  let rec = cache.get(castle);
  if (!rec || rec.tag !== tag) {
    const live = { state, t, ctx, iso };
    const built = buildCastle(castle, sig, live);
    const items = [];
    for (const it of built.statics) {
      const piece = bakePiece(it, iso);
      if (piece) items.push({ key: piece.key, draw: (c) => (c || live.ctx).drawImage(piece.canvas, piece.bx, piece.by) });
    }
    for (const d of built.dynamics) items.push({ key: d.key, draw: (c) => d.draw(c || live.ctx, live.iso) });
    rec = { tag, live, items };
    cache.set(castle, rec);
  }
  rec.live.state = state;
  rec.live.t = t;
  rec.live.ctx = ctx;
  rec.live.iso = iso;
  return rec.items.slice();
}

// -------------------------------------------------------------------- effects

/** A 1 px line. every = 2 draws every second pixel; on / off draws dashes instead. */
function plotLine(ctx, x0, y0, x1, y1, every, on = 0, off = 0) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  let dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy, n = 0;
  for (;;) {
    if (on ? n % (on + off) < on : !every || n % every === 0) ctx.fillRect(x0, y0, 1, 1);
    n++;
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

/**
 * The lookout's look at a visitor: a 1 px line from [sx, sy] to [sx, sy].
 * A cold look is a dotted white line; a hot one (the lookout raised the
 * alarm) is solid pink with a small bracket on the target.
 */
export function drawBeam(ctx, from, to, hot = false) {
  ctx.fillStyle = hot ? TONE.pink : TONE.paper;
  plotLine(ctx, from[0], from[1], to[0], to[1], hot ? 0 : 2);
  const X = Math.round(to[0]), Y = Math.round(to[1]);
  if (hot) {
    ctx.fillRect(X - 5, Y - 4, 3, 1); ctx.fillRect(X - 5, Y - 4, 1, 3);
    ctx.fillRect(X + 3, Y - 4, 3, 1); ctx.fillRect(X + 5, Y - 4, 1, 3);
    ctx.fillRect(X - 5, Y + 4, 3, 1); ctx.fillRect(X - 5, Y + 2, 1, 3);
    ctx.fillRect(X + 3, Y + 4, 3, 1); ctx.fillRect(X + 5, Y + 2, 1, 3);
  }
}

/**
 * The alarm pulse: a flat ring of radius r pixels centred on [sx, sy].
 * strength 0..1 thins it out as it fades (below 0.5 it is dotted).
 */
export function drawRing(ctx, at, r, hot = true, strength = 1) {
  if (r <= 0 || strength <= 0) return;
  ctx.fillStyle = hot ? TONE.pink : TONE.paper;
  const n = Math.max(8, Math.ceil(r * 6.4));
  const skip = strength < 0.25 ? 3 : strength < 0.5 ? 2 : 1;
  const thick = strength > 0.75 ? 2 : 1;
  for (let i = 0; i < n; i += skip) {
    const a = (i / n) * Math.PI * 2;
    ctx.fillRect(Math.round(at[0] + Math.cos(a) * r), Math.round(at[1] + Math.sin(a) * r * 0.5), thick, thick);
  }
}

/**
 * A hit: eight sparks flying out from [sx, sy]. p runs 0..1 over the life of
 * the burst. hot draws it in pink.
 */
export function drawBurst(ctx, at, p, hot = false) {
  p = clamp(p);
  if (p >= 1) return;
  const X = at[0], Y = at[1];
  const r0 = 2 + 9 * p, len = 4 * (1 - p) + 1;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.39;
    const cx = Math.cos(a), cy = Math.sin(a) * 0.7;
    ctx.fillStyle = TONE.ink;
    plotLine(ctx, X + cx * r0 + 1, Y + cy * r0 + 1, X + cx * (r0 + len) + 1, Y + cy * (r0 + len) + 1, 0);
    ctx.fillStyle = hot ? TONE.pink : TONE.paper;
    plotLine(ctx, X + cx * r0, Y + cy * r0, X + cx * (r0 + len), Y + cy * (r0 + len), 0);
  }
  if (p < 0.35) {
    ctx.fillStyle = hot ? TONE.pink : TONE.paper;
    const s = Math.round(3 - 6 * p);
    ctx.fillRect(Math.round(X) - s, Math.round(Y) - s, s * 2 + 1, s * 2 + 1);
  }
}
