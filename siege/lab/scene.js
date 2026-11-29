// The Siege, the whole board on one stage: the page code of siege/scene.html.
//
// This is where the pieces meet. Each of them is a pure function of its
// arguments; this file is the only one that reads a clock, and it reads it for
// one thing: to turn "now" into the show's second t. Everything drawn is then
// a function of t, so pause, speed and jumping are all the same question.
//
//   load.js    loadRound("", round)        the recorded round, resolved
//   anim.js    buildShow, frameAt(show, t) who is on the board and how far along
//   board.js   buildBoard                  four territories, the same geometry in each
//   moves.js   bodiesFor, placeEffect      every single body and where an effect goes
//   world.js   createWorld                 land, river, sites, mills, smoke, birds
//   castles.js drawMoat, drawCastle        the four castles in sortable pieces
//   figures.js drawFigure, present         the bodies and the stage's final pass
//
// One frame: ground, the four moats, then world items, castle pieces and
// bodies sorted together by depth key, then what is in the air (arrows,
// boulders), the effects (ring and burst of draw.js; the alarm beam, the
// lamp's flash, coin and hit here), the world's smoke and birds, and last
// the dither.
//
// Two things the figures bring that the scene leaves out, because the castle
// has them already: the ladder crew's castle-side ladder and the portcullis
// (the castle's own are drawn), and the wall archers' stretch of parapet
// (they are drawn from the chest up behind the castle's battlements).
//
// Castles in show.castles order sit in territories 0..3 (top-left, top-right,
// bottom-left, bottom-right).
//
// Switches (query string):
//   t=<seconds>     draw that one moment and stop ("end" = the show's last moment)
//   speed=<n>       start at that speed (default 1)
//   bench=1         average ms a frame over 300 frames at t = 30..40, written into #bench
//                   (at=<seconds> measures ten seconds from another moment)
//   figures=kit     the old units.js sprites with the kit's dither, for comparison
//   figures=c       the figure lab's style c stand-ins (used by itself when src/figures.js does not load)
//   round=<name>    folder under recordings/ (default "fixture")
//   scale=<n>       stage pixels to screen pixels (default: the largest whole multiple that fits, 2 on 1920 x 1080)
//   pan=<x>,<y>     with scale: the stage pixel that goes in the window's top-left corner (for close looks)
//   plates=0        no nameplates
//   hud=1           keep the time readout on screen
//
// Keys: space pauses, left and right jump 5 s, 1 2 3 4 set the speed to 1x 2x 4x 8x.
//
// Pink is the lookout's alarm and nothing else: its lamp (castles.js), its
// beam and ring (here, in the kit's pink) and the body it called out
// (figures.js). Bursts, hits, coins, arrows and boulders are white.

const errBox = document.getElementById("err");
const complain = (text) => { errBox.textContent += `${text}\n`; };
addEventListener("error", (e) => complain(`${e.message} (${e.filename}:${e.lineno})`));
addEventListener("unhandledrejection", (e) => complain(String((e.reason && e.reason.stack) || e.reason)));

const { createStage, drawRing, drawBurst, grey } = await import("../src/draw.js");
const { makeIso } = await import("../src/iso.js");
const { buildBoard, routeFor, seedOf, rand } = await import("../src/board.js");
const { createWorld } = await import("../src/world.js");
const { drawCastle, drawMoat, castleLayout, castleDepth, wallStands } = await import("../src/castles.js");
const { bodiesFor, placeEffect, STRIDE } = await import("../src/moves.js");
const { buildShow, frameAt } = await import("../src/anim.js");
const { loadRound } = await import("../src/load.js");
const { CONFIG } = await import("../src/config.js");
const { isAttack } = await import("../src/rules.js");

const query = new URLSearchParams(location.search);
const BENCH = query.get("bench") === "1";
const ROUND = query.get("round") || "fixture";
const WANT = query.get("figures") || "";
const PLATES = query.get("plates") !== "0";
const HUD = query.get("hud") === "1";
const SPEEDS = [1, 2, 4, 8];

// -------------------------------------------------------------------- stage

const board = buildBoard();
const iso = makeIso(board.iso);
const W = board.width, H = board.height;
const stage = createStage(document.getElementById("stage"), { width: W, height: H });
const wrap = document.getElementById("wrap");
const platesBox = document.getElementById("plates");
const hud = document.getElementById("hud");

function fit() {
  const asked = Math.floor(Number(query.get("scale")));
  const k = asked >= 1 ? asked : Math.max(1, Math.floor(Math.min(innerWidth / W, innerHeight / H)));
  for (const el of [stage.canvas, wrap]) { el.style.width = `${W * k}px`; el.style.height = `${H * k}px`; }
  platesBox.style.transform = `scale(${k / 2})`;
  if (query.has("pan")) {
    const [px, py] = query.get("pan").split(",").map(Number);
    wrap.style.position = "absolute";
    wrap.style.left = `${-(px || 0) * k}px`;
    wrap.style.top = `${-(py || 0) * k}px`;
  }
}
fit();
addEventListener("resize", fit);
if (BENCH) document.body.classList.add("bench");

