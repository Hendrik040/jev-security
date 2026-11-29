// The four castles of the big board: one per lookout, each its own outline,
// all four equals. Drawn in code, in the kit's flat greys (draw.js turns them
// into black, white and pink), on the footprint board.js gives each castle.
//
//   drawMoat(ctx, iso, castle, t)                   the flat part: water ring and drawbridge, before any item
//   drawCastle(ctx, iso, castle, state, t) -> [{ key, draw(ctx) }]   stone in pieces, to sort by key with the figures
//   castleLayout(castle) -> places the movement code needs (tile coordinates, z in pixels)
//   castleDepth(castle, x, y, z) -> the key to sort a body by (x + y on the ground, the stone's key up on it)
//   wallStands(castle, wallHp, x, y) -> whether the wall at that tile still carries its wall-walk
//
//   castle = board.territories[i].castle: { x, y, size: 7, design: 'a'|'b'|'c'|'d', ... }
//   state  = { wallHp 0..1, kingHp 0..1, alive, lamp: 'idle'|'looking'|'alarm'|'broke'|'dark',
//              portcullis: boolean, repair: boolean | 'scaffold' (the scaffold without the
//              castle's own small mason, for a page that draws its masons as figures),
//              hitAt: seconds|null,
//              ladders: [{ face: 'sw'|'se', slot }] }
//
// What is the same in all four (so nobody's castle is the better one): the
// footprint, the curtain wall (28 px to the walk, 34 to the top of the
// battlements), a gatehouse 2.2 tiles wide in the middle of the sw face, a
// tower on the west, south and east corners and a low bastion on the north
// one, the lookout's lamp 70 px up on the west tower, a keep that ends about
// 95 px up, the king's balcony, one barracks door, one well, one stair.
// What differs is the shape of every one of those:
//   a  square fort: flat corbelled towers, a slender keep with a flared head
//   b  round towers with cone roofs, a fat drum keep under a witch's hat
//   c  hoarded towers under pyramid roofs, a barbican, a long gabled hall
//   d  battered towers with horns, a stepped gate, a stepped citadel on rock
//
// Damage is whole steps of outline. Walls: battlements knocked off and
// cracks, then a breach to the ground with a rubble fan, then stubs; the two
// faces the camera sees go first, sw right of the gate first of all (that is
// layout.breach, where fire, the scaffold and the mason go). Towers lose
// their tops, then fall to stumps (the lookout's stands to the end). The
// king's pennant shortens, hangs at half-mast, then the mast snaps. A fallen
// castle is a burnt-out ruin with a skyline of its own: wall stubs of uneven
// height, pale where they face the light, the lookout's tower a tall broken
// stump with its mast bent and the lamp's ring hanging open, the keep a
// shell with holes for windows, charred beams, and a column of thin smoke.
//
// Light comes from the upper left. Faces that look south-west are white;
// faces that look south-east are a quarter dither (sparse regular dots), with
// white tops on every merlon and a lit jamb on every slit, so the shadow side
// keeps its drawing at 2x and a defender on that wall-walk stands out.
//
// The moat is a dark ditch with one bright line for its outer bank and two
// rows of ripples drifting along every side; the drawbridge has rails and two
// chains up to the gatehouse.
//
// Pink is the lookout's alarm lamp and nothing else in this file.
//
// No clock, no random source: everything that moves is a function of t.
// Stone is baked to small images per piece and per damage step and kept, so
// a frame is about two dozen small blits a castle and going back in time costs nothing.
// (Pieces, not one image: a figure in the court has to be drawn after the
// back wall and before the front wall, a scout behind the castle before
// both.) Without a canvas to bake on (node), pieces draw themselves directly.

import { poly, box } from './iso.js';

// ---------------------------------------------------------------- constants

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const grey = (v) => {
  const c = Math.round(clamp01(v) * 255);
  return `rgb(${c},${c},${c})`;
};
const INK = grey(0), PAPER = grey(1), PINK = 'rgb(243,134,161)';
const G75 = grey(0.75), G50 = grey(0.5), G25 = grey(0.25), G12 = grey(0.125);
// [top, lit face, shadow face]. The shadow side is a quarter dither: sparse, regular dots that
// white edges, black slits and a defender on the wall-walk all stand out from. (A half dither is a
// checker, and anything drawn in or on a checker turns to grey mush at 2x.)
const STONE = [1, 1, 0.25];
const ROCK = [1, 0.5, 0.125];
// burnt stone: sooty on top, still pale where it faces the light, so a ruin keeps a white, jagged outline
const RUIN = [0.25, 1, 0.125];

const W = 3.5; // walls reach this far from the centre
const T = 0.7; // and are this thick
const IN = W - T;
const FOOT = 4.5; // outer edge of the moat
const E = 2.55, TOUT = 3.8; // a corner tower stands on E..TOUT, a little proud of the walls
const WALK = 28, MER = 6, WALL_TOP = WALK + MER;
const LAMP_Z = 70;
const BRIDGE_END = 4.85;
// along the face, tiles from its middle: where the board lets ladder crews stop
const SLOTS = { sw: [-2.3, -1.5, 1.5, 2.3], se: [-2.2, -1.1, 0, 1.1, 2.2] };
const GATE_HALF = 1.1;

/** (along, in from the outer face) -> (u, v), for each side of the square. */
const FRAME = {
  sw: (s, d) => [s, W - d],
  se: (s, d) => [W - d, s],
  nw: (s, d) => [-W + d, s],
  ne: (s, d) => [s, -W + d],
};
// Wall pieces between the towers. key: where the piece sorts among figures
// (tiles of x + y from the castle's centre), picked so that anyone behind it
// sorts lower and anyone before it higher. rank: its turn to come down.
const SEGS = [
  { id: 'nw0', face: 'nw', a: -E, b: -0.85, key: -5.6 },
  { id: 'ne0', face: 'ne', a: -E, b: -0.85, key: -5.6 },
  { id: 'nw1', face: 'nw', a: -0.85, b: 0.85, key: -4.15 },
  { id: 'ne1', face: 'ne', a: -0.85, b: 0.85, key: -4.15 },
  { id: 'nw2', face: 'nw', a: 0.85, b: E, key: -2.45 },
  { id: 'ne2', face: 'ne', a: 0.85, b: E, key: -2.45 },
  { id: 'sw0', face: 'sw', a: -E, b: -GATE_HALF, key: 2.3, rank: 2 },
  { id: 'se0', face: 'se', a: -E, b: -0.85, key: 2.45, rank: 3 },
  { id: 'se1', face: 'se', a: -0.85, b: 0.85, key: 4.15, rank: 1 },
  { id: 'se2', face: 'se', a: 0.85, b: E, key: 5.85, rank: 4 },
  { id: 'sw1', face: 'sw', a: GATE_HALF, b: E, key: 6.0, rank: 0 },
];
const SEG = Object.fromEntries(SEGS.map((s) => [s.id, s]));
const WORST = SEG.sw1;
const BREACH_S = (WORST.a + WORST.b) / 2;
const TOWERS = [
  { id: 'W', su: -1, sv: 1, key: 0.6, look: true },
  { id: 'E', su: 1, sv: -1, key: 0.6, top: 0.4, stump: 0.7 },
  { id: 'S', su: 1, sv: 1, key: 6.4, top: 0.2, stump: 0.45 },
];
const KEY = { bastion: -5.75, gateBack: 2.75 };

