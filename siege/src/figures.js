// The siege figures: who comes up the road, and who the castle sends out.
//
// Style "c" of the figure lab (siege/lab/dir-c.js), redrawn for the board's
// scale: a foot soldier is 28 stage pixels tall with his helmet, a rider about
// 40, the ram about 34 high and no wider than 60, the catapult no taller than
// 56 with its arm up (siege/src/board.js SCALE: soldier 28, wall 34, gate 42,
// tower 56, keep 95).
//
// Every figure is built from small shaded solids (ellipsoids, capsules, flat
// faces) by a tiny software rasteriser, lit from the upper left, then baked
// once per (id, pose, frame, facing, called out) to a small offscreen canvas.
// drawFigure is one drawImage call.
//
// COLOUR. Besides black, white and the brand pink there are four material
// colours, used the same way everywhere:
//
//   wood   #B0763A   engines, ladder, bow and quiver, shafts, the villager's
//                    straw hat and basket, the garrison's stakes, props and rails
//   steel  #7FA6C6   knights, helmets, blades, the scout's spyglass, the
//                    portcullis's bars, the band of the king's crown
//   cloth  #6FA86E   the castle's own livery and the harmless: the tabard of
//                    every man of the garrison and the device on his shield
//                    (and the impostor's stolen ones), the riders' coats,
//                    saddle blankets, breast bands, trapper and pennon, the
//                    king's robe; festival pennants, the villager's hose (his
//                    smock is white: a green chest is the garrison's alone)
//   flame  #FFC233   fire, and only fire: torches, and the lone scout's lantern
//
// THE TWO SIDES. The road is bare white, steel, wood and flame. The garrison
// is cloth green, and every one of its figures shows the castle's device, a
// green tower on a white shield (see "the garrison" below). The only green
// on the road is harmless (villager, festival) or stolen (the impostor).
//
// PINK IS RESERVED. It means "the lookout called this body out" and nothing
// else is ever pink. A called-out figure turns its BODY pink (people, horse,
// the timber of an engine) and keeps its identifying PROP in the prop's own
// colour: ladder, lance, bow and quiver, the ram's log, head and ropes, the
// throwing arm and stone, torches, pennants, the villager's hat and basket,
// spyglass, and of the impostor the halberd's head, the shield and the blade
// (his cowl and his shaft turn pink with him, so that he is not the faintest
// pink on the board). So a called-out festival is pink people under a
// green pennant to every three of them, and reads as a false alarm. Defenders and the king ignore `flagged`:
// the garrison is never pink.
//
// Shading is a checker of colour and black that is fixed to the sprite, not
// to the screen, so nothing shimmers while a figure walks. Sprites therefore
// contain only pure palette colours; present() passes those through and
// dithers everything else (the ground, road and castle in flat greys and
// pink tones) exactly like the kit's own pass in siege/src/draw.js.
//
// Mirrored figures are not mirrored pictures: the geometry is mirrored and
// then lit again, so the light stays in the upper left for dir = -1.
//
// HOW TO ADD A FIGURE. Write a draw function (b, pose, frame) that draws the
// figure facing right into the Buf `b`, feet on y = 0 and its middle on x = 0,
// and add one entry to DEFS at the bottom of the figures section:
//
//   id: { role, bodies, poses: { walk: [frames, fps, step], stand: [frames, fps], act: [...] }, draw }
//
// Every pose a figure can be asked for is listed there with its frame count
// and frame rate; 'carry' and 'ride' fall back to 'walk' unless listed. The
// walk also says how many pixels of road one of its frames is worth (step):
// draw it so that a foot, a hoof or a wheel's rim goes back by that much from
// one frame to the next, and FIGURES[id].poses.walk.stride (step x fps, in
// pixels per second of walkT) is the speed at which nothing slides. A pose
// with `clamp: true` ({ n, fps, clamp }) is not a loop: its frames are spread
// over t = 0..1 and held at the ends (the portcullis). Inside draw, anything
// drawn while b.prop is 1 keeps its colour when the figure is called out;
// man() switches it on for its hooks. (b.prop = 2: kit that turns pink with
// the body but does not count as body when the figure is measured.) An id of
// FIGURE_IDS that has no entry yet is drawn as a plain marker box and never
// throws.
//
// Nothing here reads a clock or a random source: animation takes t (seconds).
// The module imports in Node (no document): FIGURES, FIGURE_IDS and PALETTE
// are plain data, sizes are measured from the rasteriser, and canvases are
// only made inside drawFigure.

export const PALETTE = Object.freeze({
  black: '#000000',
  white: '#FEFEFE',
  pink: '#F386A1',
  wood: '#B0763A',
  steel: '#7FA6C6',
  cloth: '#6FA86E',
  flame: '#FFC233',
});

export const FIGURE_IDS = Object.freeze([
  'scouts', 'swarm', 'ram', 'knights', 'ladder_crew', 'archers', 'impostor', 'catapult', 'villager', 'festival',
  'patrol', 'barricade', 'brace', 'portcullis', 'def_archers', 'shields', 'mason', 'gatekeeper', 'sortie', 'lone_scout', 'king',
]);

/** Ids drawFigure also takes that are not in FIGURE_IDS: the king's two other states. */
const HIDDEN_IDS = ['king_hurt', 'king_down'];

const ROLE = {
  scouts: 'attacker', swarm: 'attacker', ram: 'attacker', knights: 'attacker', ladder_crew: 'attacker',
  archers: 'attacker', impostor: 'attacker', catapult: 'attacker',
  villager: 'harmless', festival: 'harmless',
};

// ------------------------------------------------------------------ materials

// DARK is the inside of the impostor's cowl: black like INK until he is called out, then pink like the rest of him
const INK = 1, WHITE = 2, WOOD = 3, STEEL = 4, CLOTH = 5, FLAME = 6, DARK = 7;
const hexRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const RGB_BLACK = hexRgb(PALETTE.black), RGB_WHITE = hexRgb(PALETTE.white), RGB_PINK = hexRgb(PALETTE.pink);
const MAT_RGB = [null, RGB_BLACK, RGB_WHITE, hexRgb(PALETTE.wood), hexRgb(PALETTE.steel), hexRgb(PALETTE.cloth), hexRgb(PALETTE.flame), RGB_BLACK];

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

const BW = 144, BH = 96, OX = 72, OY = 84;