// ------------------------------------------------------------------ the round

let loaded, show;
try {
  loaded = await loadRound("", ROUND);
  show = buildShow(loaded, CONFIG);
} catch (e) {
  complain(`The round "${ROUND}" did not load: ${e.message}`);
  throw e;
}
const visitorUnit = (truth) => (isAttack(truth) ? truth : truth === "festival" ? "festival" : "villager");
/** event id -> the unit that walks for it (a defender's actor does not say whom it was sent out for). */
const unitOf = new Map(show.events.map((e) => [e.eventId, visitorUnit(e.truth)]));
const TERR = board.territories;
const names = show.castles.slice(0, TERR.length);
if (show.castles.length > TERR.length) complain(`The round has ${show.castles.length} lookouts; the board shows the first ${TERR.length}.`);
const indexOf = new Map(names.map((name, i) => [name, i]));
const layouts = TERR.map((tr) => castleLayout(tr.castle));

/** Per castle: the moments a blow landed, ascending. The castle shakes, dusts and burns from the latest one. */
const hitTimes = names.map((name) => {
  const list = [];
  for (const beat of show.plans[name].beats) for (const e of beat.effects) if (e.type === "hit") list.push(e.t);
  return Float64Array.from(list.sort((a, b) => a - b));
});
function lastHit(i, t) {
  const list = hitTimes[i];
  if (!list || list.length === 0 || t < list[0]) return null;
  let lo = 0, hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid] <= t) lo = mid; else hi = mid - 1;
  }
  return list[lo];
}

/**
 * Per castle: the moment it falls, or null. The stone does not turn into a ruin between two frames:
 * for SWAP_S the castle stands and shakes under rising dust, then the ruin is under the cloud, and
 * the cloud has blown away COLLAPSE_S after the fall. The nameplate says "fallen" at once.
 */
const deathTimes = TERR.map((tr, i) => (names[i] ? show.plans[names[i]].deathT ?? null : null));
const SWAP_S = 0.45, COLLAPSE_S = 2.4;

const world = createWorld(board, { keepClear: loaded.events.map((e) => ({ unit: visitorUnit(e.truth), id: e.id })) });

// -------------------------------------------------------------------- figures
//
// Three sets can draw the bodies. Whichever is used also does the stage's
// final pass, because the dither has to know that set's colours.
//   final  siege/src/figures.js: all 21 ids, poses, four material colours
//   c      siege/lab/dir-c.js for the ten visitors and the gatekeeper, units.js for the rest
//   kit    siege/src/units.js alone, with the kit's black, white and pink dither

/** A steady offset of 0..1.5 s per body, so that people standing about do not all move on the same beat. */
const offsets = new Map();
function offsetOf(key) {
  let v = offsets.get(key);
  if (v === undefined) {
    if (offsets.size > 20000) offsets.clear();
    offsets.set(key, (v = rand(seedOf(key), 3) * 1.5));
  }
  return v;
}

const WALKING = { walk: true, carry: true, ride: true };

/**
 * Which frame of a shooter's looping "act" is the release: the one whose arrowhead (steel) reaches
 * furthest ahead. figures.js says it is frame 0; measured, so the bodies stay in step with the
 * arrows in the air whatever the drawing does. 0 if it cannot be measured.
 */
function releaseFrame(mod, id) {
  try {
    const q = mod.FIGURES[id].poses.act, N = 128;
    const steel = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(mod.PALETTE.steel).slice(1).map((h) => parseInt(h, 16));
    const c = document.createElement("canvas");
    c.width = c.height = N;
    const g = c.getContext("2d", { willReadFrequently: true });
    let best = 0, far = -1;
    for (let f = 0; f < q.frames; f++) {
      g.clearRect(0, 0, N, N);
      mod.drawFigure(g, N / 2, N - 16, id, { t: (f + 0.5) / q.fps, pose: "act", dir: 1 });
      const d = g.getImageData(0, 0, N, N).data;
      let reach = -1;
      for (let k = 0; k < d.length; k += 4) {
        if (d[k + 3] && d[k] === steel[0] && d[k + 1] === steel[1] && d[k + 2] === steel[2]) { const x = (k >> 2) % N; if (x > reach) reach = x; }
      }
      if (reach > far) { far = reach; best = f; }
    }
    return best;
  } catch {
    return 0;
  }
}