function hash2(i, j) {
  let h = Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const lerp = (a, b, f) => a + (b - a) * f;
const grow = (r, o) => [r[0] - o, r[1] - o, r[2] + o, r[3] + o];
const cornerRect = (su, sv) => [su > 0 ? E : -TOUT, sv > 0 ? E : -TOUT, su > 0 ? TOUT : -E, sv > 0 ? TOUT : -E];

/** How far a wall piece has come down: 0 whole, 1 battlements off and cracks, 2 breached, 3 stubs. */
function segStage(seg, dmg) {
  if (seg.rank === undefined) return dmg >= 0.6 ? 1 : 0; // the back walls only lose battlements
  const p = (dmg - 0.06 - 0.1 * seg.rank) / 0.5;
  return p <= 0 ? 0 : p < 0.34 ? 1 : p < 0.67 ? 2 : 3;
}
const towerStage = (tw, dmg) => (tw.look ? (dmg >= 0.5 ? 0.5 : 0) : dmg >= tw.stump ? 2 : dmg >= tw.top ? 1 : 0);
const gateStage = (dmg) => (dmg >= 0.65 ? 2 : dmg >= 0.35 ? 1 : 0);
/** wallHp (0..1; anything else counts as whole) as damage in sixteenths: the step the stone is drawn at. */
const damageOf = (wallHp) => Math.round((1 - (typeof wallHp === 'number' && wallHp === wallHp ? clamp01(wallHp) : 1)) * 16) / 16;

// ------------------------------------------------------------------ painter
//
// Everything is drawn with fillRect on whole pixels (through poly() and box()
// of iso.js or directly), in castle coordinates: u along x and v along y in
// tiles from the castle's centre, z in pixels up.

/** A face you can see: at(s, z) gives the point s tiles along it and z px up. lit faces look south-west. */
const faceV = (v) => ({ at: (s, z) => [s, v, z], lit: true });
const faceU = (u) => ({ at: (s, z) => [u, s, z], lit: false });

function makePainter(ctx, iso, cx, cy, dx = 0, dy = 0) {
  const H = iso.half, Q = iso.quarter;
  // Origin and offsets are snapped to binary fractions of a pixel, so their sum is exact: a point that
  // sits on a rounding edge then falls the same way in every territory, and all four get the same pixels.
  const bx = Math.round((iso.ox + (cx - cy) * H) * 4) / 4 + dx, by = Math.round((iso.oy + (cx + cy) * Q) * 4) / 4 + dy;
  const S = (u, v, z = 0) => [bx + Math.round((u - v) * H * 64) / 64, by + Math.round(((u + v) * Q - z) * 64) / 64];
  const local = { toScreen: S };
  const px = (x, y, w, h, fill) => {
    ctx.fillStyle = fill;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  };
  function sline(x0, y0, x1, y1, fill, on = 0, off = 0, w = 1) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const ax = Math.abs(x1 - x0), ay = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = ax + ay, n = 0;
    ctx.fillStyle = fill;
    for (;;) {
      if (!on || n % (on + off) < on) ctx.fillRect(x0, y0, w, 1);
      n++;
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= ay) { err += ay; x0 += sx; }
      if (e2 <= ax) { err += ax; y0 += sy; }
    }
  }
  const g = {
    ctx, S, H, Q, px, sline, bx, by,
    /** screen pixel centre -> (u, v) on the ground */
    ground(sx, sy) {
      const a = (sx - bx) / H, b = (sy - by) / Q;
      return [(a + b) / 2, (b - a) / 2];
    },
    poly(pts, fill) { poly(ctx, pts.map((p) => S(p[0], p[1], p[2])), fill); },
    /** a polygon with a black line round it */
    ipoly(pts, fill) {
      const sp = pts.map((p) => S(p[0], p[1], p[2]));
      for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) poly(ctx, sp.map((p) => [p[0] + ox, p[1] + oy]), INK);
      poly(ctx, sp, fill);
    },
    box(u0, v0, u1, v1, z0, h, tones = STONE, ink = 2) { box(ctx, local, u0, v0, u1, v1, z0, h, tones, null, ink); },
    /** a box of burnt stone: sooty on top, pale where it faces the light, a white edge along the top of its shadow side */
    rbox(u0, v0, u1, v1, z0, h) {
      box(ctx, local, u0, v0, u1, v1, z0, h, RUIN, null, 2);
      const f = S(u1, v1, z0 + h), r = S(u1, v0, z0 + h);
      sline(f[0], f[1] - 0.5, r[0], r[1] - 0.5, PAPER, 3, 2);
    },
    line(a, b, fill, on, off, w) {
      const p = S(a[0], a[1], a[2]), q = S(b[0], b[1], b[2]);
      sline(p[0], p[1], q[0], q[1], fill, on, off, w);
    },
    fline(F, s0, z0, s1, z1, fill, on, off, w) { g.line(F.at(s0, z0), F.at(s1, z1), fill, on, off, w); },
    fpoly(F, pts, fill) { g.poly(pts.map((p) => F.at(p[0], p[1])), fill); },
    /** an arrow slit: a black upright bar on a face */
    slit(F, s, z, h = 7) {
      const p = S(...F.at(s, z + h));
      if (!F.lit) {
        // on the dotted shadow side a black bar alone is lost: its jamb and lintel catch the light
        px(p[0] - 3, p[1] - 2, 6, h + 3, INK);
        px(p[0] - 2, p[1] - 1, 1, h + 1, PAPER);
        px(p[0] - 2, p[1] - 1, 4, 1, PAPER);
      }
      px(p[0] - 1, p[1], 2, h, INK);
    },
    /** a black pointed opening w tiles wide and h px high, its sill at z */
    arch(F, s, z, w, h) {
      g.fpoly(F, [[s - w / 2, z], [s - w / 2, z + h * 0.6], [s, z + h], [s + w / 2, z + h * 0.6], [s + w / 2, z]], INK);
    },
    disc(x, y, r, fill) {
      x = Math.round(x); y = Math.round(y);
      ctx.fillStyle = fill;
      for (let j = -r; j <= r; j++) {
        const w = Math.round(Math.sqrt(r * r - j * j));
        ctx.fillRect(x - w, y + j, 2 * w + 1, 1);
      }
    },
    /**
     * An upright drum of radius r tiles on (u, v) from z0 to z1. Lit from the
     * left like every box: white, then a checker, then nearly dark at the
     * right edge. tones = [cap, lit, shade, edge].
     */
    cyl(u, v, r, z0, z1, tones = [1, 1, 0.25, 0.125], broken = false) {
      const [X, Yb] = S(u, v, z0), Yt = Yb - (z1 - z0);
      const rx = r * H * Math.SQRT2, ry = (rx * Q) / H;
      const xa = Math.ceil(X - rx - 0.5), xb = Math.ceil(X + rx - 0.5) - 1;
      const col = (x) => {
        const n = (x + 0.5 - X) / rx;
        return [n, Math.abs(n) < 1 ? ry * Math.sqrt(1 - n * n) : 0];
      };
      ctx.fillStyle = INK;
      for (let x = xa - 1; x <= xb + 1; x++) {
        const e = col(x)[1], y0 = Math.round(Yt - e) - 1;
        ctx.fillRect(x, y0, 1, Math.round(Yb + e) + 1 - y0);
      }
      const fills = tones.map(grey);
      for (let x = xa; x <= xb; x++) {
        const [n, e] = col(x);
        const ys = Math.round(Yt + e), ye = Math.round(Yb + e), yc = Math.round(Yt - e);
        ctx.fillStyle = n < 0.08 ? fills[1] : n < 0.72 ? fills[2] : fills[3];
        if (ye > ys) ctx.fillRect(x, ys, 1, ye - ys);
        ctx.fillStyle = fills[0];
        if (ys > yc) ctx.fillRect(x, yc, 1, ys - yc);
        if (broken ? (x & 7) < 5 : n < 0.08) {
          ctx.fillStyle = broken ? PAPER : INK;
          ctx.fillRect(x, ys, 1, 1);
        }
      }
    },
    /** The broken rim of a drum cut off at z: shards of wall up to `tall` px standing on its front edge. */
    jag(u, v, r, z, tall, seed) {
      const [X, Y] = S(u, v, z);
      const rx = r * H * Math.SQRT2, ry = (rx * Q) / H;
      const xa = Math.ceil(X - rx - 0.5), xb = Math.ceil(X + rx - 0.5) - 1;
      for (let x = xa; x <= xb; x++) {
        const n = (x + 0.5 - X) / rx, e = ry * Math.sqrt(Math.max(0, 1 - n * n));
        const run = Math.floor((x - xa) / 3);
        const h = Math.round(tall * (0.62 * (1 - n) / 2 + 0.38 * hash2(seed, run)));
        if (h < 2) continue;
        const y = Math.round(Y + e);
        px(x, y - h - 1, 1, h + 1, INK);
        if ((x - xa) % 3 !== 2 || hash2(seed, run) < hash2(seed, run + 1)) px(x, y - h, 1, h, n < 0.08 ? PAPER : G25);
      }
    },
    /** A line round the front of a drum at height z (a string course), every `on` of `on + off` pixels. */
    hoop(u, v, r, z, fill = INK, on = 0, off = 0) {
      const [X, Y] = S(u, v, z);
      const rx = r * H * Math.SQRT2, ry = (rx * Q) / H;
      ctx.fillStyle = fill;
      for (let x = Math.ceil(X - rx - 0.5), k = 0; x <= Math.ceil(X + rx - 0.5) - 1; x++, k++) {
        const n = (x + 0.5 - X) / rx;
        if (!on || k % (on + off) < on) ctx.fillRect(x, Math.round(Y + ry * Math.sqrt(Math.max(0, 1 - n * n))), 1, 1);
      }
    },
    /** A cone roof: eaves of radius r at z0, the tip hc higher. Shingle rows on the lit side, dark on the other. */
    cone(u, v, r, z0, hc) {
      const [X, Yb] = S(u, v, z0), Ya = Yb - hc;
      const rx = r * H * Math.SQRT2, ry = (rx * Q) / H;
      const xa = Math.ceil(X - rx - 0.5), xb = Math.ceil(X + rx - 0.5) - 1;
      const span = (x) => {
        const n = Math.max(-1, Math.min(1, (x + 0.5 - X) / rx));
        const e = ry * Math.sqrt(1 - n * n);
        return [n, Math.round(Ya + (Yb - Ya) * Math.abs(n)), Math.round(Yb + e), e];
      };
      ctx.fillStyle = INK;
      for (let x = xa - 1; x <= xb + 1; x++) {
        const [, yt, yb] = span(x);
        ctx.fillRect(x, yt - 1, 1, yb - yt + 2);
      }
      for (let x = xa; x <= xb; x++) {
        const [n, yt, yb, e] = span(x);
        if (yb <= yt) continue;
        if (n < 0.1) {
          ctx.fillStyle = PAPER;
          ctx.fillRect(x, yt, 1, yb - yt);
          ctx.fillStyle = INK;
          for (let y = yt + 2; y < yb - 1; y++) if ((y - Math.round(e * 0.8) - Math.round(Ya) + 400) % 4 === 0) ctx.fillRect(x, y, 1, 1);
        } else {
          ctx.fillStyle = G25;
          ctx.fillRect(x, yt, 1, yb - yt);
          ctx.fillStyle = PAPER;
          ctx.fillRect(x, yt, 1, 1);
          ctx.fillRect(x, yb - 1, 1, 1);
        }
      }
    },
    /** A pyramid roof on a rectangle at z0, the tip hc higher. */
    pyr(r, z0, hc) {
      const A = [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2, z0 + hc];
      const l = [r[0], r[3], z0], f = [r[2], r[3], z0], rt = [r[2], r[1], z0];
      g.ipoly([l, f, rt, A], INK);
      g.poly([l, f, A], PAPER);
      g.poly([f, rt, A], G25);
      for (const k of [0.3, 0.55, 0.78]) g.line([lerp(l[0], A[0], k), lerp(l[1], A[1], k), lerp(z0, A[2], k)], [lerp(f[0], A[0], k), lerp(f[1], A[1], k), lerp(z0, A[2], k)], INK);
      g.line(f, A, INK);
      g.line(rt, A, PAPER);
      g.line(f, rt, PAPER);
    },
    /** A box that leans in: rectangle r0 at z0, r1 at z1. */
    frustum(r0, r1, z0, z1, tones = STONE) {
      const a = [r0[0], r0[3], z0], b = [r0[2], r0[3], z0], c = [r0[2], r0[1], z0];
      const a1 = [r1[0], r1[3], z1], b1 = [r1[2], r1[3], z1], c1 = [r1[2], r1[1], z1], d1 = [r1[0], r1[1], z1];
      g.ipoly([a, b, b1, a1], grey(tones[1]));
      g.ipoly([c, b, b1, c1], grey(tones[2]));
      g.ipoly([d1, c1, b1, a1], grey(tones[0]));
      g.poly([a, b, b1, a1], grey(tones[1]));
      g.poly([c, b, b1, c1], grey(tones[2]));
    },
  };
  return g;
}

// ----------------------------------------------------------- shared masonry

/** Battlements on the edges of rectangle r at height z. keep(edge, i, n) may drop teeth. */
function merlons(g, r, z, edges = 'ne nw sw se', h = MER, keep = null) {
  const [u0, v0, u1, v1] = r, d = 0.16;
  const run = (edge, len, f) => {
    if (!edges.includes(edge)) return;
    const n = Math.max(1, Math.round(len / 0.5)), cell = len / n;
    for (let i = 0; i < n; i++) if (!keep || keep(edge, i, n)) f(i * cell + cell * 0.2, i * cell + cell * 0.8);
  };
  run('ne', u1 - u0, (a, b) => g.box(u0 + a, v0, u0 + b, v0 + d, z, h));
  run('nw', v1 - v0, (a, b) => g.box(u0, v0 + a, u0 + d, v0 + b, z, h));
  run('sw', u1 - u0, (a, b) => g.box(u0 + a, v1 - d, u0 + b, v1, z, h));
  run('se', v1 - v0, (a, b) => g.box(u1 - d, v0 + a, u1, v0 + b, z, h));
}

/** Short black joints on a lit face, sparse enough that it stays white. */
function mortar(g, F, s0, s1, z0, z1, seed) {
  if (!F.lit) return;
  for (let z = z0 + 5, row = 0; z < z1 - 2; z += 5, row++) {
    for (let s = s0 + (row % 2 ? 0.14 : 0.36); s < s1 - 0.3; s += 0.45) {
      if (hash2(seed + row * 7, Math.round(s * 20)) < 0.42) g.fline(F, s, z, s + 0.24, z, INK);
    }
  }
}

/** A crack running down a face from (s, z1) to z0. */
function crack(g, F, s, z1, z0, seed) {
  let cs = s, cz = z1;
  for (let k = 0; cz > z0 && k < 20; k++) {
    const ns = cs + (hash2(seed, k) - 0.5) * 0.34, nz = Math.max(z0, cz - 3 - hash2(seed + 3, k) * 5);
    g.fline(F, cs, cz, ns, nz, INK, 0, 0, F.lit ? 1 : 2);
    cs = ns; cz = nz;
  }
}

/** Fallen stones: n small blocks scattered over a patch, nearest the camera last. */
function rubble(g, n, seed, at, tones = STONE) {
  const list = [];
  for (let k = 0; k < n; k++) {
    const [u, v] = at(hash2(seed, k), hash2(seed + 1, k) ** 1.6);
    const s = 0.12 + 0.2 * hash2(seed + 2, k);
    list.push([u, v, s, 2 + Math.round(3 * hash2(seed + 3, k))]);
  }
  list.sort((p, q) => p[0] + p[1] - q[0] - q[1]);
  for (const [u, v, s, h] of list) {
    if (tones === RUIN) g.rbox(u, v, u + s, v + s, 0, h);
    else g.box(u, v, u + s, v + s, 0, h, tones);
  }
}

/** A square shaft come down to uneven slices side by side: a ragged, stepped top. */
function brokenShaft(g, r, hs, ruin = false) {
  const w = (r[2] - r[0]) / hs.length;
  hs.forEach((h, k) => (ruin ? g.rbox : g.box)(r[0] + k * w, r[1], r[0] + (k + 1) * w, r[3], 0, h));
}
/** A square shaft broken off on a slant: nine columns, tallest at the back corner, none the height of its neighbour. */
function brokenTower(g, r, hi, lo, seed) {
  const w = (r[2] - r[0]) / 3, d = (r[3] - r[1]) / 3;
  for (let n = 0; n <= 4; n++) for (let i = 0; i < 3; i++) {
    const j = n - i;
    if (j < 0 || j > 2) continue;
    const h = Math.round(lerp(hi, lo, n / 4) + (hash2(seed + i, j) - 0.5) * (hi - lo) * 0.45);
    g.box(r[0] + i * w, r[1] + j * d, r[0] + (i + 1) * w, r[1] + (j + 1) * d, 0, Math.max(2, Math.min(hi, h)));
  }
}

/**
 * What is left of a wall that ran from a to b (tiles along one axis): slices of burnt stone of the
 * given heights, tallest where the list says. along 'u': the wall runs along u at v0..v1 and its lit
 * face looks south-west; along 'v': it runs along v at u0..u1.
 */
function shellWall(g, along, a, b, lo, hi, hs) {
  const w = (b - a) / hs.length;
  hs.forEach((h, k) => {
    if (h <= 0) return;
    if (along === 'u') g.rbox(a + k * w, lo, a + (k + 1) * w, hi, 0, h);
    else g.rbox(lo, a + k * w, hi, a + (k + 1) * w, 0, h);
  });
}
/** Charred beams: black timbers lying across the rubble, one or two still leaning up. p(k) gives the foot of beam k. */
function beams(g, list) {
  for (const [u0, v0, z0, u1, v1, z1] of list) {
    g.line([u0, v0, z0 + 1], [u1, v1, z1 + 1], INK, 0, 0, 4);
    g.line([u0, v0, z0], [u1, v1, z1], G25, 0, 0, 2);
    g.line([u0, v0, z0 + 1], [u1, v1, z1 + 1], PAPER, 2, 3);
  }
}
/** A window you can see the sky through: a black hole in a standing wall. */
const hole = (g, F, s, z, w = 0.26, h = 11) => g.arch(F, s, z, w, h);