class Buf {
  constructor(flip) {
    this.f = flip ? -1 : 1;
    this.m = new Uint8Array(BW * BH); // material
    this.l = new Uint8Array(BW * BH); // level
    this.e = new Uint8Array(BW * BH); // 1: a shaded volume whose contour is drawn solid
    this.p = new Uint8Array(BW * BH); // 1: prop, keeps its colour when called out; 2: kit that turns pink but is not body
    this.tm = new Uint8Array(BW * BH);
    this.tl = new Uint8Array(BW * BH);
    this.list = [];
    this.prop = 0;
  }
  put(x, y, mat, lv = 2) {
    const bx = OX + this.f * Math.round(x), by = OY + Math.round(y);
    if (bx < 2 || by < 2 || bx >= BW - 2 || by >= BH - 2) return;
    const k = by * BW + bx;
    if (!this.tm[k]) this.list.push(k);
    this.tm[k] = mat;
    this.tl[k] = lv;
  }
  rect(x, y, w, h, mat, lv = 2) {
    x = Math.round(x); y = Math.round(y);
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
    const { lv, sh = -0.4, hi = 0.6 } = o;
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
        v = s >= hi && w >= 4.5 ? 3 : s >= sh ? 2 : 1;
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
  /**
   * Everything of the scratch layer that is not on its outline becomes `mat`: an outlined shape. lit: the
   * outline is two pixels thick on the sides the light falls on (the screen's left, and the top).
   */
  hollow(mat, lv = 2, lit = false) {
    const { tm, tl, list } = this, inner = [];
    for (const k of list) {
      if (!(tm[k - 1] && tm[k + 1] && tm[k - BW] && tm[k + BW])) continue;
      if (lit && !(tm[k - 2] && tm[k - 2 * BW] && tm[k - BW - 1])) continue;
      inner.push(k);
    }
    for (const k of inner) { tm[k] = mat; tl[k] = lv; }
  }
  /** Move the scratch layer into the picture. rim: black line on what it overlaps. edge: see finish(). */
  commit({ rim = false, edge = false } = {}) {
    const { m, l, e, p, tm, tl, list } = this;
    if (rim) {
      for (const k of list) {
        if (!tm[k - 1] && m[k - 1] > INK) m[k - 1] = INK;
        if (!tm[k + 1] && m[k + 1] > INK) m[k + 1] = INK;
        if (!tm[k - BW] && m[k - BW] > INK) m[k - BW] = INK;
        if (!tm[k + BW] && m[k + BW] > INK) m[k + BW] = INK;
      }
    }
    const ed = edge ? 1 : 0, pr = this.prop;
    for (const k of list) { m[k] = tm[k]; l[k] = tl[k]; e[k] = ed; p[k] = pr; }
    for (const k of list) tm[k] = 0;
    list.length = 0;
  }
  /** Solid contour on shaded volumes, then the black halo. Sets this.box (all) and this.body (not props, no halo). */
  finish() {
    const { m, l, e, p } = this;
    for (let k = BW; k < BW * BH - BW; k++) {
      if (m[k] > INK && e[k] && l[k] < 2 && (!m[k - 1] || !m[k + 1] || !m[k - BW] || !m[k + BW])) l[k] = 4; // marked, so the pass does not feed itself
    }
    for (let k = 0; k < BW * BH; k++) if (l[k] === 4) l[k] = 2;
    const halo = [];
    let x0 = BW, x1 = 0, y0 = BH, y1 = 0, b0 = BH, b1 = 0;
    for (let by = 1; by < BH - 1; by++) for (let bx = 1; bx < BW - 1; bx++) {
      const k = by * BW + bx;
      if (m[k]) {
        if (!p[k]) { if (by < b0) b0 = by; if (by > b1) b1 = by; }
        continue;
      }
      if (m[k - 1] || m[k + 1] || m[k - BW] || m[k + BW] || m[k - BW - 1] || m[k - BW + 1] || m[k + BW - 1] || m[k + BW + 1]) {
        halo.push(k);
        if (bx < x0) x0 = bx; if (bx > x1) x1 = bx; if (by < y0) y0 = by; if (by > y1) y1 = by;
      }
    }
    for (const k of halo) m[k] = INK;
    this.box = { x0, x1, y0, y1 };
    this.body = b1 >= b0 ? b1 - b0 + 1 : 0;
    return this.box;
  }
}

// -------------------------------------------------------------------- people

// Four walk frames: [near foot dx, lift], [far foot dx, lift], body bob.
// THE CYCLE IS EVEN, so that feet do not slide: a foot on the ground goes back
// STEP pixels in every frame (+4, 0, -4) and comes forward again, lifted, in
// one. Whoever moves the figure STEP pixels per frame sees its feet stand
// still on the road; that speed is published as FIGURES[id].poses.walk.stride.
// Frames 0 and 2 are the two contacts, both feet down and a step apart; in 1
// and 3 one foot is under him and the other passes it in the air, knee up.
const STEP = 4;
const WALK = [
  { n: [STEP, 0], f: [-STEP, 0], bob: 0 },
  { n: [0, 0], f: [-1, 3], bob: -1 },
  { n: [-STEP, 0], f: [STEP, 0], bob: 0 },
  { n: [-1, 3], f: [0, 0], bob: -1 },
];
const STILL = { n: [2, 0], f: [-1, 0], bob: 0 };

function leg(b, hx, hy, fx, sole, lift, mat, far) {
  const ay = sole - 1 - lift;
  const kx = (hx + fx) / 2 + (lift ? 2 : 0.5), ky = (hy + ay) / 2 - (lift ? 1 : 0);
  const o = far ? { lv: 1 } : {};
  b.limb(hx, hy, kx, ky, 2.9, mat, o);
  b.limb(kx, ky, fx, ay, 2.5, mat, o);
  b.rect(Math.round(fx) - 1, sole - lift, 4, 1, mat, far ? 1 : 2);
  b.commit({ rim: true });
}

function arm(b, sx, sy, hx, hy, mat, far, elbow) {
  const ex = elbow ? elbow[0] : (sx + hx) / 2, ey = elbow ? elbow[1] : (sy + hy) / 2;
  const o = far ? { lv: 1 } : {};
  b.limb(sx, sy, ex, ey, 2.5, mat, o);
  b.limb(ex, ey, hx, hy, 2.5, mat, o);
  b.commit({ rim: true });
}

function hat(b, g, kind, mat = WHITE) {
  const x = g.hcx, y = g.hcy;
  if (kind === 'kettle') {
    // steel kettle hat: a dome and a wide flat brim
    b.ell(x, y - 2, 3.7, 3.6, STEEL, { y1: y - 3 });
    b.commit({ rim: true });
    b.rect(x - 5, y - 2, 11, 2, STEEL, 2);
    b.side(0.3, 2);
    b.commit({ rim: true });
  } else if (kind === 'straw') {
    // straw hat: low crown, broad drooping brim
    b.ell(x, y - 2, 2.8, 3, WOOD, { y1: y - 3 });
    b.commit({ rim: true });
    b.rect(x - 5, y - 2, 11, 1, WOOD, 2);
    b.rect(x - 6, y - 1, 13, 1, WOOD, 2);
    b.side(0.25, 2);
    b.commit({ rim: true });
  } else if (kind === 'hood') {
    // pointed hood, open at the face, the point streaming back
    // (short: the point is tucked in, for the runner, whose cloak is what streams)
    const tail = g.short ? [x - 5, y - 4] : [x - 8, y - 5 + (g.flut || 0)];
    b.poly([[x + 3, y - 2], [x + 1, y - 4.4], [x - 3, y - 4], tail, [x - 4, y - 1], [x - 4, y + 4], [x - 1, y + 4], [x - 1, y - 1], [x + 3, y - 1]], mat, 2);
    b.commit({ rim: true });
  } else if (kind === 'cowl') {
    // THE TELL, part one: no helmet and no face. A peaked cowl with a cape over the shoulders: a point where
    // the guard has a flat brim, a white rim (two pixels where the light falls), and inside it only dark:
    // a shape, not a texture. Called out, the whole cowl is solid pink.
    b.poly([[x - 1, y - 7.4], [x + 1, y - 5], [x + 3, y - 3], [x + 4, y - 1], [x + 4, y + 2], [x + 5, y + 4], [x - 6, y + 4], [x - 5, y + 1], [x - 4, y - 2], [x - 3, y - 5]], WHITE, 2);
    b.hollow(DARK, 2, true);
    b.commit({ rim: true });
    // the opening: where a face would be
    b.rect(x + 1, y - 2, 3, 4, INK);
    b.rect(x + 4, y - 1, 1, 2, INK);
    b.commit();
  } else if (kind === 'cap') {
    // archer's cap and a long feather
    b.poly([[x - 4, y - 1], [x - 3, y - 4], [x + 1, y - 4.4], [x + 5, y - 1]], WHITE, 2);
    b.commit({ rim: true });
    b.bar(x - 2, y - 4, x - 6, y - 5, WHITE, 2, 1);
    b.commit({ rim: true });
  } else if (kind === 'hair') {
    // bare head: a close cap, marked off from the face by one black line
    for (let i = -3; i <= 2; i++) if (i * i + 4 <= g.hr * g.hr) b.put(x + i, y - 2, INK);
    b.commit();
  }
}

/** The head of the man with the joints g: a face with an eye and a nose, so it is never just a ball. */
function face(b, g) {
  b.ell(g.hcx, g.hcy, g.hr, g.hr, WHITE, { sh: -0.5, hi: 2 });
  b.put(g.hcx + Math.floor(g.hr) + 1, g.hcy + 1, WHITE, 2);
  b.commit({ rim: true });
  b.put(g.hcx + 2, g.hcy, INK);
  b.commit();
}

/**
 * One person with the feet at (x, gy). o: ph (walk frame, or null to stand),
 * body / legs / arms (materials), hat, lean (how far the shoulders are ahead
 * of the hips), crouch, step (pixels a planted foot goes back per walk frame,
 * STEP unless he takes short steps), hem (rows of skirt below the hip), belt
 * (material of the belt line, 0 for none), hatProp (the hat is a prop), sink
 * (rows the head sits lower between the shoulders), nh /
 * fh (near / far hand, relative to the shoulder joint; null leaves the arm
 * out), ne / fe (elbows), farLit (the far arm is out of his shade: raised), nf / ff ([dx, lift] of the near / far foot, instead
 * of the walk cycle), and the hooks behind, mid, front, each called with
 * (b, g) and b.prop = 1: what a hook draws is a prop unless it sets
 * b.prop = 0 itself. Returns g, the joints.
 */
function man(b, x, gy, o = {}) {
  const L = o.L ?? 10, T = o.T ?? 9, hw = o.hw ?? 3, hr = o.hr ?? 3.2;
  const P = o.ph == null ? STILL : WALK[o.ph & 3];
  const st = (o.step ?? STEP) / STEP, lean = o.lean ?? 0;
  const hipY = gy - L + P.bob + (o.crouch ?? 0) + (o.bob ?? 0);
  const shTop = hipY - T, shY = shTop + 2;
  const tcx = x + lean;
  const hcx = tcx + 1 + Math.floor(lean / 2), hcy = shTop - Math.floor(hr) + (o.sink ?? 0);
  const g = { x, gy, L, T, hw, hr, P, lean, hipY, shTop, shY, tcx, hcx, hcy, flut: o.flut || 0 };
  const legM = o.legs ?? WHITE, armM = o.arms ?? WHITE, body = o.body ?? WHITE, sole = gy - 1;
  const hem = o.hem ?? 2;
  const nf = o.nf ?? [P.n[0] * st, P.n[1]], ff = o.ff ?? [P.f[0] * st, P.f[1]];
  const swing = o.ph == null ? 0 : P.n[0] * 0.6 * st;
  const fh = o.fh === null ? null : o.fh ? [x + o.fh[0], shY + o.fh[1]] : [x - 1 + swing, shY + 7];
  const nh = o.nh === null ? null : o.nh ? [x + o.nh[0], shY + o.nh[1]] : [x + 1 - swing, shY + 7];
  g.fh = fh; g.nh = nh;
  const hook = (fn) => { if (fn) { b.prop = 1; fn(b, g); b.prop = 0; } };
  b.prop = 0;
  if (fh) arm(b, tcx - 2, shY, fh[0], fh[1], armM, !o.farLit, o.fe && [x + o.fe[0], shY + o.fe[1]]);
  leg(b, x - 1, hipY, x + ff[0], sole, ff[1], legM, true);
  hook(o.behind);
  leg(b, x + 1, hipY, x + nf[0], sole, nf[1], legM, false);
  // the tunic: square shoulders, a belted waist, a short flared skirt
  b.poly([[tcx - hw + 1, shTop], [tcx + hw - 1, shTop], [tcx + hw, shTop + 1], [x + hw, hipY - 2], [x + hw + 1, hipY + hem], [x - hw - 1, hipY + hem], [x - hw, hipY - 2], [tcx - hw, shTop + 1]], body, 2);
  b.side(0.4);
  b.commit({ rim: true, edge: true });
  if (o.belt !== 0) { b.rect(x - hw + 1, hipY - 2, 2 * hw - 1, 1, o.belt ?? INK); b.commit(); }
  face(b, g);
  // a hat that is the figure's mark (o.hatProp) keeps its colour when he is called out
  b.prop = o.hatProp ? 1 : 0;
  hat(b, g, o.hat ?? 'hair');
  b.prop = 0;
  hook(o.mid);
  if (nh) arm(b, tcx + 1, shY, nh[0], nh[1], armM, false, o.ne && [x + o.ne[0], shY + o.ne[1]]);
  hook(o.front);
  return g;
}

// ------------------------------------------------------------------- engines
//
// Both engines are drawn in three-quarter view: the long near side faces the
// viewer, depth runs up and to the right by DEPTH, so the top face and the
// right-hand (front) end show. Top faces are lit, near faces lit with a
// shaded lower edge, the right end and everything on the far side is shade.

const DEPTH = [7, -4];

// A near wheel shows which way it is turned: its four spokes stand as + or x,
// and one of them is white from the hub to a nail on the rim. `turn` counts
// eighths of a turn, clockwise as the figure rolls the way it faces; a wheel
// of r 4.5 rolls 3.5 pixels of road in an eighth.
const SPOKE = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

function wheel(b, cx, cy, r, turn, far) {
  if (far) {
    b.ell(cx, cy, r, r, WOOD, { lv: 1 });
    b.commit({ rim: true, edge: true });
    return;
  }
  b.ell(cx, cy, r, r, WOOD, {});
  b.commit({ rim: true, edge: true });
  b.ell(cx, cy, r - 1.6, r - 1.6, INK, { lv: 2 });
  b.commit();
  const n = Math.floor(r - 1.6);
  for (let i = -n; i <= n; i++) {
    if (turn & 1) { b.put(cx + i, cy + i, WOOD); b.put(cx + i, cy - i, WOOD); }
    else { b.put(cx + i, cy, WOOD); b.put(cx, cy + i, WOOD); }
  }
  const [ux, uy] = SPOKE[turn & 7];
  for (let i = 0; i <= n + 1; i++) b.put(cx + ux * i, cy + uy * i, WHITE, 3);
  b.commit();
}

/** A squared timber seen side on: lit top row, shaded bottom row. */
function beam(b, x, y, w, h, far) {
  b.rect(x, y, w, h, WOOD, far ? 1 : 2);
  if (!far) b.bevel(true, h > 2);
  b.commit({ rim: true, edge: true });
}

// ------------------------------------------------------------------- figures

// ---- the castle's own device: a tower with three merlons, cloth on white.
// It is on the gatekeeper's shield, and so on the impostor's.
const DEVICE = ['#.#.#', '#####', '.###.', '.#.#.'];

function shield(b, cx, top) {
  // a heater shield on the near arm, face to the viewer: white field, black line, the device
  b.poly([[cx - 3, top], [cx + 3, top], [cx + 3, top + 5], [cx + 1.5, top + 7], [cx, top + 8], [cx - 1.5, top + 7], [cx - 3, top + 5]], WHITE, 2);
  b.commit({ rim: true });
  for (let j = 0; j < DEVICE.length; j++) for (let i = 0; i < 5; i++) if (DEVICE[j][i] === '#') b.put(cx - 2 + i, top + 1 + j, CLOTH, 2);
  b.commit();
}

function halberd(b, x0, y0, x1, y1, flip = 1, shaftProp = 1) {
  // shaft from the butt (x0, y0) to the head (x1, y1). P(a, c): a beyond the head along the shaft, c to the
  // side the axe is on (forward for an upright shaft; flip -1 puts it on the other side)
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
  const px = -uy * flip, py = ux * flip;
  const P = (a, c) => [x1 + ux * a + px * c, y1 + uy * a + py * c];
  // shaftProp 0: the shaft is part of the body and turns pink with it (the impostor's); the steel never does
  const keep = b.prop;
  b.prop = shaftProp ? keep : 2;
  b.bar(x0, y0, x1, y1, WOOD, 2, 2);
  b.commit({ rim: true });
  b.prop = keep;
  // spike
  const s0 = P(1, 0.5), s1 = P(5, 0.5);
  b.bar(s0[0], s0[1], s1[0], s1[1], STEEL, 2, 1);
  b.commit({ rim: true });
  // hook behind
  b.poly([P(-2, 0), P(-3.5, -3.6), P(-5, 0)], STEEL, 2);
  b.commit({ rim: true });
  // the axe: narrow at the shaft, a broad curved edge
  b.poly([P(-3, 1.6), P(0.5, 4), P(2, 7.6), P(-1.5, 7), P(-4.5, 7.6), P(-7.5, 7), P(-11, 7.6), P(-9.5, 4), P(-6, 1.6)], STEEL, 2);
  b.commit({ rim: true });
  for (let a = -1; a >= -8; a--) { const q = P(a, 6.6); b.put(q[0], q[1], WHITE, 3); }
  b.commit();
}

function drawGuard(b, pose, f, fake) {
  const walk = pose === 'walk', act = pose === 'act';
  const idle = pose === 'stand' && (f & 1) ? 1 : 0;
  const o = {
    ph: walk ? f : null, hat: fake ? 'cowl' : 'kettle', body: CLOTH, hem: 5, belt: 0, sink: fake ? 2 : 0,
    nh: [6, 5], ne: [3, 6],
  };
  if (act && !fake) {
    // bars the way: upright, feet apart, the halberd level across his chest and reaching out to both
    // sides, its head towards whoever is coming. A cross that says stop.
    const push = f & 1;
    Object.assign(o, { nf: [4, 0], ff: [-4, 0], nh: [8 + push, 2], ne: [6, 6], fh: [-5 + push, 6], fe: [-6, 2] });
    o.mid = (b2, g) => halberd(b2, g.x - 10 + push, g.shY + 8, g.x + 17 + push, g.shY - 1, 1);
  } else {
    // the impostor's shaft turns pink with him; the halberd's head, the shield and the blade keep their colours
    o.mid = (b2, g) => halberd(b2, g.x + 6, g.gy - 1 + (walk ? g.P.bob : -idle), g.x + 6, g.gy - 34 + (walk ? g.P.bob : -idle), 1, fake ? 0 : 1);
  }
  if (fake) {
    // THE TELL, part two: a long blade, drawn, trailing low behind him and clear of his legs (or coming
    // up, when he acts). Two pixels of steel and a white edge, so it does not vanish in a crowd.
    const up = act ? [1, 2, 2, 1][f & 3] : 0;
    const hand = [[-7, 9], [-7, 3], [-5, -3]][up], tip = [[-21, 14], [-20, -5], [-11, -18]][up];
    o.fh = hand;
    o.fe = [[-5, 4], [-6, 1], [-6, 1]][up];
    o.behind = (b2, g) => {
      const hx = g.x + hand[0], hy = g.shY + hand[1], tx = g.x + tip[0], ty = g.shY + tip[1];
      const dx = tx - hx, dy = ty - hy, len = Math.hypot(dx, dy), px = -dy / len, py = dx / len;
      const steep = Math.abs(dy) > Math.abs(dx);
      b2.bar(hx, hy, tx, ty, STEEL, 2, 2);
      if (steep) b2.bar(hx - 1, hy, tx - 1, ty + 1, WHITE, 3, 1); else b2.bar(hx, hy - 1, tx + 1, ty - 1, WHITE, 3, 1);
      b2.commit({ rim: true });
      // crossguard
      b2.bar(hx + px * 3, hy + py * 3, hx - px * 3, hy - py * 3, WHITE, 2, 2);
      b2.commit({ rim: true });
    };
  }
  o.front = (b2, g) => shield(b2, g.tcx + 2, g.shTop + 2);
  man(b, 0, 0, o);
}

function drawVillager(b, pose, f) {
  // white smock, green hose, a straw hat, a basket on his arm at the hip: nothing at head height but the hat,
  // and no green on the chest, which is the garrison's mark
  // his greeting ('act') is in his outline: the free arm right up, the open hand above the hat, swinging
  const wave = pose === 'act';
  man(b, 0, 0, {
    ph: pose === 'walk' ? f : null, legs: CLOTH, hat: 'straw', hatProp: true, nh: [5, 5], ne: [2, 6],
    fh: wave ? [[6, -14], [11, -12]][f & 1] : undefined, fe: wave ? [[8, -4], [9, -3]][f & 1] : undefined, farLit: wave,
    behind(b2, g) {
      if (!wave) return;
      b2.prop = 0;
      b2.rect(g.fh[0] - 1, g.fh[1] - 2, 3, 3, WHITE, 2);
      b2.commit({ rim: true });
    },
    front(b2, g) {
      const cx = g.nh[0] + 2, top = g.nh[1] + 2;
      // the handle over his hand, the basket under it, a white cloth over what is in it
      b2.rect(cx - 2, top - 2, 5, 1, WOOD, 2);
      b2.rect(cx - 3, top - 1, 1, 1, WOOD, 2);
      b2.rect(cx + 3, top - 1, 1, 1, WOOD, 2);
      b2.commit({ rim: true });
      b2.poly([[cx - 4, top], [cx + 4, top], [cx + 3, top + 5], [cx - 3, top + 5]], WOOD, 2);
      b2.side(0.3);
      b2.commit({ rim: true, edge: true });
      b2.rect(cx - 3, top, 7, 1, WHITE, 3);
      b2.rect(cx - 3, top + 3, 7, 1, INK);
      b2.commit();
    },
  });
}

function spyglass(b, x, y, len, tilt) {
  // two steel tubes and a bright lens, from the eye at (x, y)
  const n = Math.floor(len / 2), ex = x + len, ey = y + tilt;
  b.limb(x, y + 0.5, x + n, y + 0.5 + tilt * 0.5, 2, STEEL, { lv: 2 });
  b.limb(x + n, y + tilt * 0.5, ex, ey, 3.6, STEEL, { lv: 2 });
  b.bevel(true, false);
  b.commit({ rim: true });
  b.rect(ex + 1, ey - 2, 2, 5, WHITE, 3);
  b.commit({ rim: true });
}

function drawScout(b, pose, f) {
  if (pose !== 'walk') {
    // stopped: a low crouch, the cloak hanging, the glass to the eye (act) or just lowered (stand)
    const act = pose === 'act', tilt = act ? [0, -2, 0, 2][f & 3] : 0;
    man(b, 0, 0, {
      ph: null, crouch: 2, lean: 2, hat: 'hood', nf: [4, 0], ff: [-3, 0],
      nh: act ? [8, -3] : [7, 2], ne: [5, 3], fh: act ? [11, -3 + tilt * 0.5] : [9, 3], fe: [7, 1],
      behind(b2, g) {
        b2.prop = 0;
        b2.poly([[g.tcx - 2, g.shTop], [g.x - 6, g.shY + 3], [g.x - 8, g.shY + 11 + (f & 1)], [g.x - 4, g.shY + 12], [g.x - 2, g.shY + 9]], WHITE, 1);
        b2.commit({ rim: true, edge: true });
      },
      front(b2, g) {
        if (act) spyglass(b2, g.hcx + 4, g.hcy, 10, tilt);
        else spyglass(b2, g.nh[0], g.nh[1] - 1, 7, -1);
      },
    });
    return;
  }
  // the run: the body thrown forward at about 45 degrees, the head well above the hips, one leg under
  // him and one behind, the cloak a white wedge straight out from his shoulders, the glass ahead of his face.
  // A foot lands at +5, is at -2 a frame later and then in the air: seven pixels of road to a frame.
  const R = [
    { nf: [5, -1], nk: [4, -6], ff: [-9, -5], fk: [-4, -6], dy: 0 },
    { nf: [-2, -1], nk: [2, -6], ff: [1, -6], fk: [5, -8], dy: -1 },
    { nf: [-9, -5], nk: [-4, -6], ff: [5, -1], fk: [4, -6], dy: 0 },
    { nf: [1, -6], nk: [5, -8], ff: [-2, -1], fk: [2, -6], dy: -1 },
  ][f & 3];
  const x = -3, y = R.dy, fl = f & 1 ? 1 : -1;
  const hip = [x, -11 + y], neck = [x + 6, -18 + y], head = [x + 9, -22 + y];
  // both legs are solid: at this size a shaded leg is grey fuzz, and they never cross
  const run = (foot, knee) => {
    b.limb(hip[0], hip[1], x + knee[0], knee[1] + y, 2.9, WHITE, { lv: 2 });
    b.limb(x + knee[0], knee[1] + y, x + foot[0], foot[1] - 1, 2.5, WHITE, { lv: 2 });
    b.rect(x + foot[0], foot[1], 3, 1, WHITE, 2);
    b.commit({ rim: true });
  };
  b.prop = 0;
  // far arm, reaching forward under the glass
  arm(b, neck[0] - 1, neck[1] + 2, head[0] + 9, head[1] + 2, WHITE, true, [neck[0] + 4, neck[1] + 5]);
  run(R.ff, R.fk);
  // the cloak: a solid wedge from the shoulders straight back, no longer than his body, clear of his back
  b.poly([[neck[0], neck[1] - 2], [neck[0] - 2, neck[1] + 2], [neck[0] - 7, neck[1] + 3 + fl], [neck[0] - 12, neck[1] + 1 + fl], [neck[0] - 6, neck[1] - 1]], WHITE, 2);
  b.commit({ rim: true });
  run(R.nf, R.nk);
  // the leaning tunic
  b.poly([[neck[0] - 3, neck[1] - 1], [neck[0] + 2, neck[1] - 2], [neck[0] + 4, neck[1] + 1], [hip[0] + 4, hip[1] + 2], [hip[0] + 1, hip[1] + 4], [hip[0] - 3, hip[1] + 1], [hip[0] - 3, hip[1] - 2]], WHITE, 2);
  b.side(0.35);
  b.commit({ rim: true, edge: true });
  // head and hood
  b.ell(head[0], head[1], 3.2, 3.2, WHITE, { sh: -0.5, hi: 2 });
  b.put(head[0] + 4, head[1] + 1, WHITE, 2);
  b.commit({ rim: true });
  b.put(head[0] + 2, head[1], INK);
  b.commit();
  hat(b, { hcx: head[0], hcy: head[1], hr: 3.2, flut: fl, short: 1 }, 'hood');
  // near arm up to the glass
  arm(b, neck[0] + 1, neck[1] + 2, head[0] + 6, head[1] + 2, WHITE, false, [neck[0] + 3, neck[1] + 5]);
  b.prop = 1;
  spyglass(b, head[0] + 4, head[1], 10, 0);
  b.prop = 0;
}

function bow(b, gx, gy2, ax, ay, pull, nock, back = 3) {
  // a bow gripped at (gx, gy2), aimed along (ax, ay); pull is how far the string is drawn back, back how
  // far the tips (and the string at rest) lie behind the grip: the depth of the D
  const px = -ay, py = ax; // across the aim
  const tip = (s) => [gx + s * px * 10 - ax * back, gy2 + s * py * 10 - ay * back];
  const hi = tip(-1), lo = tip(1);
  const nk = nock || [gx - ax * (back + pull), gy2 - ay * (back + pull)];
  b.bar(hi[0], hi[1], nk[0], nk[1], WHITE, 2, 1);
  b.bar(lo[0], lo[1], nk[0], nk[1], WHITE, 2, 1);
  b.commit();
  const mid = (s) => [gx + s * px * 6 + ax * (0.5 - (back - 3) * 0.3), gy2 + s * py * 6 + ay * (0.5 - (back - 3) * 0.3)];
  for (const s of [-1, 1]) {
    const m = mid(s), t = tip(s);
    b.limb(gx + ax, gy2 + ay, m[0], m[1], 2.4, WOOD, { lv: 2 });
    b.limb(m[0], m[1], t[0], t[1], 2.2, WOOD, { lv: 2 });
  }
  b.commit({ rim: true });
  return nk;
}

function arrow(b, x0, y0, ax, ay, len) {
  const ex = x0 + ax * len, ey = y0 + ay * len, px = -ay, py = ax;
  b.bar(x0, y0, ex, ey, WHITE, 2, 1);
  b.commit({ rim: true });
  b.poly([[ex + px * 2, ey + py * 2], [ex + ax * 4, ey + ay * 4], [ex - px * 2, ey - py * 2]], STEEL, 2);
  b.commit({ rim: true });
}

function quiver(b2, g) {
  // slung across the back, three arrows standing out of it above the rear shoulder. His own, like the bow:
  // it keeps its colour when he is called out
  b2.limb(g.x - 3, g.shY + 7, g.x - 6, g.shY, 3.4, WOOD, {});
  b2.commit({ rim: true });
  for (const [dx, dy] of [[-9, -3], [-7, -5], [-5, -6]]) {
    b2.bar(g.x - 6, g.shY, g.x + dx, g.shY + dy, WHITE, 2, 1);
    b2.rect(g.x + dx, g.shY + dy - 1, 2, 2, WHITE, 3);
  }
  b2.commit({ rim: true });
}

function drawArcher(b, pose, f) {
  if (pose === 'act') {
    // shooting over the wall, aimed high. FRAME 0 IS THE RELEASE: 0 the arrow just off the string, 1 the
    // string empty and the hand where it let go, 2 reaching back for the next, 3 drawn and held
    const ax = 0.574, ay = -0.819, step = f & 3;
    const loosed = step === 0, reach = step === 2, drawn = step === 3;
    man(b, 0, 0, {
      ph: null, hat: 'cap', nf: [4, 0], ff: [-3, 0], lean: -1,
      fh: [7, -7], fe: [4, -2],
      nh: drawn ? [1, 0] : reach ? [-4, -2] : [2, -1], ne: drawn ? [-3, 1] : reach ? [-2, 4] : [-2, 3],
      behind: quiver,
      mid(b2, g) {
        const gx = g.fh[0], gy2 = g.fh[1];
        const nk = bow(b2, gx, gy2, ax, ay, drawn ? 6 : 0, drawn ? [g.nh[0], g.nh[1]] : null);
        if (drawn) arrow(b2, nk[0], nk[1], ax, ay, 12);
        else if (loosed) arrow(b2, gx + ax * 9, gy2 + ay * 9, ax, ay, 8);
      },
    });
    return;
  }
  // on the road: the strung bow carried upright at arm's length, black between the string and his chest,
  // so that the D is in his outline
  man(b, 0, 0, {
    ph: pose === 'walk' ? f : null, hat: 'cap', nh: [14, 1], ne: [8, 3],
    behind: quiver,
    mid(b2, g) {
      bow(b2, g.nh[0], g.nh[1], 1, 0, 0, null, 5);
    },
  });
}

// the knot of three that both the swarm and the festival crowd are
const KNOT = [[-11, -3, 0], [10, -4, 2], [0, 0, 1]];

function drawCrowd(b, pose, f, kind) {
  const walk = pose === 'walk', act = pose === 'act';
  // at work the swarm WAVES its torches: each man sweeps his torch arm four pixels to either side of where
  // he carries it, the stick tilting with the hand and the flame trailing behind the sweep; the three are
  // a frame apart. The festival sways its one pennant (and its tankard) gently, two pixels.
  const wild = act && kind === 'swarm';
  KNOT.forEach(([x, gy, off], i) => {
    const k = (f + i) & 3;
    const sway = act ? [-1, 0, 1, 0][k] * (wild ? 4 : 2) : 0, vel = wild ? [0, 1, 0, -1][k] : 0;
    man(b, x, gy, {
      ph: walk ? f + off : null, L: 8, T: 8, hr: 3, belt: 0, nh: [(wild ? 3 : 4) + sway, -6 + (wild && sway ? 1 : 0)], ne: wild ? [5 + sway / 2, -1] : [5, -1],
      fh: act ? [-4 - (wild ? sway / 2 : sway), -5] : undefined, fe: act ? [-5, 0] : undefined,
      front(b2, g) {
        const hx = g.nh[0], hy = g.nh[1];
        if (kind === 'swarm') {
          // a torch: a short stick and a flame that licks left and right
          const tx = hx + Math.round(sway / 2), lick = k & 1;
          b2.bar(hx, hy + 1, tx, hy - 4, WOOD, 2, 2);
          b2.commit({ rim: true });
          b2.ell(tx + 0.5, hy - 7.5, 2.7, 3.3, FLAME, { lv: 2 });
          b2.poly([[tx - 1.5, hy - 9], [tx + (wild ? (vel ? -4 * vel : Math.sign(sway)) + 0.5 : (lick ? -2 : 3) - sway), hy - 14], [tx + 2.5, hy - 9]], FLAME, 2);
          b2.rect(tx, hy - 8, 2, 3, WHITE, 3);
          b2.commit({ rim: true });
        } else if (i === 2) {
          // One pennant to the knot of three, on a pole, trailing behind: the man in front carries it.
          // (One to every man was a green thicket over the gate that hid the pink of a crowd the
          // lookout had called out.)
          const top = hy - 13, wave = (f + i) & 1 ? 1 : -1;
          b2.bar(hx, hy + 1, hx + sway, top, WOOD, 2, 2);
          b2.commit({ rim: true });
          b2.poly([[hx + sway - 1, top], [hx + sway - 1, top + 6], [hx + sway - 10, top + 3 + wave]], CLOTH, 2);
          b2.commit({ rim: true });
        } else if (i === 1) {
          // a tankard raised: something small in the hand, wood, below the heads
          b2.rect(hx - 1, hy - 3, 3, 4, WOOD, 2);
          b2.commit({ rim: true });
        }
        // (the third carries nothing: his hand is up, waving)
      },
    });
  });
}

// ---- the ladder: two rails, rungs between, black behind, from foot to head
function ladder(b, x0, y0, x1, y1, wide) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
  // the second rail is `wide` away, upwards for a carried ladder, to the left for a raised one
  const steep = Math.abs(dy) > Math.abs(dx);
  const ox = steep ? -wide : 0, oy = steep ? 0 : -wide;
  b.poly([[x0, y0], [x1, y1], [x1 + ox, y1 + oy], [x0 + ox, y0 + oy]], INK, 2);
  b.commit();
  for (let d = 3; d < len - 1; d += 5) {
    const rx = x0 + ux * d, ry = y0 + uy * d;
    if (steep) b.rect(rx + ox, ry, wide, 2, WOOD, 2);
    else b.rect(rx, ry + oy, 2, wide, WOOD, 2);
  }
  b.commit();
  for (const s of [1, 0]) {
    b.bar(x0 + ox * s, y0 + oy * s, x1 + ox * s, y1 + oy * s, WOOD, 2, 2);
    if (!steep) b.bevel(true, false);
    b.commit();
  }
}

