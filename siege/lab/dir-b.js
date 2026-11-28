// Direction "b": shaded volumes.
//
// Every figure is a small three-quarter model put together from solids
// (balls, barrels, tubes, boxes, wheels) and lit from the upper left. A solid
// gets its tone from the direction its surface faces, so a helmet, a horse's
// barrel or a roof has a lit side and a shaded side, exactly as the castle
// walls do. Four tones, the kit's own ordered-dither steps:
//     white . light pattern (3 in 4 lit) . checker (2 in 4) . dark (1 in 4)
// plus black line work: a 1 px keyline is cut wherever one part overlaps
// another and a 1 px halo runs round the whole figure, so parts never melt
// into one blob.
//
// The dither pattern is resolved inside each sprite (same 4x4 matrix as the
// stage), so the shading travels with the figure instead of crawling over it
// as it walks. What reaches the stage is pure black, white and pink, which
// the kit's present() passes through untouched; no present() is exported.
//
// Called out (flagged): every lit pixel of the BODY turns pink, the shaded
// faces keep their black, so the volume survives. What a figure CARRIES
// (torch flame, bow, ladder, lance, boulder, dagger ...) stays white: it is
// the part that says which kind it is.
//
// Facing: dir = -1 is not a mirrored picture. The model is mirrored and lit
// again, so the light comes from the upper left in both facings.
//
// One tell per look-alike pair:
//   swarm / festival       flames on short torches / pennants on tall poles
//                          (the same knot of three small figures underneath)
//   impostor / gatekeeper  the impostor holds a drawn dagger behind his back
//                          (white, also when he is called out); the
//                          gatekeeper's hand hangs empty at his side
//   scouts / archers       the archer's longbow; the scout runs leaning
//                          forward with a spyglass and a streaming cape
//
// Sizes at x2: a foot soldier stands 25 to 30 stage pixels to the top of his
// head (the guard's halberd reaches 44), the rabble 20, rider and machines
// 38 to 54. Every figure loops through 8 frames (the catapult 12), each baked
// once per facing to a small canvas, so drawFigure is one drawImage.
//
// Nothing here reads a clock or a random source: animation takes t.

export const META = {
  key: 'b',
  name: 'Shaded volumes',
  pitch: 'Three-quarter models built from lit solids: white, two dither patterns and black give every helmet, horse and beam a lit side and a shaded side.',
  pixel: 2,
};

const TAU = Math.PI * 2;

// tones
const INK = 1, DARK = 2, MID = 3, LIGHT = 4, WHITE = 5;
// what a lit surface resolves to, brightest first
const SOFT = [WHITE, LIGHT, MID, DARK];   // big solids: all four steps
const HARD = [WHITE, MID, MID, MID];      // small solids: lit or shaded
const FLAT = [WHITE, LIGHT, MID, MID];    // flat faces: never darker than the checker
// materials
const BODY = 0, TRIM = 1;

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const LIT_OF_16 = [0, 0, 4, 8, 12, 16];
// light from the upper left, a little towards the viewer (x right, y up, z out of the screen)
const LX = -0.5, LY = 0.6, LZ = 0.62;