/** The king's balcony: a slab on brackets with a low rail, on a lit face at v. */
function balcony(g, u0, u1, v, out, z) {
  g.box(u0, v, u1, v + out, z - 3, 3);
  g.box(u0, v + out - 0.07, u1, v + out, z, 4);
  const F = faceV(v);
  g.fpoly(F, [[u0 + 0.05, z - 3], [u0 + 0.22, z - 3], [u0 + 0.05, z - 9]], INK);
  g.fpoly(F, [[u1 - 0.22, z - 3], [u1 - 0.05, z - 3], [u1 - 0.05, z - 9]], INK);
}

// -------------------------------------------------------------- curtain wall

/** One piece of curtain wall at a damage stage. seg.extra paints what stands against it in the court. */
function paintWall(g, design, seg, stage) {
  const F = FRAME[seg.face], front = seg.rank !== undefined;
  const fb = (s0, s1, d0, d1, z0, h, tones) => {
    const p = F(s0, d0), q = F(s1, d1);
    g.box(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1]), z0, h, tones);
  };
  const face = seg.face === 'sw' ? faceV(W) : seg.face === 'se' ? faceU(W) : seg.face === 'ne' ? faceV(-IN) : faceU(-IN);
  const { a, b } = seg, L = b - a, seed = seg.id.charCodeAt(0) * 31 + seg.id.charCodeAt(2) * 7 + seg.id.charCodeAt(1);
  const teeth = (s0, s1, keep) => {
    const n = Math.max(1, Math.round((s1 - s0) / 0.48)), cell = (s1 - s0) / n;
    for (let i = 0; i < n; i++) if (!keep || keep(i, n)) fb(s0 + i * cell + cell * 0.2, s0 + i * cell + cell * 0.8, 0, 0.16, WALK, MER);
  };
  const out = (n, k) => rubble(g, n, seed + k, (p, q) => F(a + L * (0.12 + 0.76 * p) + 0.1, -0.12 - 0.8 * q).map((c) => c - 0.1));

  if (stage <= 1) {
    fb(a, b, 0, T, 0, WALK);
    if (front) {
      mortar(g, face, a, b, 2, WALK, seed);
      g.fline(face, a, 3, b, 3, INK, face.lit ? 0 : 3, face.lit ? 0 : 1); // the plinth
      design.wall(g, face, a, b, seg);
    }
    if (stage === 0) teeth(a, b);
    else {
      // the battlements go in the middle, a crack or two runs down from where they stood
      teeth(a, b, (i, n) => (i === 0 || i === n - 1) && hash2(seed, i) > 0.25);
      crack(g, face, a + L * 0.38, WALK - 1, front ? 9 : 14, seed + 5);
      if (front) {
        crack(g, face, a + L * 0.7, WALK - 1, 15, seed + 9);
        out(3, 40);
      }
    }
    if (seg.extra) seg.extra(g, design);
    return;
  }
  // breached (2) or down to stubs (3): slices of uneven height, lowest in the middle, rubble spilling out in front
  const flip = hash2(seed, 99) > 0.5;
  const hs = stage === 2 ? [WALK, 16, 4, 2, 9, 23] : [10, 6, 2, 2, 4, 8];
  if (flip) hs.reverse();
  for (let k = 0; k < 6; k++) {
    const s0 = a + (k * L) / 6, s1 = a + ((k + 1) * L) / 6;
    fb(s0, s1, 0, T, 0, hs[k]);
    if (hs[k] === WALK) {
      mortar(g, face, s0, s1, 2, WALK, seed);
      fb(s0 + 0.04, s1 - 0.04, 0, 0.16, WALK, MER);
    }
  }
  out(stage === 2 ? 7 : 11, 60);
  if (stage === 2) crack(g, face, a + L * (flip ? 0.86 : 0.1), WALK - 2, 8, seed + 13);
}

// what stands in the court against the back walls: the barracks door with its chimney, the stair and the well
function barracks(g, du) {
  const F = faceV(-IN);
  g.box(du + 0.5, -IN, du + 0.72, -IN + 0.22, 0, 41, STONE);
  g.box(du + 0.46, -IN - 0.04, du + 0.76, -IN + 0.26, 41, 2, STONE);
  g.arch(F, du, 0, 0.44, 16);
  g.poly([[du - 0.45, -IN, 22], [du + 0.45, -IN, 22], [du + 0.45, -IN + 0.4, 17], [du - 0.45, -IN + 0.4, 17]], G50);
  g.line([du - 0.45, -IN + 0.4, 17], [du + 0.45, -IN + 0.4, 17], PAPER);
  g.line([du - 0.45, -IN, 22], [du + 0.45, -IN, 22], INK);
}
function stairAndWell(g, wv) {
  for (let k = 0; k < 6; k++) g.box(-IN, -0.85 + k * 0.22, -IN + 0.3, -0.85 + (k + 1) * 0.22, 0, WALK - 4 - k * 4, STONE, 1);
  const u = -2.2;
  g.cyl(u, wv, 0.2, 0, 5);
  const p = g.S(u, wv, 5);
  g.px(p[0] - 5, p[1] - 11, 1, 11, PAPER);
  g.px(p[0] + 4, p[1] - 11, 1, 11, PAPER);
  g.px(p[0] - 6, p[1] - 13, 12, 2, PAPER);
}

// ----------------------------------------------------------------- gatehouse

const ARCH = {
  point: [[-0.55, 0], [-0.55, 18], [-0.29, 25.5], [0, 30], [0.29, 25.5], [0.55, 18], [0.55, 0]],
  round: [[-0.55, 0], [-0.55, 16], [-0.46, 22], [-0.27, 26.5], [0, 28], [0.27, 26.5], [0.46, 22], [0.55, 16], [0.55, 0]],
  slant: [[-0.6, 0], [-0.4, 28], [0.4, 28], [0.6, 0]],
};
/** The front of a gatehouse: a lit face from uL to uR, zTop high, with the archway left open (not painted). */
function archFace(g, vf, uL, uR, zTop, arch) {
  const F = faceV(vf);
  g.fpoly(F, [[uL, 0], [arch[0][0], 0], [arch[0][0], zTop], [uL, zTop]], PAPER);
  const end = arch[arch.length - 1][0];
  g.fpoly(F, [[end, 0], [uR, 0], [uR, zTop], [end, zTop]], PAPER);
  for (let k = 1; k < arch.length; k++) {
    const p = arch[k - 1], q = arch[k];
    if (q[0] - p[0] > 1e-6) g.fpoly(F, [[p[0], p[1]], [q[0], q[1]], [q[0], zTop], [p[0], zTop]], PAPER);
  }
  // the face stays clean so the archway is the one black shape on it; a black line under the top edge
  g.fline(F, uL, zTop, uR, zTop, INK);
}
/** The grille. down: bars to the sill with a row of points; up: only its points show under the crown of the arch. */
function paintPortcullis(g, vf, arch, down) {
  const F = faceV(vf);
  const top = (u) => {
    for (let k = 1; k < arch.length; k++) {
      const p = arch[k - 1], q = arch[k];
      if (u >= p[0] && u <= q[0] && q[0] > p[0]) return lerp(p[1], q[1], (u - p[0]) / (q[0] - p[0]));
    }
    return 0;
  };
  const lo = down ? 0 : 23;
  let x0 = null;
  for (let u = arch[0][0] + 0.02; u < arch[arch.length - 1][0]; u += 1 / g.H) {
    const p = g.S(...F.at(u, lo)), zt = top(u), x = Math.round(p[0]);
    if (x === x0 || zt <= lo + 1) continue;
    x0 = x;
    const tall = Math.round(zt - lo) - 1;
    if (x % 4 === 0) g.px(x, p[1] - tall, 1, tall + (down ? 0 : 1), PAPER);
    else if (down) for (let z = 5; z < zt - 1; z += 6) g.px(x, p[1] - z, 1, 1, PAPER);
  }
}

// ------------------------------------------------------------------- designs
//
// A design is the set of shapes that differ: tower(g, r, stage, look),
// gate { vf, key, arch, front(g, stage), masts, torches }, keep { rect,
// pieces(ks), mast, king, ruin(g) }, wall(g, face, a, b, seg), ruin bits.

const slitsOn = (g, r, zs) => {
  const fl = faceV(r[3]), fr = faceU(r[2]);
  for (const z of zs) {
    g.slit(fl, (r[0] + r[2]) / 2, z, 8);
    g.slit(fr, (r[1] + r[3]) / 2, z, 8);
  }
};
function squareStump(g, r, stage, seed, hi = 42) {
  if (stage === 1) {
    brokenTower(g, r, hi, hi - 21, seed);
    crack(g, faceV(r[3]), r[0] + 0.25, hi - 16, 6, seed);
    crack(g, faceU(r[2]), r[1] + 0.7, hi - 24, 6, seed + 2);
    g.slit(faceV(r[3]), r[0] + 0.85, 9, 7);
    rubble(g, 4, seed + 1, (p, q) => [r[0] - 0.1 + 1.3 * p, r[3] + 0.05 + 0.4 * q]);
  } else {
    brokenTower(g, r, 14, 3, seed + 7);
    rubble(g, 7, seed, (p, q) => [r[0] - 0.2 + 1.4 * p, r[3] + 0.05 + 0.5 * q]);
  }
}

/** a: the square fort */
const A = {
  name: 'square fort',
  lampFoot: 51,
  tower(g, r, stage, look) {
    if (stage >= 1) return squareStump(g, r, stage, 3);
    g.box(...r, 0, 46);
    mortar(g, faceV(r[3]), r[0], r[2], 2, 46, 17 + r[0] * 3);
    slitsOn(g, r, [14, 32]);
    const R = grow(r, 0.1);
    g.box(...R, 46, 5);
    g.fline(faceV(R[3]), R[0], 47, R[2], 47, INK, 2, 2);
    g.fline(faceU(R[2]), R[1], 47, R[3], 47, INK, 2, 2);
    merlons(g, R, 51);
    if (stage > 0) crack(g, faceV(r[3]), r[0] + 0.5, 44, 16, 4);
  },
  wall(g, F, a, b) {
    // a buttress in the middle of each piece, stepped once
    const m = (a + b) / 2;
    const r = F.lit ? [m - 0.13, W, m + 0.13, W + 0.16] : [W, m - 0.13, W + 0.16, m + 0.13];
    g.box(...r, 0, 15);
    g.box(...(F.lit ? [m - 0.13, W, m + 0.13, W + 0.09] : [W, m - 0.13, W + 0.09, m + 0.13]), 15, 6);
    g.slit(F, a + (b - a) * 0.22, 14);
    g.slit(F, a + (b - a) * 0.8, 14);
  },
  gate: {
    vf: 3.72, key: 3.67, arch: ARCH.point,
    masts: [[-0.87, 3.3, 52], [0.87, 3.3, 52]],
    torches: [[-0.87, 3.72, 17], [0.87, 3.72, 17]],
    flank(g, u0, u1, tall) {
      const vf = this.vf, r = [u0, IN - 0.1, u1, vf];
      if (!tall) return brokenShaft(g, r, [12, 8, 5]);
      g.box(...r, 0, tall);
      g.slit(faceV(vf), (u0 + u1) / 2, 30, 8);
      if (tall > 40) merlons(g, r, tall, 'ne nw sw se', 5);
      else crack(g, faceV(vf), u0 + 0.2, tall, 10, 21);
    },
    left(g, stage) { this.flank(g, -GATE_HALF, -0.64, stage ? 37 : 47); },
    front(g, stage) {
      const vf = this.vf, top = stage === 2 ? 35 : 40;
      g.poly([[-0.64, IN, top], [0.64, IN, top], [0.64, vf, top], [-0.64, vf, top]], PAPER);
      archFace(g, vf, -0.64, 0.64, top, this.arch);
      if (stage === 0) {
        merlons(g, [-0.64, IN, 0.64, vf], top, 'sw', 5);
        g.fpoly(faceV(vf), [[0, 32], [0.1, 35], [0, 38], [-0.1, 35]], INK);
      } else crack(g, faceV(vf), 0.3, top, 31, 8);
      this.flank(g, 0.64, GATE_HALF, stage === 2 ? 0 : 47);
      if (stage === 2) rubble(g, 6, 77, (p, q) => [0.5 + 0.8 * p, 3.9 + 0.4 * q]);
    },
  },
  keep: {
    rect: [-0.9, -0.9, 0.7, 0.7],
    mast: [-0.6, -0.6, 91, 20],
    king: [-0.1, 0.84, 50],
    pieces(ks) {
      return [{ id: `keep${ks}`, key: -0.2, paint: (g) => {
        const r = this.rect, fl = faceV(r[3]), fr = faceU(r[2]);
        g.box(...r, 0, 78);
        mortar(g, fl, r[0], r[2], 4, 76, 11);
        g.slit(fl, -0.6, 28, 8); g.slit(fl, 0.4, 28, 8); g.slit(fl, -0.55, 64, 7); g.slit(fl, 0.35, 64, 7);
        g.slit(fr, -0.1, 30, 8); g.slit(fr, -0.5, 60, 8); g.slit(fr, 0.3, 60, 8);
        g.arch(fl, -0.1, 50, 0.4, 13);
        balcony(g, -0.5, 0.3, r[3], 0.28, 50);
        const R = grow(r, 0.12);
        g.box(...R, 78, 6);
        g.fline(faceV(R[3]), R[0], 79, R[2], 79, INK, 2, 2);
        g.fline(faceU(R[2]), R[1], 79, R[3], 79, INK, 2, 2);
        merlons(g, R, 84, 'ne nw sw se', 5, ks >= 2 ? (e, i) => !(e === 'se' && i < 2) && !(e === 'sw' && i === 2) : null);
        g.box(-0.9, -0.9, -0.3, -0.3, 84, ks === 3 ? 3 : 7);
        if (ks >= 2) crack(g, fl, 0.2, 77, 42, 31);
        if (ks === 3) { crack(g, fr, 0.1, 77, 36, 33); crack(g, fl, -0.5, 77, 58, 35); }
      } }];
    },
    ruin(g) {
      // the slender keep's back corner still stands, three storeys of it, with a window to the sky
      shellWall(g, 'u', -0.9, 0.7, -0.9, -0.55, [46, 41, 44, 27, 12]);
      hole(g, faceV(-0.55), -0.42, 26); hole(g, faceV(-0.55), -0.42, 8, 0.26, 9);
      shellWall(g, 'v', -0.55, 0.7, -0.9, -0.55, [33, 20, 9, 5]);
      rubble(g, 9, 301, (p, q) => [-0.5 + 1.1 * p, -0.4 + 1.0 * q], RUIN);
      beams(g, [[-0.4, 0.5, 3, 0.5, -0.5, 20], [0.6, 0.3, 2, -0.3, 0.2, 5]]);
    },
  },
};