function drawLadder(b, pose, f) {
  if (pose === 'act') {
    // raised against the wall: one man steadies the foot, one climbs
    const step = f & 1;
    // THE SAME LADDER as on the road, 45 long: its foot 7 px behind sx, its head 14 ahead and 41 up
    const foot = [-10, -1], top = [11, -41];
    const at = (u) => [foot[0] + (top[0] - foot[0]) * u, foot[1] + (top[1] - foot[1]) * u];
    man(b, -18, 0, { ph: null, lean: 1, nf: [3, 0], ff: [-3, 0], nh: [11, 1], ne: [6, 4], fh: [11, 4], fe: [5, 6] });
    b.prop = 1;
    ladder(b, foot[0] + 3, foot[1], top[0] + 3, top[1], 6);
    b.prop = 0;
    // the climber: beside the ladder on our side, body along it, hands and feet on the rails
    const u0 = 0.44 + step * 0.05;
    const on = (u, off) => { const q = at(u); return [q[0] - off, q[1]]; };
    const hip = on(u0, 5), neck = on(u0 + 0.21, 4), head = on(u0 + 0.3, 4);
    const limbs = (far) => {
      const s2 = far ? !step : step;
      const hand = on(u0 + (s2 ? 0.42 : 0.33), -1), foot = on(u0 - (s2 ? 0.2 : 0.3), 0);
      const knee = [hip[0] - 1 + (s2 ? 2 : 0), (hip[1] + foot[1]) / 2 - (s2 ? 2 : 0)];
      const o = far ? { lv: 1 } : {};
      b.limb(hip[0], hip[1], knee[0], knee[1], 2.9, WHITE, o);
      b.limb(knee[0], knee[1], foot[0], foot[1], 2.5, WHITE, o);
      b.commit({ rim: true });
      b.limb(neck[0], neck[1] + 1, hand[0], hand[1], 2.5, WHITE, o);
      b.commit({ rim: true });
    };
    limbs(true);
    b.poly([[neck[0] - 3, neck[1]], [neck[0] + 2, neck[1] - 1], [neck[0] + 3, neck[1] + 1], [hip[0] + 3, hip[1]], [hip[0] + 2, hip[1] + 2], [hip[0] - 3, hip[1] + 2], [hip[0] - 4, hip[1] - 1]], WHITE, 2);
    b.side(0.35);
    b.commit({ rim: true, edge: true });
    b.ell(head[0], head[1], 3.2, 3.2, WHITE, { sh: -0.5, hi: 2 });
    b.commit({ rim: true });
    b.put(head[0] + 2, head[1] - 1, INK);
    for (let i = -3; i <= 1; i++) b.put(head[0] + i, head[1] - 2, INK);
    b.commit();
    limbs(false);
    return;
  }
  // carried overhead on raised arms, rising to the front: the tallest thing on the road
  const walk = pose === 'walk';
  const rail = (x) => -27.5 - 0.2 * (x + 12); // the lower rail's height at x
  const crew = [
    man(b, -12, 0, { ph: walk ? f : null, nh: null, fh: [1, -9], fe: [-2, -4] }),
    man(b, 11, 0, { ph: walk ? f + 2 : null, nh: null, fh: [1, -13], fe: [0, -6] }),
  ];
  b.prop = 1;
  ladder(b, -22, rail(-22), 22, rail(22), 6);
  b.prop = 0;
  // the near arms reach up to the lower rail
  for (const g of crew) arm(b, g.tcx + 1, g.shY, g.x + 4, Math.round(rail(g.x + 4)), WHITE, false, [g.x + 5, g.shY - 4]);
}

// horse legs per gallop frame: [hip, knee, hoof] for far hind, far front, near hind, near front
const GALLOP = [
  { bob: -1, legs: [[-5, -12, -8, -7, -11, -3], [8, -12, 12, -9, 16, -6], [-7, -12, -11, -7, -14, -3], [6, -12, 10, -8, 14, -4]] },
  { bob: 0, legs: [[-5, -12, -7, -7, -4, -5], [8, -12, 11, -6, 12, -2], [-7, -12, -10, -7, -7, -4], [6, -12, 9, -6, 9, -2]] },
  { bob: 0, legs: [[-5, -12, -2, -7, 0, -2], [8, -12, 9, -7, 7, -4], [-7, -12, -4, -7, -3, -2], [6, -12, 7, -7, 5, -4]] },
  { bob: -1, legs: [[-5, -12, -6, -7, -9, -2], [8, -12, 12, -10, 11, -7], [-7, -12, -8, -7, -12, -2], [6, -12, 10, -9, 9, -5]] },
];
// The hooves stick at nine pixels of road to a frame: the hind pair lands in frame 2 and is nine further
// back in frame 3, pushing off; the fore pair touches in frame 1 only, and frame 0 is all four in the air.
const STANDING = { bob: 0, legs: [[-5, -12, -4, -7, -4, -2], [8, -12, 9, -7, 9, -2], [-7, -12, -8, -7, -7, -2], [6, -12, 6, -7, 6, -2]] };

/**
 * A horse and a rider. o: gait (a GALLOP frame or STANDING), lance ([x0, y0,
 * x1, y1] or null), nod (head down a pixel), lean (rider forward). With
 * nothing else this is the attackers' knight: bare horse, steel man, great
 * helm, a steel shield with a white cross.
 *
 * The garrison's riders (patrol, sortie, lone scout) are the same horse and
 * seat in the castle's colours: torso / legs / cloth (materials of the body,
 * the leg and the saddle cloth), helm ('great', or a face under 'kettle' or
 * 'hood'), plumeMat, capar (a cloth trapper over the horse), blanket (a long
 * green saddle blanket over the rump and a green breast band, instead of the
 * small saddle cloth: the garrison's light riders), chamfron (false:
 * no steel on the horse's face), shield ('device': the castle's shield on the
 * arm; false: none), and kit, called with (b, y) after the rider is drawn.
 */
