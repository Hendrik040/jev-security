// Direction "c": volumes with a few colours.
//
// Every figure is built from small shaded solids (ellipsoids, capsules, flat
// faces) by a tiny software rasteriser, lit from the upper left, then baked
// once per (id, frame, facing, called out) to a small offscreen canvas.
// drawFigure is one drawImage call.
//
// Where this direction leaves the brand: besides black, white and the brand
// pink it uses four fixed material colours, and nothing else.
//
//   wood   #B0763A   ram, catapult, ladder, bow, shafts, the villager's straw
//   steel  #7FA6C6   knights, helmets, blades, the scout's spyglass
//   cloth  #6FA86E   the castle's own livery and the harmless: gatekeeper's
//                    tabard (and the impostor's stolen one), festival
//                    pennants, the villager's tunic
//   flame  #FFC233   the swarm's torches, and only those
//
// Pink stays reserved for "called out": a called-out figure turns pink all
// over (white rim light and black line work keep its form). The one thing
// that never turns pink is fire, so a called-out swarm still carries flames
// and a called-out festival still does not.
//
// Shading is a checker of colour and black that is fixed to the sprite, not
// to the screen, so nothing shimmers while a figure walks. Sprites therefore
// contain only pure palette colours; present() passes those through and
// dithers everything else (the kit's ground, road and castle in flat greys
// and pink) exactly like the kit's own pass.
//
// Mirrored figures are not mirrored pictures: the geometry is mirrored and
// then lit again, so the light stays in the upper left for dir = -1.
//
// Nothing here reads a clock or a random source: animation takes t (seconds).

const HEX = { wood: '#B0763A', steel: '#7FA6C6', cloth: '#6FA86E', flame: '#FFC233' };

export const META = {
  key: 'c',
  name: 'Volumes with a few colours',
  pitch: 'Shaded solids lit from the upper left, plus four material colours used the same way everywhere: wood #B0763A (ram, catapult, ladder, bow), steel #7FA6C6 (knights, helmets, blades), cloth #6FA86E (the castle\'s own and the harmless) and flame #FFC233 (the swarm\'s torches only); pink #F386A1 still means called out, on black and white.',
  pixel: 2,
};

// ------------------------------------------------------------------ materials

const INK = 1, WHITE = 2, WOOD = 3, STEEL = 4, CLOTH = 5, FLAME = 6;
const RGB_BLACK = [0, 0, 0], RGB_WHITE = [254, 254, 254], RGB_PINK = [243, 134, 161];
const hexRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const MAT_RGB = [null, RGB_BLACK, RGB_WHITE, hexRgb(HEX.wood), hexRgb(HEX.steel), hexRgb(HEX.cloth), hexRgb(HEX.flame)];

// light from the upper left, a little towards the viewer
const LX = -0.5, LY = -0.62, LZ = 0.6;
const L2X = -0.63, L2Y = -0.78;

// ----------------------------------------------------------------- rasteriser
//
// Figure space: x to the right (the way the figure faces), y down, the ground
// line at y = 0, so the lowest body row is y = -1. A Buf holds one frame.
// Parts are drawn into a scratch layer and committed back to front; a part
// committed with rim draws a black line onto whatever it overlaps, which is
// what keeps arm, leg, head and kit from melting into one blob.
// Levels: 3 highlight (white), 2 lit (solid colour), 1 shade (checker with
// black), 0 deep shade (sparse dots).

const BW = 160, BH = 104, OX = 80, OY = 92;

