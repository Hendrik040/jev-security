// Direction "a": bold silhouettes.
//
// Strictly inside the brand: pure black, pure white and the one pink, and the
// pink only on a body the lookout has called out. No grey, no dither on a
// figure. Everything is won on SHAPE: figures about twice the size of the
// kit's, cut like stamps, and each kind owns one exaggerated feature.
//
//   scouts       a hooded runner bent low, a ragged cloak flying out level behind
//   swarm        a knot of three small men, each holding up a fat torch flame
//   ram          one wide gabled roof on wheels with a log run right through it
//   knights      a horse in a dagged cloth, a rider, a lance a horse-length ahead
//   ladder_crew  two men under a ladder three times as long as they are tall
//   archers      a man aiming a bow as tall as himself up at the sky
//   impostor     the gatekeeper, exactly, plus a drawn blade held behind his back
//   catapult     a wheeled frame with one long arm and a boulder in its cup
//   villager     the plain one: wide flat hat, smock, a basket carried low
//   festival     the swarm's knot again, with long pennants on tall poles, no flame
//   gatekeeper   pointed helm, tabard with the castle's cross, a tall halberd
//
// How a figure is made: a builder draws it part by part, back to front, on a
// sheet of cells (empty, body, ink, trim). Each new part cuts a 1 px ink
// keyline into whatever it overlaps, which is where the hint of form comes
// from: an arm reads in front of a chest, a log in front of its posts. Body
// cells are white, or pink when called out. Trim cells are what a figure
// carries (ladder, flame, bow, lance, halberd, boulder) and stay white on a
// pink body, so a called-out figure never melts into one pink lump. Holes a
// figure fully encloses are filled black and a black halo goes round the
// lot (1 px; 2 px at the sides of a called-out figure), so it holds together
// on the dotted ground as well as on the road.
//
// sx is the middle of the whole figure, lance, ladder and arm included, taken
// over all its frames, so nothing jumps and SIZE is what a slot has to hold.
//
// Each figure and frame is baked to a small canvas on first use; drawFigure
// is then one drawImage. Nothing here reads a clock or a random source.

export const META = {
  key: 'a',
  name: 'Bold silhouettes',
  pitch: 'Black, white and the one pink only, twice the kit\'s size: every kind is a stamp with one exaggerated feature that is its whole identity.',
  pixel: 2,
};

const IDS = ['scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult', 'villager', 'festival', 'gatekeeper'];

// ------------------------------------------------------------------ the sheet

const E = 0, B = 1, K = 2, T = 3; // empty, body, ink, trim
const SW = 128, SH = 104, GX = 64, GY = 96; // sheet size; cell (GX, GY) is figure point (0, 0)

/**
 * A sheet of cells. Figure coordinates: x to the right of the figure's middle,
 * y downwards with y = 0 the lowest body row (the ground is the row below),
 * so everything above the feet has a negative y. Primitives collect cells in
 * a mask; put() commits the mask as one part.
 */