function rider(b, o) {
  const G = o.gait, y = G.bob, nod = o.nod ?? 0, lean = o.lean ?? 0;
  const horse = o.horse ?? WHITE, plate = o.plate ?? STEEL;
  b.prop = 0;
  const hleg = (q, far) => {
    const s = far ? { lv: 1 } : {};
    b.limb(q[0], q[1] + y, q[2], q[3], 3.4, horse, s);
    b.limb(q[2], q[3], q[4], q[5], 2.5, horse, s);
    b.rect(q[4] - 1, q[5], 3, 2, horse, far ? 1 : 2);
    b.commit({ rim: true });
  };
  hleg(G.legs[0], true);
  hleg(G.legs[1], true);
  // tail
  b.limb(-9, -18 + y, -14, -17 + y, 2.8, horse, { lv: 1 });
  b.limb(-14, -17 + y, -16, -11 + y - (o.flick ?? 0), 2.6, horse, { lv: 1 });
  b.commit({ rim: true, edge: true });
  // barrel, neck, head
  b.ell(0, -15 + y, 10.4, 5.8, horse, {});
  b.commit({ rim: true, edge: true });
  hleg(G.legs[2], false);
  hleg(G.legs[3], false);
  if (o.capar) {
    // the trapper: cloth over the horse from chest to rump, hanging to the knees, a white hem
    b.poly([[-11, -20 + y], [8, -21 + y], [11, -15 + y], [10, -8 + y], [-10, -8 + y], [-12, -14 + y]], CLOTH, 2);
    b.side(0.3);
    b.commit({ rim: true, edge: true });
    b.rect(-10, -9 + y, 21, 1, WHITE, 2);
    b.commit();
  }
  b.limb(7, -17 + y, 12, -26 + y + nod, 6.2, horse, {});
  b.commit({ edge: true });
  b.rect(10, -32 + y + nod, 2, 3, horse, 2);
  b.commit({ rim: true });
  // the head, a steel plate down the face
  b.limb(12, -27 + y + nod, 17, -22 + y + nod, 4.4, horse, {});
  b.commit({ rim: true, edge: true });
  if (o.chamfron !== false) {
    b.limb(12.5, -28.5 + y + nod, 16, -25 + y + nod, 2.4, plate, { lv: 2 });
    b.commit({ rim: true });
  }
  b.put(14, -25 + y + nod, INK);
  b.commit();
  // saddle cloth
  if (o.blanket) {
    // the garrison's colours on the horse itself: a breast band round its chest, and a long saddle
    // blanket in the castle's cloth that covers the rump, white along its lower edge
    b.poly([[4, -20 + y], [8, -20 + y], [11, -16 + y], [10, -13 + y], [7, -15 + y], [4, -17 + y]], CLOTH, 2);
    b.commit({ rim: true });
    b.poly([[-11, -18 + y], [-8, -21 + y], [5, -21 + y], [7, -12 + y], [-11, -12 + y]], CLOTH, 2);
    b.side(0.3);
    b.commit({ rim: true, edge: true });
    b.rect(-10, -12 + y, 17, 1, WHITE, 2);
    b.commit();
  } else {
    b.poly([[-4, -21 + y], [4, -21 + y], [5, -16 + y], [-4, -16 + y]], o.cloth ?? plate, 2);
    b.side(0.3);
    b.commit({ rim: true, edge: true });
  }
  // rider: leg, body, great helm with a plume (or a face under a hat)
  const legM = o.legs ?? plate, helm = o.helm ?? 'great';
  b.limb(1, -20 + y, 3, -12 + y, 3, legM, {});
  b.rect(3, -12 + y, 4, 2, legM, 2);
  b.commit({ rim: true });
  b.ell(lean, -25.5 + y, 3.9, 4.8, o.torso ?? plate, {});
  b.commit({ rim: true, edge: true });
  if (helm === 'great') {
    b.ell(lean * 2, -32.5 + y, 3.4, 3.8, plate, {});
    b.commit({ rim: true, edge: true });
    b.rect(lean * 2, -33 + y, 4, 1, INK);
    b.rect(lean * 2 + 2, -31 + y, 1, 2, INK);
    b.commit();
  } else {
    const hx = lean * 2, hy = -32 + y;
    b.ell(hx, hy, 3.2, 3.2, WHITE, { sh: -0.5, hi: 2 });
    b.put(hx + 4, hy + 1, WHITE, 2);
    b.commit({ rim: true });
    b.put(hx + 2, hy, INK);
    b.commit();
    hat(b, { hcx: hx, hcy: hy, hr: 3.2, flut: o.flut || 0 }, helm, CLOTH);
  }
  if (o.plume !== false && helm === 'great') {
    const pm = o.plumeMat ?? WHITE;
    b.limb(lean * 2 - 1, -36 + y, lean * 2 - 6, -38 + y, 2.6, pm, { lv: 2 });
    b.limb(lean * 2 - 6, -38 + y, lean * 2 - 8, -34 + y, 2.2, pm, { lv: 2 });
    b.commit({ rim: true });
  }
  if (o.lance) {
    const [x0, y0, x1, y1] = o.lance;
    const dx = x1 - x0, dy = y1 - y0;
    b.prop = 1;
    b.bar(x0, y0 + y, x1, y1 + y, WOOD, 2, 2);
    b.commit({ rim: true });
    const sl = dy / dx, sg = dx < 0 ? -1 : 1;
    [1, 2, 2, 1, 1, 0, 0].forEach((hh, i) => b.rect(x1 + sg * (i + 1), Math.round(y1 + y + sl * sg * (i + 1)) - hh, 1, 2 * hh + 2, STEEL, 2));
    b.commit({ rim: true });
    b.put(x1 + sg * 2, Math.round(y1 + y + sl * sg * 2), WHITE, 3);
    b.commit();
    b.prop = 0;
  }
  if (o.kit) o.kit(b, y);
  if (o.shield === 'device') {
    shield(b, 4 + lean, -30 + y);
  } else if (o.shield !== false) {
    // shield on the near arm
    b.poly([[1 + lean, -29 + y], [7 + lean, -28 + y], [7 + lean, -23 + y], [4 + lean, -19 + y], [1 + lean, -23 + y]], plate, 2);
    b.side(0.25, 1);
    b.commit({ rim: true });
    b.rect(4 + lean, -27 + y, 1, 6, WHITE, 3);
    b.rect(2 + lean, -26 + y, 5, 1, WHITE, 3);
    b.commit();
  }
}

// g: in 'act' the three riders that fight at the gallop get the frame of the horse's stride apart from the
// frame of the stroke (drawFigure takes it from walkT), so the legs carry on from the ride
function drawKnight(b, pose, f, g) {
  if (pose === 'act') {
    // the charge: lance levelled, rider low, a thrust on every other frame pair
    const th = f & 2 ? 0 : 2;
    rider(b, { gait: GALLOP[g & 3], lean: 1, lance: [-8 + th, -23, 23 + th, -24] });
  } else if (pose === 'walk') {
    rider(b, { gait: GALLOP[f & 3], lance: [-10, -20, 21, -29] });
  } else {
    // the lance is 32 long in every pose
    rider(b, { gait: STANDING, nod: f & 1, flick: f & 1, lance: [-10, -14, 15, -34] });
  }
}

// act: 0 the blow (the head far forward), 1 the recoil, 2 drawn right back (the tail out behind), 3 coming on
const RAM_SWING = [5, 1, -5, -2];

function drawRam(b, pose, f) {
  // THE LOG IS THE FIGURE, the shed its cover: a plank roof on two pairs of posts, open at the side, and
  // under it a thick log slung on two ropes that sticks out at both ends, a heavy steel head on the front
  // one. The man who swings it walks inside, behind the log: his head shows over it, his legs under it.
  const walk = pose === 'walk', act = pose === 'act';
  const turn = walk ? f & 7 : 0, blow = act && (f & 3) === 0;
  const sw = act ? RAM_SWING[f & 3] : walk ? [0, 1, 0, -1][f & 3] : 0;
  const top = -18 - (Math.abs(sw) >= 4 ? 1 : 0); // the log's top row; it rises at the ends of its swing
  const DX = 6, DY = -3;
  b.prop = 0;
  wheel(b, -11 + DX, -5 + DY, 4.5, turn, true);
  wheel(b, 7 + DX, -5 + DY, 4.5, turn, true);
  // he heaves with it: thrown forward on the blow, back on his heels when it is drawn back
  const lean = act ? [3, 2, 0, 1][f & 3] : 1;
  // (his step is the engine's: 3.5 px of road to a frame, two steps to half a turn of the wheels)
  const g = man(b, -2, 0, { ph: walk ? f : null, lean, step: 3.5, nh: null, fh: [5 + sw * 0.4, 1], fe: [3, 3], nf: walk ? undefined : [2, 0], ff: walk ? undefined : [-2, 0] });
  // THE RAM: two ropes from the ridge, the log, its head
  b.prop = 1;
  for (const x of [-10, 7]) { b.bar(x, -26, x + sw, top - 1, WHITE, 2, 1); b.commit(); }
  b.rect(-23 + sw, top, 39, 6, WOOD, 2);
  b.bevel(false, true);
  b.commit({ rim: true });
  // the grain of its sawn end
  b.rect(-22 + sw, top + 2, 1, 2, INK);
  b.commit();
  // the head: a collar two pixels proud of the log all round, and a blunt point
  b.rect(16 + sw, top - 2, 4, 10, STEEL, 2);
  b.poly([[20 + sw, top - 2], [24 + sw, top + 2], [24 + sw, top + 3], [20 + sw, top + 7]], STEEL, 2);
  b.bevel(true, true);
  b.commit({ rim: true, edge: true });
  b.rect(17 + sw, top, 2, 2, WHITE, 3);
  b.commit();
  if (blow) {
    // the blow lands: sparks above and below the point, inside the figure's sixty pixels
    b.bar(26 + sw - 5, top - 3, 28 + sw - 5, top - 5, WHITE, 3, 1);
    b.bar(26 + sw - 5, top + 8, 28 + sw - 5, top + 10, WHITE, 3, 1);
    b.put(24 + sw, top - 1, WHITE, 3);
    b.put(24 + sw, top + 6, WHITE, 3);
    b.commit();
  }
  b.prop = 0;
  // his hands on the log
  arm(b, g.tcx + 1, g.shY, g.x + 4 + sw * 0.4, top, WHITE, false, [g.tcx + 4, g.shY + 3]);
  // the frame on our side: the sill between the wheels and two posts, nothing between them
  beam(b, -19, -8, 34, 2, false);
  for (const x of [-18, 12]) { b.rect(x, -25, 2, 17, WOOD, 2); b.side(0.5); b.commit({ rim: true }); }
  // the gable at the front end, in shade
  b.poly([[15, -25], [15 + DX / 2, -32], [15 + DX, -25 + DY], [15 + DX, -24 + DY]], WOOD, 1);
  b.commit({ rim: true, edge: true });
  // the plank roof, the slope that faces us, lit; black between the planks
  b.poly([[-19, -25.5], [15, -25.5], [15 + DX / 2, -32], [-19 + DX / 2, -32]], WOOD, 2);
  b.bevel(true, true);
  b.commit({ rim: true, edge: true });
  for (let x = -15; x <= 12; x += 5) b.bar(x, -26, x + 2, -31, INK, 2, 1);
  b.commit();
  wheel(b, -11, -5, 4.5, turn, false);
  wheel(b, 7, -5, 4.5, turn + 3, false);
}

function drawCatapult(b, pose, f) {
  const walk = pose === 'walk', act = pose === 'act';
  const turn = walk ? f & 7 : 0;
  // the arm: 0 cocked, 1 half way, 2 up and empty, 3 up, just past the stop. The stone is in the cup only
  // while the arm is cocked, and in 'act' only from frame 6: the arm comes down empty and is loaded then.
  const state = act ? [3, 2, 2, 2, 1, 0, 0, 0][f & 7] : 0;
  const loaded = state === 0 && (!act || (f & 7) >= 6);
  const [DX, DY] = DEPTH;
  b.prop = 0;
  wheel(b, -10 + DX, -5 + DY, 4.5, turn, true);
  wheel(b, 10 + DX, -5 + DY, 4.5, turn, true);
  man(b, -23, 0, { ph: walk ? f : null, lean: 2, step: 3.5, nh: [7, 3], fh: [8, 1], nf: walk ? undefined : [3, 0], ff: walk ? undefined : [-3, 0] });
  // the bed: a plank deck seen from above, and its front end
  b.poly([[-16, -12], [15, -12], [15 + DX, -12 + DY], [-16 + DX, -12 + DY]], WOOD, 2);
  b.commit({ rim: true, edge: true });
  for (let x = -10; x < 15; x += 6) b.bar(x, -12, x + DX - 1, -12 + DY + 1, INK, 2, 1);
  b.commit();
  b.poly([[15, -12], [15 + DX, -12 + DY], [15 + DX, -9 + DY], [15, -9]], WOOD, 1);
  b.commit({ rim: true, edge: true });
  // far trestle, in shade
  const ax = 1, ay = -29; // near apex
  b.limb(-6 + DX, -13 + DY, ax + DX, ay + DY, 2.6, WOOD, { lv: 1 });
  b.limb(8 + DX, -13 + DY, ax + DX, ay + DY, 2.6, WOOD, { lv: 1 });
  b.commit({ rim: true, edge: true });
  // THE ARM, between the trestles: a long beam on an axle, a cup at the long end, an iron weight at the short one
  const px = ax + DX / 2, py = ay + DY / 2;
  const dir = [[-0.9, -0.44], [-0.5, -0.87], [0.17, -0.98], [0.34, -0.94]][state];
  const tx = px + dir[0] * 20, ty = py + dir[1] * 20, sx = px - dir[0] * 7, sy = py - dir[1] * 7;
  b.prop = 1;
  // the weight hangs straight down from the short end
  b.bar(sx, sy, sx, sy + 3, WHITE, 2, 1);
  b.commit();
  b.rect(sx - 4, sy + 3, 9, 7, STEEL, 2);
  b.side(0.3, 1);
  b.commit({ rim: true, edge: true });
  b.rect(sx - 4, sy + 3, 9, 1, WHITE, 3);
  b.commit();
  b.limb(sx, sy, tx, ty, 3, WOOD, {});
  b.commit({ rim: true });
  // the cup at the long end; the stone sits in it until the arm goes up
  const nx = -dir[1], ny = dir[0]; // across the arm, on the side the stone leaves from
  const cx = tx + nx * 1.5, cy = ty + ny * 1.5;
  for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) {
    if (i * i + j * j <= 14 && i * nx + j * ny <= 0.6) b.put(Math.round(cx) + i, Math.round(cy) + j, WOOD, 2);
  }
  b.commit({ rim: true });
  if (loaded) {
    b.ell(cx + nx * 2.6, cy + ny * 2.6, 3.3, 3.3, WHITE, {});
    b.commit({ rim: true, edge: true });
  } else {
    if (state === 3) {
      // the snap: two short strokes where the arm has just been
      b.bar(tx - 6, ty + 3, tx - 9, ty + 6, WHITE, 2, 1);
      b.bar(tx - 5, ty + 8, tx - 8, ty + 11, WHITE, 2, 1);
      b.commit();
    }
  }
  b.prop = 0;
  // near sill, near trestle, the axle across the two apexes
  beam(b, -17, -12, 33, 3, false);
  b.limb(-6, -12, ax, ay, 2.8, WOOD, {});
  b.limb(8, -12, ax, ay, 2.8, WOOD, {});
  b.commit({ rim: true });
  b.bar(ax, ay - 1, ax + DX, ay + DY - 1, STEEL, 2, 2);
  b.commit({ rim: true });
  b.put(ax, ay - 1, WHITE, 3);
  b.commit();
  wheel(b, -10, -5, 4.5, turn, false);
  wheel(b, 10, -5, 4.5, turn + 3, false);
}