class Buf {
  constructor(flip) {
    this.f = flip ? -1 : 1;
    this.m = new Uint8Array(BW * BH);
    this.l = new Uint8Array(BW * BH);
    this.e = new Uint8Array(BW * BH);
    this.tm = new Uint8Array(BW * BH);
    this.tl = new Uint8Array(BW * BH);
    this.list = [];
  }
  put(x, y, mat, lv = 2) {
    const bx = OX + this.f * x, by = OY + y;
    if (bx < 2 || by < 2 || bx >= BW - 2 || by >= BH - 2) return;
    const k = by * BW + bx;
    if (!this.tm[k]) this.list.push(k);
    this.tm[k] = mat;
    this.tl[k] = lv;
  }
  rect(x, y, w, h, mat, lv = 2) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.put(x + i, y + j, mat, lv);
  }
  /** Ellipsoid, shaded as a ball unless o.lv fixes the level. y0, y1 clip rows. */
  ell(cx, cy, rx, ry, mat, o = {}) {
    const { lv, sh = 0.08, hi = 0.9, y0 = -1e9, y1 = 1e9 } = o;
    const lx = LX * this.f;
    for (let j = Math.ceil(cy - ry); j <= Math.floor(cy + ry); j++) {
      if (j < y0 || j > y1) continue;
      for (let i = Math.ceil(cx - rx); i <= Math.floor(cx + rx); i++) {
        const nx = (i - cx) / rx, ny = (j - cy) / ry, q = nx * nx + ny * ny;
        if (q > 1) continue;
        let v = lv;
        if (v == null) {
          const I = nx * lx + ny * LY + Math.sqrt(1 - q) * LZ;
          v = I >= hi ? 3 : I >= sh ? 2 : 1;
        }
        this.put(i, j, mat, v);
      }
    }
  }
  /** Capsule from (x0, y0) to (x1, y1), w thick, shaded across like a cylinder. */
  limb(x0, y0, x1, y1, w, mat, o = {}) {
    const { lv, sh = -0.4 } = o;
    const r = w / 2, r2 = r * r, lx = L2X * this.f;
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
    const ia = Math.floor(Math.min(x0, x1) - r), ib = Math.ceil(Math.max(x0, x1) + r);
    const ja = Math.floor(Math.min(y0, y1) - r), jb = Math.ceil(Math.max(y0, y1) + r);
    for (let j = ja; j <= jb; j++) for (let i = ia; i <= ib; i++) {
      let u = len2 ? ((i - x0) * dx + (j - y0) * dy) / len2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ox = i - (x0 + u * dx), oy = j - (y0 + u * dy);
      if (ox * ox + oy * oy > r2) continue;
      let v = lv;
      if (v == null) {
        const s = (ox * lx + oy * L2Y) / r;
        v = s >= 0.6 && w >= 4.5 ? 3 : s >= sh ? 2 : 1;
      }
      this.put(i, j, mat, v);
    }
  }
  /** Flat polygon (even-odd), filled where pixel centres are inside. */
  poly(pts, mat, lv = 2) {
    let ja = Infinity, jb = -Infinity;
    for (const p of pts) { if (p[1] < ja) ja = p[1]; if (p[1] > jb) jb = p[1]; }
    for (let j = Math.ceil(ja); j <= Math.floor(jb); j++) {
      const xs = [];
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length];
        if ((a[1] <= j && b[1] > j) || (b[1] <= j && a[1] > j)) xs.push(a[0] + ((j - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let i = Math.ceil(xs[k] - 0.001); i <= Math.floor(xs[k + 1] + 0.001); i++) this.put(i, j, mat, lv);
      }
    }
  }
  /** A straight bar, th pixels thick (1 or 2). */
  bar(x0, y0, x1, y1, mat, lv = 2, th = 1) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    const steep = -dy > dx;
    let err = dx + dy;
    for (;;) {
      this.put(x0, y0, mat, lv);
      if (th > 1) { if (steep) this.put(x0 + 1, y0, mat, lv); else this.put(x0, y0 + 1, mat, lv); }
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  /**
   * Shade the scratch layer like a flat thing seen from the left: in every
   * row the share `frac` nearest the screen's right goes to shade, and the
   * `hi` pixels nearest the screen's left become highlight.
   */
  side(frac, hi = 0) {
    const rows = new Map();
    for (const k of this.list) {
      const by = (k / BW) | 0;
      let r = rows.get(by);
      if (!r) rows.set(by, (r = []));
      r.push(k);
    }
    for (const r of rows.values()) {
      r.sort((a, b) => a - b);
      const n = Math.round(r.length * frac);
      for (let i = 0; i < n; i++) { const k = r[r.length - 1 - i]; if (this.tl[k] === 2) this.tl[k] = 1; }
      for (let i = 0; i < hi && i < r.length - n; i++) this.tl[r[i]] = 3;
    }
  }
  /** Top row of the scratch layer becomes highlight, bottom row shade. */
  bevel(top = true, bottom = true) {
    const tops = new Map(), bots = new Map();
    for (const k of this.list) {
      const bx = k % BW, by = (k / BW) | 0;
      if (!tops.has(bx) || by < tops.get(bx)) tops.set(bx, by);
      if (!bots.has(bx) || by > bots.get(bx)) bots.set(bx, by);
    }
    if (bottom) for (const [bx, by] of bots) this.tl[by * BW + bx] = 1;
    if (top) for (const [bx, by] of tops) this.tl[by * BW + bx] = 3;
  }
  commit({ rim = false, edge = false } = {}) {
    const { m, l, e, tm, tl, list } = this;
    if (rim) {
      for (const k of list) {
        for (const nk of [k - 1, k + 1, k - BW, k + BW]) if (!tm[nk] && m[nk] > INK) m[nk] = INK;
      }
    }
    for (const k of list) { m[k] = tm[k]; l[k] = tl[k]; e[k] = edge ? 1 : 0; }
    for (const k of list) tm[k] = 0;
    list.length = 0;
  }
  /** Solid contour on shaded volumes, then the black halo. Returns the bounding box in figure space (facing right). */
  finish() {
    const { m, l, e } = this;
    for (let k = BW; k < BW * BH - BW; k++) {
      if (m[k] > INK && e[k] && l[k] < 2 && (!m[k - 1] || !m[k + 1] || !m[k - BW] || !m[k + BW])) l[k] = 4; // marked, so the pass does not feed itself
    }
    for (let k = 0; k < BW * BH; k++) if (l[k] === 4) l[k] = 2;
    const halo = [];
    let x0 = BW, x1 = 0, y0 = BH, y1 = 0;
    for (let by = 1; by < BH - 1; by++) for (let bx = 1; bx < BW - 1; bx++) {
      const k = by * BW + bx;
      if (m[k]) continue;
      if (m[k - 1] || m[k + 1] || m[k - BW] || m[k + BW] || m[k - BW - 1] || m[k - BW + 1] || m[k + BW - 1] || m[k + BW + 1]) {
        halo.push(k);
        if (bx < x0) x0 = bx; if (bx > x1) x1 = bx; if (by < y0) y0 = by; if (by > y1) y1 = by;
      }
    }
    for (const k of halo) m[k] = INK;
    this.box = { x0, x1, y0, y1 };
    return this.box;
  }
}