/** b: round towers */
const B = {
  name: 'round towers',
  lampFoot: 58,
  tower(g, r, stage, look) {
    const u = (r[0] + r[2]) / 2, v = (r[1] + r[3]) / 2, R = 0.7;
    if (stage === 1) {
      g.cyl(u, v, R, 0, 24);
      g.jag(u, v, R, 24, 19, 3);
      g.hoop(u, v, R, 3);
      const q = g.S(u - 0.5, v + 0.5, 0);
      g.sline(q[0] + 3, q[1] - 27, q[0] + 6, q[1] - 9, INK, 3, 1);
      rubble(g, 4, 6, (a, b) => [r[0] - 0.1 + 1.3 * a, r[3] + 0.05 + 0.4 * b]);
      return;
    }
    if (stage === 2) {
      g.cyl(u, v, R, 0, 7);
      g.jag(u, v, R, 7, 7, 4);
      rubble(g, 7, 5, (p, q) => [r[0] - 0.2 + 1.4 * p, r[3] + 0.05 + 0.5 * q]);
      return;
    }
    g.cyl(u, v, R, 0, 44);
    g.hoop(u, v, R, 38);
    g.hoop(u, v, R, 3);
    const p = g.S(u - 0.5, v + 0.5, 0);
    g.px(p[0] - 1, p[1] - 30, 2, 8, INK);
    g.px(p[0] + 17, p[1] - 30, 2, 8, INK);
    g.cone(u, v, 0.86, 44, look ? 14 : 18);
    if (stage > 0) g.sline(p[0] + 4, p[1] - 36, p[0] + 7, p[1] - 14, INK, 3, 1);
  },
  wall(g, F, a, b) {
    // a string course and cross slits
    g.fline(F, a, 21, b, 21, INK, F.lit ? 0 : 2, F.lit ? 0 : 1);
    for (const k of [0.25, 0.75]) {
      const s = a + (b - a) * k, p = g.S(...F.at(s, 16));
      g.slit(F, s, 9, 8);
      g.px(p[0] - 2, p[1] + 3, 4, 1, INK);
    }
  },
  gate: {
    vf: W, key: 3.45, arch: ARCH.round,
    masts: [[-0.9, 3.17, 56], [0.9, 3.17, 56]],
    torches: [[-0.3, 3.5, 34], [0.3, 3.5, 34]],
    drum(g, u, stage, whole) {
      if (!whole) { g.cyl(u, 3.17, 0.44, 0, 10); return; }
      g.cyl(u, 3.17, 0.44, 0, stage ? 35 : 43);
      g.hoop(u, 3.17, 0.44, 31);
      if (!stage) g.cone(u, 3.17, 0.56, 43, 13);
    },
    left(g, stage) { this.drum(g, -0.9, stage, true); },
    front(g, stage) {
      const top = stage === 2 ? 33 : 38;
      g.poly([[-0.64, IN, top], [0.64, IN, top], [0.64, W, top], [-0.64, W, top]], PAPER);
      archFace(g, W, -0.64, 0.64, top, this.arch);
      if (stage === 0) merlons(g, [-0.64, IN, 0.64, W], top, 'sw', 5);
      else crack(g, faceV(W), -0.3, top, 30, 8);
      this.drum(g, 0.9, stage, stage < 2);
      if (stage === 2) rubble(g, 6, 78, (p, q) => [0.5 + 0.8 * p, 3.8 + 0.5 * q]);
    },
  },
  keep: {
    rect: [-1.25, -1.25, 1.05, 1.05],
    mast: [-0.1, -0.1, 95, 18],
    king: [-0.1, 1.2, 50],
    pieces(ks) {
      return [{ id: `keep${ks}`, key: -0.2, paint: (g) => {
        const u = -0.1, v = -0.1;
        g.cyl(u, v, 1.15, 0, 66);
        g.hoop(u, v, 1.15, 40);
        const c = g.S(u, v, 0);
        for (const [dx, z] of [[-18, 24], [-18, 58], [-6, 30], [10, 26], [16, 54]]) g.px(c[0] + dx, c[1] - z + 6, 2, 8, INK);
        // the door to the balcony, on the lit flank
        g.px(c[0] - 15, c[1] - 53, 6, 14, INK);
        g.px(c[0] - 14, c[1] - 55, 4, 2, INK);
        balcony(g, -0.55, 0.35, 1.02, 0.34, 50);
        g.cyl(u, v, 1.28, 66, 72);
        g.hoop(u, v, 1.28, 66.5, INK, 2, 2);
        // battlements round the gallery: teeth on the rim, far ones first
        const teeth = [];
        for (let k = 0; k < 16; k++) {
          const a = (k + 0.5) * Math.PI / 8;
          if (ks >= 2 && (k === 14 || k === 15 || k === 0 || (ks === 3 && k < 4))) continue;
          teeth.push(g.S(u + 1.24 * Math.cos(a), v + 1.24 * Math.sin(a), 72));
        }
        teeth.sort((p, q) => p[1] - q[1]);
        for (const p of teeth) { g.px(p[0] - 2, p[1] - 6, 5, 6, INK); g.px(p[0] - 1, p[1] - 5, 3, 5, PAPER); }
        g.cyl(u, v, 0.72, 72, 80);
        if (ks === 3) g.cone(u - 0.2, v - 0.2, 0.5, 80, 8);
        else g.cone(u, v, 0.92, 80, 15);
        if (ks >= 2) g.sline(c[0] - 9, c[1] - 62, c[0] - 4, c[1] - 30, INK, 4, 1);
        if (ks === 3) g.sline(c[0] + 8, c[1] - 60, c[0] + 12, c[1] - 34, INK, 4, 1, 2);
      } }];
    },
    ruin(g) {
      // the drum is a broken ring; a shard of its wall stands at the back
      g.cyl(-0.55, -0.55, 0.55, 0, 30, [0.375, 1, 0.25, 0.125]);
      g.jag(-0.55, -0.55, 0.55, 30, 17, 9);
      const c = g.S(-0.55, -0.55, 0);
      g.px(c[0] - 5, c[1] - 22, 3, 9, INK);
      g.cyl(-0.1, -0.1, 1.15, 0, 9, [0, 1, 0.25, 0.125]);
      g.jag(-0.1, -0.1, 1.15, 9, 9, 5);
      rubble(g, 8, 302, (p, q) => [-0.4 + 1.0 * p, 0.2 + 0.7 * q], RUIN);
      beams(g, [[-0.2, 0.6, 3, 0.5, -0.3, 19]]);
    },
  },
};

/** c: the hall and the barbican */
const C = {
  name: 'hall and barbican',
  lampFoot: 57,
  tower(g, r, stage, look) {
    if (stage >= 1) {
      squareStump(g, r, stage, 6, 36);
      if (stage === 1) {
        // what is left of the hoarding: two charred posts
        const p = g.S(r[0] + 0.2, r[3], 37);
        g.px(p[0], p[1] - 7, 1, 7, PAPER);
        g.px(p[0] + 9, p[1] - 1, 1, 6, PAPER);
      }
      return;
    }
    g.box(...r, 0, 36);
    mortar(g, faceV(r[3]), r[0], r[2], 2, 36, 23 + r[0] * 3);
    slitsOn(g, r, [16]);
    const R = grow(r, 0.1);
    g.box(...R, 36, 7);
    // a timber hoarding: planks and a dark slot to shoot from
    const fl = faceV(R[3]), fr = faceU(R[2]);
    for (let s = R[0] + 0.2; s < R[2] - 0.05; s += 0.2) g.fline(fl, s, 37, s, 42, INK);
    g.fline(fl, R[0] + 0.1, 40, R[2] - 0.1, 40, INK, 3, 1);
    g.fline(fr, R[1] + 0.1, 40, R[3] - 0.1, 40, INK, 3, 1);
    g.pyr(grow(R, 0.08), 43, look ? 14 : 18);
    if (stage > 0) crack(g, faceV(r[3]), r[0] + 0.5, 35, 14, 4);
  },
  wall(g, F, a, b) {
    // a row of putlog holes and two short buttresses
    g.fline(F, a + 0.1, 23, b - 0.1, 23, INK, 1, 5);
    for (const k of [0.3, 0.72]) {
      const m = a + (b - a) * k;
      g.box(...(F.lit ? [m - 0.1, W, m + 0.1, W + 0.14] : [W, m - 0.1, W + 0.14, m + 0.1]), 0, 12);
    }
    g.slit(F, (a + b) / 2, 12);
  },
  gate: {
    vf: 4.15, key: 4.1, arch: ARCH.point,
    masts: [[-0.82, 4.0, 52], [0.82, 4.0, 52]],
    torches: [[-0.83, 4.15, 20], [0.83, 4.15, 20]],
    turret(g, u0, u1, stage, whole) {
      const r = [u0, 3.85, u1, this.vf];
      if (!whole) { g.box(...r, 0, 9); return; }
      g.box(...r, 0, stage ? 36 : 44);
      if (!stage) g.pyr(grow(r, 0.06), 44, 9);
    },
    left(g, stage) { this.turret(g, -0.98, -0.7, stage, true); },
    front(g, stage) {
      const vf = this.vf;
      const top = stage === 2 ? 31 : 38;
      g.poly([[-0.7, IN, top], [0.7, IN, top], [0.7, vf, top], [-0.7, vf, top]], PAPER);
      g.poly([[0.7, IN, 0], [0.7, vf, 0], [0.7, vf, top], [0.7, IN, top]], G25);
      archFace(g, vf, -0.7, 0.7, top, this.arch);
      if (stage === 0) {
        // a roof with its gable to the front
        const rl = [-0.78, vf, 38], rr = [0.78, vf, 38], ra = [0, vf, 50];
        g.ipoly([[0.78, IN, 38], [0.78, vf, 38], ra, [0, IN, 50]], G25);
        g.line([0.78, vf, 38], ra, PAPER);
        g.ipoly([rl, rr, ra], PAPER);
        g.fline(faceV(vf), -0.3, 42.5, 0.3, 42.5, INK);
        g.slit(faceV(vf), 0, 40, 5);
      } else crack(g, faceV(vf), 0.35, top, 29, 8);
      this.turret(g, 0.7, 0.98, stage, stage < 2);
      if (stage === 2) rubble(g, 6, 79, (p, q) => [0.5 + 0.8 * p, 4.2 + 0.4 * q]);
    },
  },
  keep: {
    rect: [-1.5, -1.0, 1.5, 0.4],
    mast: [-1.05, -0.55, 90, 16],
    king: [0.3, 0.93, 36],
    hall(g, ua, ub, ks, gable) {
      g.box(ua, -1.0, ub, 0.4, 0, 46);
      const fl = faceV(0.4);
      for (let s = ua + 0.28; s < ub - 0.15; s += 0.5) if (s < -0.25 || s > 0.85) g.arch(fl, s, 20, 0.2, 18);
      if (gable) {
        g.fpoly(faceU(ub), [[-1.0, 46], [0.4, 46], [-0.3, 70]], G25);
        g.fline(faceU(ub), 0.4, 46, -0.3, 70, PAPER);
        g.slit(faceU(ub), -0.3, 48, 9);
      }
      const o = gable ? 0.1 : 0;
      g.poly([[ua, 0.5, 44], [ub + o, 0.5, 44], [ub + o, -0.3, 70], [ua, -0.3, 70]], PAPER);
      for (const k of [0.2, 0.4, 0.6, 0.8]) g.line([ua, lerp(0.5, -0.3, k), lerp(44, 70, k)], [ub + o, lerp(0.5, -0.3, k), lerp(44, 70, k)], INK);
      g.line([ua, 0.5, 44], [ub + o, 0.5, 44], INK);
      g.line([ua, 0.5, 43], [ub + o, 0.5, 43], INK);
      if (ks >= 2 && gable) {
        // a hole burnt through the roof
        g.poly([[0.5, 0.25, 52], [1.0, 0.25, 52], [0.9, -0.1, 63.5], [0.6, -0.1, 63.5]], INK);
      }
      if (ks === 3 && !gable) g.poly([[-0.5, 0.3, 50.5], [-0.1, 0.3, 50.5], [-0.15, -0.2, 67], [-0.4, -0.2, 67]], INK);
    },
    pieces(ks) {
      return [
        { id: `keepL${ks}`, key: -1.1, paint: (g) => {
          const r = [-1.5, -1.0, -0.6, -0.1];
          g.box(...r, 0, 74);
          g.slit(faceV(r[3]), -1.05, 64, 7);
          g.slit(faceU(r[2]), -0.55, 62, 7);
          const R = grow(r, 0.08);
          g.box(...R, 74, 5);
          if (ks === 3) g.box(R[0], R[3] - 0.5, R[0] + 0.5, R[3], 79, 3);
          else g.pyr(grow(R, 0.06), 79, 11);
          this.hall(g, -1.5, 0, ks, false);
          if (ks >= 2) crack(g, faceV(r[3]), -1.2, 73, 62, 41);
        } },
        { id: `keepR${ks}`, key: 0.45, paint: (g) => {
          g.box(1.05, -0.45, 1.3, -0.2, 58, 18);
          g.box(1.02, -0.48, 1.33, -0.17, 76, 2);
          this.hall(g, 0, 1.5, ks, true);
        } },
        { id: 'keepP', key: 0.75, paint: (g) => {
          // the porch: a gabled bay with the king's balcony
          g.box(-0.1, 0.4, 0.7, 0.8, 0, 52);
          const F = faceV(0.8);
          g.arch(F, 0.3, 36, 0.36, 13);
          g.ipoly([[0.74, 0.4, 52], [0.74, 0.8, 52], [0.3, 0.8, 62], [0.3, 0.4, 62]], G25);
          g.line([0.74, 0.8, 52], [0.3, 0.8, 62], PAPER);
          g.ipoly([[-0.14, 0.8, 52], [0.74, 0.8, 52], [0.3, 0.8, 62]], PAPER);
          g.fline(F, -0.14, 52, 0.74, 52, INK);
          g.slit(F, 0.3, 53, 4);
          balcony(g, -0.2, 0.8, 0.8, 0.26, 36);
        } },
      ];
    },
    ruin(g) {
      // the stair tower's stump, the hall's back wall with its windows empty, and one gable end
      shellWall(g, 'u', -1.5, -0.6, -1.0, -0.6, [40, 44, 31]);
      hole(g, faceV(-0.6), -1.05, 22);
      shellWall(g, 'u', -0.6, 1.5, -1.0, -0.8, [22, 26, 9, 4, 17, 24, 28]);
      for (const sx of [-0.3, 1.05]) hole(g, faceV(-0.8), sx, 9, 0.22, 10);
      g.ipoly([[1.5, -1.0, 0], [1.5, 0.4, 0], [1.5, 0.4, 16], [1.5, -0.3, 38], [1.5, -1.0, 16]], G25);
      g.line([1.5, 0.4, 16], [1.5, -0.3, 38], PAPER);
      g.line([1.5, 0.4, 0], [1.5, 0.4, 16], PAPER);
      g.fpoly(faceU(1.5), [[-0.42, 14], [-0.42, 22], [-0.3, 26], [-0.18, 22], [-0.18, 14]], INK);
      shellWall(g, 'u', -1.5, 0.3, 0.2, 0.4, [9, 0, 5, 7, 0, 4]);
      rubble(g, 9, 303, (p, q) => [-0.9 + 2.0 * p, -0.5 + 0.6 * q], RUIN);
      beams(g, [[0.2, 0.2, 3, 1.3, -0.7, 22], [-0.8, 0.1, 3, 0.1, -0.2, 6]]);
    },
  },
};