/** A figure being built: a small tone map with its feet at (0, 0), y up. */
class Model {
  constructor(w, h, flip) {
    this.w = w;
    this.h = h;
    this.flip = flip;
    this.ox = (w - 1) >> 1;
    this.oy = h - 2;
    this.tone = new Uint8Array(w * h);
    this.mat = new Uint8Array(w * h);
    this.stack = [];
    this.m = BODY;
  }
  put(x, y, t) {
    const bx = this.ox + (this.flip ? -x : x), by = this.oy - y;
    if (bx < 0 || by < 0 || bx >= this.w || by >= this.h) return;
    const i = by * this.w + bx;
    this.tone[i] = t;
    this.mat[i] = this.m;
  }
  /** Tone of a surface facing (nx, ny, nz). */
  lit(nx, ny, nz, tones = SOFT) {
    if (this.flip) nx = -nx;
    const l = nx * LX + ny * LY + nz * LZ;
    return tones[l >= 0.5 ? 0 : l >= 0.2 ? 1 : l >= -0.25 ? 2 : 3];
  }
  // ---- layers: a part is drawn on its own layer and cut into what is below
  push() {
    this.stack.push([this.tone, this.mat]);
    this.tone = new Uint8Array(this.w * this.h);
    this.mat = new Uint8Array(this.w * this.h);
  }
  pop(key = true) {
    const top = this.tone, tm = this.mat, { w, h } = this;
    [this.tone, this.mat] = this.stack.pop();
    if (key) {
      // 'shade' cuts the line only below and to the right: the shadow a part throws
      const lo = key === 'shade' ? 0 : -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!top[y * w + x]) continue;
        for (let b = lo; b <= 1; b++) for (let a = lo; a <= 1; a++) {
          const X = x + a, Y = y + b;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X;
          if (!top[j] && this.tone[j]) this.tone[j] = INK;
        }
      }
    }
    for (let i = 0; i < top.length; i++) if (top[i]) { this.tone[i] = top[i]; this.mat[i] = tm[i]; }
  }
  part(fn, key = true) {
    this.push();
    fn();
    this.pop(key);
  }
  /** Draw fn as something carried: it stays white when the figure is called out. */
  trim(fn) {
    const m = this.m;
    this.m = TRIM;
    fn();
    this.m = m;
  }
  // ---- flat primitives
  px(x, y, t) {
    this.put(Math.round(x), Math.round(y), t);
  }
  rect(x0, y0, x1, y1, t) {
    x0 = Math.round(x0); x1 = Math.round(x1); y0 = Math.round(y0); y1 = Math.round(y1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.put(x, y, t);
  }
  line(x0, y0, x1, y1, t) {
    x0 = Math.round(x0); x1 = Math.round(x1); y0 = Math.round(y0); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.put(x0, y0, t);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  /** A capsule: a thick line with round ends, one flat tone (or shaded when tones is a list). */
  limb(x0, y0, x1, y1, w, t) {
    this.tube(x0, y0, x1, y1, w / 2, w / 2, t);
  }
  /** A tapered capsule, shaded as a round bar when t is a tone list. */
  tube(x0, y0, x1, y1, r0, r1, t = SOFT) {
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
    const R = Math.max(r0, r1);
    for (let y = Math.floor(Math.min(y0, y1) - R); y <= Math.ceil(Math.max(y0, y1) + R); y++) {
      for (let x = Math.floor(Math.min(x0, x1) - R); x <= Math.ceil(Math.max(x0, x1) + R); x++) {
        let u = len2 ? ((x - x0) * dx + (y - y0) * dy) / len2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const r = r0 + (r1 - r0) * u;
        const vx = x - (x0 + dx * u), vy = y - (y0 + dy * u);
        const d2 = vx * vx + vy * vy;
        if (d2 > r * r + 0.01) continue;
        if (typeof t === 'number') { this.put(x, y, t); continue; }
        const k = r + 0.4, nx = vx / k, ny = vy / k;
        this.put(x, y, this.lit(nx, ny, Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), t));
      }
    }
  }
  ball(cx, cy, r, t = SOFT) {
    this.tube(cx, cy, cx, cy, r, r, t);
  }
  disc(cx, cy, r, t) {
    this.tube(cx, cy, cx, cy, r + 0.25, r + 0.25, t);
  }
  /** An ellipsoid, shaded when t is a tone list. */
  ell(cx, cy, rx, ry, t = SOFT) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const a = (x - cx) / rx, b = (y - cy) / ry;
        if (a * a + b * b > 1.02) continue;
        if (typeof t === 'number') { this.put(x, y, t); continue; }
        const nx = (x - cx) / (rx + 0.4), ny = (y - cy) / (ry + 0.4);
        this.put(x, y, this.lit(nx, ny, Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), t));
      }
    }
  }
  /** An upright round body from y0 (radius r0) to y1 (radius r1). */
  barrel(cx, y0, y1, r0, r1, t = SOFT) {
    y0 = Math.round(y0); y1 = Math.round(y1);
    for (let y = y0; y <= y1; y++) {
      const r = y1 === y0 ? r0 : r0 + ((r1 - r0) * (y - y0)) / (y1 - y0);
      for (let x = Math.ceil(cx - r); x <= Math.floor(cx + r); x++) {
        if (typeof t === 'number') { this.put(x, y, t); continue; }
        const nx = (x - cx) / (r + 0.5);
        this.put(x, y, this.lit(nx, 0.12, Math.sqrt(Math.max(0, 1 - nx * nx)), t));
      }
    }
  }
  /**
   * A convex polygon. t is a tone, a normal [nx, ny, nz] (lit as a flat
   * face) or a function (x, y) => tone. Rows and ends are taken generously,
   * so thin shapes and sharp tips keep their pixels.
   */
  poly(pts, t) {
    const tone = Array.isArray(t) ? this.lit(t[0], t[1], t[2], FLAT) : t;
    const n = pts.length;
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    for (let y = Math.ceil(lo - 0.45); y <= Math.floor(hi + 0.45); y++) {
      let xa = Infinity, xb = -Infinity;
      for (const off of [-0.45, 0, 0.45]) {
        const yy = Math.min(hi, Math.max(lo, y + off));
        for (let k = 0; k < n; k++) {
          const a = pts[k], b = pts[(k + 1) % n];
          const ya = Math.min(a[1], b[1]), yb = Math.max(a[1], b[1]);
          if (yy < ya || yy > yb) continue;
          if (yb === ya) { xa = Math.min(xa, a[0], b[0]); xb = Math.max(xb, a[0], b[0]); continue; }
          const x = a[0] + ((yy - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
          if (x < xa) xa = x;
          if (x > xb) xb = x;
        }
      }
      for (let x = Math.ceil(xa - 0.45); x <= Math.floor(xb + 0.45); x++) this.put(x, y, typeof tone === 'function' ? tone(x, y) : tone);
    }
  }
  // ---- finishing
  /** Fill what the figure encloses with black, then run a black halo round it. */
  finish() {
    const { w, h, tone } = this;
    const out = new Uint8Array(w * h);
    const todo = [];
    const seed = (x, y) => {
      const i = y * w + x;
      if (!tone[i] && !out[i]) { out[i] = 1; todo.push(i); }
    };
    for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
    for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }
    while (todo.length) {
      const i = todo.pop(), x = i % w, y = (i - x) / w;
      if (x > 0) seed(x - 1, y);
      if (x < w - 1) seed(x + 1, y);
      if (y > 0) seed(x, y - 1);
      if (y < h - 1) seed(x, y + 1);
    }
    for (let i = 0; i < tone.length; i++) if (!tone[i] && !out[i]) tone[i] = INK;
    const halo = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (tone[y * w + x]) continue;
      let near = false;
      for (let b = -1; b <= 1 && !near; b++) for (let a = -1; a <= 1; a++) {
        const X = x + a, Y = y + b;
        if (X >= 0 && Y >= 0 && X < w && Y < h && tone[Y * w + X] > INK) { near = true; break; }
      }
      if (near) halo.push(y * w + x);
    }
    for (const i of halo) tone[i] = INK;
    return this;
  }
}