// -------------------------------------------------------------------- people

// Four walk frames: [near foot dx, lift], [far foot dx, lift], body bob.
// The feet are never together: between the two full strides the trailing
// foot is lifted and still behind, so every frame reads as a step.
const WALK = [
  { n: [4, 0], f: [-4, 0], bob: 0 },
  { n: [2, 0], f: [-3, 2], bob: -1 },
  { n: [-4, 0], f: [4, 0], bob: 0 },
  { n: [-3, 2], f: [2, 0], bob: -1 },
];

// A person is legs L tall, a tunic T tall above the hip and 2 * hw + 1 wide,
// and a head of radius hr: 11 + 12 + 8 = 31 stage pixels before the hat.
function geo(x, gy, o) {
  const L = o.L ?? 11, T = o.T ?? 12, hw = o.hw ?? 4, hr = o.hr ?? 4.2;
  const P = WALK[(o.ph ?? 0) & 3];
  const lean = o.lean ?? 0;
  const hipY = gy - L + P.bob;
  const shTop = hipY - T, shY = shTop + 2;
  const tcx = x + lean;
  const hcx = x + 1 + Math.floor(1.5 * lean), hcy = shTop - Math.floor(hr);
  return { x, gy, L, T, hw, hr, P, lean, hipY, shTop, shY, tcx, hcx, hcy, st: (o.stride ?? 4) / 4 };
}

function leg(b, hx, hy, fx, footY, lift, mat, far) {
  const ay = footY - 2 - lift;
  const kx = (hx + fx) / 2 + (lift ? 2.5 : 0.5), ky = (hy + ay) / 2 - (lift ? 1 : 0);
  const o = far ? { lv: 1 } : {};
  b.limb(hx, hy, kx, ky, 3.4, mat, o);
  b.limb(kx, ky, fx, ay, 2.9, mat, o);
  b.rect(Math.round(fx) - 1, footY - 1 - lift, 4, 2, mat, far ? 1 : 2);
  b.commit({ rim: true });
}

function arm(b, sx, sy, hx, hy, mat, far, elbow) {
  const ex = elbow ? elbow[0] : (sx + hx) / 2, ey = elbow ? elbow[1] : (sy + hy) / 2;
  const o = far ? { lv: 1 } : {};
  b.limb(sx, sy, ex, ey, 2.9, mat, o);
  b.limb(ex, ey, hx, hy, 2.9, mat, o);
  b.commit({ rim: true });
}

function hat(b, g, kind) {
  const x = g.hcx, y = g.hcy, r = Math.floor(g.hr);
  if (kind === 'kettle') {
    // steel kettle hat: a dome and a wide flat brim
    b.ell(x, y - 2, 4.7, 4.6, STEEL, { y1: y - 3 });
    b.commit({ rim: true });
    b.rect(x - 7, y - 2, 15, 2, STEEL, 2);
    b.side(0.3, 3);
    b.commit({ rim: true });
  } else if (kind === 'straw') {
    // straw hat: low crown, broad drooping brim
    b.ell(x, y - 3, 3.7, 3.5, WOOD, { y1: y - 4 });
    b.commit({ rim: true });
    b.rect(x - 6, y - 3, 13, 1, WOOD, 2);
    b.rect(x - 8, y - 2, 17, 1, WOOD, 2);
    b.side(0.25, 2);
    b.commit({ rim: true });
  } else if (kind === 'hood') {
    // pointed hood, open at the face
    b.poly([[x + 4, y - 3], [x + 1, y - 5.4], [x - 4, y - 5], [x - 9, y - 7], [x - 6, y - 1], [x - 5, y + 5], [x - 1, y + 5], [x - 1, y - 1], [x + 4, y - 2]], WHITE, 2);
    b.commit({ rim: true });
  } else if (kind === 'cap') {
    // archer's cap and a long feather
    b.poly([[x - 5, y - 2], [x - 4, y - 5], [x + 1, y - 5.4], [x + 5, y - 2]], WHITE, 2);
    b.commit({ rim: true });
    b.bar(x - 2, y - 6, x - 8, y - 11, WHITE, 2, 2);
    b.commit({ rim: true });
  } else if (kind === 'hair') {
    // bare head: a close cap, marked off from the face by one black line
    for (let i = -r; i <= r; i++) if (i * i + 4 <= g.hr * g.hr) b.put(x + i, y - 2, INK);
    b.commit();
  }
}

/**
 * One person with the feet at (x, gy). o: ph (walk frame), body / legs / arms
 * (materials), hat, lean, stride, hem (rows of skirt below the hip), belt
 * (material of the belt line), nh / fh (near / far hand, relative to the
 * shoulder joint; null leaves the arm out), ne / fe (elbows), and the hooks
 * behind, mid, front, each called with (b, g).
 */