/** d: the stepped citadel */
const D = {
  name: 'stepped citadel',
  lampFoot: 47,
  tower(g, r, stage, look) {
    // an open bastion: a foot that splays out into the ditch, a short straight shaft, no roof and no
    // battlements, only a horn on each corner and the dark of its open top between them
    const base = grow(r, 0.16), top = r;
    if (stage === 1) {
      g.frustum(base, r, 0, 18);
      brokenTower(g, grow(r, -0.03), 41, 22, 9);
      crack(g, faceV(r[3] - 0.03), r[0] + 0.3, 28, 8, 12);
      rubble(g, 4, 10, (p, q) => [r[0] - 0.1 + 1.3 * p, r[3] + 0.12 + 0.4 * q]);
      return;
    }
    if (stage === 2) {
      // the splayed foot outlasts the shaft: a low, ragged ring of it, the inside open and dark
      g.frustum(base, grow(r, 0.06), 0, 8, [0, 1, 0.25]);
      brokenTower(g, grow(r, -0.12), 15, 4, 17);
      rubble(g, 6, 7, (p, q) => [r[0] - 0.2 + 1.4 * p, r[3] + 0.1 + 0.45 * q]);
      return;
    }
    g.frustum(base, r, 0, 18);
    g.box(...r, 18, 28);
    g.line([r[0], r[3], 18], [r[2], r[3], 18], INK);
    g.line([r[2], r[3], 18], [r[2], r[1], 18], INK, 2, 1);
    g.line([r[0], r[3], 40], [r[2], r[3], 40], INK, 3, 2);
    g.slit(faceV(r[3]), (r[0] + r[2]) / 2, 24, 9);
    g.slit(faceU(r[2]), (r[1] + r[3]) / 2, 24, 9);
    // the open top
    const o = grow(top, -0.2);
    g.poly([[o[0], o[1], 46], [o[2], o[1], 46], [o[2], o[3], 46], [o[0], o[3], 46]], INK);
    // horns on the corners, far ones first
    const hz = 46, w = 0.3;
    for (const [u, v] of [[top[0], top[1]], [top[2] - w, top[1]], [top[0], top[3] - w], [top[2] - w, top[3] - w]]) {
      g.box(u, v, u + w, v + w, hz, 7);
      g.box(u + 0.07, v + 0.07, u + w - 0.07, v + w - 0.07, hz + 7, 3);
    }
    if (stage > 0) crack(g, faceV(r[3]), r[0] + 0.5, 44, 20, 4);
  },
  wall(g, F, a, b, seg) {
    // the wall stands on living rock: a scarp of grey crags along its foot, eight to ten pixels high
    const n = Math.round((b - a) / 0.3);
    for (let k = 0; k < n; k++) {
      const s = a + ((b - a) * k) / n, h = 5 + Math.round(6 * hash2(k, seg.key * 10) ** 1.5), w = (b - a) / n + 0.02, o = 0.14 + 0.2 * hash2(k + 9, seg.key * 10);
      g.box(...(F.lit ? [s, W, s + w, W + o] : [W, s, W + o, s + w]), 0, h, ROCK);
    }
    g.slit(F, a + (b - a) * 0.3, 17);
    g.slit(F, a + (b - a) * 0.72, 17);
  },
  gate: {
    vf: 3.72, key: 3.67, arch: ARCH.slant,
    masts: [[-0.88, 3.4, 47], [0.88, 3.4, 47]],
    torches: [[-0.88, 3.72, 14], [0.88, 3.72, 14]],
    shoulder(g, u0, u1, tall) {
      const vf = this.vf, r = [u0, IN, u1, vf];
      if (!tall) return brokenShaft(g, r, [11, 7, 4]);
      g.box(...r, 0, tall);
      g.slit(faceV(vf), (u0 + u1) / 2, 24, 7);
      if (tall >= 40) for (const u of [u0, u1 - 0.2]) g.box(u, vf - 0.2, u + 0.2, vf, tall, 7);
    },
    left(g, stage) { this.shoulder(g, -GATE_HALF, -0.66, stage ? 34 : 40); },
    front(g, stage) {
      const vf = this.vf, top = stage === 2 ? 34 : 46;
      g.poly([[-0.66, IN, top], [0.66, IN, top], [0.66, vf, top], [-0.66, vf, top]], PAPER);
      archFace(g, vf, -0.66, 0.66, top, this.arch);
      if (stage === 0) {
        g.box(-0.36, 3.1, 0.36, vf, 46, 6);
        g.fline(faceV(vf), -0.5, 37, 0.5, 37, INK, 3, 2);
      } else crack(g, faceV(vf), 0.2, top, 30, 8);
      this.shoulder(g, 0.66, GATE_HALF, stage === 2 ? 0 : 40);
      if (stage === 2) rubble(g, 6, 80, (p, q) => [0.5 + 0.8 * p, 3.9 + 0.4 * q]);
    },
  },
  keep: {
    rect: [-1.3, -1.3, 1.1, 1.1],
    mast: [-0.1, -0.1, 94, 18],
    king: [-0.2, 0.88, 36],
    pieces(ks) {
      return [{ id: `keep${ks}`, key: -0.2, paint: (g) => {
        // three steps, each set back by a third of a tile or more and each with its own battlements:
        // a stair of three white shoulders against the sky, which no other castle has
        const tier = (r, z0, z1, drop) => {
          g.box(...r, z0, z1 - z0);
          g.fline(faceV(r[3]), r[0], z1 - 4, r[2], z1 - 4, INK, 3, 1);
          g.fline(faceU(r[2]), r[1], z1 - 4, r[3], z1 - 4, PAPER, 2, 2);
          merlons(g, r, z1, 'ne nw sw se', 5, drop);
        };
        const r1 = this.rect, r2 = [-0.85, -0.85, 0.65, 0.65], r3 = [-0.47, -0.47, 0.27, 0.27];
        g.frustum(grow(r1, 0.1), r1, 0, 10, ROCK);
        tier(r1, 0, 36, ks >= 2 ? (e, i) => !(e === 'se' && i > 2) : null);
        tier(r2, 36, 62, ks >= 2 ? (e, i) => !(e === 'sw' && i < 2) : null);
        g.arch(faceV(r2[3]), -0.2, 36, 0.36, 13);
        g.slit(faceU(r2[2]), -0.15, 45, 8);
        g.slit(faceV(r1[3]), -0.85, 15, 8); g.slit(faceV(r1[3]), 0.65, 15, 8);
        g.slit(faceU(r1[2]), -0.7, 15, 8); g.slit(faceU(r1[2]), 0.5, 15, 8);
        if (ks === 3) {
          g.box(r3[0], r3[1], -0.05, r3[3], 62, 15);
          g.box(-0.05, r3[1], r3[2], r3[3], 62, 7);
        } else {
          tier(r3, 62, 86, null);
          g.slit(faceV(r3[3]), -0.1, 69, 8);
          g.box(-0.3, -0.3, 0.1, 0.1, 86, 8);
        }
        if (ks >= 2) crack(g, faceV(r2[3]), 0.3, 60, 40, 51);
      } }];
    },
    ruin(g) {
      // the lowest step still stands as a platform; of the second only two broken walls, of the third nothing
      g.rbox(-1.3, -1.3, 1.1, 1.1, 0, 13);
      for (const [a, b, c, d, h] of [[-0.85, -0.85, 0.65, -0.55, 30], [-0.85, -0.55, -0.55, 0.1, 21], [0.2, -0.85, 0.65, -0.55, 12], [-0.85, 0.1, -0.55, 0.65, 9]]) g.rbox(a, b, c, d, 13, h);
      g.rbox(-0.85, -0.85, -0.3, -0.55, 43, 9);
      hole(g, faceV(-0.55), -0.2, 22, 0.26, 12);
      rubble(g, 7, 304, (p, q) => [-0.4 + 1.0 * p, -0.3 + 0.8 * q], RUIN);
      beams(g, [[0.5, 0.5, 14, -0.3, -0.4, 33]]);
    },
  },
};

/** The four designs by the letter board.js gives each castle. */
export const DESIGNS = Object.freeze({ a: A, b: B, c: C, d: D });

// barracks door (along the ne wall) and well (along the nw wall), put where the keep leaves them in sight
function yard(design) {
  const [u0, v0, u1, v1] = design.keep.rect;
  return { door: Math.min(0.2, u1 - v0 - IN + 0.42), well: Math.min(0.42, Math.max(-0.5, -2.2 - (u0 - v1) + 0.4)) };
}