function finalSet(mod, units) {
  const F = mod.FIGURES;
  /** The moment of a looping "act" that shows frame f. */
  const frameT = (id, f) => { const q = F[id].poses.act; return (((f % q.frames) + q.frames) % q.frames + 0.5) / q.fps; };
  // The looping acts that are tied to the show: their frame comes from body.act, and this is the
  // frame at act = 0 (the release for the bowmen, the blow for the ram, any for the two crowds).
  const TIED = { archers: releaseFrame(mod, "archers"), def_archers: releaseFrame(mod, "def_archers"), ram: 0, swarm: 0, festival: 0 };
  // moves.js counts a walk in seconds of ITS stride; where the figure publishes its own, the
  // pixels covered are turned into seconds of that one, so feet, hooves and wheels do not slide
  const pace = {};
  for (const id of Object.keys(F)) {
    const own = F[id].poses.walk && F[id].poses.walk.stride;
    pace[id] = Number.isFinite(own) && own > 0 && Number.isFinite(STRIDE[id]) ? STRIDE[id] / own : 1;
  }
  return {
    name: "final",
    draw(ctx, sx, sy, b, actor, air, t, slope = 0) {
      const id = b.unit, f = F[id];
      if (!f || f.placeholder) { units.drawUnit(ctx, sx, sy, id, { t: WALKING[b.pose] ? b.walkT : t, flagged: b.flagged, dir: b.dir }); return; }
      if (slope !== 0 && id === "def_archers" && !WALKING[b.pose]) {
        // Up on the wall. The figure brings a stretch of parapet of its own, level on the screen; the
        // castle's walls run on the diagonal and have battlements already. So the sprite's masonry is
        // left out (everything from its merlons down), and its two men are drawn one at a time, each
        // set at the height the wall's top has where he stands: head, shoulders and bow over the
        // castle's own merlons. (sx, sy) is the top of the battlements under the middle of the pair.
        const q = f.poses.act, ft = b.pose === "act" && id in TIED ? frameT(id, Math.floor(b.act * q.frames) + TIED[id]) : t + offsetOf(b.key);
        const o = { t: ft, walkT: 0, flagged: false, dir: b.dir, pose: b.pose };
        for (const half of [-1, 1]) {
          const top = Math.round(sy + slope * half * 10.5);
          ctx.save();
          ctx.beginPath();
          ctx.rect(half < 0 ? sx - 34 : sx, top - 40, 34, 40);
          ctx.clip();
          mod.drawFigure(ctx, sx, top + 14, id, o);
          ctx.restore();
        }
        return;
      }
      let ft = t + offsetOf(b.key);
      if (b.pose === "act") {
        const q = f.poses.act;
        if (q.clamp) ft = b.act;
        else if (id === "catapult") {
          // cocked and loaded while it winds up; frame 0 as the boulder leaves (the arm snapped up), then up and empty
          const thrown = actor.phase === "strike" ? b.act >= 0.08 : b.act === 0;
          ft = frameT(id, !thrown ? q.frames - 1 : air >= 0 && air < 0.14 ? 0 : 1);
        } else if (id in TIED) ft = frameT(id, Math.floor(b.act * q.frames) + TIED[id]);
      }
      mod.drawFigure(ctx, sx, sy, id, { t: ft, walkT: b.walkT * pace[id], flagged: b.flagged, dir: b.dir, pose: b.pose });
    },
    king(ctx, sx, sy, step, t) {
      mod.drawFigure(ctx, sx, sy, step >= 3 ? "king_down" : step === 2 ? "king_hurt" : "king", { t, pose: "stand" });
    },
    present() { mod.present(stage.ctx, W, H); },
    // every sprite baked before the show starts, so none is rasterised in the middle of it
    warm() { if (typeof mod.warmFigures === "function") mod.warmFigures(); },
    // the wall archers are drawn behind the castle's own battlements (see draw): their row is the top of those
    onWallTop: { def_archers: true },
  };
}

function labSet(c, units) {
  const has = (id) => Object.hasOwn(c.META || {}, id) || Object.hasOwn(c.SIZE || {}, id);
  return {
    name: "c",
    draw(ctx, sx, sy, b, actor, air, t) {
      const o = { t: WALKING[b.pose] ? b.walkT : t + offsetOf(b.key), flagged: b.flagged, dir: b.dir };
      if (has(b.unit)) c.drawFigure(ctx, sx, sy, b.unit, o); else units.drawUnit(ctx, sx, sy, b.unit, o);
    },
    king(ctx, sx, sy, step, t) { units.drawUnit(ctx, sx, sy, "king", { t }); },
    present() { c.present(stage.ctx, W, H); },
    warm() {},
    onWallTop: {},
  };
}

function kitSet(units) {
  return {
    name: "kit",
    draw(ctx, sx, sy, b, actor, air, t) {
      units.drawUnit(ctx, sx, sy, b.unit, { t: WALKING[b.pose] ? b.walkT : t + offsetOf(b.key), flagged: b.flagged, dir: b.dir });
    },
    king(ctx, sx, sy, step, t) { units.drawUnit(ctx, sx, sy, "king", { t }); },
    present() { stage.present(); },
    warm() {},
    onWallTop: {},
  };
}