function man(b, x, gy, o = {}) {
  const g = geo(x, gy, o);
  const { P, hipY, shTop, shY, tcx, hw, hcx, hcy, hr, st } = g;
  const legM = o.legs ?? WHITE, armM = o.arms ?? WHITE, body = o.body ?? WHITE, footY = gy - 1;
  const hem = o.hem ?? 2;
  const swing = P.n[0] * 0.7 * st;
  const fh = o.fh === null ? null : o.fh ? [x + o.fh[0], shY + o.fh[1]] : [x - 1 + swing, shY + 9];
  const nh = o.nh === null ? null : o.nh ? [x + o.nh[0], shY + o.nh[1]] : [x + 1 - swing, shY + 9];
  g.fh = fh; g.nh = nh;
  if (fh) arm(b, tcx - 3, shY, fh[0], fh[1], armM, true, o.fe && [x + o.fe[0], shY + o.fe[1]]);
  leg(b, x - 1, hipY, x + P.f[0] * st, footY, P.f[1], legM, true);
  if (o.behind) o.behind(b, g);
  leg(b, x + 1, hipY, x + P.n[0] * st, footY, P.n[1], legM, false);
  // the tunic: square shoulders, a belted waist, a short flared skirt
  b.poly([[tcx - hw + 1, shTop], [tcx + hw - 1, shTop], [tcx + hw, shTop + 1], [x + hw, hipY - 2], [x + hw + 1, hipY + hem], [x - hw - 1, hipY + hem], [x - hw, hipY - 2], [tcx - hw, shTop + 1]], body, 2);
  b.side(0.4);
  b.commit({ rim: true, edge: true });
  b.rect(x - hw + 1, hipY - 2, 2 * hw - 1, 1, o.belt ?? INK);
  b.commit();
  // head: a face with an eye and a nose, so it is never just a ball
  b.ell(hcx, hcy, hr, hr, WHITE, { sh: -0.5, hi: 2 });
  b.put(hcx + Math.floor(hr) + 1, hcy + 1, WHITE, 2);
  b.commit({ rim: true });
  b.put(hcx + 2, hcy, INK);
  b.put(hcx + 2, hcy + 1, INK);
  b.commit();
  hat(b, g, o.hat ?? 'hair');
  if (o.mid) o.mid(b, g);
  if (nh) arm(b, tcx + 2, shY, nh[0], nh[1], armM, false, o.ne && [x + o.ne[0], shY + o.ne[1]]);
  if (o.front) o.front(b, g);
  return g;
}

// ------------------------------------------------------------------- engines

function wheel(b, cx, cy, r, turn, far) {
  if (far) {
    b.ell(cx, cy, r, r, WOOD, { lv: 1 });
    b.commit({ rim: true, edge: true });
    return;
  }
  b.ell(cx, cy, r, r, WOOD, {});
  b.commit({ rim: true, edge: true });
  b.ell(cx, cy, r - 2, r - 2, INK, { lv: 2 });
  b.commit();
  const n = Math.floor(r - 2);
  for (let i = -n; i <= n; i++) {
    if (turn) { b.put(cx + i, cy + i, WOOD); b.put(cx + i, cy - i, WOOD); }
    else { b.put(cx + i, cy, WOOD); b.put(cx, cy + i, WOOD); }
  }
  b.rect(cx - 1, cy - 1, 3, 3, WOOD, 2);
  b.put(cx, cy, WHITE, 3);
  b.commit();
}

/** A squared timber seen side on: lit top row, shaded bottom row. */
function beam(b, x, y, w, h, far) {
  b.rect(x, y, w, h, WOOD, far ? 1 : 2);
  if (!far) b.bevel(true, h > 2);
  b.commit({ rim: true, edge: true });
}

// ------------------------------------------------------------------- figures

function drawVillager(b, f) {
  man(b, 2, 0, {
    ph: f, body: CLOTH, hat: 'straw', nh: [6, 5], ne: [4, 7],
    mid(b2, g) {
      // a bundle on a stick over the shoulder
      b2.bar(g.x + 7, g.shY + 5, g.x - 10, g.shY - 6, WOOD, 2, 2);
      b2.commit({ rim: true });
      b2.ell(g.x - 12, g.shY - 6, 4.7, 5.1, WHITE, {});
      b2.commit({ rim: true, edge: true });
      b2.put(g.x - 8, g.shY - 6, INK);
      b2.put(g.x - 8, g.shY - 5, INK);
      b2.commit();
    },
  });
}

function drawGuard(b, f, fake) {
  man(b, 0, 0, {
    ph: f, hat: 'kettle', body: CLOTH, hem: 5, belt: WHITE, nh: [8, 6], ne: [5, 7],
    fh: fake ? [-7, 9] : undefined, fe: fake ? [-6, 4] : undefined,
    behind: fake ? (b2, g) => {
      // THE TELL: a dagger held behind the back, the blade out behind him
      const hx = g.fh[0], hy = g.fh[1];
      b2.poly([[hx, hy - 2], [hx + 1, hy + 1], [hx - 11, hy + 6], [hx - 12, hy + 5]], STEEL, 2);
      b2.bar(hx - 1, hy - 1, hx - 10, hy + 4, WHITE, 3, 1);
      b2.commit({ rim: true });
      b2.bar(hx - 1, hy - 4, hx + 1, hy + 3, WHITE, 2, 2);
      b2.commit({ rim: true });
    } : null,
    mid(b2, g) {
      // halberd carried upright: axe blade forward, a spike on top, a hook behind
      const px = g.x + 8, top = g.hcy - 14;
      b2.rect(px, top, 2, g.gy - 1 - top, WOOD, 2);
      b2.commit({ rim: true });
      b2.poly([[px + 2, top + 1], [px + 7, top - 1], [px + 9, top + 5], [px + 7, top + 11], [px + 2, top + 9]], STEEL, 2);
      b2.bevel(true, false);
      b2.commit({ rim: true });
      b2.poly([[px - 5, top + 5], [px - 1, top + 3], [px - 1, top + 7]], STEEL, 2);
      b2.commit({ rim: true });
      b2.poly([[px - 0.4, top], [px + 0.4, top - 6], [px + 0.6, top - 6], [px + 1.4, top]], STEEL, 2);
      b2.put(px, top - 4, WHITE, 3);
      b2.put(px, top - 3, WHITE, 3);
      b2.commit({ rim: true });
    },
  });
}