class Sheet {
  constructor() {
    this.d = new Uint8Array(SW * SH);
    this.m = new Uint8Array(SW * SH);
    this.ox = 0;
    this.oy = 0;
  }
  /** Shift everything drawn from here on (a body that bobs, a man in a crew). */
  at(x, y) {
    this.ox = x;
    this.oy = y;
    return this;
  }
  dot(x, y) {
    x = Math.round(x + this.ox) + GX;
    y = Math.round(y + this.oy) + GY;
    if (x >= 0 && y >= 0 && x < SW && y < SH) this.m[y * SW + x] = 1;
    return this;
  }
  rect(x, y, w, h) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j);
    return this;
  }
  /** A line th cells thick (a square brush). */
  line(x0, y0, x1, y1, th = 1) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const lo = -((th - 1) >> 1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.rect(x0 + lo, y0 + lo, th, th);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
    return this;
  }
  /** A run of lines through the given points. */
  path(pts, th = 1) {
    for (let i = 1; i < pts.length; i++) this.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], th);
    return this;
  }
  ell(cx, cy, rx, ry = rx) {
    for (let y = Math.ceil(cy - ry); y <= Math.floor(cy + ry); y++) {
      for (let x = Math.ceil(cx - rx); x <= Math.floor(cx + rx); x++) {
        const u = (x - cx) / rx, v = (y - cy) / ry;
        if (u * u + v * v <= 1) this.dot(x, y);
      }
    }
    return this;
  }
  /** A filled polygon (even-odd), outline included. */
  poly(pts) {
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
    for (let y = Math.ceil(lo); y <= Math.floor(hi); y++) {
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        if (ay === by) continue;
        if (y >= Math.min(ay, by) && y < Math.max(ay, by)) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.round(xs[i]); x <= Math.round(xs[i + 1]); x++) this.dot(x, y);
    }
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      this.line(a[0], a[1], b[0], b[1]);
    }
    return this;
  }
  /** Commit the mask as a part of kind c. key: cut an ink keyline that wide into whatever it overlaps. */
  put(c = B, key = 1) {
    const { d, m } = this;
    if (key) {
      for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
        const k = y * SW + x;
        if (m[k] || d[k] === E) continue;
        search: for (let j = -key; j <= key; j++) for (let i = -key; i <= key; i++) {
          const X = x + i, Y = y + j;
          if (X >= 0 && Y >= 0 && X < SW && Y < SH && m[Y * SW + X]) { d[k] = K; break search; }
        }
      }
    }
    for (let k = 0; k < m.length; k++) if (m[k]) { d[k] = c; m[k] = 0; }
    return this;
  }
  /** Commit the mask as ink, but only on cells that are already part of the figure. */
  ink() {
    const { d, m } = this;
    for (let k = 0; k < m.length; k++) if (m[k]) { if (d[k] !== E) d[k] = K; m[k] = 0; }
    return this;
  }
}

/** Turn every hole a figure fully encloses into ink, so the ground never shows through it. */
function sealed(sheet) {
  const d = sheet.d;
  const open = new Uint8Array(SW * SH);
  const stack = [];
  const visit = (x, y) => {
    if (x < 0 || y < 0 || x >= SW || y >= SH) return;
    const k = y * SW + x;
    if (open[k] || d[k] !== E) return;
    open[k] = 1;
    stack.push(k);
  };
  for (let x = 0; x < SW; x++) { visit(x, 0); visit(x, SH - 1); }
  for (let y = 0; y < SH; y++) { visit(0, y); visit(SW - 1, y); }
  while (stack.length) {
    const k = stack.pop(), x = k % SW, y = (k - x) / SW;
    visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1);
  }
  for (let k = 0; k < d.length; k++) if (d[k] === E && !open[k]) d[k] = K;
  return sheet;
}

// ------------------------------------------------------------- shared parts

// The walk: where a foot is, relative to the hip, at each quarter of a step
// cycle: [forward, lifted]. One leg runs half a cycle behind the other.
const STEP = [[4, 0], [0, 0], [-4, 0], [1, 3]];

/**
 * Two legs under a hip at (x, fy - leg), feet on row fy. Frames 0 and 2 are
 * the open stride (an upside-down V with clear black between the legs),
 * frames 1 and 3 the passing step with one knee lifted. Returns the bob: the
 * body sits 1 px lower on the open stride.
 */
function legs(s, x, fy, ph, { leg = 9, th = 3, reach = 4 } = {}) {
  const bob = ph & 1 ? 0 : 1;
  const hip = fy - leg + bob;
  const one = (k, key) => {
    const [dx, lift] = STEP[k & 3];
    const fx = x + Math.round((dx * reach) / 4), gy = fy - lift;
    if (lift) {
      const ky = Math.round((hip + gy) / 2);
      s.line(x, hip, x + 2, ky, th).line(x + 2, ky, fx, gy - 1, th);
    } else s.line(x, hip, fx, gy - 1, th);
    s.rect(fx - 1, gy - 1, th + 1, 2).put(B, key);
  };
  one(ph + 2, 0);
  one(ph, 1);
  return bob;
}

/** A spoked wheel: white rim, black inside, white spokes that turn. */
function wheel(s, cx, cy, r, turn) {
  s.ell(cx, cy, r).put(B, 1);
  s.ell(cx, cy, r - 1.7).ink();
  const q = Math.round(r - 1);
  if (turn) s.line(cx - q + 1, cy - q + 1, cx + q - 1, cy + q - 1).line(cx - q + 1, cy + q - 1, cx + q - 1, cy - q + 1);
  else s.rect(cx - q, cy, 2 * q + 1, 1).rect(cx, cy - q, 1, 2 * q + 1);
  s.ell(cx, cy, 1.5).put(B, 0);
  return s;
}