// ------------------------------------------------------------- shared parts

/** 0 with the feet apart, 1 as the legs pass: the small rise in a walk. */
const bobOf = (p) => Math.round(0.5 - 0.5 * Math.cos(2 * TAU * p));

/**
 * Two legs walking. The near leg is lit, the far leg is in shade and stands
 * one pixel higher and further forward (three-quarter view). p = 0 is the
 * stride at its widest with the near leg in front.
 */
function legs(S, x, hip, p, { stride = 3.4, lift = 2, w = 3, g = 0, near = WHITE, far = MID, boot = 2 } = {}) {
  const leg = (ph, hx, hy, tone, ground) => {
    const c = Math.cos(TAU * ph), s = Math.sin(TAU * ph);
    const up = s < 0 ? -s * lift : 0;
    const fx = hx + stride * c, fy = ground + up;
    const kx = (hx + fx) / 2 + (up > 0 ? 1.3 : 0.3), ky = (hy + fy) / 2 + 0.5;
    S.part(() => {
      S.limb(hx, hy, kx, ky, w, tone);
      S.limb(kx, ky, fx, fy + 1, w, tone);
      if (boot) S.rect(Math.round(fx) - 1, Math.round(fy), Math.round(fx) + boot, Math.round(fy) + 1, tone);
    });
  };
  leg(p + 0.5, x + 1.5, hip, far, g + 1);
  leg(p, x - 1, hip, near, g);
}

/** Depth: z towards the viewer. Far things sit up and to the right. */
const P = (X, Y, Z, lift = 0) => [X - 0.5 * Z, Y - 0.5 * Z + lift];

/** The three faces of a box you can see: front end, near side, top (top tone can be forced). */
function box(S, X0, X1, Y0, Y1, Z0, Z1, lift, top) {
  const p = (X, Y, Z) => P(X, Y, Z, lift);
  S.poly([p(X1, Y0, Z1), p(X1, Y0, Z0), p(X1, Y1, Z0), p(X1, Y1, Z1)], [1, 0, 0]);
  S.poly([p(X0, Y0, Z1), p(X1, Y0, Z1), p(X1, Y1, Z1), p(X0, Y1, Z1)], [0, 0, 1]);
  S.poly([p(X0, Y1, Z1), p(X1, Y1, Z1), p(X1, Y1, Z0), p(X0, Y1, Z0)], top || [0, 1, 0]);
}

/** A spoked wheel seen from its near side. ang turns it. */
function wheel(S, cx, cy, r, ang, near = true) {
  const rim = near ? WHITE : MID;
  S.part(() => {
    S.disc(cx + 1, cy + 1, r, near ? MID : DARK); // the tread
    S.disc(cx, cy, r, rim);
    S.disc(cx, cy, r - 2, INK);
    for (let k = 0; k < 4; k++) {
      const a = ang + (k * TAU) / 4;
      S.line(cx, cy, cx + Math.cos(a) * (r - 1), cy + Math.sin(a) * (r - 1), rim);
    }
    S.rect(cx, cy, cx, cy, rim);
  });
}

// ------------------------------------------------------------------ figures

function scouts(S, p) {
  const bob = bobOf(p);
  const f = Math.round(Math.sin(TAU * p * 2));
  // cape, streaming behind
  S.part(() => S.poly([[2, 19 + bob], [-14, 17 + bob + f], [-13, 11 + bob - f], [-2, 10 + bob]], MID));
  legs(S, -1, 9 + bob, p, { stride: 5.4, lift: 3 });
  // torso, leaning into the run
  S.part(() => S.tube(-1, 10 + bob, 3, 17 + bob, 3.4, 3.2, HARD));
  // hooded head
  S.part(() => {
    S.ball(6, 21.5 + bob, 3.5, HARD);
    S.poly([[4, 25 + bob], [-1, 24 + bob + f], [3, 19 + bob]], WHITE);
    S.rect(8, 21 + bob, 9, 22 + bob, INK);
  });
  // near arm holds a spyglass to the eye
  S.part(() => {
    S.limb(3, 17 + bob, 7, 15 + bob, 2.6, WHITE);
    S.limb(7, 15 + bob, 10, 20 + bob, 2.6, WHITE);
  });
  S.trim(() => S.part(() => {
    S.limb(10, 22 + bob, 17, 23 + bob, 2.2, WHITE);
    S.rect(17, 21 + bob, 18, 24 + bob, WHITE);
  }));
}

