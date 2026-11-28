// 2:1 isometric projection and the box primitive everything on the board is built from.
// x runs down-right, y runs down-left, z is pixels straight up.

const defaultGrey = (v) => {
  const c = Math.round(Math.max(0, Math.min(1, v)) * 255);
  return `rgb(${c},${c},${c})`;
};

/** Default face tones for a box: [top, left face (towards +y), right face (towards +x)]. */
export const BOX_TONES = [0.96, 0.62, 0.3];

export function makeIso({ ox, oy, half = 10, quarter = 5 }) {
  return {
    ox,
    oy,
    half,
    quarter,
    /** Tile coordinates (and height in pixels) to canvas pixels. */
    toScreen(x, y, z = 0) {
      return [ox + (x - y) * half, oy + (x + y) * quarter - z];
    },
    /** Canvas pixels back to tile coordinates on the ground plane (for picking). */
    toTile(sx, sy) {
      const a = (sx - ox) / half;
      const b = (sy - oy) / quarter;
      return [(a + b) / 2, (b - a) / 2];
    },
  };
}

/**
 * Fill a convex polygon given as [[sx, sy], ...] with hard pixel edges.
 * Canvas paths are always anti-aliased, and half-covered edge pixels turn to
 * speckle in the dither pass, so this fills row by row instead. A pixel is
 * filled when its centre is inside, which makes neighbouring tiles meet
 * without gaps or overlaps.
 */
export function poly(ctx, pts, fill) {
  ctx.fillStyle = fill;
  const n = pts.length;
  let minY = Infinity, maxY = -Infinity;
  for (let k = 0; k < n; k++) {
    if (pts[k][1] < minY) minY = pts[k][1];
    if (pts[k][1] > maxY) maxY = pts[k][1];
  }
  const yEnd = Math.ceil(maxY - 0.5);
  for (let y = Math.ceil(minY - 0.5); y < yEnd; y++) {
    const cy = y + 0.5;
    let xl = Infinity, xr = -Infinity;
    for (let k = 0; k < n; k++) {
      const a = pts[k], b = pts[(k + 1) % n];
      if ((a[1] <= cy && b[1] > cy) || (b[1] <= cy && a[1] > cy)) {
        const x = a[0] + ((cy - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
        if (x < xl) xl = x;
        if (x > xr) xr = x;
      }
    }
    const xa = Math.ceil(xl - 0.5), xb = Math.ceil(xr - 0.5);
    if (xb > xa) ctx.fillRect(xa, y, xb - xa, 1);
  }
}

/**
 * Draw the three visible faces of a box that covers tiles x0..x1, y0..y1,
 * starts z0 pixels above the ground and is h pixels tall.
 *   tones   [top, left face, right face] brightness 0..1
 *   colour  turns a brightness into a CSS colour (grey by default)
 *   ink     0 none; 1 a black line under the top face; 2 (or true) that line
 *           plus a black silhouette 1 px larger than the box, so boxes of the
 *           same tone stay apart once the picture is dithered
 */
export function box(ctx, iso, x0, y0, x1, y1, z0, h, tones, colour, ink) {
  const t = tones || BOX_TONES;
  const col = colour || defaultGrey;
  const level = ink === true ? 2 : ink || 0;
  const z1 = z0 + h;
  const S = (x, y, z) => iso.toScreen(x, y, z);
  const back = S(x0, y0, z1), right = S(x1, y0, z1), front = S(x1, y1, z1), left = S(x0, y1, z1);
  const fl = S(x0, y1, z0), ff = S(x1, y1, z0), fr = S(x1, y0, z0);
  if (level >= 2) {
    poly(ctx, [
      [back[0], back[1] - 1], [right[0] + 1, right[1] - 1], [fr[0] + 1, fr[1] + 1],
      [ff[0], ff[1] + 1], [fl[0] - 1, fl[1] + 1], [left[0] - 1, left[1] - 1],
    ], '#000');
  }
  if (h > 0) {
    poly(ctx, [left, front, ff, fl], col(t[1]));
    poly(ctx, [right, front, ff, fr], col(t[2]));
    if (level >= 1 && h > 2) {
      poly(ctx, [left, front, [front[0], front[1] + 1], [left[0], left[1] + 1]], '#000');
      poly(ctx, [front, right, [right[0], right[1] + 1], [front[0], front[1] + 1]], '#000');
    }
  }
  poly(ctx, [back, right, front, left], col(t[0]));
}

/** Painter's-order key: larger keys are nearer the viewer and are drawn later. */
export function depthKey(x, y) {
  return x + y;
}