async function loadFigures(want) {
  const units = await import("../src/units.js");
  if (want === "kit") return kitSet(units);
  if (want !== "c") {
    try {
      const mod = await import("../src/figures.js");
      if (typeof mod.drawFigure === "function" && typeof mod.present === "function" && mod.FIGURES) return finalSet(mod, units);
    } catch (e) {
      console.warn("siege/src/figures.js did not load; using the lab's style c stand-ins.", e);
    }
  }
  try {
    const c = await import("./dir-c.js");
    if (typeof c.drawFigure === "function" && typeof c.present === "function") return labSet(c, units);
  } catch (e) {
    console.warn("siege/lab/dir-c.js did not load; using the kit's sprites.", e);
  }
  return kitSet(units);
}
const figures = await loadFigures(WANT);

// ----------------------------------------------------------------- the frame

const WHITE = grey(1), BLACK = grey(0);
const PINK = "rgb(243,134,161)"; // the kit's alarm pink: lamp, beam, ring, and nothing else drawn here
let NOW = 0; // the show's second being drawn; body items read it

/** One body as a sortable item. Pooled: a frame makes no garbage for them. */
class BodyItem {
  constructor() { this.key = 0; this.sx = 0; this.sy = 0; this.body = null; this.actor = null; this.air = -1; this.slope = 0; }
  draw(ctx) { figures.draw(ctx, this.sx, this.sy, this.body, this.actor, this.air, NOW, this.slope); }
}
const pool = [];
let used = 0;
const items = [];
const shots = [];
const results = new Map(); // "territory|eventId" -> what bodiesFor returned for that visitor
const byKey = (a, b) => a.key - b.key;

const flags = TERR.map(() => ({ portcullis: false, repair: false, dark: false, ladders: [] }));
const states = TERR.map(() => ({ wallHp: 1, kingHp: 1, alive: true, lamp: "idle", portcullis: false, repair: false, hitAt: null, ladders: null }));
const kings = TERR.map((tr, i) => {
  const at = layouts[i].king, [sx, sy] = iso.toScreen(at.x, at.y, at.z || 0);
  const item = { key: at.key ?? castleDepth(tr.castle, at.x, at.y, at.z || 0), step: 0, draw(ctx) { figures.king(ctx, Math.round(sx), Math.round(sy), item.step, NOW + i * 0.37); } };
  return item;
});

function line(ctx, x0, y0, x1, y1) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let e = dx + dy;
  for (;;) {
    ctx.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * e;
    if (e2 >= dy) { e += dy; x0 += sx; }
    if (e2 <= dx) { e += dx; y0 += sy; }
  }
}

/** Where a shot is f of the way along its arc, in stage pixels. */
function onArc(a, b, rise, f, out) {
  out[0] = a[0] + (b[0] - a[0]) * f;
  out[1] = a[1] + (b[1] - a[1]) * f - rise * 4 * f * (1 - f);
  return out;
}
const P0 = [0, 0], P1 = [0, 0];

function drawShots(ctx) {
  for (const s of shots) {
    const a = iso.toScreen(s.from.x, s.from.y, s.from.z), b = iso.toScreen(s.to.x, s.to.y, s.to.z);
    const f = s.p < 0 ? 0 : s.p > 1 ? 1 : s.p;
    onArc(a, b, s.rise, f, P0);
    if (s.kind === "boulder") {
      // a dotted trail behind it, then the stone with a black rim so it reads over a wall
      ctx.fillStyle = WHITE;
      for (let k = 1; k <= 9; k++) {
        const g = f - k * 0.035;
        if (g <= 0) break;
        onArc(a, b, s.rise, g, P1);
        const w = k < 3 ? 3 : k < 6 ? 2 : 1;
        ctx.fillStyle = BLACK;
        ctx.fillRect(Math.round(P1[0]) - 1, Math.round(P1[1]) - 1, w + 2, w + 2);
        ctx.fillStyle = WHITE;
        ctx.fillRect(Math.round(P1[0]), Math.round(P1[1]), w, w);
      }
      const x = Math.round(P0[0]), y = Math.round(P0[1]);
      ctx.fillStyle = BLACK;
      ctx.fillRect(x - 4, y - 6, 9, 13);
      ctx.fillRect(x - 6, y - 4, 13, 9);
      ctx.fillRect(x - 5, y - 5, 11, 11);
      ctx.fillStyle = WHITE;
      ctx.fillRect(x - 3, y - 5, 7, 11);
      ctx.fillRect(x - 5, y - 3, 11, 7);
      ctx.fillRect(x - 4, y - 4, 9, 9);
      ctx.fillStyle = BLACK;
      ctx.fillRect(x + 1, y + 1, 2, 2);
      ctx.fillRect(x - 2, y - 2, 1, 1);
      ctx.fillRect(x + 2, y - 3, 1, 1);
    } else {
      // an arrow: seven pixels along the way it flies, black beside it
      onArc(a, b, s.rise, Math.max(0, f - 0.02), P1);
      let dx = P0[0] - P1[0], dy = P0[1] - P1[1];
      const d = Math.hypot(dx, dy) || 1;
      dx = (dx / d) * 7; dy = (dy / d) * 7;
      ctx.fillStyle = BLACK;
      line(ctx, P0[0] - dx, P0[1] - dy + 1, P0[0], P0[1] + 1);
      ctx.fillStyle = WHITE;
      line(ctx, P0[0] - dx, P0[1] - dy, P0[0], P0[1]);
    }
  }
}