function archers(S, p) {
  const y = bobOf(p);
  const grip = [13, 19 + y], tipA = [6, 30 + y], tipB = [12, 6 + y], hand = [3, 18 + y];
  // the bow arm (far) reaches forward
  S.part(() => S.limb(2, 18 + y, grip[0], grip[1], 2.2, WHITE));
  // quiver on the back, two shafts showing
  S.part(() => {
    S.limb(-5, 12 + y, -7, 19 + y, 3.4, WHITE);
    S.px(-8, 22 + y, WHITE);
    S.px(-6, 22 + y, WHITE);
  });
  legs(S, 0, 9 + y, p, { stride: 3.2 });
  S.part(() => S.barrel(0, 9 + y, 19 + y, 3.4, 4, HARD));
  // head under a peaked cap with a feather
  S.part(() => {
    S.ball(0.5, 22.5 + y, 3.4, HARD);
    S.poly([[-3.4, 25 + y], [6, 25 + y], [-1, 28 + y]], WHITE);
    S.rect(2, 23 + y, 3, 23 + y, INK);
  });
  S.trim(() => S.part(() => S.line(-2, 28 + y, -5, 31 + y, WHITE)));
  // the drawing arm (near), elbow high and back
  S.part(() => {
    S.limb(-3, 18 + y, -6, 17 + y, 2.6, WHITE);
    S.limb(-6, 17 + y, hand[0], hand[1], 2.6, WHITE);
  }, 'shade');
  // string, arrow and bow
  S.trim(() => {
    S.line(tipA[0], tipA[1], hand[0] + 1, hand[1] + 1, WHITE);
    S.line(hand[0] + 1, hand[1] - 1, tipB[0], tipB[1], WHITE);
    S.part(() => {
      S.line(hand[0] + 1, hand[1], 18, 21 + y, WHITE);
      S.rect(17, 21 + y, 19, 22 + y, WHITE);
      S.px(19, 23 + y, WHITE);
      S.px(18, 20 + y, WHITE);
    });
    S.part(() => {
      const m1 = [12.5, 27 + y], m2 = [16, 13 + y];
      S.limb(tipA[0], tipA[1], m1[0], m1[1], 2.2, WHITE);
      S.limb(m1[0], m1[1], grip[0] + 2, grip[1] + 1, 2.2, WHITE);
      S.limb(grip[0] + 2, grip[1] + 1, m2[0], m2[1], 2.2, WHITE);
      S.limb(m2[0], m2[1], tipB[0], tipB[1], 2.2, WHITE);
    });
  });
}

/** The castle's guard, and the man dressed as him. */
function guard(S, p, impostor) {
  const y = bobOf(p);
  // halberd, held in the far hand behind the shield
  S.trim(() => S.part(() => {
    S.rect(11, 1, 12, 36 + y, WHITE);
    S.poly([[10, 36 + y], [13, 36 + y], [11.5, 43 + y]], WHITE);
    S.poly([[13, 30 + y], [17, 28 + y], [17, 37 + y], [13, 35 + y]], WHITE);
  }));
  // shield on the far arm, its face turned to the front, with a boss
  S.part(() => {
    S.poly([[4, 21 + y], [13, 21 + y], [13, 12 + y], [8.5, 6 + y], [4, 12 + y]], (x) => (S.flip ? x > 6 : x < 10) ? WHITE : MID);
    S.disc(8.5, 14.5 + y, 2.2, INK);
    S.rect(8, 14 + y, 9, 15 + y, WHITE);
  });
  legs(S, 0, 10 + y, p, { stride: 3.8 });
  // tabard: skirt, body, belt
  S.part(() => {
    S.barrel(0, 9 + y, 11 + y, 5.2, 4.4, HARD);
    S.barrel(0, 11 + y, 19 + y, 4.4, 4.8, HARD);
  });
  // head in a round helmet with a rim and a nose guard
  S.part(() => {
    S.ball(1, 22 + y, 3.6, HARD);
    S.rect(2, 21 + y, 5, 22 + y, INK);
  });
  S.part(() => {
    S.barrel(1, 23 + y, 26 + y, 4.6, 3.8, HARD);
    S.barrel(1, 27 + y, 28 + y, 3, 1.6, HARD);
    S.rect(-4, 23 + y, 6, 23 + y, WHITE);
    S.px(1, 29 + y, WHITE);
    S.rect(4, 20 + y, 4, 22 + y, WHITE);
  });
  if (!impostor) {
    // near arm hangs at his side, the hand empty
    const sw = Math.round(1.5 * Math.cos(TAU * p));
    S.part(() => {
      S.limb(-3, 18 + y, -4 - sw * 0.5, 14 + y, 2.8, WHITE);
      S.limb(-4 - sw * 0.5, 14 + y, -4 - sw, 10 + y, 2.8, WHITE);
    }, 'shade');
  } else {
    // near arm bent behind his back, a drawn dagger in the fist
    S.part(() => {
      S.limb(-3, 18 + y, -6, 15 + y, 2.8, WHITE);
      S.limb(-6, 15 + y, -6, 11 + y, 2.8, WHITE);
    }, 'shade');
    S.trim(() => S.part(() => {
      S.limb(-7, 10 + y, -13, 4 + y, 2.2, WHITE);
      S.line(-10, 11 + y, -6, 7 + y, WHITE);
    }));
  }
}