// ---------------------------------------------------------------- villager

function villager(f) {
  const s = new Sheet();
  const b = legs(s, 0, 0, f, { leg: 8 });
  s.at(0, b);
  s.poly([[-3, -16], [2, -16], [4, -7], [-5, -7]]).put(B); // the smock, a bell
  s.ell(0, -19, 3.2).put(B); // head
  s.rect(-7, -22, 15, 2).rect(-3, -25, 7, 3).put(B); // the wide flat hat
  s.line(0, -14, 5, -11, 2).put(B, 0); // the arm that carries
  s.poly([[3, -9], [10, -9], [9, -4], [4, -4]]).put(T); // the basket
  s.rect(4, -7, 6, 1).ink();
  s.rect(4, -11, 1, 2).rect(9, -11, 1, 2).rect(4, -12, 6, 1).put(T, 0); // its handle
  return s;
}

// ------------------------------------------------- gatekeeper and impostor
//
// One builder, one switch. The impostor is the gatekeeper down to the last
// pixel; his ONE tell is the drawn blade in the hand he keeps behind his
// back. It is trim, so it stays white when the rest of him turns pink.

function guard(f, fake) {
  const s = new Sheet();
  const bob = f & 1 ? 0 : 1;
  if (fake) {
    s.at(0, bob);
    s.line(-3, -17, -7, -12, 2).put(B, 0); // the arm reaching back
    s.poly([[-8, -12], [-6, -10], [-13, -3], [-14, -5]]).put(T, 1); // the blade
    s.line(-10, -12, -6, -8, 1).put(T, 1); // its guard
  }
  s.at(0, 0);
  const b = legs(s, 0, 0, f, { leg: 9 });
  s.at(0, b);
  s.rect(-4, -20, 9, 13).put(B); // tabard
  s.rect(0, -17, 1, 7).rect(-2, -15, 5, 1).ink(); // the castle's cross
  s.ell(0, -23, 3.2).put(B); // head
  s.poly([[-4, -24], [4, -24], [1, -29], [-1, -29]]).put(B); // pointed helm
  s.rect(0, -31, 1, 2).put(B, 0);
  // halberd: a pole taller than the man with an axe blade, a spike and a back hook
  s.rect(8, -35, 2, 35).put(T);
  s.poly([[10, -33], [15, -37], [16, -32], [15, -26], [10, -29]]).put(T, 0); // the axe blade, widest at its edge
  s.rect(5, -32, 3, 2).put(T, 0); // back hook
  s.rect(8, -40, 2, 5).rect(8, -41, 1, 1).put(T, 0); // spike
  s.line(3, -19, 8, -19, 2).put(B, 0); // the arm that holds it, straight out from the shoulder
  s.rect(7, -20, 4, 3).put(B); // fist
  return s;
}

// ------------------------------------------------------------------ archers
//
// The bow is the figure: as long as the man is tall, raised and tilted to
// shoot over a wall, so it arcs from above his head down to his belt.

function archer(f) {
  const s = new Sheet();
  const loosed = f === 3;
  const bob = f & 1 ? 0 : 1;
  // the bow: grip G, arrow direction u (30 degrees up), limb direction v
  const G = [12, -23 + bob], u = [0.866, -0.5], v = [0.5, 0.866], L = 15, belly = 6;
  const limb = (k) => [G[0] + k * v[0] - belly * (k / L) ** 2 * u[0], G[1] + k * v[1] - belly * (k / L) ** 2 * u[1]];
  const top = limb(-L), foot = limb(L);
  const hand = [G[0] - 10 * u[0], G[1] - 10 * u[1]]; // the drawing hand, at the chin
  // the string goes first, so the man stands in front of it
  if (loosed) s.line(top[0], top[1], foot[0], foot[1]);
  else s.line(top[0], top[1], hand[0], hand[1]).line(hand[0], hand[1], foot[0], foot[1]);
  s.put(T, 0);
  s.at(0, bob);
  s.line(-4, -10, -6, -19, 3).put(B, 0); // quiver on the back
  s.at(0, 0);
  const b = legs(s, 0, 0, f, { leg: 9 });
  s.at(0, b);
  s.poly([[-3, -20], [3, -20], [4, -8], [-4, -8]]).put(B); // tunic
  s.ell(0, -23, 3.2).put(B); // head
  s.rect(-3, -25, 7, 1).ink(); // headband
  s.line(-4, -25, -7, -23, 2).put(B, 0); // its tail
  s.at(0, 0);
  // limb
  const pts = [];
  for (let k = -L; k <= L; k += 1.5) pts.push(limb(k));
  s.path(pts, 2).put(T);
  if (!loosed) {
    const tip = [G[0] + 8 * u[0], G[1] + 8 * u[1]];
    s.line(hand[0], hand[1], tip[0], tip[1], 1).put(T, 0);
    s.poly([[tip[0] + 4, tip[1] - 2], [tip[0] - 2, tip[1] - 2], [tip[0] + 1, tip[1] + 3]]).put(T, 0); // arrowhead
  }
  s.line(2, -18 + b, G[0], G[1], 2).put(B, 0); // bow arm
  s.rect(G[0] - 1, G[1] - 1, 3, 3).put(B); // fist on the grip
  s.path([[-1, -18 + b], [hand[0], hand[1]]], 2).put(B, 0); // drawing arm
  return s;
}