// -------------------------------------------------------------- the garrison
//
// ONE SIDE. Whoever the castle sends wears its cloth green and shows its
// device, the green tower on a white shield: on the chest of every man on
// foot, on the arm or at the saddle of every rider, hung on the stakes, the
// parapet and the grille. The road's attackers are bare white, steel, wood
// and flame, so the two sides part at a glance even mixed in a fight. A man
// of the garrison on foot is the gatekeeper's man: steel kettle hat, green
// tabard, the shield; what he does is told by what he holds.

const GARRISON = { hat: 'kettle', body: CLOTH, hem: 5, belt: 0 };
const badge = (b, g) => shield(b, g.tcx + 2, g.shTop + 2);

/** A round timber from (x0, y0) to (x1, y1). */
function timber(b, x0, y0, x1, y1, w = 3.4, far = false) {
  b.limb(x0, y0, x1, y1, w, WOOD, far ? { lv: 1 } : {});
  b.commit({ rim: true, edge: true });
}

/** A sharpened stake: a timber whose last pixels at (x1, y1) are a white point. */
function stake(b, x0, y0, x1, y1, far = false) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
  timber(b, x0, y0, x1 - ux * 3, y1 - uy * 3, 2.8, far);
  b.poly([[x1 - ux * 4 - uy * 1.5, y1 - uy * 4 + ux * 1.5], [x1 + ux, y1 + uy], [x1 - ux * 4 + uy * 1.5, y1 - uy * 4 - ux * 1.5]], WHITE, far ? 1 : 2);
  b.put(x1, y1, WHITE, far ? 1 : 3);
  b.commit({ rim: true, edge: true });
}

/** A swallow-tailed pennon of the castle's cloth, from the staff at (x, y) streaming back (to -x); rise lifts its tail. */
function pennon(b, x, y, len, flut, rise = 0) {
  b.poly([[x, y], [x, y + 6], [x - len, y + 5 + flut - rise], [x - len + 4, y + 3 + flut * 0.5 - rise * 0.7], [x - len, y + 1 + flut - rise]], CLOTH, 2);
  b.commit({ rim: true });
}

/** A spear from the butt (x0, y0) to the socket (x1, y1), a steel leaf beyond it. */
function spear(b, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
  const steep = Math.abs(dy) > Math.abs(dx), cx = x1 + (steep ? 0.5 : 0), cy = y1 + (steep ? 0 : 0.5);
  b.bar(x0, y0, x1, y1, WOOD, 2, 2);
  b.commit({ rim: true });
  b.poly([[cx - uy * 2, cy + ux * 2], [cx + ux * 7, cy + uy * 7], [cx + uy * 2, cy - ux * 2]], STEEL, 2);
  b.commit({ rim: true });
  b.put(cx + ux * 2, cy + uy * 2, WHITE, 3);
  b.commit();
}

/** A sword from the hand (hx, hy) to the point (tx, ty). */
function sword(b, hx, hy, tx, ty) {
  const dx = tx - hx, dy = ty - hy, len = Math.hypot(dx, dy), px = -dy / len, py = dx / len;
  b.poly([[hx + px * 1.5, hy + py * 1.5], [hx - px * 1.5, hy - py * 1.5], [tx - px * 0.5, ty - py * 0.5], [tx + px * 0.5, ty + py * 0.5]], STEEL, 2);
  b.commit({ rim: true });
  b.bar(hx + dx * 0.2, hy + dy * 0.2, hx + dx * 0.85, hy + dy * 0.85, WHITE, 3, 1);
  b.commit();
  b.bar(hx + px * 3, hy + py * 3, hx - px * 3, hy - py * 3, WHITE, 2, 2);
  b.commit({ rim: true });
}

// ---- patrol: a light rider. Kettle hat, green coat, green saddle cloth, the
// shield at the saddle, and a spear with the castle's pennon: sloped forward
// on the way, low enough for the gate's arch, and levelled overarm, point down
// and forward, when he rides the scouts down (the attackers' knights couch
// theirs under the arm). His horse wears the castle's green too: a long
// blanket and a breast band.
function drawPatrol(b, pose, f, g) {
  const act = pose === 'act', stand = pose === 'stand';
  const flut = f & 1 ? 1 : -1;
  rider(b, {
    gait: stand ? STANDING : GALLOP[(act ? g : f) & 3], nod: stand ? f & 1 : 0, flick: stand ? f & 1 : 0, lean: act ? 1 : 0,
    torso: CLOTH, legs: WHITE, blanket: true, helm: 'kettle', chamfron: false, shield: false,
    kit(b2, y) {
      const L = act ? 1 : 0;
      b2.prop = 1;
      if (act) {
        const th = f & 2 ? 0 : 2;
        spear(b2, -12 + th, -40 + y, 19 + th, -29 + y);
        pennon(b2, 16 + th, -37 + y, 12, flut, 3);
        b2.prop = 0;
        arm(b2, L + 1, -28 + y, 5 + th, -35 + y, WHITE, false, [6 + th, -29 + y]);
      } else {
        // on the way: sloped forward, low enough for the gate's arch, the pennon trailing from under its head
        spear(b2, -5, -16 + y, 19, -34 + y);
        if (stand) pennon(b2, 16, -37 + y, 8, 2 + (f & 1), -2);
        else pennon(b2, 16, -38 + y, 12, flut, 2);
        b2.prop = 0;
        arm(b2, 1, -28 + y, 6, -24 + y, WHITE, false, [4, -24 + y]);
      }
      // the castle's shield, slung at the saddle
      shield(b2, -7, -24 + y);
    },
  });
}

// ---- sortie: the castle's knights. Great helm with a green plume, the horse
// in a green trapper to the knees, the castle's shield on the arm, a drawn
// sword: at the shoulder on the way, swung at the engine in the charge.
function drawSortie(b, pose, f, g) {
  const act = pose === 'act', stand = pose === 'stand';
  const L = act ? 1 : 0;
  rider(b, {
    gait: stand ? STANDING : GALLOP[(act ? g : f) & 3], nod: stand ? f & 1 : 0, flick: stand ? f & 1 : 0, lean: L,
    capar: true, cloth: WHITE, plumeMat: CLOTH, shield: 'device',
    kit(b2, y) {
      // 0 the sword at the shoulder, sloped forward (under the gate's arch), 1 back for the cut, 2 the cut
      const k = act ? [1, 1, 2, 2][f & 3] : 0;
      const hand = [[6, -28], [3, -37], [10, -31]][k], tip = [[14, -40], [-8, -47], [25, -36]][k];
      b2.prop = 1;
      sword(b2, hand[0] + L, hand[1] + y, tip[0] + L, tip[1] + y);
      b2.prop = 0;
      arm(b2, L, -29 + y, hand[0] + L, hand[1] + y, STEEL, false, [[4, -26], [0, -33], [6, -30]][k].map((v, i) => v + (i ? y : L)));
    },
  });
}

/** A lantern hanging from (cx, top): steel cap and foot, the light between. rays: 0 none, 1 or 2 the two sets. */
function lantern(b, cx, top, rays) {
  b.rect(cx, top, 1, 2, STEEL, 2);
  b.rect(cx - 2, top + 2, 5, 1, STEEL, 2);
  b.rect(cx - 2, top + 3, 5, 5, FLAME, 2);
  b.rect(cx - 2, top + 8, 5, 1, STEEL, 2);
  b.commit({ rim: true });
  b.rect(cx - 1, top + 4, 2, 3, WHITE, 3);
  b.commit();
  if (rays) {
    const R = rays === 1 ? [[-6, 5], [6, 5], [-4, -1], [4, -1], [-4, 11], [4, 11]] : [[-7, 3], [7, 3], [-7, 7], [7, 7], [0, -3], [-5, 1], [5, 1]];
    for (const [i, j] of R) b.put(cx + i, top + j, FLAME, 2);
    b.commit();
  }
}

// ---- lone scout: one rider sent to look. No weapon: a green hood and cloak,
// the shield at the saddle, and a lantern, on a pole ahead of him on the way
// and held up high when he has stopped to look.
function drawLoneScout(b, pose, f) {
  const act = pose === 'act', walk = pose === 'walk';
  const fl = f & 1 ? 1 : -1;
  rider(b, {
    gait: walk ? GALLOP[f & 3] : STANDING, nod: walk ? 0 : f & 1, flick: walk ? 0 : f & 1,
    torso: CLOTH, legs: WHITE, blanket: true, helm: 'hood', flut: walk ? fl : 2, chamfron: false, shield: false,
    kit(b2, y) {
      // the cloak: straight out behind at the gallop, hanging when he stands
      if (walk) b2.poly([[-1, -30 + y], [-8, -30 + y], [-15, -28 + y + fl], [-12, -25 + y], [-15, -22 + y - fl], [-6, -22 + y], [-2, -24 + y]], CLOTH, 1);
      else b2.poly([[-1, -30 + y], [-4, -29 + y], [-7, -20 + y], [-6, -16 + y + (f & 1)], [-2, -17 + y], [-2, -24 + y]], CLOTH, 1);
      b2.commit({ rim: true, edge: true });
      b2.prop = 1;
      if (act) {
        const up = f & 1;
        lantern(b2, 7, -47 + y - up, 1 + up);
        b2.prop = 0;
        arm(b2, 1, -28 + y, 7, -37 + y - up, WHITE, false, [5, -31 + y]);
      } else {
        // the pole from his hand out over the horse's head, the lantern swinging under its end
        const sw = walk ? fl : 0;
        b2.bar(4, -22 + y, 17, -39 + y, WOOD, 2, 2);
        b2.commit({ rim: true });
        lantern(b2, 18 + sw, -39 + y, 0);
        b2.prop = 0;
        arm(b2, 1, -28 + y, 6, -24 + y, WHITE, false, [3, -24 + y]);
      }
      shield(b2, -7, -24 + y);
    },
  });
}

// ---- barricade: a row of four sharpened stakes lashed to a bar, points to
// the enemy, the castle's pennon on a pole at the home end, AND THE MAN WHO
// PLANTED IT. On the way ('walk') he carries the stakes in a bundle on his
// shoulder, under his chin. Planted ('stand', 'act') he is still on sx, and
// THE ROW IS DRAWN OVER HIM: two stakes on either side of him, all four whole
// in every frame, the bar across his legs; only his body from the belt up and
// his kettle hat rise behind it, in the gap in the middle, and the badge on
// his chest is the one shield of the piece. At rest his hands are on the bar
// and the maul is down behind it; at work he beats the next stake home (act 0
// the maul up over his head, 1 the blow on its top). Nobody turns into a
// fence, and nothing stands or lies in front of the row.
function maul(b, hx, hy, ax, ay, len = 8) {
  // a wooden maul, its head bound with a white band: the mason's hammer is steel
  const ex = hx + ax * len, ey = hy + ay * len, px = -ay, py = ax;
  b.bar(hx - ax * 2, hy - ay * 2, ex, ey, WOOD, 2, 2);
  b.commit({ rim: true });
  const Q = (c, a) => [ex + px * c + ax * a, ey + py * c + ay * a];
  b.poly([Q(4, -2), Q(4, 3), Q(-4, 3), Q(-4, -2)], WOOD, 2);
  b.commit({ rim: true });
  b.bar(Q(3, 0)[0], Q(3, 0)[1], Q(-3, 0)[0], Q(-3, 0)[1], WHITE, 3, 1);
  b.commit();
}

// where the four stakes cross the bar; each stands on the ground 4 behind that and points 8 ahead of it, 22 up
const ROW = [-23, -15, 8, 16];
const SPARKS = [[10, -31], [19, -31], [20, -27], [19, -23]];

function drawBarricade(b, pose, f) {
  if (pose === 'walk') {
    man(b, 0, 0, {
      ...GARRISON, ph: f, nh: [6, 2], ne: [6, 6], fh: [-4, 2], fe: [-5, 5],
      mid(b2, g) {
        // across his shoulder, tails low behind and points ahead, all of it under the chin
        for (const d of [3, 0]) stake(b2, g.x - 15, g.shTop + 8 - d, g.x + 15, g.shTop + 4 - d);
        b2.rect(g.x - 9, g.shTop + 3, 2, 6, WHITE, 2);
        b2.commit({ rim: true });
      },
      front: badge,
    });
    return;
  }
  const act = pose === 'act', fl = f & 1, blow = act && fl === 1, up = act && !blow;
  // the pennon on its pole at the home end of the bar
  b.prop = 0;
  b.bar(-28, -10, -28, -28, WOOD, 2, 2);
  b.commit({ rim: true });
  pennon(b, -29, -28, 6, fl ? 1 : -1);
  // the man, where he walked. He and his maul come first: the whole row is in front of them
  man(b, 0, 0, {
    ...GARRISON, ph: null, nf: [3, 0], ff: [-3, 0], sink: blow ? 1 : 0,
    nh: up ? [5, -9] : blow ? [8, -8] : [5, 5], ne: up ? [6, -3] : blow ? [8, -2] : [4, 2],
    fh: up ? [3, -9] : blow ? [7, -7] : [-4, 5], fe: up ? [-3, -5] : blow ? [5, 0] : [-4, 2],
    front(b2, g) {
      badge(b2, g);
      b2.prop = 0;
      if (up) maul(b2, g.nh[0], g.nh[1], -0.34, -0.94);
      else if (blow) {
        // down on the top of the stake in front of him
        maul(b2, g.nh[0] + 1, g.nh[1], 1, -0.1, 5);
        for (const [i, j] of SPARKS) b2.put(i, j, WHITE, 3);
        b2.commit();
      }
    },
  });
  b.prop = 0;
  // two props on the far side, in shade
  for (const cx of [ROW[0], ROW[3]]) timber(b, cx + 5, -2.2, cx - 1, -11, 2.6, true);
  // the bar
  timber(b, -29, -9, ROW[3] + 4, -9, 3.6);
  // the stakes, all leaning the same way, points up and out
  for (const cx of ROW) stake(b, cx - 4, -2.3, cx + 6, -22);
}

// ---- brace: two men shoring the gate from inside (the gate is ahead of
// them), each heaving his own raking prop against it. Two steep parallel
// timbers and two green men leaning into them.
function drawBrace(b, pose, f) {
  const walk = pose === 'walk', s = pose === 'act' ? f & 1 : 0;
  for (const [x, gy, off] of [[-14, -3, 2], [3, 0, 0]]) {
    if (walk) {
      // on the way: the prop sloped over the shoulder, its head high behind
      man(b, x, gy, {
        ...GARRISON, ph: f + off, nh: [7, 4], ne: [3, 6], fh: [8, 2], fe: [4, 5],
        behind(b2, g) { timber(b2, g.x + 10, g.shY + 6, g.x - 13, g.shY - 13, 3.4); },
        front: badge,
      });
    } else {
      // set: foot on the ground in front of him, head against the gate, both hands and his weight on it
      man(b, x, gy, {
        ...GARRISON, ph: null, lean: 2 + s, crouch: s, nf: [3, 0], ff: [-5, 0],
        nh: [12 + s, -3], ne: [8, 2], fh: [10 + s, 3], fe: [6, 5],
        mid(b2, g) { timber(b2, g.x + 6 + s, g.gy - 2.7, g.x + 18 + s, g.gy - 33, 3.6); },
        front: badge,
      });
    }
  }
}

// ---- portcullis: the gate's grille, seen from the front in an arch 42 high
// and 21 wide. Steel bars with points, wooden rails, the foot rail in the
// castle's green and its shield in the middle. `up` is how far its feet hang
// above the threshold; whatever is above the arch's head is inside the wall
// and not drawn.
const PORT_UP = [31, 26, 18, 9, 1, 0];