/**
 * The lookout's call: a pink beam from the lamp to the body it called out. Two pixels wide with a
 * black line either side, so it reads where it crosses white stone; the gaps in it run from the
 * lamp to the target, so it points even in a still. It starts clear of the lamp and stops short of
 * the body, which is pink itself; four corner marks frame the spot.
 */
function drawAlarmBeam(ctx, from, to, t) {
  const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy);
  if (len > 24) {
    const ux = dx / len, uy = dy / len, a = 13, b = len - 9, run = Math.floor(t * 70);
    ctx.fillStyle = BLACK;
    for (let d = a; d <= b; d++) ctx.fillRect(Math.round(from[0] + ux * d) - 1, Math.round(from[1] + uy * d) - 1, 4, 4);
    ctx.fillStyle = PINK;
    for (let d = a; d <= b; d++) {
      if ((((d - run) % 13) + 13) % 13 >= 10) continue;
      ctx.fillRect(Math.round(from[0] + ux * d), Math.round(from[1] + uy * d), 2, 2);
    }
  }
  const X = Math.round(to[0]), Y = Math.round(to[1]);
  ctx.fillStyle = PINK;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    ctx.fillRect(X + sx * 7 - (sx > 0 ? 3 : 0), Y + sy * 6 - (sy > 0 ? 1 : 0), 4, 2);
    ctx.fillRect(X + sx * 7 - (sx > 0 ? 1 : 0), Y + sy * 6 - (sy > 0 ? 3 : 0), 2, 4);
  }
}

/** The first third of a second of an alarm: a pink ring bursts from the lamp, so the eye is on the lamp before it follows the beam. */
function drawLampFlash(ctx, at, p) {
  const q = p / 0.375;
  if (q >= 1) return;
  const r = 12 + 22 * q, n = Math.ceil(r * 5), skip = q > 0.6 ? 2 : 1;
  ctx.fillStyle = PINK;
  for (let k = 0; k < n; k += skip) {
    const a = (k / n) * Math.PI * 2;
    ctx.fillRect(Math.round(at[0] + Math.cos(a) * r), Math.round(at[1] + Math.sin(a) * r), q < 0.5 ? 2 : 1, q < 0.5 ? 2 : 1);
  }
}

/** A coin going up in the dark of the archway: the visitor paid. */
function drawCoin(ctx, at, p) {
  if (p > 0.8 && Math.floor(p * 30) % 2) return; // it flickers out
  const x = Math.round(at[0]), y = Math.round(at[1] - 18 * (1 - (1 - p) * (1 - p)));
  ctx.fillStyle = BLACK;
  ctx.fillRect(x - 3, y - 5, 7, 11);
  ctx.fillRect(x - 4, y - 4, 9, 9);
  ctx.fillRect(x - 5, y - 3, 11, 7);
  ctx.fillStyle = WHITE;
  ctx.fillRect(x - 2, y - 4, 5, 9);
  ctx.fillRect(x - 3, y - 3, 7, 7);
  ctx.fillRect(x - 4, y - 2, 9, 5);
  ctx.fillStyle = BLACK;
  ctx.fillRect(x - 1, y - 2, 3, 5);
  ctx.fillStyle = WHITE;
  ctx.fillRect(x, y - 1, 1, 3);
}

/** A filled disc with hard edges. */
function disc(ctx, cx, cy, r) {
  for (let y = -r; y <= r; y++) {
    const w = Math.floor(Math.sqrt(r * r - y * y));
    ctx.fillRect(cx - w, cy + y, 2 * w + 1, 1);
  }
}