// ------------------------------------------------------------------- scouts
//
// Low and long where everyone else is upright: bent double in a sprint, with
// a ragged cloak streaming out behind at twice the length of the body.

function scout(f) {
  const s = new Sheet();
  const open = !(f & 1), w = f >> 1 ? 1 : 0;
  if (open) {
    s.path([[-3, -11], [-9, -8], [-14, -5]], 3).rect(-16, -8, 2, 5).put(B, 0); // trailing leg, heel up
    s.path([[-2, -11], [5, -8], [8, -1]], 3).rect(7, -1, 5, 2).put(B, 1); // reaching leg
  } else {
    s.path([[-2, -11], [6, -9], [5, -4]], 3).rect(5, -4, 3, 2).put(B, 0); // knee driven through, high
    s.path([[-3, -11], [-2, -6], [-4, -1]], 3).rect(-5, -1, 5, 2).put(B, 1); // the leg he pushes off
  }
  s.line(-2, -12, 5, -17, 4).put(B); // the bent back
  // the cloak: tied at the neck, flying out level behind him in three ragged tails,
  // clear of the bent back so the runner under it still reads
  s.poly([[7, -20], [-3, -23], [-19, -26 + w], [-14, -21], [-22, -19 - w], [-13, -17], [-17, -13 + w], [-6, -16], [1, -17]]).put(B, 0);
  s.line(-3, -20, -12, -21).ink(); // one fold
  s.ell(9, -19, 3.2).put(B); // head
  s.poly([[5, -22], [11, -23], [8, -20], [2, -24]]).put(B, 0); // hood peak
  s.rect(10, -20, 2, 1).ink(); // the eye slot under the hood
  s.path([[5, -16], [10, -13], [14, -15]], 2).put(B); // the pumping arm
  return s;
}

// -------------------------------------------------------- swarm and festival
//
// The same knot of three small ragged men, on purpose. The ONE tell is what
// they hold up: the swarm a short stick with a fat upright flame (and sparks),
// the festival a tall pole with a long flat pennant trailing back.

function rabble(s, x, fy, ph, carry, n) {
  s.at(0, 0);
  const b = legs(s, x, fy, ph, { leg: 6, th: 3, reach: 3 });
  s.at(x, fy + b);
  s.poly([[-3, -13], [2, -13], [3, -5], [-1, -6], [-3, -4]]).put(B); // tattered tunic
  s.ell(0, -15.5, 2.7).put(B); // head
  if (carry === 'torch') {
    const lean = (ph + n) & 1 ? -1 : 1;
    s.line(1, -12, 4, -16, 2).put(B); // raised arm
    s.rect(4, -20, 2, 5).put(T); // the stick
    s.ell(4.5, -23.5, 3, 3.4).poly([[2, -25], [7, -25], [4.5 + 2 * lean, -31]]).put(T); // the flame
    s.rect(4, -24, 2, 3).ink(); // its dark core
    s.rect(4.5 - 4 * lean, -32 + ((ph + n) & 1), 1, 1).put(T, 0); // a spark
  } else {
    const top = [-31, -34, -28][n], wave = (ph + n) & 1 ? 1 : 0;
    s.line(1, -12, 4, -15, 2).put(B);
    s.rect(4, top, 2, -14 - top).put(T); // the tall pole
    s.poly([[3, top + 1], [3, top + 7], [-8, top + 4 + wave]]).put(T); // the pennant
    s.line(1, top + 4, -4, top + 4 + wave).ink(); // its stripe
    s.rect(4, top - 1, 2, 1).put(T, 0); // the knob
  }
}