// --------------------------------------------------------------------- model

/** The pieces of one castle in one state: [{ id, key, paint(g) }] and what moves: [{ key, draw(g, live) }]. */
function buildModel(castle, sig) {
  const design = DESIGNS[castle.design];
  const pieces = [], moving = [];
  const P = (id, key, paint) => pieces.push({ id, key, paint });
  const { dmg, ks } = sig;
  const yd = yard(design);

  if (!sig.alive) {
    // Burnt out. Not a ground plan: a skyline. Every wall is down to stubs of a different height,
    // pale where they face the light and sooty on top; the lookout's tower is a tall broken stump
    // with its mast bent over and the lamp's ring hanging open; the other towers are low; the keep
    // is a shell with holes for windows; charred beams lie across the rubble. Two columns of smoke.
    P('r:bastion', KEY.bastion, (g) => shellWall(g, 'u', -3.6, -E, -3.6, -E, [13, 7, 10]));
    for (const seg of SEGS) {
      P(`r:${seg.id}`, seg.key, (g) => {
        const F = FRAME[seg.face], L = seg.b - seg.a, front = seg.rank !== undefined;
        const turn = Math.floor(hash2(seg.key * 10, seg.face.charCodeAt(0)) * 6);
        const base = front ? [16, 9, 0, 0, 4, 11] : [11, 6, 0, 8, 0, 13];
        for (let k = 0; k < 6; k++) {
          const h = base[(k + turn) % 6];
          if (!h) continue;
          const p = F(seg.a + (k * L) / 6, 0), q = F(seg.a + ((k + 1) * L) / 6, T);
          g.rbox(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1]), 0, h);
        }
        if (front) rubble(g, 5, seg.key * 7, (p, q) => F(seg.a + L * p, -0.15 - 0.7 * q).map((c) => c - 0.1));
      });
    }
    for (const tw of TOWERS) {
      const r = cornerRect(tw.su, tw.sv);
      P(`r:t${tw.id}`, tw.key, (g) => {
        // the lookout's tower is the tallest thing left standing; the others are stumps
        design.tower(g, r, tw.look ? 1 : 2, !!tw.look);
        if (tw.look) {
          // the lamp's mast, bent over, and the lamp's ring hanging from it, open
          const p = g.S((r[0] + r[2]) / 2, (r[1] + r[3]) / 2, 26);
          g.sline(p[0] - 1, p[1], p[0] + 2, p[1] - 13, INK, 0, 0, 4);
          g.sline(p[0], p[1], p[0] + 3, p[1] - 13, PAPER, 0, 0, 2);
          g.sline(p[0] + 3, p[1] - 13, p[0] + 9, p[1] - 17, INK, 0, 0, 3);
          g.sline(p[0] + 3, p[1] - 14, p[0] + 9, p[1] - 18, PAPER, 0, 0, 2);
          g.disc(p[0] + 12, p[1] - 12, 6, INK);
          LAMP_RING.forEach(([a, b], k) => { if (k % 9 < 6) g.px(p[0] + 12 + Math.round(a * 0.7), p[1] - 12 + Math.round(b * 0.7), 1, 1, PAPER); });
        }
      });
    }
    P('r:gate', design.gate.key, (g) => {
      const vf = design.gate.vf;
      shellWall(g, 'u', -GATE_HALF, -0.55, IN, vf, [26, 19, 13]);
      shellWall(g, 'u', 0.55, GATE_HALF, IN, vf, [5, 11, 7]);
      rubble(g, 6, 91, (p, q) => [-0.6 + 1.2 * p, vf - 0.3 + 0.8 * q]);
      beams(g, [[-0.5, vf + 0.1, 2, 0.6, vf - 0.1, 9]]);
    });
    P('r:keep', design.keep.rect[0] + design.keep.rect[3], (g) => design.keep.ruin(g));
    // (the keep's smoke comes out over the top of its shell, so the whole column stands against the dark)
    const smokeAt = [[design.keep.rect[0] + 0.6, design.keep.rect[1] + 0.7, 36, 46], [E + 0.5, -E - 0.4, 12, 30]];
    moving.push({ key: 0.5, draw: (g, live) => smokeAt.forEach(([u, v, z, rise], k) => plume(g, g.S(u, v, z), live.t + k * 1.7, rise)) });
    return { pieces, moving };
  }

  P('bastion', KEY.bastion, (g) => {
    const r = [-3.6, -3.6, -E, -E];
    g.box(...r, 0, WALK + 4);
    merlons(g, r, WALK + 4, dmg >= 0.6 ? 'nw' : 'ne nw');
  });
  for (const seg of SEGS) {
    const stage = segStage(seg, dmg);
    const extra = seg.id === 'ne1' ? (g) => barracks(g, yd.door) : seg.id === 'nw1' ? (g) => stairAndWell(g, yd.well) : null;
    P(`${seg.id}:${stage}`, seg.key, (g) => paintWall(g, design, extra ? { ...seg, extra } : seg, stage));
  }
  for (const tw of TOWERS) {
    const stage = towerStage(tw, dmg), r = cornerRect(tw.su, tw.sv);
    P(`t${tw.id}:${stage}`, tw.key, (g) => design.tower(g, r, stage, !!tw.look));
  }
  const gate = design.gate, gs = gateStage(dmg);
  // the flank left of the arch goes with the dark of the passage, behind anyone walking through;
  // the face with the open archway and the right flank come after them
  P(`gateBack:${gs}`, KEY.gateBack, (g) => {
    gate.left(g, gs);
    g.fpoly(faceV(gate.vf), gate.arch, INK);
  });
  P(`gate:${gs}`, gate.key, (g) => gate.front(g, gs));
  P(`port:${sig.portcullis ? 1 : 0}`, gate.key + 0.01, (g) => paintPortcullis(g, gate.vf, gate.arch, sig.portcullis));
  if (gs < 2) P('chains', gate.key + 0.012, (g) => paintChains(g, gate.vf));
  const keepPieces = design.keep.pieces(ks);
  for (const p of keepPieces) pieces.push(p);
  if (sig.repair) P('scaffold', WORST.key + 0.03, paintScaffold);

  // ---- what moves
  const lookout = cornerRect(-1, 1), lu = (lookout[0] + lookout[2]) / 2, lv = (lookout[1] + lookout[3]) / 2;
  moving.push({ key: 0.61, draw: (g, live) => drawLamp(g, g.S(lu, lv, LAMP_Z), g.S(lu, lv, design.lampFoot), live.state.lamp, live.t) });
  const mast = design.keep.mast, topKey = keepPieces[keepPieces.length - 1].key;
  moving.push({ key: topKey + 0.02, draw: (g, live) => kingsPennant(g, g.S(mast[0], mast[1], mast[2]), mast[3], ks, live.t) });
  if (gs < 2) {
    moving.push({ key: gate.key + 0.02, draw: (g, live) => {
      gate.masts.forEach(([u, v, z], k) => {
        if (gs === 1 && k === 0) return;
        const p = g.S(u, v, z - (gs ? 9 : 0));
        g.px(p[0] - 1, p[1] - 10, 3, 10, INK);
        g.px(p[0], p[1] - 10, 1, 10, PAPER);
        pennant(g, p[0] + 1, p[1] - 10, 8, 4, live.t, k * 2.3);
      });
      gate.torches.forEach(([u, v, z], k) => torch(g, g.S(u, v, z), live.t + k * 0.37));
    } });
  }
  // the barracks chimney smokes while anyone lives here
  moving.push({ key: SEG.ne1.key + 0.02, draw: (g, live) => smoke(g, g.S(yd.door + 0.61, -IN + 0.11, 44), live.t, 4, 20, 0.6) });
  // a hit: dust along the worst piece of wall; a fresh breach burns for a while
  const worst = SEGS.filter((s) => s.rank !== undefined).sort((p, q) => segStage(q, dmg) - segStage(p, dmg) || p.rank - q.rank)[0];
  const wStage = segStage(worst, dmg);
  moving.push({ key: worst.key + 0.04, draw: (g, live) => {
    const dt = live.since;
    if (dt === null || dt >= 14) return;
    const F = FRAME[worst.face], L = worst.b - worst.a;
    if (dt < 1.2) {
      for (let k = 0; k < 6; k++) {
        const p = g.S(...F(worst.a + L * (0.1 + 0.16 * k), -0.2 - 0.25 * hash2(k, 5)), 3 + (k % 3) * 7);
        const f = dt / 1.2, r = 2 + Math.round(4 * f);
        g.disc(p[0] + (k - 2.5) * 3 * f, p[1] - 9 * f, r, f > 0.55 ? G25 : G50);
      }
    }
    if (wStage >= 2) {
      const fade = dt > 10 ? (14 - dt) / 4 : 1;
      const base = g.S(...F(worst.a + L * 0.5, 0.3), 2);
      smoke(g, [base[0], base[1] - 12], live.t, 6, 44 * fade, 0.8);
      for (let k = 0; k < 3; k++) flame(g, base[0] + (k - 1) * 7, base[1] + (k === 1 ? 2 : -1), live.t * (1 + k * 0.13) + k * 1.9, fade);
    }
  } });
  if (sig.repair === true) moving.push({ key: WORST.key + 0.035, draw: (g, live) => mason(g, g.S(BREACH_S + 0.1, W + 0.16, 26), live.t) });
  return { pieces, moving };
}

/** The mason's scaffold on the outer face of the worst piece of wall: poles in the moat, two decks, braces. */
function paintScaffold(g) {
  const a = WORST.a + 0.12, b = WORST.b - 0.12, v = W + 0.3, m = (a + b) / 2;
  const pole = (s) => {
    const p = g.S(s, v, 0);
    g.px(p[0] - 1, p[1] - 37, 3, 38, INK);
    g.px(p[0], p[1] - 37, 1, 37, PAPER);
  };
  for (const z of [12, 24]) {
    g.box(a, W, b, v + 0.02, z, 2, STONE, 2);
    g.line([a, W + 0.02, z], [a, v, z], PAPER);
  }
  g.line([a, v, 0], [m, v, 12], PAPER, 2, 1);
  g.line([b, v, 0], [m, v, 12], PAPER, 2, 1);
  g.line([a, v, 14], [m, v, 24], PAPER, 2, 1);
  g.line([b, v, 14], [m, v, 24], PAPER, 2, 1);
  for (const s of [a, m, b]) pole(s);
  g.line([a, v, 34], [b, v, 34], PAPER);
}

// ------------------------------------------------------------- moving things

/** A pennant flying to the right from (x, y): len long, h tall at the hoist, tapering, waving with t. */
function pennant(g, x, y, len, h, t, seed = 0, wave = 1.3) {
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < len; j++) {
      const dy = Math.round(Math.sin(j * (len > 14 ? 0.5 : 0.75) - t * 7 + seed) * wave * (j / len));
      const hh = Math.max(1, Math.round(h * (1 - (0.75 * j) / len)));
      if (pass === 0) g.px(x + j, y + dy - 1, 2, hh + 2, INK);
      else g.px(x + j, y + dy, 1, hh, PAPER);
    }
  }
}

/** The king's mast and pennant on the keep: long, shorter, small at half-mast, then the mast snapped. */
function kingsPennant(g, foot, tall, ks, t) {
  const [x, y] = [Math.round(foot[0]), Math.round(foot[1])];
  if (ks === 3) {
    g.px(x - 1, y - 6, 3, 6, INK);
    g.px(x, y - 5, 1, 5, PAPER);
    g.sline(x + 1, y - 5, x + 4, y - 2, PAPER);
    return;
  }
  g.px(x - 1, y - tall - 1, 3, tall + 1, INK);
  g.px(x, y - tall, 1, tall, PAPER);
  // long enough, and waving widely enough, to be seen from the back of the room
  if (ks === 0) pennant(g, x + 1, y - tall + 1, 21, 9, t, 0.6, 2.6);
  else if (ks === 1) pennant(g, x + 1, y - tall + 1, 12, 7, t, 0.6, 1.8);
  else pennant(g, x + 1, y - tall + 8, 6, 4, t * 0.4, 0.6);
}

/** A torch in a dark niche: three flame shapes in turn. */
function torch(g, p, t) {
  const x = Math.round(p[0]), y = Math.round(p[1]), f = Math.floor(t * 9) % 3;
  g.px(x - 2, y - 7, 5, 9, INK);
  g.px(x, y - 1, 1, 3, PAPER);
  g.px(x - 1, y - 3, 3, 2, PAPER);
  g.px(x + (f === 0 ? 0 : f === 1 ? 1 : -1), y - 6 + (f === 0 ? 1 : 0), 1, 3, PAPER);
}