function villager(S, p) {
  const y = bobOf(p);
  // far arm swings
  const sw = Math.round(2 * Math.cos(TAU * p));
  S.part(() => S.limb(2, 16 + y, 3 - sw, 10 + y, 2.6, MID));
  legs(S, 0, 7 + y, p, { stride: 2.6, lift: 1.5 });
  // long tunic
  S.part(() => S.barrel(0, 5 + y, 17 + y, 5.4, 3.6, HARD));
  // sack over the shoulder
  S.part(() => {
    S.ball(-5.5, 14 + y, 4.4, SOFT);
    S.limb(-3, 17 + y, -1, 18 + y, 2, WHITE);
  });
  // head and a wide straw hat
  S.part(() => S.ball(0.5, 20.5 + y, 3.3, HARD));
  S.rect(3, 20 + y, 3, 21 + y, INK);
  S.part(() => {
    S.ell(0.5, 23 + y, 7, 1.7, HARD);
    S.ell(0.5, 24.8 + y, 3.2, 2.4, HARD);
  });
  // near arm up to the neck of the sack
  S.part(() => S.limb(0, 16 + y, -2, 18 + y, 2.6, WHITE));
}

/** Paste rows of pixels, top row first, centred on x. # is white, x is the checker, o is black. */
function art(S, x, top, rows) {
  const half = (rows[0].length - 1) >> 1;
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const c = row[i];
      if (c === '.') continue;
      S.put(Math.round(x) + i - half, Math.round(top) - j, c === '#' ? WHITE : c === 'x' ? MID : INK);
    }
  });
}

const FLAME = [[
  '....#...',
  '...##...',
  '..###...',
  '..###.#.',
  '.####.#.',
  '.######.',
  '########',
  '########',
  '########',
  '.######.',
], [
  '...#....',
  '...##...',
  '...###..',
  '.#.###..',
  '.#.####.',
  '.######.',
  '########',
  '########',
  '########',
  '.######.',
]];

/** One of the rabble: small, in a hood, one arm up. carry draws what is in the hand. */
function rabble(S, x, g, p, carry) {
  const b = bobOf(p), y = g + b;
  S.part(() => {
    // the raised arm is the far one, so the head stays whole
    S.part(() => S.limb(x + 3, y + 11, x + 6, y + 15, 2.6, MID));
    legs(S, x, g + 5 + b, p, { stride: 2.4, lift: 1.5, w: 2.6, g, boot: 1 });
    S.part(() => S.barrel(x, y + 4, y + 12, 4.2, 3, HARD));
    S.part(() => {
      S.ball(x, y + 15.5, 3.3, HARD);
      S.rect(x + 1, y + 15, x + 2, y + 16, INK);
    });
    S.part(() => S.rect(x + 5, y + 15, x + 7, y + 16, WHITE));
    S.trim(() => S.part(() => carry(x + 6, y + 16)));
  });
}

const KNOT = [[-2, 6, 0.3], [-12, 0, 0], [7, 1, 0.55]];

function swarm(S, p, f) {
  KNOT.forEach(([x, g, ph], i) => {
    rabble(S, x, g, p + ph, (hx, hy) => {
      const top = hy + 4 + (i === 1 ? 1 : 0);
      S.rect(hx, hy - 2, hx + 1, top, WHITE);
      S.rect(hx - 1, top + 1, hx + 2, top + 2, MID);
      art(S, hx + 1, top + 12, FLAME[(f + i) & 1]);
      if (((f + i) & 3) === 1) S.px(hx - 2, top + 14, WHITE);
      if (((f + i) & 3) === 3) S.px(hx + 3, top + 14, WHITE);
    });
  });
}

function festival(S, p, f) {
  KNOT.forEach(([x, g, ph], i) => {
    rabble(S, x, g, p + ph, (hx, hy) => {
      const top = hy + 16 + (i === 1 ? 2 : 0);
      const wave = [0, 1, 0, -1][(f + i) & 3];
      S.rect(hx, hy - 2, hx + 1, top, WHITE);
      S.poly([[hx, top], [hx, top - 6], [hx - 9, top - 3 + wave]], WHITE);
    });
  });
}