function drawPortcullis(b, pose, f) {
  const up = pose === 'act' ? PORT_UP[f] : PORT_UP[0];
  const H = 42, R = 10, RISE = 8, SPRING = H - RISE;
  const inArch = (x, y) => {
    if (y >= -SPRING) return true;
    const u = (-SPRING - y) / RISE;
    return Math.abs(x) <= R * Math.sqrt(Math.max(0, 1 - u * u)) + 0.4;
  };
  b.prop = 0;
  for (let y = -H; y <= -1; y++) for (let x = -R; x <= R; x++) {
    if (!inArch(x, y)) continue;
    const r = -1 - up - y; // rows above the grille's feet
    if (r < 0) continue;
    const a = Math.abs(x), bar = a <= 1 || a === 5 || a === 6 || a >= 9;
    // the light falls on the side of a bar that is towards the screen's left
    const sxs = x * b.f, lit = sxs > 1 ? a === 5 || a === 9 : sxs < -1 ? a === 6 || a === 10 : sxs === -1;
    if (r === 0) { if (a === 0 || a === 5 || a === 10) b.put(x, y, STEEL, 2); continue; }
    if (r < 3) { if (bar) b.put(x, y, STEEL, 2); continue; }
    if (r < 6) { b.put(x, y, CLOTH, r === 3 ? 1 : 2); continue; }
    const rr = (r - 6) % 11;
    if (rr === 8 || rr === 9) { b.put(x, y, WOOD, rr === 9 ? 2 : 1); continue; }
    if (bar) b.put(x, y, STEEL, lit ? 3 : sxs === 1 ? 1 : 2);
  }
  b.commit();
  // the shield, once it is wholly below the arch's head
  const top = -1 - up - 24;
  if (top >= -H + 3) shield(b, 0, top);
}

// ---- def_archers: two archers of the garrison. ON THE WAY ('walk') they are
// two whole men on foot, sy the ground under them: kettle hat, green tabard,
// the device on the chest, the strung bow upright in the far hand, and no
// masonry. AT THEIR POST ('stand', 'act') they stand in the same places behind
// a stretch of parapet that comes with the sprite: (sx, sy) is the middle of
// it at the wall's top, sy the wall's top row, and they are seen from the
// waist up. The parapet, its merlons and the shield hung on it are the same
// pixels in 'stand' and in every frame of 'act'. They shoot down and
// outwards, the way the figure faces; shooting, the men stand as upright as
// at rest and only the arms and the bow move.
function drawWallArchers(b, pose, f) {
  const walk = pose === 'walk', act = pose === 'act';
  for (const [x, off] of [[-11, 2], [10, 0]]) {
    const o = { ...GARRISON, ph: walk ? f + off : null, fh: [9, -3], fe: [5, 1] };
    if (act) {
      // FRAME 0 IS THE RELEASE of the man in front (off 0): 0 the arrow just off the string, 1 the string
      // empty, 2 reaching for the next, 3 drawn and held. The man behind him is half a loop later.
      const ax = 0.83, ay = 0.56, step = (f + off) & 3, loosed = step === 0, reach = step === 2, drawn = step === 3;
      const hand = drawn ? [3, -4] : reach ? [-4, -5] : [5, -3], elbow = drawn ? [-3, -3] : reach ? [-2, 0] : [0, -1];
      Object.assign(o, {
        // the bow arm straight out ahead of him: the whole bow is clear of his chest
        fh: [10, 0], fe: [6, 0], nh: null,
        mid(b2, g) {
          b2.prop = 0;
          // the string arm before the badge and the bow, so that its black outline cuts neither
          arm(b2, g.tcx + 1, g.shY, g.x + hand[0], g.shY + hand[1], WHITE, false, [g.x + elbow[0], g.shY + elbow[1]]);
          badge(b2, g);
          const gx = g.fh[0], gy2 = g.fh[1];
          // the string is one white line from tip to tip; that the bow is drawn is told by the hand and the arrow
          bow(b2, gx, gy2, ax, ay, 0, null);
          if (drawn) arrow(b2, g.x + hand[0], g.shY + hand[1], ax, ay, 9);
          else if (loosed) arrow(b2, gx + ax * 3, gy2 + ay * 3, ax, ay, 6);
          // and his head and kettle hat once more over all of it: the hat is what marks the garrison, and
          // stays whole; the hand that draws the string comes to his cheek
          face(b2, g);
          hat(b2, g, 'kettle');
        },
      });
    } else {
      Object.assign(o, { mid(b2, g) { bow(b2, g.fh[0], g.fh[1], 1, 0, 0); }, front: badge });
      if (!walk) Object.assign(o, { nh: [3, 6], ne: [-2, 4] });
    }
    man(b, x, 0, o);
  }
  if (walk) return;
  // the parapet in front of them: solid to the waist, and three merlons
  b.prop = 0;
  b.rect(-23, -9, 46, 9, WHITE, 1);
  for (const [x, w] of [[-23, 6], [-3, 7], [17, 6]]) b.rect(x, -14, w, 5, WHITE, 1);
  b.bevel(true, false);
  b.commit({ rim: true, edge: true });
  b.rect(-22, -5, 44, 1, INK);
  for (const x of [-12, 12]) b.rect(x, -8, 1, 3, INK);
  for (const x of [-18, -7, 7, 18]) b.rect(x, -4, 1, 3, INK);
  b.commit();
  // the castle's shield hung on it
  shield(b, 0, -13);
}

// ---- shields: two shield-bearers with tall shields, white with the castle's
// tower large on them. Carried on the arm on the way, stood on the ground at
// rest, and held flat overhead as a roof when the arrows come, which stick.
const DEVICE_BIG = ['#.#.#.#', '#######', '.#####.', '.#####.', '.##.##.', '.##.##.'];

function pavise(b, cx, top) {
  b.poly([[cx - 4, top + 1], [cx - 3, top], [cx + 3, top], [cx + 4, top + 1], [cx + 4, top + 11], [cx + 2, top + 13], [cx - 2, top + 13], [cx - 4, top + 11]], WHITE, 2);
  b.commit({ rim: true });
  for (let j = 0; j < 6; j++) for (let i = 0; i < 7; i++) if (DEVICE_BIG[j][i] === '#') b.put(cx - 3 + i, top + 3 + j, CLOTH, 2);
  b.commit();
}

/** The same shield held flat overhead, seen from a little above: (cx, by) is the middle of its near edge. */
function roofShield(b, cx, by, stuck) {
  const off = (j) => Math.round(j * 0.75);
  for (let j = 0; j < 8; j++) b.rect(cx - 7 + off(j), by - j, 14, 1, WHITE, j === 0 ? 1 : 2);
  b.commit({ rim: true });
  for (let r = 0; r < 6; r++) for (let i = 0; i < 7; i++) if (DEVICE_BIG[r][i] === '#') b.put(cx - 4 + off(6 - r) + i, by - 6 + r, CLOTH, 2);
  b.commit();
  if (stuck) {
    // an arrow that has come down into it
    b.bar(cx + 5, by - 5, cx + 9, by - 14, WHITE, 2, 1);
    b.commit({ rim: true });
    b.bar(cx + 8, by - 15, cx + 10, by - 13, WHITE, 2, 2);
    b.commit({ rim: true });
  }
}

function drawShields(b, pose, f) {
  const walk = pose === 'walk', act = pose === 'act';
  for (const [x, gy, off] of [[-9, -3, 2], [8, 0, 0]]) {
    if (act) {
      const dip = (f + off) & 1;
      man(b, x, gy, {
        ...GARRISON, ph: null, crouch: 1 + dip, nf: [4, 0], ff: [-4, 0],
        nh: [5, -10 - dip], ne: [6, -4], fh: [-3, -10 - dip], fe: [-5, -4],
        front(b2, g) { badge(b2, g); roofShield(b2, g.x, g.shY - 12 - dip, off ? f >= 2 : true); },
      });
    } else if (walk) {
      man(b, x, gy, { ...GARRISON, ph: f + off, nh: [5, 5], ne: [3, 6], front(b2, g) { pavise(b2, g.tcx + 3, g.shTop + 1); } });
    } else {
      // at rest: the shield stood on the ground in front of him, a hand on its top
      man(b, x, gy, { ...GARRISON, ph: null, nh: [8, 2], ne: [4, 5], front(b2, g) { pavise(b2, g.x + 8, g.gy - 15); } });
    }
  }
}

// ---- mason: one of the garrison with a hammer. On the way he carries a
// dressed stone on his shoulder; at the breach he sets stones and beats them
// home.
function hammer(b, hx, hy, ax, ay) {
  const ex = hx + ax * 8, ey = hy + ay * 8, px = -ay, py = ax;
  b.bar(hx - ax * 2, hy - ay * 2, ex, ey, WOOD, 2, 2);
  b.commit({ rim: true });
  b.poly([[ex + px * 3.4 - ax * 1.8, ey + py * 3.4 - ay * 1.8], [ex + px * 3.4 + ax * 2.2, ey + py * 3.4 + ay * 2.2], [ex - px * 3.4 + ax * 2.2, ey - py * 3.4 + ay * 2.2], [ex - px * 3.4 - ax * 1.8, ey - py * 3.4 - ay * 1.8]], STEEL, 2);
  b.commit({ rim: true });
  b.put(ex + px * 2, ey + py * 2, WHITE, 3);
  b.commit();
}

function stone(b, x, y, w, h) {
  b.rect(x, y, w, h, WHITE, 2);
  b.side(0.25);
  b.bevel(true, true);
  b.commit({ rim: true, edge: true });
}

function drawMason(b, pose, f) {
  if (pose === 'act') {
    // 0 the hammer up, 1 coming down, 2 the blow, 3 going back up
    const k = f & 3, hit = k === 2;
    const hand = [[4, -8], [8, -5], [10, -1], [8, -5]][k], aim = [[-0.34, -0.94], [0.5, -0.87], [0.94, -0.34], [0.5, -0.87]][k];
    b.prop = 0;
    stone(b, 3, -7, 9, 6);
    stone(b, 12, -7, 9, 6);
    stone(b, 7, -13 + (hit ? 0 : -1), 9, 6);
    man(b, -8, 0, {
      ...GARRISON, ph: null, lean: 2, crouch: 1, nf: [4, 0], ff: [-4, 0], fh: [10, 4], fe: [5, 5],
      nh: hand, ne: [[2, -2], [5, 0], [6, 3], [5, 0]][k],
      front(b2, g) {
        badge(b2, g);
        hammer(b2, g.nh[0], g.nh[1], aim[0], aim[1]);
        if (hit) { for (const [i, j] of [[13, -3], [15, 0], [12, 2], [16, -5]]) b2.put(g.nh[0] + i, g.nh[1] + j, WHITE, 3); b2.commit(); }
      },
    });
    return;
  }
  man(b, 0, 0, {
    ...GARRISON, ph: pose === 'walk' ? f : null, fh: [-3, -5], fe: [-5, 0],
    behind(b2, g) { stone(b2, g.x - 10, g.shTop - 7, 9, 6); },
    // the hammer hangs in his fist ahead of him, head up
    nh: [6, 6], ne: [2, 6],
    front(b2, g) { badge(b2, g); hammer(b2, g.nh[0], g.nh[1], 0.34, -0.94); },
  });
}

// ---- the king: nobody else looks like him. A tall crown of three points, and a robe of the castle's
// cloth that falls from his shoulders to the ground in a bell edged with ermine, which makes him the
// widest man in the castle; the castle's shield on his breast, a sceptre. Three states that differ in
// outline, not in detail:
//   well   upright under the crown, the bell, the sceptre upright beside him
//   hurt   on one knee, bowed, a hand to his breast; the crown off his head and tilted in the air in
//          front of him, the sceptre dropped at a slant on the ground
//   down   flat on the ground, the crown a body's width away from his outstretched hand
const CROWN = ['#...#...#', '#...#...#', '#...#...#', '##.###.##', '#########'];

/**
 * Nine wide, wider than his head: three white points on a steel band. (cx, by) is the middle of the
 * band; tilt shears it, so that its front end hangs lower (tilt > 0) or higher.
 */
function crown(b, cx, by, tilt = 0) {
  for (let i = 0; i < 9; i++) {
    const d = Math.round((i - 4) * tilt);
    for (let j = 0; j < 5; j++) if (CROWN[j][i] === '#') b.put(cx - 4 + i, by - 5 + j + d, WHITE, 3);
    b.put(cx - 4 + i, by + d, STEEL, 2);
  }
  b.commit();
}

function sceptre(b, x0, y0, x1, y1) {
  b.bar(x0, y0, x1, y1, WHITE, 2, 2);
  b.commit({ rim: true });
  const steep = Math.abs(y1 - y0) > Math.abs(x1 - x0);
  b.ell(x1 + (steep ? 0.5 : 0), y1 + (steep ? 0 : 0.5), 2.3, 2.3, WHITE, { lv: 3 });
  b.commit({ rim: true });
  b.put(x1 + (steep ? 0.5 : 0), y1 + (steep ? 0 : 0.5), STEEL, 2);
  b.commit();
}

/** A band of ermine: white, w wide and h rows up from row y, a black tail every fourth pixel (shifted by ph). */
function ermine(b, x, y, w, h, ph = 0) {
  b.rect(x, y - h + 1, w, h, WHITE, 2);
  b.commit();
  for (let i = (((1 + ph) % 4) + 4) % 4; i < w; i += 4) b.put(x + i, y - (h > 2 ? 1 : 0), INK);
  b.commit();
}

function kingDown(b, f) {
  // flat on his back, head towards the way he faced, an arm flung out towards the crown that has rolled
  // away from him; the shield lies against him
  const rock = f & 1;
  b.prop = 0;
  // the robe spread on the ground under him, its ermine edge showing all along
  ermine(b, -25, -1, 27, 2);
  // feet, toes up
  b.rect(-23, -7, 2, 4, WHITE, 2);
  b.rect(-20, -6, 2, 3, WHITE, 2);
  b.commit({ rim: true });
  // the body in its gown
  b.limb(-17, -6, -3, -6, 7, CLOTH, {});
  b.commit({ rim: true, edge: true });
  // the head, eyes shut
  b.ell(2, -5, 3, 3, WHITE, { sh: -0.5, hi: 2 });
  b.commit({ rim: true });
  b.rect(2, -5, 2, 1, INK);
  b.commit();
  // the arm along the ground, towards the crown
  b.limb(-2, -4, 4, -2, 2.5, WHITE, { lv: 2 });
  b.limb(4, -2, 10, -2, 2.5, WHITE, { lv: 2 });
  b.commit({ rim: true });
  shield(b, -9, -11);
  // the crown, a body's width beyond his hand, still rocking
  crown(b, 20, -2, rock ? 0.25 : -0.25);
}