function drawScout(b, f) {
  const fl = f & 1 ? -2 : 0;
  man(b, -3, 0, {
    ph: f, lean: 2, stride: 5.5, hat: 'hood', nh: [10, -3], ne: [7, 3], fh: [14, -4], fe: [9, 0],
    behind(b2, g) {
      // a short cape streaming out behind
      b2.poly([[g.tcx - 2, g.shTop], [g.x - 11, g.shY + 2 + fl], [g.x - 17, g.shY + 7 + fl], [g.x - 13, g.shY + 10 + fl], [g.x - 9, g.shY + 9], [g.x - 4, g.shY + 13]], WHITE, 1);
      b2.commit({ rim: true, edge: true });
    },
    front(b2, g) {
      // spyglass at the eye: two steel tubes and a bright lens
      const x = g.hcx + 4, y = g.hcy;
      b2.rect(x, y, 6, 2, STEEL, 2);
      b2.rect(x + 6, y - 2, 6, 4, STEEL, 2);
      b2.bevel(true, false);
      b2.rect(x + 12, y - 3, 2, 6, WHITE, 3);
      b2.commit({ rim: true });
    },
  });
}

function drawArcher(b, f) {
  const ax = 0.978, ay = -0.208; // aim: a little above level
  man(b, -7, 0, {
    ph: f, hat: 'cap', fh: [15, 1], fe: [8, 2], nh: [8, 3], ne: [2, 6],
    behind(b2, g) {
      // quiver on the back, fletchings showing
      b2.limb(g.x - 7, g.shY + 9, g.x - 5, g.shY - 1, 4, WOOD, {});
      b2.commit({ rim: true });
      b2.rect(g.x - 7, g.shY - 5, 1, 3, WHITE, 2);
      b2.rect(g.x - 5, g.shY - 6, 1, 4, WHITE, 2);
      b2.rect(g.x - 3, g.shY - 5, 1, 3, WHITE, 2);
      b2.commit({ rim: true });
    },
    mid(b2, g) {
      const hx = g.fh[0], hy = g.fh[1];
      const px = -ay, py = ax; // across the aim
      const tip = (s) => [hx + s * px * 13 - ax * 4, hy + s * py * 13 - ay * 4];
      const hi = tip(-1), lo = tip(1), nock = [g.nh[0], g.nh[1]];
      // string and arrow first, the bow over them
      b2.bar(hi[0], hi[1], nock[0], nock[1], WHITE, 2, 1);
      b2.bar(lo[0], lo[1], nock[0], nock[1], WHITE, 2, 1);
      b2.commit();
      const ex = hx + ax * 8, ey = hy + ay * 8;
      b2.bar(nock[0], nock[1], ex, ey, WHITE, 2, 2);
      b2.commit({ rim: true });
      b2.poly([[ex, ey - 2.5], [ex + 5, ey - 1], [ex, ey + 2.5]], STEEL, 2);
      b2.commit({ rim: true });
      // the bow: two limbs from the grip back to the tips
      const mid = (s) => [hx + s * px * 8 - ax * 0.5, hy + s * py * 8 - ay * 0.5];
      for (const s of [-1, 1]) {
        const m = mid(s), t = tip(s);
        b2.limb(hx, hy, m[0], m[1], 2.6, WOOD, { lv: 2 });
        b2.limb(m[0], m[1], t[0], t[1], 2.6, WOOD, { lv: 2 });
      }
      b2.commit({ rim: true });
    },
  });
}

// the knot of three that both the swarm and the festival crowd are
const KNOT = [[-12, -6, 0], [9, -7, 2], [-2, 0, 1]];

function drawCrowd(b, f, kind) {
  KNOT.forEach(([x, gy, off], i) => {
    man(b, x, gy, {
      ph: f + off, L: 9, T: 10, hw: 3, hr: 3.7, nh: [5, -10], ne: [6, -3],
      front(b2, g) {
        const hx = g.nh[0], hy = g.nh[1];
        if (kind === 'swarm') {
          // a torch: short stick, a flame that licks left and right
          b2.rect(hx, hy - 6, 2, 8, WOOD, 2);
          b2.commit({ rim: true });
          const lick = (f + i) & 1;
          b2.ell(hx + 0.5, hy - 10, 3.2, 4, FLAME, { lv: 2 });
          b2.poly([[hx - 1.5, hy - 12], [hx + (lick ? -2 : 3), hy - 18], [hx + 2.5, hy - 12]], FLAME, 2);
          b2.rect(hx, hy - 11, 2, 4, WHITE, 3);
          b2.commit({ rim: true });
        } else {
          // a pennant on a pole, trailing behind
          const top = hy - 15 + (i === 2 ? 2 : 0), wave = (f + i) & 1 ? 1 : -1;
          b2.rect(hx, top, 2, hy + 2 - top, WOOD, 2);
          b2.commit({ rim: true });
          b2.poly([[hx - 1, top], [hx - 1, top + 7], [hx - 12, top + 3.5 + wave]], CLOTH, 2);
          b2.commit({ rim: true });
        }
      },
    });
  });
}