function bearer(S, x, p, yL) {
  const y = bobOf(p);
  // far arm up to the ladder
  S.part(() => S.limb(x + 3, 16 + y, x + 6, yL(x + 6), 2.4, MID));
  legs(S, x, 8 + y, p, { stride: 3 });
  S.part(() => S.barrel(x, 8 + y, 17 + y, 3.8, 4.4, HARD));
  // head in a skull cap
  S.part(() => {
    S.ball(x + 0.5, 20.5 + y, 3.4, HARD);
    S.rect(x - 2, 21 + y, x + 4, 21 + y, INK);
    S.rect(x + 3, 19 + y, x + 3, 20 + y, INK);
  });
  // near arm, up past the back of the head
  S.part(() => {
    S.limb(x - 3, 17 + y, x - 5, 20 + y, 2.6, WHITE);
    S.limb(x - 5, 20 + y, x - 5, yL(x - 5), 2.6, WHITE);
  });
}

function ladderCrew(S, p) {
  const A = [-33, 25], B = [31, 35];
  const at = (u) => [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u];
  const off = [-2, 6];
  const y = Math.max(bobOf(p), bobOf(p + 0.25));
  const yL = (x) => A[1] + ((x - A[0]) / (B[0] - A[0])) * (B[1] - A[1]) + y;
  bearer(S, -14, p, yL);
  bearer(S, 14, p + 0.5, yL);
  S.trim(() => S.part(() => {
    for (let k = 0; k <= 8; k++) {
      const q = at(0.05 + k * 0.1125);
      S.limb(q[0], q[1] + y, q[0] + off[0], q[1] + off[1] + y, 1.8, WHITE);
    }
    S.limb(A[0], A[1] + y, B[0], B[1] + y, 2.2, WHITE);
    S.limb(A[0] + off[0], A[1] + off[1] + y, B[0] + off[0], B[1] + off[1] + y, 2.2, WHITE);
  }));
}

function horseLeg(S, ax, ay, ph, tone, hind) {
  const s = Math.sin(TAU * ph), c = Math.cos(TAU * ph);
  const a = 0.7 * s + (hind ? 0.15 : 0);
  const b = a - 0.3 - 0.9 * Math.max(0, c);
  const kx = ax + 6.5 * Math.sin(a), ky = ay - 6.5 * Math.cos(a);
  const hx = kx + 7.5 * Math.sin(b), hy = Math.max(1, ky - 7.5 * Math.cos(b));
  S.part(() => {
    S.limb(ax, ay, kx, ky, 3.8, tone);
    S.limb(kx, ky, hx, hy, 2.6, tone);
    S.rect(Math.round(hx) - 1, Math.round(hy) - 1, Math.round(hx) + 1, Math.round(hy), tone);
  });
}

function knights(S, p) {
  const g = p + 0.25;
  const y = Math.round(0.5 + 0.5 * Math.sin(TAU * p + 1));
  // tail
  const tw = Math.round(1.5 * Math.sin(TAU * p));
  S.part(() => { S.limb(-14, 21 + y, -18, 20 + y, 3.2, MID); S.limb(-18, 20 + y, -20 - tw, 12 + y, 3.4, MID); });
  // far legs
  horseLeg(S, -10, 15 + y, g + 0.62, MID, true);
  horseLeg(S, 9, 15 + y, g + 0.12, MID, false);
  // barrel, rump, chest, neck
  S.part(() => {
    S.ell(-2, 18 + y, 12, 6, SOFT);
    S.ball(-11, 19 + y, 5.6, SOFT);
    S.ball(8, 19 + y, 6, SOFT);
    S.tube(9, 22 + y, 16, 30 + y, 4.2, 3.2, SOFT);
  });
  // mane
  S.part(() => S.limb(9, 26 + y, 14, 33 + y, 2.4, MID), false);
  // head, ears, eye
  S.part(() => {
    S.ball(16, 31 + y, 3.4, HARD);
    S.tube(16, 31 + y, 24, 25.5 + y, 3, 2, HARD);
    S.rect(13, 34 + y, 14, 36 + y, WHITE);
    S.px(15, 37 + y, WHITE);
    S.px(18, 31 + y, INK);
  });
  // near legs
  horseLeg(S, -11, 15 + y, g + 0.5, WHITE, true);
  horseLeg(S, 8, 15 + y, g, WHITE, false);
  // saddle cloth
  S.part(() => S.poly([[-8, 22 + y], [1, 22 + y], [2, 16 + y], [-9, 16 + y]], MID));
  // rider: leg, body, helm, plume
  S.part(() => { S.limb(-3, 22 + y, -1, 14 + y, 3.2, WHITE); S.rect(-1, 12 + y, 2, 13 + y, WHITE); });
  S.part(() => S.barrel(-4, 22 + y, 31 + y, 4.2, 4.6, HARD));
  S.part(() => {
    S.barrel(-3, 32 + y, 38 + y, 3.8, 3.8, HARD);
    S.rect(-2, 36 + y, 1, 36 + y, INK);
    S.rect(-6, 38 + y, 0, 38 + y, WHITE);
  });
  S.trim(() => S.part(() => {
    S.limb(-3, 39 + y, -7, 42 + y, 2.6, WHITE);
    S.limb(-7, 42 + y, -11, 40 + y + tw, 2.6, WHITE);
  }));
  // lance under the near arm
  S.trim(() => S.part(() => {
    S.limb(-14, 28 + y, 28, 39 + y, 2.2, WHITE);
    S.poly([[27, 37.4 + y], [28, 40.6 + y], [31, 40 + y]], WHITE);
  }));
  // shield on the near arm
  S.part(() => {
    S.poly([[-9, 30 + y], [-1, 30 + y], [-1, 24 + y], [-5, 19 + y], [-9, 24 + y]], (x) => (S.flip ? x > -7 : x < -3) ? WHITE : MID);
    S.disc(-5, 26 + y, 1.2, INK);
    S.px(-5, 26 + y, WHITE);
  });
}