function knot(carry) {
  return (f) => {
    const s = new Sheet();
    rabble(s, -13, -4, f + 1, carry, 0);
    rabble(s, 10, -5, f + 2, carry, 1);
    rabble(s, -2, 0, f, carry, 2);
    return s;
  };
}

// ---------------------------------------------------------------------- ram
//
// A house on wheels: one big shingled roof, and a log run right through it
// that swings forward and back, with a heavy iron head.

function ram(f) {
  const s = new Sheet();
  const sw = [2, 0, -3, 0][f];
  s.rect(-21, -27, 3, 15).rect(16, -27, 3, 15).put(B); // posts
  s.rect(-23, -13, 44, 3).put(B); // chassis
  s.poly([[-29, -27], [26, -27], [26, -29], [0, -42], [-3, -42], [-29, -29]]).put(B); // the roof: one wide gable
  s.line(-21, -32, -2, -41).line(-20, -32, -1, -41).line(18, -32, -1, -41).line(17, -32, -2, -41).ink(); // rafters
  s.rect(-12, -26, 2, 5).rect(7, -26, 2, 5).put(B, 0); // ropes the log hangs from
  s.rect(-31 + sw, -21, 56, 5).put(B); // the log
  s.rect(-29 + sw, -21, 1, 5).rect(-3 + sw, -21, 1, 5).ink(); // iron bands
  s.poly([[25 + sw, -24], [30 + sw, -24], [34 + sw, -20], [34 + sw, -18], [30 + sw, -14], [25 + sw, -14]]).put(T); // the iron head
  wheel(s, -13, -5, 5.3, f & 1);
  wheel(s, 11, -5, 5.3, f & 1);
  return s;
}

// ------------------------------------------------------------------ knights
//
// The only rider: a horse at the gallop in a dagged cloth, a great helm with
// a plume, and a level lance that sticks out a horse-length ahead.

function knight(f) {
  const s = new Sheet();
  const open = !(f & 1);
  s.at(0, open ? -1 : 0);
  // tail
  s.poly([[-12, -20], [-20, -23], [-24, -17], [-21, -13], [-19, -17], [-13, -16]]).put(B, 0);
  // legs: flung out on the open stride, gathered under the belly on the other
  if (open) {
    s.path([[-9, -13], [-14, -7], [-19, -3]], 3).put(B, 0);
    s.path([[-11, -13], [-18, -9], [-23, -8]], 3).put(B, 1);
    s.path([[7, -13], [13, -8], [18, -3]], 3).put(B, 0);
    s.path([[9, -14], [16, -11], [22, -9]], 3).put(B, 1);
  } else {
    s.path([[-9, -13], [-5, -6], [-2, -1]], 3).put(B, 0);
    s.path([[-11, -13], [-9, -6], [-11, 0]], 3).rect(-12, -1, 4, 2).put(B, 1);
    s.path([[7, -13], [5, -7], [1, -4]], 3).put(B, 0);
    s.path([[9, -13], [10, -6], [8, 0]], 3).rect(7, -1, 4, 2).put(B, 1);
  }
  s.ell(-2, -17, 12, 5.5).put(B); // barrel
  s.poly([[2, -22], [10, -13], [12, -20], [14, -31], [10, -37], [6, -30]]).put(B); // chest and arched neck
  s.poly([[10, -37], [15, -38], [24, -29], [24, -27], [20, -26], [15, -31]]).put(B, 0); // head, with a clear throat under the jaw
  s.poly([[10, -37], [11, -41], [14, -38]]).put(B, 0); // ear
  s.rect(16, -34, 1, 1).ink(); // eye
  // the cloth, with a dagged hem
  s.poly([[-13, -21], [8, -21], [10, -10], [7, -13], [4, -9], [1, -13], [-2, -9], [-5, -13], [-8, -9], [-11, -13], [-13, -9]]).put(B);
  // rider
  s.path([[-2, -21], [1, -14]], 3).rect(0, -14, 4, 2).put(B); // leg and stirrup
  s.rect(-6, -31, 7, 11).put(B); // body
  s.rect(-5, -37, 7, 6).put(B); // great helm
  s.rect(-1, -35, 3, 1).ink(); // eye slit
  s.poly([[-4, -38], [-10, -43], [-12, -37], [-7, -36]]).put(B, 0); // plume
  // the lance: level, under the arm, a horse-length out ahead
  s.line(-13, -25, 39, -19, 2).put(T);
  s.poly([[38, -22], [44, -18], [38, -16]]).put(T, 0);
  s.poly([[33, -18], [33, -12], [27, -18]]).put(T, 0); // pennon
  s.poly([[-4, -29], [3, -29], [3, -24], [0, -19], [-4, -24]]).put(T); // shield
  s.rect(-1, -28, 1, 7).rect(-3, -26, 6, 1).ink();
  return s;
}