function drawKing(b, pose, f, state) {
  if (state === 2) { kingDown(b, f); return; }
  const walk = pose === 'walk', act = pose === 'act';
  const hurt = state === 1;
  const idle = !walk && f & 1 ? 1 : 0;
  const sway = hurt ? f & 1 : 0;
  const o = {
    ph: walk && !hurt ? f : null, L: 8, T: 8, hr: 3, body: CLOTH, belt: 0, hem: 4, step: 3, hat: 'none',
  };
  if (!hurt) {
    // his arms are under the robe: only the fist on the sceptre shows, at the robe's edge
    const up = act ? 4 + (f & 1) : 0;
    Object.assign(o, { nh: null, fh: null });
    o.mid = (b2, g) => {
      b2.prop = 0;
      const top = g.shTop + 1, base = g.gy - 1, x = g.x;
      // the robe: a bell from the shoulders to the ground, 25 wide at its hem
      b2.poly([[g.tcx - 4, top], [g.tcx + 4, top], [x + 7, base - 10], [x + 10, base - 6], [x + 12, base - 3], [x + 12, base], [x - 12, base], [x - 12, base - 3], [x - 10, base - 6], [x - 7, base - 10]], CLOTH, 2);
      b2.commit({ rim: true });
      ermine(b2, x - 12, base, 25, 3, walk ? f : 0);
      // the gown where the robe parts, edged in white
      b2.poly([[x - 3, top + 4], [x + 3, top + 4], [x + 5, base - 3], [x - 5, base - 3]], WHITE, 2);
      b2.hollow(CLOTH);
      b2.commit();
      crown(b2, g.hcx, g.hcy - 3);
    };
    o.front = (b2, g) => {
      shield(b2, g.tcx, g.shTop + 1);
      sceptre(b2, g.x + 12, g.gy - 2 - up, g.x + 12, g.shY - 9 - up - idle);
      b2.prop = 0;
      b2.rect(g.x + 10, g.shY + 5 - up, 4, 3, WHITE, 2);
      b2.commit({ rim: true });
    };
  } else {
    // one knee down, bowed over it
    Object.assign(o, { crouch: 4, lean: 2 + sway, nf: [7, 0], ff: [-5, 0], nh: null });
    o.mid = (b2, g) => {
      b2.prop = 0;
      const top = g.shTop + 1, base = g.gy - 1, x = g.x;
      // the robe pooled behind him
      b2.poly([[g.tcx - 4, top], [g.tcx + 3, top], [x + 4, base - 4], [x + 4, base], [x - 14, base], [x - 14, base - 2], [x - 9, base - 6]], CLOTH, 2);
      b2.commit({ rim: true });
      ermine(b2, x - 14, base, 17, 2);
      // the gown over the raised knee
      b2.poly([[x - 1, g.hipY - 3], [x + 4, g.hipY - 4], [x + 9, g.hipY - 2], [x + 9, base - 1], [x + 1, base - 1]], WHITE, 2);
      b2.hollow(CLOTH);
      b2.commit({ rim: true });
    };
    o.front = (b2, g) => {
      shield(b2, g.tcx, g.shTop + 1);
      // a hand to his breast
      b2.prop = 0;
      b2.limb(g.tcx + 5, g.shTop + 7, g.tcx + 5, g.shTop + 2, 2.5, WHITE, { lv: 2 });
      b2.commit({ rim: true });
      // the crown, off his head: three clear pixels from it, tilted, falling forward
      crown(b2, g.hcx + 12, g.hcy - 2 + sway, 0.3);
      // the sceptre, dropped
      sceptre(b2, g.x + 12, g.gy - 2, g.x + 20, g.gy - 7);
    };
  }
  man(b, 0, 0, o);
}

/**
 * THE TABLE OF FIGURES. One entry per id; see "HOW TO ADD A FIGURE" at the
 * top. poses: [frames, fps] or { n, fps, clamp }; the walk: [frames, fps, step].
 *
 * STRIDE. step is the pixels of road in one walk frame, and the published
 * poses.walk.stride = step x fps is the speed (stage pixels per second of
 * walkT) at which the figure's feet, hooves or wheels stand still on the
 * ground: walkT = pixels covered / stride.
 *   on foot (man(), STEP)   4 px a frame at 8 fps: 32. The swarm hurries at 9 fps: 36.
 *   the king                3 px a frame at 6 fps: 18 (short steps under the robe)
 *   scouts (the run)        7 px a frame at 10 fps: 70
 *   the four riders         9 px a frame at 10 fps: 90
 *   ram, catapult           3.5 px a frame, an eighth of a turn of a wheel 9 across, 8 frames to the turn;
 *                           the ram at 8 fps: 28, the catapult at 6: 21
 *   portcullis              goes nowhere; 30 is only a number to divide by
 *
 * THE SHOOTERS. Frame 0 of 'act', which is what t = 0 shows, IS THE RELEASE
 * for archers, def_archers and catapult alike: the arrow just off the string,
 * the arm just snapped up and the cup empty. A board that lets a shot fly at
 * act = 0 is in step with all three. (archers and def_archers: 0 loose,
 * 1 string empty, 2 reaching for the next, 3 drawn and held; of the two men
 * on the wall it is the one in front, the other is half a loop behind.
 * catapult: 0 snapped up, 1 to 3 up, 4 coming down empty, 5 cocked and empty,
 * 6 and 7 loaded.) The ram's 'act' starts on the blow in the same way.
 *
 * RIDERS AT WORK. knights, patrol and sortie fight at the gallop: in 'act'
 * the horse's legs are a frame of the ride, taken from walkT when drawFigure
 * is given one (from t otherwise), and only the lance, spear or sword runs
 * on t. So a rider switched from 'ride' to 'act' keeps his stride.
 *
 * Where things are, for whoever moves them (figure facing right; mirror x for
 * dir = -1). A person on foot has his feet on sx. The crowds are three people
 * at -11, 0 and +10, the two at the sides 3 and 4 px further back (up).
 *   ram          wheels at -11 and +7, the shed from -19 to +15 (+21 at the far end of its roof), the man
 *                inside it at -2. The log runs from -23 to the point of its head at +24. 'act' swings it
 *                ten pixels: frame 0 the blow (head at +29, sparks beside the point, the man thrown
 *                forward), 1 the recoil, 2 drawn right back (tail at -28, head at +19), 3 coming on.
 *                Put sx 30 px short of what it rams.
 *   catapult     wheels at -10 and +10; the cup is at about (+9, -51) when the arm is up
 *   knights      the horse stands on sx; the lance point is at about (+28, -30), levelled in 'act' at (+32, -24)
 *   ladder_crew  the ladder is 45 long in every pose. Carried: men at -12 and +11, the ladder from
 *                x = -22 to +22, 25 to 41 px up. 'act': it leans at about 28 degrees, its foot 7 to 13
 *                px BEHIND sx, its head 14 px ahead and 41 px up (a wall is 34), the second man at -18
 *                holding it. The head is where it was before the foot moved back, so sx needs no change.
 *   archers      'act' looses at about 55 degrees upwards from (+7, -24), in frame 0
 *   scouts       running, the glass reaches +22 at eye height (22 up); the cloak's tip is at -13
 *   archers      on the road the bow is at +9 to +16, upright, 20 high
 *   gatekeeper   'act': he stands upright on sx and holds the halberd across himself, butt at (-10, -9),
 *                head ahead of him at about (+17 to +22, -18), 36 wide in all
 *   impostor     the blade trails from his hand at (-7, -8) to about (-21, -3) behind him
 *   villager     the basket is on his arm at +3 to +11, 5 to 12 px up; 'act': he waves, the free hand
 *                4 px above his hat (33 up), swinging between +6 and +11
 *
 * The garrison (its three riders pass under a gate arch of 42 in 'walk' and 'stand'; only 'act' is taller):
 *   patrol       the horse stands on sx; on the way the spear slopes forward to a point at about (+24, -38),
 *                the pennon trailing over his head; 'act': the spear overarm, its point at about (+27, -27)
 *   sortie       the horse stands on sx; on the way the sword slopes forward from the shoulder to
 *                (+14, -40); 'act': it goes back to (-8, -48) and cuts forward to about (+26, -36)
 *   lone_scout   the horse stands on sx; 'act' is at a standstill, the lantern at about (+7, -43), its
 *                rays to 51 up
 *   barricade    'walk' is the one man who carries the stakes. 'stand' and 'act' are the barricade, planted,
 *                and the same man still on sx BEHIND it, in the gap in the middle of the row: the bar
 *                from -29 to +20, two stakes on either side of him, their points 22 up at -17, -9, +14
 *                and +22, the pennon's pole at -28 (the pennon out to -35). The row is drawn over him
 *                and is the same pixels in both poses; there is no shield but the badge on his chest.
 *                'stand': his hands on the bar; 'act': the maul up to 36 px high over his head (0),
 *                then down on the point at +14, sparks about it (1). The box reaches 36 behind sx
 *                and 23 ahead (it was 29 and 24)
 *   brace        two men at -14 and +3, each with a prop whose head is 18 px ahead of him and 33 up:
 *                put sx about 22 px behind the gate's inner face
 *   portcullis   sx is the middle of the arch, sy the threshold. The grille is 21 wide (-10..+10) and the
 *                arch 42 high with a round head (it springs 34 up). 'act' at t = 0 hangs (11 rows show
 *                under the arch's head), at t = 1 is shut; 'walk' and 'stand' hang. Draw it over the
 *                dark of the gateway; what is above the arch is not drawn.
 *   def_archers  'walk': two whole men on foot at -11 and +10, their feet on sy, NO masonry: on the way sy
 *                is the ground they walk on. 'stand' and 'act': sy is the wall's top row and sx the
 *                middle of a 46 px stretch of parapet that comes with the sprite (9 px of breastwork,
 *                merlons to 14, the same pixels in both poses); the men are in the same places, their
 *                feet on sy behind it, seen from the waist up. Bring them to the wall-walk with their
 *                feet at the wall's top row and nothing jumps but the parapet appearing. 'act' shoots
 *                down and ahead at about 35 degrees from (+20, -17).
 *   shields      two men at -9 and +8; 'act': the shields are a roof 30 to 40 px up
 *   mason        'act': he is at -8 and the stones he sets are from +3 to +21, two courses
 *   king         stands on sx: the robe is 25 wide at its hem (-12..+12), the sceptre stands at +12.
 *                king_hurt kneels on sx (-14..+9), the crown in the air ahead of him at (+12 to +20, -17
 *                to -23), the sceptre on the ground from +12 to +22. king_down lies along the ground from
 *                -25 (feet) to +10 (hand), 11 high, the crown on the ground at +16 to +24.
 */
const DEFS = {
  scouts: { bodies: 1, poses: { walk: [4, 10, 7], stand: [2, 1.5], act: [4, 2.5] }, draw: drawScout },
  swarm: { bodies: 3, poses: { walk: [4, 9, STEP], stand: [2, 5], act: [4, 7] }, draw: (b, p, f) => drawCrowd(b, p, f, 'swarm') },
  // walk, both engines: eight frames to one turn of the wheels. act: 0 the blow, see RAM_SWING
  ram: { bodies: 1, poses: { walk: [8, 8, 3.5], stand: [1, 1], act: [4, 5] }, draw: drawRam },
  knights: { bodies: 1, gait: true, poses: { walk: [4, 10, 9], stand: [2, 1.2], act: [4, 10] }, draw: drawKnight },
  ladder_crew: { bodies: 2, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [2, 2.5] }, draw: drawLadder },
  // act: 0 THE RELEASE (the arrow just off the string), 1 the string empty, 2 reaching for the next, 3 drawn and held
  archers: { bodies: 1, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [4, 3] }, draw: drawArcher },
  impostor: { bodies: 1, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [4, 3] }, draw: (b, p, f) => drawGuard(b, p, f, true) },
  // act, 8 frames at 4 a second: 0 THE RELEASE (the arm has just snapped up, the cup empty), 1 to 3 up, 4 coming
  // down empty, 5 cocked and empty, 6 and 7 cocked and loaded
  catapult: { bodies: 1, poses: { walk: [8, 6, 3.5], stand: [1, 1], act: [8, 4] }, draw: drawCatapult },
  villager: { bodies: 1, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [2, 3] }, draw: drawVillager },
  festival: { bodies: 3, poses: { walk: [4, 8, STEP], stand: [2, 2], act: [4, 6] }, draw: (b, p, f) => drawCrowd(b, p, f, 'festival') },
  gatekeeper: { bodies: 1, poses: { walk: [4, 8, STEP], stand: [2, 0.8], act: [2, 2] }, draw: (b, p, f) => drawGuard(b, p, f, false) },
  // the garrison
  patrol: { bodies: 1, gait: true, poses: { walk: [4, 10, 9], stand: [2, 1.2], act: [4, 10] }, draw: drawPatrol },
  // walk is the man carrying the stakes out; stand and act are the same man at the barricade he has planted
  // (act: 0 the mallet up, 1 the blow)
  barricade: { bodies: 1, poses: { walk: [4, 8, STEP], stand: [2, 2], act: [2, 3] }, draw: drawBarricade },
  brace: { bodies: 2, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [2, 3] }, draw: drawBrace },
  // walk and stand: hanging. act is not a loop: t 0..1 runs hanging, four frames of the drop, shut.
  // onebox: every pose is baked into the box of the shut grille, so (sx, sy) is always the threshold.
  // It goes nowhere: its walk is one frame and its stride a number only so that nobody divides by nothing.
  portcullis: { bodies: 1, onebox: true, poses: { walk: [1, 1, 30], stand: [1, 1], act: { n: PORT_UP.length, fps: 8, clamp: true } }, draw: drawPortcullis },
  // act: 0 THE RELEASE of the man in front (at +10); the man behind him is half a loop later
  def_archers: { bodies: 2, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [4, 3] }, draw: drawWallArchers },
  shields: { bodies: 2, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [4, 4] }, draw: drawShields },
  mason: { bodies: 1, poses: { walk: [4, 8, STEP], stand: [1, 1], act: [4, 6] }, draw: drawMason },
  sortie: { bodies: 1, gait: true, poses: { walk: [4, 10, 9], stand: [2, 1.2], act: [4, 10] }, draw: drawSortie },
  lone_scout: { bodies: 1, poses: { walk: [4, 10, 9], stand: [2, 1.2], act: [2, 3] }, draw: drawLoneScout },
  // his feet are under the robe: short steps, three pixels to a frame
  king: { bodies: 1, poses: { walk: [4, 6, 3], stand: [2, 0.8], act: [2, 2] }, draw: (b, p, f) => drawKing(b, p, f, 0) },
  // hidden: not in FIGURE_IDS, drawn by the castle as the king's hit points fall
  king_hurt: { bodies: 1, poses: { walk: [2, 1, 0], stand: [2, 1], act: [2, 1] }, draw: (b, p, f) => drawKing(b, p, f, 1) },
  king_down: { bodies: 1, poses: { walk: [2, 0.8, 0], stand: [2, 0.8], act: [2, 0.8] }, draw: (b, p, f) => drawKing(b, p, f, 2) },
};

// ---- the marker: what an id without an entry looks like until it has one
function drawMarker(b) {
  b.prop = 0;
  b.rect(-5, -26, 10, 26, WHITE, 2);
  b.commit();
  b.rect(-4, -25, 8, 24, INK, 2);
  b.commit();
  b.bar(-4, -25, 3, -2, WHITE, 2, 1);
  b.commit();
}
const MARKER = { bodies: 1, poses: { walk: [1, 1, 30], stand: [1, 1], act: [1, 1] }, draw: drawMarker, marker: true };

// ---------------------------------------------------------------- the frames

const POSE_ALIAS = { carry: 'walk', ride: 'walk' };

function poseOf(D, pose) {
  if (D.poses[pose]) return pose;
  const a = POSE_ALIAS[pose];
  return a && D.poses[a] ? a : 'walk';
}
const poseN = (q) => (Array.isArray(q) ? q[0] : q.n);
const poseFps = (q) => (Array.isArray(q) ? q[1] : q.fps);
/** Which frame of a looping pose shows at `time` seconds. */
const frameAt = (q, time) => { const n = poseN(q); return ((Math.floor(time * poseFps(q) + 1e-6) % n) + n) % n; };
/** How many strides of the horse a pose is baked for: a rider's 'act' is drawn on every frame of his ride. */
const gaitsOf = (D, pose) => (D.gait && pose === 'act' ? poseN(D.poses.walk) : 1);

function build(D, pose, frame, flip, gait = 0) {
  const b = new Buf(flip);
  D.draw(b, pose, frame, gait);
  b.finish();
  return b;
}

// Measure every pose of every figure once, facing right. A pose has one box
// over all its frames, so a figure does not jump when its frame changes, and
// every box is placed by figure space, so it does not jump between poses.
function measure(D) {
  const boxes = {};
  let X0 = Infinity, X1 = -Infinity, Y0 = Infinity, Y1 = -Infinity, tall = 0;
  for (const pose of Object.keys(D.poses)) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let f = 0; f < poseN(D.poses[pose]); f++) for (let g = 0; g < gaitsOf(D, pose); g++) {
      const b = build(D, pose, f, false, g), q = b.box;
      x0 = Math.min(x0, q.x0 - OX); x1 = Math.max(x1, q.x1 - OX);
      y0 = Math.min(y0, q.y0 - OY); y1 = Math.max(y1, q.y1 - OY);
      if (pose !== 'act') tall = Math.max(tall, b.body);
    }
    boxes[pose] = { x0, x1, y0, y1 };
    X0 = Math.min(X0, x0); X1 = Math.max(X1, x1); Y0 = Math.min(Y0, y0); Y1 = Math.max(Y1, y1);
  }
  if (D.onebox) for (const pose of Object.keys(boxes)) boxes[pose] = { x0: X0, x1: X1, y0: Y0, y1: Y1 };
  return { boxes, all: { x0: X0, x1: X1, y0: Y0, y1: Y1 }, tall };
}