const CHASSIS_LIFT = 3;

function ram(S, p) {
  const X = 1;
  const turn = -TAU * p * 2;
  const q = (x, y, z) => P(x + X, y, z, CHASSIS_LIFT);
  const swing = Math.round(-4 + 4 * Math.cos(TAU * p));
  // far wheels
  for (const wx of [-14, 10]) { const c = q(wx, 5, -6); wheel(S, c[0], c[1], 5, turn, false); }
  // bed, its top in the shade of the roof
  S.part(() => box(S, -20 + X, 14 + X, 6, 8, -6, 6, CHASSIS_LIFT, INK));
  // far posts
  for (const px of [-18, 12]) { const a = q(px, 8, -6), b = q(px, 22, -6); S.part(() => S.limb(a[0], a[1], b[0], b[1], 2, MID)); }
  // the log, slung under the ridge, banded, with an iron head
  {
    const a = q(-24 + swing, 10, 0), b = q(24 + swing, 10, 0);
    S.part(() => {
      S.tube(a[0], a[1], b[0], b[1], 3.6, 3.6, HARD);
      for (const u of [0.25, 0.6]) S.rect(a[0] + (b[0] - a[0]) * u, a[1] - 4, a[0] + (b[0] - a[0]) * u, a[1] + 4, INK);
    });
    S.trim(() => S.part(() => {
      S.tube(b[0] - 1, b[1], b[0] + 6, b[1], 4.8, 1.6, HARD);
    }));
  }
  // near posts
  for (const px of [-18, 12]) { const a = q(px, 8, 6), b = q(px, 22, 6); S.part(() => S.limb(a[0], a[1], b[0], b[1], 2.6, WHITE)); }
  // roof: the front gable, then the near slope with its plank lines
  S.part(() => {
    const e0 = q(-22, 22, 8), e1 = q(16, 22, 8), r0 = q(-22, 34, 0), r1 = q(16, 34, 0), f1 = q(16, 22, -8);
    S.poly([e1, f1, r1], [1, 0, 0]);
    S.poly([e0, e1, r1, r0], [0, 0.5, 0.86]);
    S.line(e1[0], e1[1], r1[0], r1[1], INK);
    for (const u of [0.36, 0.7]) {
      S.line(e0[0] + (r0[0] - e0[0]) * u + 1, e0[1] + (r0[1] - e0[1]) * u, e1[0] + (r1[0] - e1[0]) * u - 1, e1[1] + (r1[1] - e1[1]) * u, INK);
    }
  });
  // near wheels
  for (const wx of [-14, 10]) { const c = q(wx, 5, 6); wheel(S, c[0], c[1], 5, turn, true); }
}