/** One tongue of fire standing on (x, y). White: pink is the alarm's. */
function flame(g, x, y, t, scale = 1) {
  const h = Math.max(2, Math.round((11 + 5 * Math.sin(t * 11) + 2 * Math.sin(t * 23)) * scale));
  const lean = Math.round(2 * Math.sin(t * 6));
  const wide = (j) => (j < h * 0.3 ? 3 : j < h * 0.55 ? 2 : j < h * 0.8 ? 1 : 0);
  for (let j = 0; j < h; j++) g.px(x - wide(j) - 1 + Math.round((lean * j) / h), y - j - 1, 2 * wide(j) + 3, 2, INK);
  for (let j = 0; j < h; j++) g.px(x - wide(j) + Math.round((lean * j) / h), y - j, 2 * wide(j) + 1, 1, PAPER);
  // a dark heart, so it reads as flame and not as stone
  for (let j = 1; j < h * 0.35; j++) g.px(x + Math.round((lean * j) / h), y - j, 1, 1, INK);
}

/** Puffs rising from p: n of them one after the other, drifting right as they climb `rise` pixels. */
function smoke(g, p, t, n, rise, rate) {
  for (let k = 0; k < n; k++) {
    let f = t * rate * 0.5 + k / n;
    f -= Math.floor(f);
    const r = 1 + Math.round(3.4 * f);
    g.disc(p[0] + 9 * f * f + 2 * Math.sin(f * 7 + k), p[1] - rise * f, r, f > 0.7 ? G12 : f > 0.3 ? G25 : G50);
  }
}

/**
 * The smoke of a burnt-out castle: a column five or six pixels wide that climbs `rise` pixels,
 * leaning with the wind and thinning as it goes. Dither tones only, never white: it is thin smoke.
 */
function plume(g, p, t, rise) {
  // one puff every two pixels of height, so the column is whole; the bends in it climb with t
  for (let y = 0; y < rise; y += 2) {
    const f = y / rise;
    const x = p[0] + 14 * f * f + (0.6 + 3.4 * f) * Math.sin(f * 7 - t * 1.6) + 1.2 * Math.sin(f * 17 - t * 2.9);
    const r = f < 0.06 ? 1 : f > 0.6 ? 4 : f > 0.25 ? 3 : 2;
    // thick at the foot, thinning to nothing; a gap now and then travels up it
    const gap = Math.sin(f * 11 - t * 2.2) > 0.86;
    if (gap && f > 0.4) continue;
    g.disc(x, p[1] - y, r, f > 0.85 ? G25 : f > 0.3 ? G50 : G75);
  }
}

/** The mason on the scaffold, feet at p, swinging a hammer. */
function mason(g, p, t) {
  const x = Math.round(p[0]), y = Math.round(p[1]), up = Math.floor(t * 3) % 2 === 0;
  const parts = [[-3, -7, 2, 7], [1, -7, 2, 7], [-3, -16, 6, 9], [-2, -21, 4, 4], [-3, -22, 6, 1]];
  if (up) parts.push([3, -20, 2, 5], [2, -24, 5, 3]);
  else parts.push([3, -14, 5, 2], [7, -17, 3, 6]);
  for (const [a, b, w, h] of parts) g.px(x + a - 1, y + b - 1, w + 2, h + 2, INK);
  for (const [a, b, w, h] of parts) g.px(x + a, y + b, w, h, PAPER);
}

/**
 * The lookout's lamp on its mast, centred on c. One lantern, five states:
 * idle an unlit ring, looking the ring with dots ticking round it, alarm a
 * pink disc with rays, broke (the castle cannot pay to look) the ring crossed
 * out by a white bar, dark a broken ring. It is the thing the whole show
 * hangs on, so it is the largest small thing on the castle: a ring 15 pixels
 * across on a mast two pixels thick.
 */
const LAMP_RING = (() => {
  // the pixels of a circle of radius 7, one pixel thick, in order round it
  const cells = [];
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2, x = Math.round(Math.sin(a) * 7), y = -Math.round(Math.cos(a) * 7);
    if (!cells.some((c) => c[0] === x && c[1] === y)) cells.push([x, y]);
  }
  return cells;
})();
function drawLamp(g, c, foot, mode, t) {
  const X = Math.round(c[0]), Y = Math.round(c[1]), fy = Math.round(foot[1]);
  g.px(X - 2, Y + 8, 4, Math.max(0, fy - Y - 8), INK);
  g.px(X - 1, Y + 8, 2, Math.max(0, fy - Y - 8), PAPER);
  g.px(X - 3, Y + 8, 6, 2, PAPER);
  // the lantern's case: a black disc, so the ring reads against stone as well as against the sky
  g.disc(X, Y, 9, INK);
  const ring = (fill, every = 1) => LAMP_RING.forEach(([a, b], k) => { if (every === 1 || k % every < every - 2) g.px(X + a, Y + b, 1, 1, fill); });
  if (mode === 'alarm') {
    g.disc(X, Y, 6, PINK);
    ring(PINK);
    const len = Math.floor(t * 6) % 2 ? 6 : 3;
    // rays; the one straight up is short, because the nameplate hangs just above
    for (const [a, b, most] of [[1, 0, 9], [-1, 0, 9], [0, -1, 2], [0.7, -0.7, 9], [-0.7, -0.7, 9], [0.7, 0.7, 9], [-0.7, 0.7, 9]]) {
      const far = 10 + Math.min(len, most);
      g.sline(X + a * 10, Y + b * 10, X + a * far, Y + b * far, PINK, 0, 0, 2);
    }
  } else if (mode === 'dark') {
    ring(PAPER, 5);
  } else if (mode === 'broke') {
    // the castle cannot pay to look: the whole ring, crossed out by one thick white bar
    ring(PAPER);
    g.sline(X + 6, Y - 6, X - 6, Y + 6, PAPER, 0, 0, 3);
  } else {
    ring(PAPER);
    if (mode === 'looking') {
      // eight dots round the lamp; three of them lit, going round
      const at = Math.floor(t * 8);
      for (let k = 0; k < 8; k++) {
        if ((((at - k) % 8) + 8) % 8 > 2) continue;
        const a = (k * Math.PI) / 4;
        g.px(X + Math.round(Math.sin(a) * 11) - 1, Y - Math.round(Math.cos(a) * 11) - 1, 2, 2, PAPER);
      }
      g.px(X - 1, Y - 1, 3, 3, PAPER);
    }
  }
}

/** A ladder from the far bank of the moat to the top of the wall. */
function paintLadder(g, face, s) {
  const F = FRAME[face], half = 0.15;
  const rail = (o) => g.line([...F(s + o, -1.15), 0], [...F(s + o, 0), WALL_TOP + 2], PAPER);
  const sides = [-half, half];
  for (const o of sides) {
    const a = g.S(...F(s + o, -1.15), 0), b = g.S(...F(s + o, 0), WALL_TOP + 2);
    g.sline(a[0] - 1, a[1], b[0] - 1, b[1], INK, 0, 0, 3);
  }
  for (let k = 1; k < 9; k++) {
    const d = lerp(-1.15, 0, k / 9), z = lerp(0, WALL_TOP + 2, k / 9);
    g.line([...F(s - half, d), z], [...F(s + half, d), z], PAPER);
  }
  for (const o of sides) rail(o);
}

// ---------------------------------------------------------------------- moat

const WATER_FRAMES = 12, WATER_RATE = 9;

/**
 * The footprint cleared to black and the water in the ditch, at one of WATER_FRAMES phases. The
 * water is a dark channel: what makes it water is two rows of short ripples on every side that
 * drift along the bank, each row its own way, and come round again after WATER_FRAMES frames.
 */
function paintWater(g, frame) {
  const top = g.S(-FOOT, -FOOT), bottom = g.S(FOOT, FOOT), left = g.S(-FOOT, FOOT), right = g.S(FOOT, -FOOT);
  for (let y = Math.floor(top[1]); y <= Math.ceil(bottom[1]); y++) {
    let from = null, to = null;
    for (let x = Math.floor(left[0]); x <= Math.ceil(right[0]) + 1; x++) {
      const [u, v] = g.ground(x + 0.5, y + 0.5);
      if (Math.max(Math.abs(u), Math.abs(v)) < FOOT) { if (from === null) from = x; to = x; }
    }
    if (from !== null) g.px(from, y, to - from + 1, 1, INK);
  }
  const STEP = 0.62, N = Math.ceil((2 * FOOT) / STEP);
  const sides = [(s, d) => [s, -d], (s, d) => [-d, s], (s, d) => [d, s], (s, d) => [s, d]];
  sides.forEach((at, side) => {
    for (let row = 0; row < 2; row++) {
      const d = W + 0.3 + 0.38 * row, drift = (frame / WATER_FRAMES) * (row ? 1 : -1);
      for (let j = 0; j < N; j++) {
        const turn = ((j + drift) % N + N) % N, s = -FOOT + 0.2 + turn * STEP + 0.3 * row;
        if (Math.abs(s) > d - 0.1 || hash2(j * 4 + side, 11 + row) < 0.25) continue;
        if (side === 3 && Math.abs(s) < 0.62) continue; // under the bridge
        const p = g.S(...at(s, d), 0), long = hash2(j, side * 2 + row) < 0.5;
        g.px(p[0] - 2, p[1], long ? 5 : 3, 1, PAPER);
      }
    }
  });
}
/** The banks and the drawbridge: what lies flat on the moat and never moves. */
function paintBanks(g) {
  // the outer bank: one bright line all the way round, so the ditch has an edge
  g.line([-FOOT, FOOT, 0], [-FOOT, -FOOT, 0], PAPER);
  g.line([-FOOT, -FOOT, 0], [FOOT, -FOOT, 0], PAPER);
  g.line([-FOOT, FOOT, 0], [FOOT, FOOT, 0], PAPER);
  g.line([FOOT, FOOT, 0], [FOOT, -FOOT, 0], PAPER);
  // the bridge: a deck of planks on two beams, a rail on posts either side
  g.box(-0.46, W, 0.46, BRIDGE_END, 0, 2, [1, 1, 0.5], 2);
  for (let v = W + 0.18; v < BRIDGE_END - 0.05; v += 0.2) g.line([-0.46, v, 2], [0.46, v, 2], INK, 3, 1);
  for (const u of [-0.5, 0.5]) {
    g.line([u, W + 0.1, 7], [u, BRIDGE_END, 7], INK, 0, 0, 2);
    g.line([u, W + 0.1, 8], [u, BRIDGE_END, 8], PAPER);
    for (const v of [W + 0.45, W + 0.9, BRIDGE_END]) {
      const q = g.S(u, v, 2);
      g.px(q[0] - 1, q[1] - 7, 3, 8, INK);
      g.px(q[0], q[1] - 7, 1, 7, PAPER);
    }
  }
}
/** The drawbridge's two chains, from its far end up to the gatehouse: black and white links, so they show on stone and on the dark. */
function paintChains(g, vf) {
  for (const u of [-0.5, 0.5]) {
    const a = g.S(u, BRIDGE_END - 0.08, 9), b = g.S(u * 0.9, vf, 33);
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n, y = a[1] + ((b[1] - a[1]) * k) / n;
      g.px(x, y, 1, 1, k % 3 === 2 ? INK : PAPER);
      if (k % 3 !== 2) g.px(x + 1, y, 1, 1, INK);
    }
    g.px(b[0] - 1, b[1] - 1, 3, 3, INK);
  }
}

// --------------------------------------------------------------------- cache

/** Counters for tests and the bench: models built and images baked since the page loaded. */
export const castleStats = { builds: 0, bakes: 0 };

function newCanvas(w, h) {
  if (typeof document !== 'undefined' && document.createElement) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return null;
}
const canBake = () => (typeof document !== 'undefined' && !!document.createElement) || typeof OffscreenCanvas !== 'undefined';

/** Paint once into a recorder to find the extent, then into a canvas of that size. null if nothing was drawn. */
function bake(paint, iso, cx, cy) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const probe = {
    fillStyle: '',
    fillRect(x, y, w, h) {
      if (w <= 0 || h <= 0) return;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x + w > x1) x1 = x + w;
      if (y + h > y1) y1 = y + h;
    },
  };
  paint(makePainter(probe, iso, cx, cy));
  if (x1 <= x0) return null;
  const canvas = newCanvas(x1 - x0, y1 - y0);
  paint(makePainter(canvas.getContext('2d'), iso, cx, cy, -x0, -y0));
  castleStats.bakes++;
  return { canvas, bx: x0, by: y0 };
}

const records = new WeakMap();
const centreOf = (castle) => [castle.x + (castle.size || 7) / 2, castle.y + (castle.size || 7) / 2];