// -------------------------------------------------------------- ladder crew
//
// The ladder is the figure: three times as long as its carriers are tall,
// held overhead, tilted up towards the wall it is meant for.

function ladderCrew(f) {
  const s = new Sheet();
  const rail = (x) => -27 - 0.27 * (x + 14); // lower rail
  const man = (x, ph) => {
    s.at(0, 0);
    const b = legs(s, x, 0, ph, { leg: 9 });
    s.at(x, b);
    s.poly([[-3, -19], [3, -19], [4, -8], [-4, -8]]).put(B);
    const up = Math.round(rail(x)) - b;
    s.line(-4, -18, -6, up + 2, 2).put(B, 0); // far arm up
    s.ell(0, -22, 3.2).put(B);
    s.line(4, -18, 6, up + 2, 2).put(B); // near arm up, clear of the face
  };
  man(-14, f + 2);
  man(14, f);
  s.at(0, f & 1 ? 0 : 1);
  s.line(-35, rail(-35), 35, rail(35), 2).line(-35, rail(-35) - 7, 35, rail(35) - 7, 2);
  for (let x = -32; x <= 32; x += 7) s.rect(x, Math.round(rail(x)) - 7, 2, 8);
  s.put(T);
  return s;
}

// ----------------------------------------------------------------- catapult
//
// One long arm. Cocked, it lies back at 40 degrees with a boulder in its cup,
// reaching further behind the engine than the engine is long; loosed, it
// stands straight up against the stop and the boulder is on its way.

function catapult(f) {
  const s = new Sheet();
  s.rect(-25, -14, 50, 4).put(B); // bed
  s.line(19, -14, 8, -31, 3).put(B, 0); // front brace
  s.rect(3, -38, 4, 25).put(B); // the stop post
  s.rect(0, -41, 11, 4).put(B); // padded stop
  s.rect(0, -39, 11, 1).ink();
  const P = [-2, -16]; // the pivot, in its skein
  const end = [[-28, -38], [-16, -47], [-2, -50], [-2, -50]][f];
  s.line(P[0], P[1], end[0], end[1], 4).put(B); // THE ARM
  if (f < 3) {
    const cup = [[-30, -40], [-18, -49], [-3, -52]][f];
    s.rect(cup[0] - 2, cup[1] + 1, 7, 3).put(B); // the cup
  } else s.rect(-5, -52, 7, 3).put(B);
  const ball = [[-30, -44], [-19, -53], [9, -57]][f];
  if (ball) {
    s.ell(ball[0], ball[1], 4.2).put(T); // the boulder
    s.line(ball[0] - 1, ball[1] + 2, ball[0] + 2, ball[1] + 1).ink();
  }
  s.ell(P[0], P[1], 4.2).put(B); // skein drum
  s.ell(P[0], P[1], 1.5).ink();
  wheel(s, -15, -5, 5.3, f & 1);
  wheel(s, 15, -5, 5.3, f & 1);
  return s;
}

// ------------------------------------------------------------------ registry
//
// n frames over one period (seconds). cuts, where given, are the shares of
// the period each frame holds. Frame 0 is the pose a figure is known by.

const DEFS = {
  scouts: { build: scout, n: 4, period: 0.56 },
  swarm: { build: knot('torch'), n: 4, period: 0.8 },
  ram: { build: ram, n: 4, period: 1.2 },
  knights: { build: knight, n: 2, period: 0.4 },
  ladder_crew: { build: ladderCrew, n: 4, period: 1.0 },
  archers: { build: archer, n: 4, period: 1.0 },
  impostor: { build: (f) => guard(f, true), n: 4, period: 1.0 },
  catapult: { build: catapult, n: 4, period: 2.0, cuts: [0.56, 0.06, 0.1, 0.28] },
  villager: { build: villager, n: 4, period: 1.0 },
  festival: { build: knot('pennant'), n: 4, period: 0.8 },
  gatekeeper: { build: (f) => guard(f, false), n: 4, period: 1.0, never: true },
};