function catapult(S, f) {
  const N = 12;
  const p = f / N;
  const X = 4;
  const turn = -TAU * p * 3;
  const q = (x, y, z) => P(x + X, y, z, CHASSIS_LIFT);
  // arm angle (degrees from straight ahead) and where the boulder is, frame by frame
  const ANG = [135, 143, 150, 153, 112, 86, 86, 88, 98, 112, 126, 135][f];
  const FLY = [null, null, null, null, null, [4, 46], [15, 49], [25, 47], null, null, null, null][f];
  const loaded = f <= 4;
  for (const wx of [-14, 10]) { const c = q(wx, 5, -6); wheel(S, c[0], c[1], 5, turn, false); }
  S.part(() => box(S, -20 + X, 14 + X, 6, 9, -6, 6, CHASSIS_LIFT));
  // far upright and brace
  {
    const a = q(-3, 9, -5), b = q(-3, 29, -5), c = q(11, 9, -5), d = q(-3, 23, -5);
    S.part(() => { S.limb(a[0], a[1], b[0], b[1], 2.4, MID); S.limb(c[0], c[1], d[0], d[1], 1.6, MID); });
  }
  // throwing arm with its cup
  {
    const piv = q(-7, 10, 0), a = (ANG * Math.PI) / 180;
    const tip = [piv[0] + 28 * Math.cos(a), piv[1] + 28 * Math.sin(a)];
    S.part(() => {
      S.limb(piv[0], piv[1], tip[0], tip[1], 3.6, WHITE);
      S.disc(tip[0], tip[1], 2.4, WHITE);
      S.disc(piv[0], piv[1], 2.6, WHITE);
      S.px(piv[0], piv[1], INK);
    });
    if (loaded) {
      const n = [Math.cos(a - Math.PI / 2), Math.sin(a - Math.PI / 2)];
      S.trim(() => S.part(() => S.ball(tip[0] + n[0] * 3.4, tip[1] + n[1] * 3.4, 3.6, SOFT)));
    }
  }
  if (FLY) S.trim(() => S.part(() => S.ball(FLY[0] + X, FLY[1], 3.6, SOFT)));
  // near upright, brace and the padded stop beam
  {
    const a = q(-3, 9, 5), b = q(-3, 29, 5), c = q(11, 9, 5), d = q(-3, 23, 5), e = q(-3, 28, -5);
    S.part(() => { S.limb(a[0], a[1], b[0], b[1], 2.8, WHITE); S.limb(c[0], c[1], d[0], d[1], 1.8, WHITE); });
    S.part(() => S.limb(b[0], b[1] - 1, e[0], e[1], 2.4, MID));
  }
  for (const wx of [-14, 10]) { const c = q(wx, 5, 6); wheel(S, c[0], c[1], 5, turn, true); }
}

// ---------------------------------------------------------------- catalogue

// frames in one loop, seconds a loop takes, canvas size (odd width; feet at the middle)
const KIND = {
  scouts: { n: 8, period: 0.5, w: 41, h: 31, build: (S, p) => scouts(S, p) },
  swarm: { n: 8, period: 0.8, w: 41, h: 45, build: (S, p, f) => swarm(S, p, f) },
  ram: { n: 8, period: 1.6, w: 75, h: 41, build: (S, p) => ram(S, p) },
  knights: { n: 8, period: 0.56, w: 67, h: 50, build: (S, p) => knights(S, p) },
  ladder_crew: { n: 8, period: 0.8, w: 75, h: 46, build: (S, p) => ladderCrew(S, p) },
  archers: { n: 8, period: 0.8, w: 43, h: 36, build: (S, p) => archers(S, p) },
  impostor: { n: 8, period: 0.8, w: 39, h: 48, build: (S, p) => guard(S, p, true) },
  catapult: { n: 12, period: 2.6, w: 73, h: 58, build: (S, p, f) => catapult(S, f) },
  villager: { n: 8, period: 0.9, w: 29, h: 31, build: (S, p) => villager(S, p) },
  festival: { n: 8, period: 0.8, w: 41, h: 46, build: (S, p, f) => festival(S, p, f) },
  gatekeeper: { n: 8, period: 0.8, w: 39, h: 48, build: (S, p) => guard(S, p, false) },
};

export const SIZE = Object.fromEntries(Object.entries(KIND).map(([id, k]) => [id, { w: k.w, h: k.h }]));

// ------------------------------------------------------------------- baking

const WHITE_RGB = [255, 255, 255], PINK_RGB = [243, 134, 161];

/** The tone map of one frame of one figure in one facing, built on first use. */
function modelOf(kind, frame, flip) {
  const slots = kind.models || (kind.models = [[], []]);
  let model = slots[flip][frame];
  if (!model) {
    model = new Model(kind.w, kind.h, flip === 1);
    kind.build(model, frame / kind.n, frame);
    model.finish();
    model.canvas = [null, null];
    slots[flip][frame] = model;
  }
  return model;
}

/** That tone map as a picture: black, white and (called out) pink, dithered in the sprite's own grid. */
function canvasOf(model, hot) {
  let c = model.canvas[hot];
  if (c) return c;
  const { w, h, tone, mat } = model;
  c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  const im = g.createImageData(w, h);
  const d = im.data;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const t = tone[i];
    if (!t) continue;
    const on = BAYER[((y & 3) << 2) | (x & 3)] < LIT_OF_16[t];
    const rgb = hot && mat[i] === BODY ? PINK_RGB : WHITE_RGB;
    const o = i * 4;
    if (on) { d[o] = rgb[0]; d[o + 1] = rgb[1]; d[o + 2] = rgb[2]; }
    d[o + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  model.canvas[hot] = c;
  return c;
}

export function drawFigure(ctx, sx, sy, id, { t = 0, flagged = false, dir = 1 } = {}) {
  const kind = KIND[id];
  if (!kind) return;
  const u = t === t ? t / kind.period : 0;
  const frame = Math.floor((u - Math.floor(u)) * kind.n) % kind.n;
  const hot = flagged && id !== 'gatekeeper' ? 1 : 0; // the castle's own are never called out
  const model = modelOf(kind, frame, dir < 0 ? 1 : 0);
  ctx.drawImage(canvasOf(model, hot), Math.round(sx) - model.ox, Math.round(sy) - 1 - model.oy);
}