function recordFor(castle, iso) {
  const design = DESIGNS[castle.design];
  if (!design) throw new RangeError(`no castle design "${castle.design}"`);
  if ((castle.size || 7) !== 7) throw new RangeError('the castles are drawn for a footprint of 7 tiles');
  const tag = [castle.x, castle.y, castle.design, iso.ox, iso.oy, iso.half, iso.quarter].join('|');
  let rec = records.get(castle);
  if (!rec || rec.tag !== tag) {
    const [cx, cy] = centreOf(castle);
    rec = { tag, cx, cy, design, models: new Map(), sprites: new Map(), ladders: new Map(), live: { t: 0, state: null, since: null, dx: 0, dy: 0, ctx: null, iso, g: null } };
    records.set(castle, rec);
  }
  return rec;
}
function painterOf(rec, ctx) {
  const L = rec.live;
  if (!L.g || L.g.ctx !== ctx) L.g = makePainter(ctx, L.iso, rec.cx, rec.cy, L.dx, L.dy);
  return L.g;
}
/** An item for a still piece: one blit of its baked image, or the piece painting itself where there is no canvas. */
function pieceItem(rec, piece) {
  return {
    key: rec.cx + rec.cy + piece.key,
    draw(c) {
      const L = rec.live, ctx = c || L.ctx;
      if (!canBake()) return piece.paint(painterOf(rec, ctx));
      let s = rec.sprites.get(piece.id);
      if (s === undefined) {
        s = bake(piece.paint, L.iso, rec.cx, rec.cy);
        rec.sprites.set(piece.id, s);
      }
      if (s) ctx.drawImage(s.canvas, s.bx + L.dx, s.by + L.dy);
    },
  };
}

const LAMPS = ['idle', 'looking', 'alarm', 'broke', 'dark'];

/**
 * The draw list of one castle: [{ key, draw(ctx) }]. Add your figures (key =
 * x + y of the tile they stand on, or the key of the layout spot they stand
 * at), sort by key ascending and call each draw.
 */
export function drawCastle(ctx, iso, castle, state = {}, t = 0) {
  const rec = recordFor(castle, iso);
  const s = state || {};
  const num = (v, d) => (typeof v === 'number' && v === v ? clamp01(v) : d);
  const kingHp = num(s.kingHp, 1);
  const sig = {
    alive: s.alive !== false,
    dmg: damageOf(s.wallHp),
    ks: kingHp > 0.75 ? 0 : kingHp > 0.5 ? 1 : kingHp > 0.25 ? 2 : 3,
    portcullis: !!s.portcullis,
    repair: s.repair === 'scaffold' ? 'scaffold' : !!s.repair,
  };
  const tag = sig.alive ? `${sig.dmg}|${sig.ks}|${sig.portcullis ? 1 : 0}|${sig.repair === 'scaffold' ? 2 : sig.repair ? 1 : 0}` : 'dead';
  let model = rec.models.get(tag);
  if (!model) {
    const built = buildModel(castle, sig);
    castleStats.builds++;
    model = { items: built.pieces.map((p) => pieceItem(rec, p)) };
    for (const m of built.moving) model.items.push({ key: rec.cx + rec.cy + m.key, draw: (c) => m.draw(painterOf(rec, c || rec.live.ctx), rec.live) });
    rec.models.set(tag, model);
  }
  // what changes every frame
  const L = rec.live;
  const since = typeof s.hitAt === 'number' && t >= s.hitAt ? t - s.hitAt : null;
  let dx = 0, dy = 0;
  if (sig.alive && since !== null && since < 0.4) {
    const k = 1 - since / 0.4;
    dx = Math.round(2.4 * Math.sin(since * 38) * k);
    dy = Math.round(1.2 * Math.cos(since * 51) * k);
  }
  L.t = t;
  L.state = { lamp: LAMPS.includes(s.lamp) ? s.lamp : 'idle' };
  L.since = since;
  L.ctx = ctx;
  if (L.iso !== iso || L.dx !== dx || L.dy !== dy) L.g = null;
  L.iso = iso; L.dx = dx; L.dy = dy;

  const items = model.items.slice();
  if (sig.alive && Array.isArray(s.ladders)) {
    for (const lad of s.ladders) {
      if (!lad || !SLOTS[lad.face] || !(lad.slot in SLOTS[lad.face])) continue;
      const id = `${lad.face}${lad.slot}`;
      let item = rec.ladders.get(id);
      if (!item) {
        const along = SLOTS[lad.face][lad.slot];
        item = pieceItem(rec, { id: `lad:${id}`, key: ladderKey(lad.face, along), paint: (g) => paintLadder(g, lad.face, along) });
        rec.ladders.set(id, item);
      }
      items.push(item);
    }
  }
  return items;
}

/** The wall piece (or gatehouse) a spot s tiles along a face belongs to, for sorting. */
function segAt(face, s) {
  return SEGS.find((g) => g.face === face && s >= g.a - 0.3 && s <= g.b + 0.3) || null;
}
const ladderKey = (face, s) => segAt(face, s).key + 0.045;

/**
 * The flat part of a castle: its footprint cleared to black, the moat's
 * water moving round the walls, the banks and the drawbridge. Draw it after
 * the ground and before any item or figure.
 */
export function drawMoat(ctx, iso, castle, t = 0) {
  const rec = recordFor(castle, iso);
  const n = Math.floor(t * WATER_RATE), frame = ((n % WATER_FRAMES) + WATER_FRAMES) % WATER_FRAMES;
  if (!canBake()) {
    const g = makePainter(ctx, iso, rec.cx, rec.cy);
    paintWater(g, frame);
    paintBanks(g);
    return;
  }
  // the water is the same picture for every castle that sits the same way on the pixel grid
  const fx = iso.ox + (rec.cx - rec.cy) * iso.half, fy = iso.oy + (rec.cx + rec.cy) * iso.quarter;
  const key = `${iso.half}|${iso.quarter}|${fx - Math.floor(fx)}|${fy - Math.floor(fy)}`;
  let set = waters.get(key);
  if (!set) {
    set = { frames: [], banks: undefined, x: Math.floor(fx), y: Math.floor(fy) };
    waters.set(key, set);
  }
  const ox = Math.floor(fx) - set.x, oy = Math.floor(fy) - set.y;
  if (!set.frames[frame]) set.frames[frame] = bake((g) => paintWater(g, frame), iso, rec.cx, rec.cy);
  if (set.banks === undefined) set.banks = bake(paintBanks, iso, rec.cx, rec.cy);
  const w = set.frames[frame];
  ctx.drawImage(w.canvas, w.bx + ox, w.by + oy);
  ctx.drawImage(set.banks.canvas, set.banks.bx + ox, set.banks.by + oy);
}
const waters = new Map();

// -------------------------------------------------------------------- layout

/**
 * The sort key for a body at tile (x, y), z pixels up. On the ground that is
 * x + y. A body up on the stone (an archer on the wall-walk, a climber on a
 * ladder, the king on his balcony) gets the key of the piece it stands on or
 * leans against, plus a hair, so that piece does not hide it.
 */
export function castleDepth(castle, x, y, z = 0) {
  const design = DESIGNS[castle.design];
  if (!design) throw new RangeError(`no castle design "${castle.design}"`);
  const [cx, cy] = centreOf(castle), u = x - cx, v = y - cy;
  const au = Math.abs(u), av = Math.abs(v), m = Math.max(au, av);
  if (!(z > 3) || m > FOOT + 0.3) return x + y;
  let key;
  if (m < IN - 0.2) {
    const [u0, v0, u1, v1] = design.keep.rect;
    if (u < u0 - 0.1 || u > u1 + 0.1 || v < v0 - 0.1 || v > v1 + 0.4) return x + y;
    key = design.keep.pieces(0).reduce((k, p) => Math.max(k, p.key), -Infinity);
  } else {
    const face = v >= au ? 'sw' : u >= av ? 'se' : -u >= av ? 'nw' : 'ne';
    const s = face === 'sw' || face === 'ne' ? u : v;
    if (Math.abs(s) > E) {
      const id = face === 'sw' ? (s < 0 ? 'W' : 'S') : face === 'se' ? (s < 0 ? 'E' : 'S') : face === 'nw' ? (s < 0 ? 'N' : 'W') : s < 0 ? 'N' : 'E';
      key = id === 'N' ? KEY.bastion : TOWERS.find((t) => t.id === id).key;
    } else if (face === 'sw' && Math.abs(s) < GATE_HALF) key = design.gate.key;
    else key = segAt(face, s).key;
  }
  return cx + cy + key + 0.05;
}

/**
 * Whether the stretch of wall under tile (x, y) still carries its wall-walk
 * when the walls are at wallHp (0..1, as in the state): true on a whole or
 * cracked piece, on a tower that has not fallen and on the gatehouse while it
 * stands; false where the piece is breached to the ground or down to stubs,
 * and anywhere that is not wall. Whoever has his place up there (the archers
 * on the wall, the mason) stands in the breach instead, on the ground.
 */
export function wallStands(castle, wallHp, x, y) {
  const design = DESIGNS[castle.design];
  if (!design) throw new RangeError(`no castle design "${castle.design}"`);
  const [cx, cy] = centreOf(castle), u = x - cx, v = y - cy;
  const au = Math.abs(u), av = Math.abs(v), m = Math.max(au, av);
  if (m < IN - 0.2 || m > TOUT + 0.1) return false;
  const dmg = damageOf(wallHp);
  const face = v >= au ? 'sw' : u >= av ? 'se' : -u >= av ? 'nw' : 'ne';
  const s = face === 'sw' || face === 'ne' ? u : v;
  if (Math.abs(s) > E) {
    const id = face === 'sw' ? (s < 0 ? 'W' : 'S') : face === 'se' ? (s < 0 ? 'E' : 'S') : face === 'nw' ? (s < 0 ? 'N' : 'W') : s < 0 ? 'N' : 'E';
    return id === 'N' || towerStage(TOWERS.find((t) => t.id === id), dmg) < 2;
  }
  if (face === 'sw' && Math.abs(s) < GATE_HALF) return gateStage(dmg) < 2;
  return segStage(segAt(face, s), dmg) < 2;
}

/**
 * Where things are on a castle, in tile coordinates (z in pixels above the
 * ground). The same for a castle whatever state it is in. A spot with a
 * `key` is on or against the stone: sort a figure standing there by that key
 * instead of its own x + y, or the wall it stands on will hide it
 * (castleDepth() gives the same key for any body from where it is).
 *
 *   gate, outside, inside   the middle of the gate passage, the far end of the
 *                           drawbridge (the board's targets.gate) and the spot
 *                           in the court behind the gate (the board's court)
 *   gateFace                foot of the archway on the face you see; a figure
 *                           further in than this is seen through the arch
 *   beacon                  the middle of the lookout's lamp: beams and rings start here
 *   king                    the king's feet on his balcony
 *   barracksDoor            the door in the back wall defenders come out of
 *   yards                   two spots of open court you can see into, west and east of the keep
 *   court                   the whole court inside the walls (most of it hidden by the front walls)
 *   wallWalk.sw / .se       on the wall-walk above each ladder slot of the board
 *   ladderFoot.sw / .se     where the ladder of that slot stands, on the far bank
 *   breach                  outside the piece of wall that breaks first: fire, scaffold and mason are here
 *   wallTop, walk           height of the battlements and of the wall-walk
 */
export function castleLayout(castle) {
  const design = DESIGNS[castle.design];
  if (!design) throw new RangeError(`no castle design "${castle.design}"`);
  const [cx, cy] = centreOf(castle), K = cx + cy;
  const P = (u, v, more) => ({ x: cx + u, y: cy + v, ...more });
  const yd = yard(design), gate = design.gate, king = design.keep.king;
  const lookout = cornerRect(-1, 1);
  const spots = (face, f) => SLOTS[face].map((s) => f(s, K + segAt(face, s).key));
  return {
    size: 7,
    design: castle.design,
    gateSide: 'sw',
    gateDir: 1,
    gate: P(0, W - 0.5),
    outside: P(0, FOOT + 0.4),
    inside: P(0, W - 1.7),
    gateFace: P(0, gate.vf, { key: K + gate.key + 0.015 }),
    beacon: P((lookout[0] + lookout[2]) / 2, (lookout[1] + lookout[3]) / 2, { z: LAMP_Z }),
    king: P(king[0], king[1], { z: king[2], key: castleDepth(castle, cx + king[0], cy + king[1], king[2]) }),
    barracksDoor: P(yd.door, -IN, { key: K + SEG.ne1.key + 0.05 }),
    yards: [P(-2.25, Math.min(0.3, yd.well + 0.1)), P(yd.door + 0.1, -2.2)],
    court: { x0: cx - IN, y0: cy - IN, x1: cx + IN, y1: cy + IN },
    wallWalk: {
      sw: spots('sw', (s, key) => P(s, W - T / 2, { z: WALK, key: key + 0.05 })),
      se: spots('se', (s, key) => P(W - T / 2, s, { z: WALK, key: key + 0.05 })),
    },
    ladderFoot: {
      sw: spots('sw', (s, key) => P(s, W + 1.15, { key: key + 0.05 })),
      se: spots('se', (s, key) => P(W + 1.15, s, { key: key + 0.05 })),
    },
    breach: P(BREACH_S, W, { key: K + WORST.key + 0.05 }),
    wallTop: WALL_TOP,
    walk: WALK,
  };
}