/** The dust of a castle coming down: puffs that swell and rise off the whole footprint, and stones thrown clear. */
function drawCollapse(ctx, i, t) {
  const fell = deathTimes[i];
  if (fell == null || t < fell || t >= fell + COLLAPSE_S) return;
  const age = t - fell, tr = TERR[i], cx = tr.castle.x + tr.castle.size / 2, cy = tr.castle.y + tr.castle.size / 2;
  const seed = seedOf(`fall|${i}`);
  // back to front, so the near puffs lie over the far ones
  for (let k = 0; k < 30; k++) {
    const u = (k % 6) * 1.3 - 3.25 + (rand(seed, k) - 0.5) * 0.9, v = Math.floor(k / 6) * 1.5 - 3 + (rand(seed, k + 40) - 0.5) * 0.9;
    const born = rand(seed, k + 80) * 0.3, life = 1.3 + rand(seed, k + 120) * 0.8;
    const a = (age - born) / life;
    if (a <= 0 || a >= 1) continue;
    const [sx, sy] = iso.toScreen(cx + u, cy + v, 6 + 46 * a * (0.5 + rand(seed, k + 160)));
    const r = Math.round(5 + 12 * Math.sqrt(a) * (0.7 + 0.6 * rand(seed, k + 200)));
    // thick while it is young, thinning to nothing: the dither turns the tone into fewer and fewer dots
    const tone = a < 0.25 ? 0.85 : 0.85 * (1 - (a - 0.25) / 0.75) ** 1.4;
    if (tone < 0.04) continue;
    ctx.fillStyle = grey(tone);
    disc(ctx, Math.round(sx + (rand(seed, k + 240) - 0.5) * 30 * a), Math.round(sy), r);
  }
  if (age < 1) {
    ctx.fillStyle = WHITE;
    for (let k = 0; k < 14; k++) {
      const ang = rand(seed, k + 300) * Math.PI * 2, far = 30 + rand(seed, k + 320) * 60, up = 30 + rand(seed, k + 340) * 40;
      const [sx, sy] = iso.toScreen(cx, cy, 20);
      const x = sx + Math.cos(ang) * far * age, y = sy + Math.sin(ang) * far * 0.5 * age - up * 4 * age * (1 - age) * 0.6 + 26 * age * age;
      ctx.fillStyle = BLACK;
      ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 5, 5);
      ctx.fillStyle = WHITE;
      ctx.fillRect(Math.round(x), Math.round(y), 3, 3);
    }
  }
}

function drawEffects(ctx, frame) {
  for (const e of frame.effects) {
    const i = indexOf.get(e.castle);
    if (i === undefined || e.type === "dark") continue;
    const lay = layouts[i];
    if (e.type === "coin") {
      // in the gateway, where it is white on black (the passage itself is behind the gatehouse's face)
      drawCoin(ctx, iso.toScreen(lay.gateFace.x, lay.gateFace.y, 10), e.p);
      continue;
    }
    const at = placeEffect(board, i, e, results.get(`${i}|${e.eventId}`) || unitOf.get(e.eventId) || null, lay);
    if (!at) continue;
    const to = iso.toScreen(at.x, at.y, at.z || 0);
    if (e.type === "beam") {
      const lamp = iso.toScreen(lay.beacon.x, lay.beacon.y, lay.beacon.z);
      drawAlarmBeam(ctx, lamp, to, NOW);
      drawLampFlash(ctx, lamp, e.p);
    } else if (e.type === "ring") {
      const foot = iso.toScreen(at.x, at.y, 0);
      drawRing(ctx, foot, 9 + 15 * e.p, true, 1 - e.p * 0.8);
      if (e.p > 0.25) drawRing(ctx, foot, 9 + 15 * (e.p - 0.25), true, 0.6 - e.p * 0.5);
    } else if (e.type === "burst") {
      drawBurst(ctx, to, e.p, false);
      if (e.p > 0.12) drawBurst(ctx, [to[0], to[1] - 3], e.p - 0.12, false);
    } else if (e.type === "hit") {
      // stone flying off where the blow lands; the castle itself shakes and dusts (state.hitAt)
      drawBurst(ctx, to, e.p, false);
      ctx.fillStyle = WHITE;
      const seed = seedOf(e.eventId);
      for (let k = 0; k < 6; k++) {
        const vx = (rand(seed, k) - 0.5) * 34, up = 10 + rand(seed, k + 9) * 16;
        const x = to[0] + vx * e.p, y = to[1] - up * 4 * e.p * (1 - e.p) + 10 * e.p * e.p;
        ctx.fillRect(Math.round(x), Math.round(y), 2, 2);
      }
    }
  }
}

