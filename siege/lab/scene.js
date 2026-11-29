// The Siege, the whole board on one stage: the page code of siege/scene.html,
// the lab's look at the board alone (no bar, no panels). The playable page is
// siege/index.html.
//
// The drawing is siege/src/stage.js createBoardStage, the same as on the page;
// this file only runs a clock, puts simple plates over the castles and can
// swap in older figure sets for comparison.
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

const errBox = document.getElementById("err");
const complain = (text) => { errBox.textContent += `${text}\n`; };
addEventListener("error", (e) => complain(`${e.message} (${e.filename}:${e.lineno})`));
addEventListener("unhandledrejection", (e) => complain(String((e.reason && e.reason.stack) || e.reason)));

const { createBoardStage, finalSet, fitScale, offsetOf, WALKING } = await import("../src/stage.js");
const { buildShow, frameAt } = await import("../src/anim.js");
const { loadRound } = await import("../src/load.js");
const { CONFIG } = await import("../src/config.js");

const query = new URLSearchParams(location.search);
const BENCH = query.get("bench") === "1";
const ROUND = query.get("round") || "fixture";
const WANT = query.get("figures") || "";
const PLATES = query.get("plates") !== "0";
const HUD = query.get("hud") === "1";
const SPEEDS = [1, 2, 4, 8];

// ------------------------------------------------------------------ the round

let loaded, show;
try {
  loaded = await loadRound("", ROUND);
  show = buildShow(loaded, CONFIG);
} catch (e) {
  complain(`The round "${ROUND}" did not load: ${e.message}`);
  throw e;
}
if (show.castles.length > 4) complain(`The round has ${show.castles.length} lookouts; the board shows the first 4.`);

// -------------------------------------------------------------------- figures
//
// The board's own set is stage.js finalSet (siege/src/figures.js). Two older
// sets, for comparison:
//   c      siege/lab/dir-c.js for the ten visitors and the gatekeeper, units.js for the rest
//   kit    siege/src/units.js alone, with the kit's black, white and pink dither

function labSet(c, units) {
  const has = (id) => Object.hasOwn(c.META || {}, id) || Object.hasOwn(c.SIZE || {}, id);
  return {
    name: "c",
    draw(ctx, sx, sy, b, actor, air, t) {
      const o = { t: WALKING[b.pose] ? b.walkT : t + offsetOf(b.key), flagged: b.flagged, dir: b.dir };
      if (has(b.unit)) c.drawFigure(ctx, sx, sy, b.unit, o); else units.drawUnit(ctx, sx, sy, b.unit, o);
    },
    king(ctx, sx, sy, step, t) { units.drawUnit(ctx, sx, sy, "king", { t }); },
    present(ctx, width, height) { c.present(ctx, width, height); },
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
    present(ctx, width, height, kitPresent) { kitPresent(); },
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

// -------------------------------------------------------------------- stage

const stage = createBoardStage(document.getElementById("stage"), loaded, show, { figures });
const W = stage.width, H = stage.height;
const wrap = document.getElementById("wrap");
const platesBox = document.getElementById("plates");
const hud = document.getElementById("hud");

function fit() {
  const asked = Math.floor(Number(query.get("scale")));
  const k = stage.resize(asked >= 1 ? asked : fitScale(innerWidth, innerHeight, W, H));
  wrap.style.width = `${W * k}px`;
  wrap.style.height = `${H * k}px`;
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

// ------------------------------------------------------- nameplates, readout

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const plates = [];
if (PLATES) {
  stage.board.territories.forEach((tr, i) => {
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
  stage.warm();
  for (let k = 0; k < N; k += 2) stage.draw(at(k)); // first use bakes sprites and stone; that is not the frame's cost
  let sum = 0, worst = 0, bodies = 0;
  for (let k = 0; k < N; k++) {
    const a = performance.now();
    stage.draw(at(k));
    const ms = performance.now() - a;
    sum += ms;
    if (ms > worst) worst = ms;
    bodies += stage.stats().bodies;
  }
  // the same frames without the final pass, to say what the dither costs
  let bare = 0;
  for (let k = 0; k < N; k++) { const a = performance.now(); stage.draw(at(k), { present: false }); bare += performance.now() - a; }
  stage.draw(at(N - 1));
  document.getElementById("bench").textContent =
    `${(sum / N).toFixed(2)} ms a frame, average of ${N} at t = ${from}..${from + 10} (worst ${worst.toFixed(2)}; ${(bare / N).toFixed(2)} without the dither); `
    + `${Math.round(bodies / N)} bodies and ${stage.stats().items} sorted items a frame; figures: ${figures.name}`;
  updatePlates(frameAt(show, at(N - 1)));
} else if (FIXED_T !== null) {
  const frame = stage.draw(FIXED_T);
  updatePlates(frame);
  updateHud(frame, 1, false, HUD);
} else {
  stage.warm();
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
    const frame = stage.draw(t);
    updatePlates(frame);
    updateHud(frame, speed, paused, HUD || now < hudUntil);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
document.body.dataset.ready = "1";