function drawLadder(b, f) {
  const rail = (x) => -13 - 0.12 * (x + 14); // lower rail height at x
  const crew = [man(b, -14, 0, { ph: f, nh: null, fh: [4, 6] }), man(b, 12, 0, { ph: f + 2, nh: null, fh: [4, 6] })];
  // the ladder, carried at the hip on the near side: two rails, rungs between, black behind
  const x0 = -34, x1 = 34;
  b.poly([[x0, rail(x0) - 7], [x1, rail(x1) - 7], [x1, rail(x1) + 1], [x0, rail(x0) + 1]], INK, 2);
  b.commit();
  for (let x = x0 + 4; x < x1 - 2; x += 7) b.rect(x, Math.round(rail(x)) - 6, 2, 7, WOOD, 2);
  b.commit();
  b.bar(x0, rail(x0) - 7, x1, rail(x1) - 7, WOOD, 2, 2);
  b.bevel(true, false);
  b.commit();
  b.bar(x0, rail(x0), x1, rail(x1), WOOD, 2, 2);
  b.bevel(true, false);
  b.commit();
  // the near arms hang over it
  for (const g of crew) arm(b, g.tcx + 2, g.shY, g.x + 3, Math.round(rail(g.x + 3)) - 3, WHITE, false, [g.x + 4, g.shY + 4]);
}

// horse legs per gallop frame: [hip, knee, hoof] for far hind, far front, near hind, near front
const GALLOP = [
  { bob: -1, legs: [[-7, -15, -11, -8, -14, -2], [11, -15, 16, -10, 21, -7], [-9, -15, -14, -8, -18, -2], [9, -15, 14, -9, 19, -4]] },
  { bob: 0, legs: [[-7, -15, -10, -9, -6, -6], [11, -15, 15, -8, 17, -2], [-9, -15, -13, -9, -10, -5], [9, -15, 12, -8, 13, -2]] },
  { bob: 0, legs: [[-7, -15, -3, -8, 0, -2], [11, -15, 13, -9, 10, -5], [-9, -15, -6, -8, -4, -2], [9, -15, 10, -8, 7, -4]] },
  { bob: -1, legs: [[-7, -15, -7, -8, -8, -2], [11, -15, 17, -12, 16, -8], [-9, -15, -10, -8, -12, -2], [9, -15, 14, -11, 12, -6]] },
];

function drawKnight(b, f) {
  const G = GALLOP[f & 3], y = G.bob;
  const hleg = (q, far) => {
    const o = far ? { lv: 1 } : {};
    b.limb(q[0], q[1] + y, q[2], q[3], 4.2, WHITE, o);
    b.limb(q[2], q[3], q[4], q[5], 3, WHITE, o);
    b.rect(q[4] - 1, q[5], 4, 2, WHITE, far ? 1 : 2);
    b.commit({ rim: true });
  };
  hleg(G.legs[0], true);
  hleg(G.legs[1], true);
  // tail
  b.limb(-12, -23 + y, -19, -21 + y, 3.4, WHITE, { lv: 1 });
  b.limb(-19, -21 + y, -22, -13 + y, 3.4, WHITE, { lv: 1 });
  b.commit({ rim: true, edge: true });
  // barrel, neck, head
  b.ell(0, -19 + y, 13.4, 7.4, WHITE, {});
  b.commit({ rim: true, edge: true });
  hleg(G.legs[2], false);
  hleg(G.legs[3], false);
  b.limb(10, -23 + y, 17, -34 + y, 8.4, WHITE, {});
  b.commit({ edge: true });
  b.rect(14, -42 + y, 2, 4, WHITE, 2);
  b.commit({ rim: true });
  // steel face plate
  b.limb(17, -35 + y, 24, -29 + y, 6, STEEL, {});
  b.commit({ rim: true, edge: true });
  b.put(19, -35 + y, INK);
  b.put(20, -35 + y, INK);
  b.commit();
  // steel skirt of the saddle
  b.poly([[-8, -28 + y], [7, -28 + y], [9, -16 + y], [-10, -16 + y]], STEEL, 2);
  b.side(0.3);
  b.commit({ rim: true, edge: true });
  // rider: leg, body, great helm with a plume
  b.limb(1, -26 + y, 4, -15 + y, 3.8, STEEL, {});
  b.rect(4, -15 + y, 5, 2, STEEL, 2);
  b.commit({ rim: true });
  b.ell(-1, -33 + y, 5.2, 6.4, STEEL, {});
  b.commit({ rim: true, edge: true });
  b.ell(0, -42.5 + y, 4.4, 5, STEEL, {});
  b.commit({ rim: true, edge: true });
  b.rect(0, -43 + y, 5, 1, INK);
  b.rect(2, -41 + y, 1, 3, INK);
  b.commit();
  b.limb(-1, -48 + y, -8, -50 + y, 3, WHITE, { lv: 2 });
  b.limb(-8, -50 + y, -11, -45 + y, 2.6, WHITE, { lv: 2 });
  b.commit({ rim: true });
  // lance, couched
  b.bar(-13, -27 + y, 29, -39 + y, WOOD, 2, 2);
  b.commit({ rim: true });
  b.poly([[29, -42 + y], [37, -42 + y], [29, -37 + y]], STEEL, 2);
  b.put(30, -41 + y, WHITE, 3);
  b.put(31, -41 + y, WHITE, 3);
  b.commit({ rim: true });
  // shield on the near arm
  b.poly([[1, -38 + y], [9, -37 + y], [9, -30 + y], [5, -24 + y], [1, -30 + y]], STEEL, 2);
  b.side(0.25, 1);
  b.commit({ rim: true });
  b.rect(4, -36 + y, 2, 9, WHITE, 3);
  b.rect(2, -34 + y, 6, 2, WHITE, 3);
  b.commit();
}