function drawFrame(t) {
  NOW = t;
  const frame = frameAt(show, t);
  const ctx = stage.ctx;
  world.drawGround(ctx, t);
  for (const tr of TERR) drawMoat(ctx, iso, tr.castle, t);

  items.length = 0;
  shots.length = 0;
  results.clear();
  used = 0;
  for (const f of flags) { f.portcullis = false; f.repair = false; f.dark = false; f.ladders.length = 0; }
  for (let i = 0; i < TERR.length; i++) {
    const c = names[i] ? frame.castles[names[i]] : null, state = states[i];
    if (!c) continue;
    state.wallHp = c.wallHp / show.start.wallHp;
    state.kingHp = c.kingHp / show.start.kingHp;
    state.alive = c.alive;
    state.lamp = c.lamp;
    state.hitAt = lastHit(i, t);
    if (!c.alive && deathTimes[i] != null && t < deathTimes[i] + SWAP_S) {
      // the last blow has landed: for a moment longer it stands, shaking, its lamp already out
      state.alive = true;
      state.wallHp = 0;
      state.kingHp = 0;
      state.lamp = "dark";
      state.hitAt = deathTimes[i];
    }
  }

  for (const actor of frame.actors) {
    const i = indexOf.get(actor.castle);
    if (i === undefined) continue;
    const flag = flags[i], tr = TERR[i];
    if (actor.unit === "portcullis") {
      // the castle draws its own grille: down for the hold and the nearer half of the way there and back
      if (actor.phase === "hold" || (actor.phase === "out" && actor.p >= 0.5) || (actor.phase === "back" && actor.p < 0.5)) flag.portcullis = true;
      continue;
    }
    if (actor.unit === "mason" && actor.phase === "hold") flag.repair = true;
    const result = bodiesFor(board, i, actor, t, layouts[i], unitOf.get(actor.eventId));
    if (actor.role === "visitor") {
      results.set(`${i}|${actor.eventId}`, result);
      if (actor.unit === "ladder_crew" && actor.phase === "strike" && figures.name !== "final") {
        // the small stand-ins carry no ladder of their own up the wall, so the castle shows it
        const route = routeFor(board, i, "ladder_crew", actor.eventId);
        if (route.target === "swWall" || route.target === "seWall") flag.ladders.push({ face: route.target === "swWall" ? "sw" : "se", slot: route.slot });
      }
    }
    const air = result.shots.length > 0 ? result.shots[0].p : -1;
    for (const b of result.bodies) {
      const item = pool[used] || (pool[used] = new BodyItem());
      used++;
      // Up on the wall. Where that piece of wall is down he stands on the ground in the breach, so
      // nobody stands on air. On his way up the inner stair he stays behind the wall (sorted by his
      // feet) until he is nearly at the walk; only then does he sort with the stone he stands on.
      let z = b.z, key = b.x + b.y, bx = b.x, by = b.y, slope = 0;
      if (z > 3) {
        const lay = layouts[i];
        if (!states[i].alive || !wallStands(tr.castle, states[i].wallHp, b.x, b.y)) { z = 0; key = castleDepth(tr.castle, b.x, b.y, b.z); }
        else if (z >= 0.7 * lay.walk) {
          key = castleDepth(tr.castle, b.x, b.y, z);
          if (figures.onWallTop[b.unit]) {
            // the top of the battlements where they hide his legs: the outer face of the wall, straight below him on the screen
            const u = b.x - (tr.castle.x + tr.castle.size / 2), v = b.y - (tr.castle.y + tr.castle.size / 2);
            slope = v >= Math.abs(u) ? 0.5 : -0.5; // the gate's face runs down to the right, the other one up
            bx += 0.35; by += 0.35; z = lay.wallTop;
          }
        }
      }
      const s = iso.toScreen(bx, by, z);
      item.slope = slope;
      item.key = key;
      item.sx = Math.round(s[0]);
      item.sy = Math.round(s[1]);
      item.body = b;
      item.actor = actor;
      item.air = air;
      items.push(item);
    }
    for (const s of result.shots) shots.push(s);
  }
  for (const e of frame.effects) {
    if (e.type !== "dark") continue;
    const i = indexOf.get(e.castle);
    if (i !== undefined) flags[i].dark = true;
  }

  for (let i = 0; i < TERR.length; i++) {
    const state = states[i], flag = flags[i];
    // a visitor the purse could not pay a look for: the lamp is out while the "dark" effect lasts
    if (flag.dark && state.alive) state.lamp = "dark";
    state.portcullis = flag.portcullis;
    // the scaffold goes up while a mason is at work; the mason himself is a figure when the figures are drawn large
    state.repair = flag.repair ? (figures.name === "final" ? "scaffold" : true) : false;
    state.ladders = flag.ladders;
    for (const piece of drawCastle(ctx, iso, TERR[i].castle, state, t)) items.push(piece);
    if (state.alive) {
      // on his balcony: upright while he has two thirds of his hit points, on his knees below that, down under a third
      kings[i].step = state.kingHp > 2 / 3 ? 0 : state.kingHp > 1 / 3 ? 2 : 3;
      items.push(kings[i]);
    }
  }
  for (const item of world.items(t)) items.push(item);

  items.sort(byKey);
  for (const item of items) item.draw(ctx);
  for (let i = 0; i < TERR.length; i++) drawCollapse(ctx, i, t);
  drawShots(ctx);
  drawEffects(ctx, frame);
  world.drawOver(ctx, t);
  figures.present();
  return frame;
}