// Build every sheet once (plain arrays, no canvas) and take each figure's
// bounding box over all its frames, so a figure never jumps between frames.
const SHEETS = {}, BOX = {};
for (const id of IDS) {
  const def = DEFS[id];
  SHEETS[id] = [];
  let x0 = SW, y0 = SH, x1 = -1, y1 = -1;
  for (let f = 0; f < def.n; f++) {
    const sheet = sealed(def.build(f));
    SHEETS[id].push(sheet);
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
      if (sheet.d[y * SW + x] === E) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  BOX[id] = { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Halo reach: 1 px all round; a called-out figure gets 2 px at the sides, so
// pink bodies standing in a knot stay apart.
const reach = (hot) => ({ up: 1, out: hot ? 2 : 1, down: 1 });

/** Stage pixels each figure occupies, halo and everything carried included (the called-out size, the larger one). */
export const SIZE = Object.fromEntries(IDS.map((id) => [id, { w: BOX[id].w + 4, h: BOX[id].h + 2 }]));

const PINK = [243, 134, 161], WHITE = [255, 255, 255], BLACK = [0, 0, 0];
const baked = new Map();

function bake(id, f, hot, dir) {
  const sheet = SHEETS[id][f], box = BOX[id];
  const { up, out, down } = reach(hot);
  const W = box.w + 2 * out, H = box.h + up + down;
  const cell = (x, y) => (x < 0 || y < 0 || x >= box.w || y >= box.h ? E : sheet.d[(y + box.y0) * SW + x + box.x0]);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  const im = c.createImageData(W, H);
  const body = hot ? PINK : WHITE;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const gx = (dir < 0 ? W - 1 - x : x) - out, gy = y - up;
      const ch = cell(gx, gy);
      let rgb = null;
      if (ch === B) rgb = body;
      else if (ch === T) rgb = WHITE;
      else if (ch === K) rgb = BLACK;
      else {
        search: for (let j = -down; j <= up; j++) for (let i = -out; i <= out; i++) {
          if (Math.abs(i) === 2 && Math.abs(j) === 2) continue;
          if (cell(gx + i, gy + j) !== E) { rgb = BLACK; break search; }
        }
      }
      if (!rgb) continue;
      const p = (y * W + x) * 4;
      im.data[p] = rgb[0]; im.data[p + 1] = rgb[1]; im.data[p + 2] = rgb[2]; im.data[p + 3] = 255;
    }
  }
  c.putImageData(im, 0, 0);
  // the column that goes on sx is the middle of the whole figure, whatever it carries
  const ax = (box.w >> 1) + out;
  return { canvas, dx: dir < 0 ? W - 1 - ax : ax, dy: GY - box.y0 + up + 1 };
}

/** Which frame a figure shows at time t (seconds). */
function frameAt(def, t) {
  let p = t / def.period;
  p -= Math.floor(p);
  if (!def.cuts) return Math.min(def.n - 1, Math.floor(p * def.n));
  for (let f = 0, sum = 0; f < def.n; f++) {
    sum += def.cuts[f];
    if (p < sum) return f;
  }
  return def.n - 1;
}

/**
 * Draw figure `id` with its feet at stage pixel (sx, sy): sx its middle, sy
 * the ground row (the lowest body row is sy - 1).
 */
export function drawFigure(ctx, sx, sy, id, { t = 0, flagged = false, dir = 1 } = {}) {
  const def = DEFS[id];
  if (!def) throw new Error(`unknown figure "${id}"`);
  const f = frameAt(def, t);
  const hot = flagged && !def.never; // the castle's own guard is never pink
  const face = dir < 0 ? -1 : 1;
  const key = `${id}|${f}|${hot ? 1 : 0}|${face}`;
  let img = baked.get(key);
  if (!img) {
    img = bake(id, f, hot, face);
    baked.set(key, img);
  }
  ctx.drawImage(img.canvas, Math.round(sx) - img.dx, Math.round(sy) - img.dy);
}