const SPEC = {}; // id -> { D, boxes }
const figures = {};
for (const id of [...FIGURE_IDS, ...HIDDEN_IDS]) {
  const D = DEFS[id] || MARKER;
  const M = measure(D);
  SPEC[id] = { D, boxes: M.boxes };
  if (!FIGURE_IDS.includes(id)) continue;
  const poses = {};
  for (const [pose, q] of Object.entries(D.poses)) {
    const bx = M.boxes[pose];
    const P = { frames: poseN(q), fps: poseFps(q), clamp: !!q.clamp, w: bx.x1 - bx.x0 + 1, h: bx.y1 - bx.y0 + 1 };
    // the walk's own speed: stage pixels per second of walkT at which feet, hooves and wheels stick to the ground
    if (pose === 'walk') P.stride = q[2] * poseFps(q);
    poses[pose] = Object.freeze(P);
  }
  figures[id] = Object.freeze({
    // the box that holds every pose and frame, halo and props included
    w: M.all.x1 - M.all.x0 + 1,
    h: M.all.y1 - M.all.y0 + 1,
    role: ROLE[id] || 'defender',
    bodies: D.bodies,
    // extras: where (sx, sy) is inside that box, how tall the bodies are without props and halo
    // (on the road and standing), the poses with their frame counts, and whether this is still the marker
    ax: -M.all.x0,
    ay: -M.all.y0,
    tall: M.tall,
    poses: Object.freeze(poses),
    placeholder: !!D.marker,
  });
}

/**
 * { [id]: { w, h, role, bodies } } for the 21 ids, in stage pixels. w x h is
 * the box one drawn figure can occupy in any pose and frame, halo and props
 * included; drawFigure puts its column `ax` on sx and its row `ay` on sy.
 * Extras: tall (body height without props and halo), poses ({ frames, fps,
 * clamp, w, h } per pose, and for 'walk' also stride: the stage pixels per
 * second of walkT at which its feet, hooves or wheels stick to the ground),
 * placeholder (true while the id is only a marker).
 * bodies counts people; the barricade and the portcullis are things and count
 * as 1. The king's hidden states king_hurt and king_down are not listed here.
 */
export const FIGURES = Object.freeze(figures);

const baked = new Map();
const spriteKey = (id, pose, frame, gait, flip, hot) => id + '|' + pose + frame + '.' + gait + (flip ? 'l' : 'r') + (hot ? 'p' : '');

function bake(id, pose, frame, flip, hot, gait = 0) {
  const { D, boxes } = SPEC[id];
  const b = build(D, pose, frame, flip, gait);
  const q = boxes[pose], w = q.x1 - q.x0 + 1, h = q.y1 - q.y0 + 1;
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
      const col = hot && b.p[k] !== 1 && mat !== FLAME ? RGB_PINK : MAT_RGB[mat];
      if (lv === 2) rgb = col;
      else if (lv === 1) rgb = (bx + by) & 1 ? col : RGB_BLACK;
      else rgb = !(bx & 1) && !(by & 1) ? col : RGB_BLACK;
    }
    const p = (y * w + x) * 4;
    im.data[p] = rgb[0]; im.data[p + 1] = rgb[1]; im.data[p + 2] = rgb[2]; im.data[p + 3] = 255;
  }
  c.putImageData(im, 0, 0);
  return { canvas, dx: left, dy: q.y0 };
}

/**
 * Draw one figure with its feet at stage pixel (sx, sy): sx the horizontal
 * middle, sy the ground row (the lowest body row is sy - 1, the halo under
 * the feet is on sy). dir 1 faces right, -1 left; lit from the upper left
 * either way.
 *
 * pose: 'walk' (legs or wheels move with walkT, seconds of walk cycle, which
 * falls back to t; move the figure FIGURES[id].poses.walk.stride pixels per
 * second of walkT and nothing slides), 'stand' (still, a little idle life
 * from t), 'act' (doing its job, animated by t; a looping act starts at t = 0
 * with the frame it is known by, for the shooters the release), 'carry' and
 * 'ride' (the same as 'walk' unless the figure has something better). The
 * riders that fight at the gallop (knights, patrol, sortie) take the horse's
 * legs in 'act' from walkT when it is given, so the stride carries on from
 * the ride, and only the weapon's stroke from t.
 *
 * flagged turns the body pink and keeps the prop's colour; defenders and the
 * king ignore it. An id that is not drawn yet gets a plain marker box; an id
 * that does not exist at all throws.
 */
export function drawFigure(ctx, sx, sy, id, { t = 0, walkT, flagged = false, dir = 1, pose = 'walk' } = {}) {
  const S = SPEC[id];
  if (!S) throw new Error(`unknown figure "${id}"`);
  const D = S.D, ps = poseOf(D, pose), q = D.poses[ps], n = poseN(q);
  let frame = 0;
  if (n > 1) {
    if (q.clamp) frame = Math.round((t < 0 ? 0 : t > 1 ? 1 : t) * (n - 1));
    else frame = frameAt(q, ps === 'walk' && walkT != null ? walkT : t);
  }
  // a rider at work: the stroke is on t, the horse under him keeps the stride of his ride
  const gait = gaitsOf(D, ps) > 1 ? frameAt(D.poses.walk, walkT != null ? walkT : t) : 0;
  const flip = dir < 0, hot = !!flagged && ROLE[id] !== undefined;
  const key = spriteKey(id, ps, frame, gait, flip, hot);
  let s = baked.get(key);
  if (!s) baked.set(key, (s = bake(id, ps, frame, flip, hot, gait)));
  ctx.drawImage(s.canvas, Math.round(sx) + s.dx, Math.round(sy) + s.dy);
}

/**
 * Bake every pose and frame of these ids now, both ways round and called
 * out, so that no figure is rasterised in the middle of the show: a sprite
 * costs a fraction of a millisecond the first time it is drawn, which shows
 * as a hitch when a new pose or facing first appears. CALL IT ONCE AT LOAD:
 * all 21 ids are about 700 sprites and 80 ms. Returns how many sprites are
 * baked.
 */
export function warmFigures(ids = FIGURE_IDS) {
  for (const id of ids) {
    const S = SPEC[id];
    if (!S) throw new Error(`unknown figure "${id}"`);
    for (const [pose, q] of Object.entries(S.D.poses)) {
      for (let frame = 0; frame < poseN(q); frame++) for (let gait = 0; gait < gaitsOf(S.D, pose); gait++) for (const flip of [false, true]) for (const hot of ROLE[id] ? [false, true] : [false]) {
        const key = spriteKey(id, pose, frame, gait, flip, hot);
        if (!baked.has(key)) baked.set(key, bake(id, pose, frame, flip, hot, gait));
      }
    }
  }
  return baked.size;
}

// -------------------------------------------------------------------- present
//
// The dither for the whole stage, in place. Every pixel becomes black, white,
// pink or one of the four material colours:
//
//   greys            black and white through the kit's 4x4 ordered pattern,
//                    the same thresholds as createStage().present in draw.js
//   the kit's pinks  pink(v) of draw.js: pink and black by the same pattern,
//                    the same thresholds as the kit
//   material tones   a colour near wood, steel, cloth or flame is dithered
//                    between that colour and black by its brightness, so the
//                    pure colours of the sprites pass untouched and a darker
//                    tone of one of them becomes a pattern of it
//
// A colour is sorted into its family by a table over the top six bits of each
// channel (built once, on first use). Plain black is skipped altogether, and
// a transparent pixel (a stage that was cleared, not filled) comes out black.

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
// families: 0 grey, then pink, wood, steel, cloth, flame
const FAMILY = [null, RGB_PINK, MAT_RGB[WOOD], MAT_RGB[STEEL], MAT_RGB[CLOTH], MAT_RGB[FLAME]];

let LUT = null, THRESH = null, OUT = null, SHIFT = null, P_BLACK = 0, P_WHITE = 0, LITTLE = true;

function familyOf(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx <= 24 || mx - mn <= 0.12 * mx + 6) return 0;
  const nr = r / mx, ng = g / mx, nb = b / mx;
  let best = 0, bd = Infinity;
  for (let k = 1; k < FAMILY.length; k++) {
    const c = FAMILY[k], cm = Math.max(c[0], c[1], c[2]);
    const dr = nr - c[0] / cm, dg = ng - c[1] / cm, db = nb - c[2] / cm, dd = dr * dr + dg * dg + db * db;
    if (dd < bd) { bd = dd; best = k; }
  }
  return best;
}

function setupPresent() {
  const little = (LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1);
  const pack = (c) => (little ? (255 << 24) | (c[2] << 16) | (c[1] << 8) | c[0] : (c[0] << 24) | (c[1] << 16) | (c[2] << 8) | 255) >>> 0;
  P_BLACK = pack(RGB_BLACK);
  P_WHITE = pack(RGB_WHITE);
  LUT = new Uint8Array(1 << 18);
  for (let r = 0; r < 64; r++) for (let g = 0; g < 64; g++) for (let b = 0; b < 64; b++) {
    LUT[(r << 12) | (g << 6) | b] = familyOf(r * 4 + 2, g * 4 + 2, b * 4 + 2);
  }
  const fix = (r, g, b, fam) => { LUT[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)] = fam; };
  // exact for the colours that are actually drawn: every grey, every pink(v) of the kit, the pure palette
  for (let v = 0; v < 256; v++) fix(v, v, v, 0);
  for (let i = 0; i <= 2000; i++) {
    const v = i / 2000, r = Math.round(243 * v), g = Math.round(134 * v), b = Math.round(161 * v);
    fix(r, g, b, r > 24 && g < r * 0.72 && b < r * 0.82 ? 1 : 0);
  }
  for (let k = 1; k < FAMILY.length; k++) fix(FAMILY[k][0], FAMILY[k][1], FAMILY[k][2], k);
  // per family: which channel carries the brightness, the sixteen thresholds, the colour written
  THRESH = new Int32Array(6 * 16);
  OUT = new Uint32Array(6);
  SHIFT = new Uint8Array(6);
  OUT[0] = P_WHITE;
  for (let i = 0; i < 16; i++) THRESH[i] = Math.floor(((BAYER[i] + 0.5) / 16) * 765);
  for (let k = 1; k < FAMILY.length; k++) {
    const c = FAMILY[k], cm = Math.max(c[0], c[1], c[2]), ch = c.indexOf(cm);
    OUT[k] = pack(c);
    SHIFT[k] = ch * 8;
    for (let i = 0; i < 16; i++) THRESH[k * 16 + i] = Math.floor(((BAYER[i] + 0.5) / 16) * cm);
  }
}

/** The same pass byte by byte, for a machine that stores its pixels the other way round. Not fast. */
function presentBytes(d, width, height) {
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p += 4) {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      let fam = LUT[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
      if (fam === 1 && r <= 24) fam = 0;
      const c = fam === 0 ? RGB_WHITE : FAMILY[fam];
      const val = fam === 0 ? r + g + b : Math.max(r, g, b);
      const on = val > THRESH[(fam << 4) | ((y & 3) << 2) | (x & 3)];
      d[p] = on ? c[0] : 0; d[p + 1] = on ? c[1] : 0; d[p + 2] = on ? c[2] : 0; d[p + 3] = 255;
    }
  }
}

/**
 * Dither the whole stage in place: see the note above. About 2 ms for
 * 960 x 540 in headless Chrome on the machine this was written on (median
 * 1.9 to 2.1 ms over repeated runs of siege/lab/figures.html?bench=1, worst
 * single frames near 4 ms), on a canvas made with willReadFrequently; 0.5 ms
 * of that is the canvas handing its pixels over and taking them back.
 * Without willReadFrequently the read-back alone costs several milliseconds,
 * so make the stage the way createStage() in draw.js does. Two hundred
 * figures on top cost about 0.3 ms once their sprites are baked.
 */
export function present(ctx, width, height) {
  if (!LUT) setupPresent();
  const im = ctx.getImageData(0, 0, width, height);
  const px = new Uint32Array(im.data.buffer, im.data.byteOffset, width * height);
  if (!LITTLE) { presentBytes(im.data, width, height); ctx.putImageData(im, 0, 0); return; }
  const lut = LUT, thr = THRESH, out = OUT, shift = SHIFT, black = P_BLACK;
  // A stage is flat tones over a great deal of black: black is passed over,
  // and the colour of any other pixel is nearly always that of the last one
  // that was not black, so its family is only looked up when the colour
  // changes. val is what is compared with the pattern (the sum of the
  // channels for a grey, the brightest channel for a colour), base the
  // family's row of thresholds, col what is written where the pattern is on.
  // The lookup is written out in full at each of the four pixels of a cell
  // of the pattern, with everything in locals of this function: with the
  // lookup in a closure the pass took half as long again.
  let last = black, val = 0, base = 0, col = black, v = 0;
  const w4 = width & ~3;
  for (let y = 0; y < height; y++) {
    const row = (y & 3) << 2;
    let q = y * width, x = 0;
    for (; x < w4; x += 4, q += 4) {
      v = px[q];
      if (v !== black) {
        if (v !== last) {
          last = v;
          const r = v & 255, g = (v >>> 8) & 255, b = (v >>> 16) & 255;
          let fam = lut[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
          if (fam === 1 && r <= 24) fam = 0;
          val = fam === 0 ? r + g + b : (v >>> shift[fam]) & 255;
          base = fam << 4;
          col = out[fam];
        }
        px[q] = val > thr[base | row] ? col : black;
      }
      v = px[q + 1];
      if (v !== black) {
        if (v !== last) {
          last = v;
          const r = v & 255, g = (v >>> 8) & 255, b = (v >>> 16) & 255;
          let fam = lut[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
          if (fam === 1 && r <= 24) fam = 0;
          val = fam === 0 ? r + g + b : (v >>> shift[fam]) & 255;
          base = fam << 4;
          col = out[fam];
        }
        px[q + 1] = val > thr[base | row | 1] ? col : black;
      }
      v = px[q + 2];
      if (v !== black) {
        if (v !== last) {
          last = v;
          const r = v & 255, g = (v >>> 8) & 255, b = (v >>> 16) & 255;
          let fam = lut[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
          if (fam === 1 && r <= 24) fam = 0;
          val = fam === 0 ? r + g + b : (v >>> shift[fam]) & 255;
          base = fam << 4;
          col = out[fam];
        }
        px[q + 2] = val > thr[base | row | 2] ? col : black;
      }
      v = px[q + 3];
      if (v !== black) {
        if (v !== last) {
          last = v;
          const r = v & 255, g = (v >>> 8) & 255, b = (v >>> 16) & 255;
          let fam = lut[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
          if (fam === 1 && r <= 24) fam = 0;
          val = fam === 0 ? r + g + b : (v >>> shift[fam]) & 255;
          base = fam << 4;
          col = out[fam];
        }
        px[q + 3] = val > thr[base | row | 3] ? col : black;
      }
    }
    for (; x < width; x++, q++) {
      v = px[q];
      if (v !== black) {
        if (v !== last) {
          last = v;
          const r = v & 255, g = (v >>> 8) & 255, b = (v >>> 16) & 255;
          let fam = lut[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)];
          if (fam === 1 && r <= 24) fam = 0;
          val = fam === 0 ? r + g + b : (v >>> shift[fam]) & 255;
          base = fam << 4;
          col = out[fam];
        }
        px[q] = val > thr[base | row | (x & 3)] ? col : black;
      }
    }
  }
  ctx.putImageData(im, 0, 0);
}