// ------------------------------------------------------- nameplates, readout

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const plates = [];
if (PLATES) {
  TERR.forEach((tr, i) => {
    const lookout = loaded.lookouts[i];
    if (!lookout) return;
    const el = document.createElement("div");
    el.className = "plate";
    el.style.left = `${tr.plate.sx * 2}px`;
    el.style.top = `${tr.plate.sy * 2}px`;
    const who = document.createElement("div"), name = document.createElement("span"), fallen = document.createElement("span");
    who.className = "who";
    name.className = "name";
    name.textContent = lookout.name;
    fallen.className = "badge fallen";
    fallen.textContent = "fallen";
    who.append(name);
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = lookout.badge;
    const read = document.createElement("div");
    read.className = "read";
    const cell = (label) => {
      const span = document.createElement("span"), tag = document.createElement("i"), value = document.createElement("b");
      tag.textContent = label;
      span.append(tag, value);
      read.append(span);
      return value;
    };
    const gold = cell("gold"), walls = cell("walls"), king = cell("king");
    const line2 = document.createElement("div");
    line2.append(badge, fallen);
    el.append(who, line2, read);
    platesBox.append(el);
    plates.push({ el, name: lookout.name, gold, walls, king, shown: ["", "", "", null] });
  });
}
function updatePlates(frame) {
  for (const p of plates) {
    const c = frame.castles[p.name];
    if (!c) continue;
    const now = [whole.format(Math.max(0, Math.floor(c.gold))), whole.format(Math.ceil(c.wallHp)), whole.format(Math.ceil(c.kingHp)), c.alive];
    if (now[0] !== p.shown[0]) p.gold.textContent = now[0];
    if (now[1] !== p.shown[1]) p.walls.textContent = now[1];
    if (now[2] !== p.shown[2]) p.king.textContent = now[2];
    if (now[3] !== p.shown[3]) p.el.classList.toggle("out", !c.alive);
    p.shown = now;
  }
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
let hudText = "";
function updateHud(frame, speed, paused, keep) {
  const text = keep || paused || speed !== 1
    ? `${clock(frame.t)} / ${clock(show.duration)}${frame.wave === null ? "" : `  wave ${frame.wave}`}  ${speed}x${paused ? "  paused" : ""}`
    : "";
  if (text !== hudText) hud.textContent = hudText = text;
}

// ---------------------------------------------------------------------- run

const END = show.duration;
const asked = query.get("t");
const FIXED_T = asked === null ? null : asked === "end" ? END : Math.max(0, Math.min(END, Number(asked) || 0));

if (BENCH) {
  // the frame as a whole, schedule and moves included, as the page runs it
  const from = Math.max(0, Math.min(Math.max(0, END - 10), query.has("at") ? Number(query.get("at")) || 0 : 30));
  const N = 300, at = (k) => from + (10 * k) / N;
  figures.warm();
  for (let k = 0; k < N; k += 2) drawFrame(at(k)); // first use bakes sprites and stone; that is not the frame's cost
  let sum = 0, worst = 0, bodies = 0;
  for (let k = 0; k < N; k++) {
    const a = performance.now();
    drawFrame(at(k));
    const ms = performance.now() - a;
    sum += ms;
    if (ms > worst) worst = ms;
    bodies += used;
  }
  // the same frames without the final pass, to say what the dither costs
  const dither = figures.present;
  figures.present = () => {};
  let bare = 0;
  for (let k = 0; k < N; k++) { const a = performance.now(); drawFrame(at(k)); bare += performance.now() - a; }
  figures.present = dither;
  drawFrame(at(N - 1));
  document.getElementById("bench").textContent =
    `${(sum / N).toFixed(2)} ms a frame, average of ${N} at t = ${from}..${from + 10} (worst ${worst.toFixed(2)}; ${(bare / N).toFixed(2)} without the dither); `
    + `${Math.round(bodies / N)} bodies and ${items.length} sorted items a frame; figures: ${figures.name}`;
  updatePlates(frameAt(show, at(N - 1)));
} else if (FIXED_T !== null) {
  const frame = drawFrame(FIXED_T);
  updatePlates(frame);
  updateHud(frame, 1, false, HUD);
} else {
  figures.warm();
  let t = 0, paused = false, last = performance.now(), hudUntil = 0;
  let speed = Math.max(0.1, Math.min(64, Number(query.get("speed")) || 1));
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === " ") paused = !paused;
    else if (e.key === "ArrowLeft") t = Math.max(0, t - 5);
    else if (e.key === "ArrowRight") t = Math.min(END, t + 5);
    else if (e.key >= "1" && e.key <= "4") speed = SPEEDS[Number(e.key) - 1];
    else return;
    e.preventDefault();
    hudUntil = performance.now() + 1600;
  });
  const tick = (now) => {
    // a tab that was in the background does not leap ahead when it comes back
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    if (!paused) t = Math.min(END, t + dt * speed);
    const frame = drawFrame(t);
    updatePlates(frame);
    updateHud(frame, speed, paused, HUD || now < hudUntil);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
document.body.dataset.ready = "1";