function drawRam(b, f) {
  const turn = f & 1, swing = [0, 1, 2, 1][f & 3];
  wheel(b, -11, -8, 5.4, turn, true);
  wheel(b, 19, -8, 5.4, turn, true);
  // the man who pushes
  man(b, -31, 0, { ph: f, lean: 2, nh: [9, 3], fh: [10, 1] });
  beam(b, -25, -14, 48, 4, false);
  // an open frame, so the log is never hidden: two trestles and a ridge pole
  for (const cx of [-16, 14]) {
    b.limb(cx - 6, -15, cx, -43, 3, WOOD, {});
    b.limb(cx + 6, -15, cx, -43, 3, WOOD, {});
    b.commit({ rim: true });
  }
  beam(b, -22, -46, 43, 3, false);
  // the ropes it hangs from
  for (const x of [-8, 6]) {
    b.rect(x + swing, -43, 2, 16, WHITE, 2);
    b.commit({ rim: true });
  }
  // the log, slung low, swinging, with a heavy steel head well out in front
  const lx = swing;
  b.limb(-23 + lx, -23, 24 + lx, -23, 9.4, WOOD, {});
  b.commit({ rim: true });
  for (const x of [-9, 5]) { b.rect(x + lx, -27, 4, 9, WHITE, 2); b.bevel(false, true); b.commit({ rim: true }); }
  b.rect(24 + lx, -29, 6, 13, STEEL, 2);
  b.poly([[30 + lx, -28], [37 + lx, -23.5], [37 + lx, -22.5], [30 + lx, -18]], STEEL, 2);
  b.bevel(true, true);
  b.commit({ rim: true, edge: true });
  b.rect(26 + lx, -27, 2, 3, WHITE, 3);
  b.commit();
  wheel(b, -16, -6, 5.4, turn, false);
  wheel(b, 14, -6, 5.4, turn, false);
}

function drawCatapult(b, f) {
  const turn = f & 1, sway = [0, 1, 0, -1][f & 3];
  wheel(b, -11, -8, 5.4, turn, true);
  wheel(b, 17, -8, 5.4, turn, true);
  man(b, -36, 0, { ph: f, lean: 2, nh: [10, 4], fh: [11, 2] });
  beam(b, -25, -14, 46, 4, false);
  // counterweight: a boxed load hanging from the short end
  b.bar(6, -32, 8, -29, WHITE, 2, 1);
  b.commit();
  b.rect(3, -29, 11, 10, WOOD, 2);
  b.bevel(true, true);
  b.side(0.3);
  b.commit({ rim: true, edge: true });
  b.rect(3, -25, 11, 1, INK);
  b.rect(8, -29, 1, 10, INK);
  b.commit();
  // the frame and its brace
  b.limb(-13, -15, -1, -39, 3, WOOD, {});
  b.limb(11, -15, -1, -39, 3, WOOD, {});
  b.commit({ rim: true });
  b.bar(-8, -24, 6, -24, WOOD, 2, 2);
  b.commit({ rim: true });
  // the throwing arm, up and back, with the stone in its sling
  const tx = -17, ty = -61;
  b.limb(7, -31, tx, ty, 3.4, WOOD, {});
  b.commit({ rim: true });
  b.rect(-2, -41, 4, 4, STEEL, 2);
  b.put(-2, -41, WHITE, 3);
  b.commit({ rim: true });
  const sx = tx - 5 + sway, sy = ty + 12;
  b.bar(tx, ty, sx - 2, sy - 2, WHITE, 2, 1);
  b.bar(tx + 1, ty, sx + 3, sy - 2, WHITE, 2, 1);
  b.commit();
  b.ell(sx, sy, 4.2, 4.2, WHITE, {});
  b.commit({ rim: true, edge: true });
  wheel(b, -17, -6, 5.4, turn, false);
  wheel(b, 11, -6, 5.4, turn, false);
}

const FIGURES = {
  scouts: { frames: 4, fps: 8, draw: drawScout },
  swarm: { frames: 4, fps: 6, draw: (b, f) => drawCrowd(b, f, 'swarm') },
  ram: { frames: 4, fps: 5, draw: drawRam },
  knights: { frames: 4, fps: 8, draw: drawKnight },
  ladder_crew: { frames: 4, fps: 5, draw: drawLadder },
  archers: { frames: 4, fps: 5, draw: drawArcher },
  impostor: { frames: 4, fps: 5, draw: (b, f) => drawGuard(b, f, true) },
  catapult: { frames: 4, fps: 5, draw: drawCatapult },
  villager: { frames: 4, fps: 5, draw: drawVillager },
  festival: { frames: 4, fps: 6, draw: (b, f) => drawCrowd(b, f, 'festival') },
  gatekeeper: { frames: 4, fps: 5, draw: (b, f) => drawGuard(b, f, false) },
};

// ---------------------------------------------------------------- the frames

function build(id, frame, flip) {
  const b = new Buf(flip);
  FIGURES[id].draw(b, frame);
  b.finish();
  return b;
}

// One box per figure, in figure space facing right, over all its frames, so a
// figure does not jump when its frame changes.
const BOX = {};
export const SIZE = {};
for (const id of Object.keys(FIGURES)) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let f = 0; f < FIGURES[id].frames; f++) {
    const q = build(id, f, false).box;
    x0 = Math.min(x0, q.x0 - OX); x1 = Math.max(x1, q.x1 - OX);
    y0 = Math.min(y0, q.y0 - OY); y1 = Math.max(y1, q.y1 - OY);
  }
  BOX[id] = { x0, x1, y0, y1, mid: Math.floor((x0 + x1) / 2) };
  SIZE[id] = { w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const baked = new Map();

function bake(id, frame, flip, hot) {
  const b = build(id, frame, flip);
  const q = BOX[id], w = q.x1 - q.x0 + 1, h = q.y1 - q.y0 + 1;
  // facing left the figure-space box is mirrored about x = 0
  const left = flip ? -q.x1 : q.x0;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  const im = c.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const bx = OX + left + x, by = OY + q.y0 + y, k = by * BW + bx;
    const mat = b.m[k];
    if (!mat) continue;
    const lv = b.l[k];
    let rgb;
    if (mat === INK) rgb = RGB_BLACK;
    else if (lv === 3) rgb = RGB_WHITE;
    else {
      const col = hot && mat !== FLAME ? RGB_PINK : MAT_RGB[mat];
      if (lv === 2) rgb = col;
      else if (lv === 1) rgb = (bx + by) & 1 ? col : RGB_BLACK;
      else rgb = !(bx & 1) && !(by & 1) ? col : RGB_BLACK;
    }
    const p = (y * w + x) * 4;
    im.data[p] = rgb[0]; im.data[p + 1] = rgb[1]; im.data[p + 2] = rgb[2]; im.data[p + 3] = 255;
  }
  c.putImageData(im, 0, 0);
  // where the canvas goes relative to (sx, sy): the middle of the box on sx, the halo row under the feet on sy
  const mid = flip ? -q.mid : q.mid;
  return { canvas, dx: left - mid, dy: q.y0 };
}

export function drawFigure(ctx, sx, sy, id, { t = 0, flagged = false, dir = 1 } = {}) {
  const F = FIGURES[id];
  if (!F) throw new Error(`unknown figure "${id}"`);
  const frame = ((Math.floor(t * F.fps) % F.frames) + F.frames) % F.frames;
  const flip = dir < 0, hot = !!flagged && id !== 'gatekeeper';
  const key = id + '|' + frame + (flip ? '|l' : '|r') + (hot ? '|p' : '');
  let s = baked.get(key);
  if (!s) baked.set(key, (s = bake(id, frame, flip, hot)));
  ctx.drawImage(s.canvas, Math.round(sx) + s.dx, Math.round(sy) + s.dy);
}

// -------------------------------------------------------------------- present

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const TH = BAYER.map((v) => (v + 0.5) / 16);
const HUES = [RGB_PINK, MAT_RGB[WOOD], MAT_RGB[STEEL], MAT_RGB[CLOTH], MAT_RGB[FLAME]].map((c) => {
  const mx = Math.max(c[0], c[1], c[2]);
  return { c, mx, r: c[0] / mx, g: c[1] / mx, b: c[2] / mx };
});

/**
 * Every pixel becomes black, white, pink or one of the four material
 * colours. Greys go through the kit's 4x4 ordered dither to black and white.
 * A coloured pixel is matched to the nearest of the five hues and dithered
 * between that colour and black by its brightness, so the kit's pink tones
 * come out as in the kit and the pure colours of the sprites pass untouched.
 */
export function present(ctx, width, height) {
  const im = ctx.getImageData(0, 0, width, height);
  const d = im.data;
  for (let y = 0, p = 0; y < height; y++) {
    const row = (y & 3) << 2;
    for (let x = 0; x < width; x++, p += 4) {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const th = TH[row | (x & 3)];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      let o = RGB_BLACK;
      if (mx <= 24 || mx - mn <= 0.12 * mx + 6) {
        if (r + g + b > th * 765) o = RGB_WHITE;
      } else {
        const nr = r / mx, ng = g / mx, nb = b / mx;
        let best = HUES[0], bd = Infinity;
        for (let k = 0; k < HUES.length; k++) {
          const h = HUES[k], dr = nr - h.r, dg = ng - h.g, db = nb - h.b, dd = dr * dr + dg * dg + db * db;
          if (dd < bd) { bd = dd; best = h; }
        }
        if (mx > th * best.mx) o = best.c;
      }
      d[p] = o[0]; d[p + 1] = o[1]; d[p + 2] = o[2]; d[p + 3] = 255;
    }
  }
  ctx.putImageData(im, 0, 0);
}
