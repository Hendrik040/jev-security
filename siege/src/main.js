// The Siege, the page: siege/index.html?round=<name>.
//
// The one place with a clock. Once a frame:
//   clock = tick(clock, dt); frame = stage.draw(clock.t) (frameAt inside);
//   controls.update(clock, frame); plates (and the scoreboard when it is open)
//   from scoreModel(frame, ...).
// Everything else answers a press: the bar and the keys (controls.js), the
// latency dial (reresolve: the same recorded answers resolved again with every
// lookout slower or faster; round, show and summary are swapped and everything
// shown after that is from the new round), a click on a figure (the report on
// its visitor, a tab per castle), S for the scoreboard, C for the closing card,
// Escape to close the one on top.
//
// Nothing shown here is made up: the numbers come from the recording or from
// the rules (scoreModel, reportFor, summarise); a fixture lookout carries the
// badge "fixture, not a model" (panel.js); every string from the scenario or
// a recording reaches the page through report.js escapeHtml (renderReport,
// renderNameplate, renderScoreboard, renderClosing) or as textContent.
//
// Switches for checking (query string), besides round=<name>:
//   t=<seconds>|end   start paused at that moment
//   play=1            start playing
//   speed=<n>         start at that speed (one of controls.js SPEEDS)
//   dial=<step>       turn the latency dial to that step at load (0.25 0.5 1 2 4)
//   score=1           open the scoreboard
//   closing=1         open the closing card
//   click=<sx>,<sy>   click that stage pixel once the first frame is drawn
//   click=visitor:<i> | defender:<i>   click the middle of the frontmost visitor
//                     (or defender, scout) drawn in territory i (0..3)
//   tab=<lookout>     with click: then pick that castle's tab
//   jump=<section>    with click: then scroll the report to that step (seen cards code table happened)
//   view=talk         the talk view (talk.js): play and the speeds only, the
//                     round on one small line, no dial, scoreboard, closing
//                     card or report (a click does nothing), the stage fitted
//                     under the bar (talk.js talkFit), and the end card over
//                     the stage when the clock reaches the end (t=end: at once)
//   view=ops          the talk view with the board at the left edge and, in the
//                     black space right of it, a column (ops.js): what is
//                     attacking now, the requests as they come in, and what
//                     every lookout is doing about them
//   bench=1           frames per second over 5 s of play at 1x, at 4x, and at
//                     1x with the dial at 4x slower, from t=30 (at=<seconds>);
//                     written into #bench and body[data-bench]

import { CONFIG } from "./config.js";
import { loadRound } from "./load.js";
import { territoryAt } from "./board.js";
import { warmFigures } from "./figures.js";
import { renderClosing, reportFor } from "./report.js";
import { renderEndCard, talkFit, viewOf } from "./talk.js";
import { attackNow, nowWords, paint } from "./now.js";
import { GAP, isOps, logAt, lookoutAt, lookoutFeed, opsFit, renderLog, renderLookouts } from "./ops.js";
import { PAPER } from "./paper.js";
import { mountDrawer, mountScoreboard, renderNameplate, scoreModel } from "./panel.js";
import { pickAt, nearest, toStage, NEAR } from "./pick.js";
import { LATENCY_STEPS, SPEEDS, apply, attackTimes, createClock, forShow, mountControls, reresolve, seek, tick } from "./controls.js";
import { createBoardStage, dialCaption, fitScale, plateAt, reachedEnd, roundCaption, sideAway } from "./stage.js";

const $ = (id) => document.getElementById(id);
const errBox = $("err");
const complain = (text) => { errBox.textContent += `${errBox.textContent ? "\n" : ""}${text}`; };
addEventListener("error", (e) => { if (!e.error?.shown) complain(`${e.message} (${e.filename}:${e.lineno})`); });
addEventListener("unhandledrejection", (e) => complain(String((e.reason && e.reason.stack) || e.reason)));

const query = new URLSearchParams(location.search);
const ROUND = query.get("round") || "fixture";
const BENCH = query.get("bench") === "1";
const OPS = isOps(query);
const VIEW = OPS ? "talk" : viewOf(query); // the ops view is the talk view with a column
const TALK = VIEW === "talk";
document.body.dataset.view = VIEW;
if (OPS) document.body.dataset.ops = "1";

// The noul bar's two marks, in percent, from the thresholds the rules use.
const percent = (x) => String(Math.round(x * 1e6) / 1e4);
document.documentElement.style.setProperty("--line-unsure", percent(CONFIG.thresholds.unsure));
document.documentElement.style.setProperty("--line-alarm", percent(CONFIG.thresholds.alarm));

// ------------------------------------------------------------------ the round

let loaded;
try {
  loaded = await loadRound("", ROUND, { config: CONFIG });
} catch (e) {
  // Said once, in the middle of the page, and nothing is drawn: no number is shown that the loader did not vouch for.
  document.body.classList.add("failed");
  complain(`The round "${ROUND}" was not played.\n${e.message}`);
  e.shown = true;
  throw e;
}

let dial = 1;
let { round, show, summary } = reresolve(loaded, dial, CONFIG);
const configNow = () => ({ ...CONFIG, latencyScale: dial });
let times = attackTimes(show, loaded.events);
let feed = OPS ? lookoutFeed(round, loaded.answersByModel, dial) : null;

$("round").textContent = roundCaption(loaded.meta);
const notes = [];
for (const gone of loaded.missing || []) notes.push(`${gone.name} has no recording (${gone.file}), so it has no castle.`);
if (show.castles.length > 4) notes.push(`The round has ${show.castles.length} lookouts; the board shows the first 4.`);
if (notes.length > 0) {
  const span = document.createElement("span");
  span.className = "note";
  span.textContent = notes.join(" ");
  $("notes").append(span);
}

// ------------------------------------------------------------------ the stage

warmFigures();
const canvas = $("stage");
const stage = createBoardStage(canvas, loaded, show);
const W = stage.width, H = stage.height;
const box = $("stagebox"), platesBox = $("plates"), top = $("top");

// One plate per castle, over its territory, as panel.js draws it.
const plates = stage.board.territories.map((tr, i) => {
  const el = document.createElement("div");
  el.className = "plate-at";
  el.style.position = "absolute";
  platesBox.append(el);
  return { el, tr, name: () => stage.names[i], shown: null };
});

// The talk view: what is attacking right now, in the black space left of the board.
const nowCard = TALK ? document.createElement("aside") : null;
let nowCtx = null, nowShown = null;
if (nowCard) {
  nowCard.className = "now-card";
  nowCard.innerHTML = '<p class="now-k">attacking now</p><canvas class="now-sprite" width="64" height="44"></canvas>'
    + '<p class="now-name"></p><p class="now-real"></p><p class="now-family"></p>';
  nowCard.hidden = true;
  document.body.append(nowCard);
  nowCtx = nowCard.querySelector("canvas").getContext("2d");
}

// The ops view: a column right of the board with the card above, the request log and the lookouts.
let opsBox = null, opsLog = null, opsLooks = null, opsLogShown = null, opsLooksShown = null;
if (OPS) {
  opsBox = document.createElement("aside");
  opsBox.className = "ops";
  opsBox.innerHTML = '<div class="ops-now"></div>'
    + '<section class="ops-panel ops-log"><p class="ops-k">traffic.log<span>requests as they come in</span></p><div class="ops-lines"></div></section>'
    + '<section class="ops-panel ops-looks"><p class="ops-k">lookouts<span>recorded answers</span></p><div class="ops-rows"></div></section>';
  document.body.append(opsBox);
  opsBox.querySelector(".ops-now").append(nowCard);
  nowCard.hidden = false;
  opsLog = opsBox.querySelector(".ops-lines");
  opsLooks = opsBox.querySelector(".ops-rows");
}

let scale = 1;
function layout() {
  const topH = Math.ceil(top.getBoundingClientRect().height);
  document.body.style.setProperty("--top-h", `${topH}px`);
  // The talk view fits the stage under the bar; the page lets the bar lie over its top edge.
  const roomH = TALK ? Math.max(1, innerHeight - topH) : innerHeight;
  const ops = OPS ? opsFit(innerWidth, roomH, W, H) : null;
  scale = ops ? ops.scale : TALK ? talkFit(innerWidth, roomH, W, H) : fitScale(innerWidth, innerHeight, W, H);
  stage.resize(scale);
  if (TALK) Object.assign(canvas.style, { width: `${W * scale}px`, height: `${H * scale}px` });
  // the ops view: board and column together in the middle, the board on the left
  const left = ops && ops.column > 0 ? Math.max(GAP, Math.floor((innerWidth - W * scale - GAP - ops.column) / 2))
    : Math.floor((innerWidth - W * scale) / 2);
  const topAt = (TALK ? topH : 0) + Math.max(0, Math.floor((roomH - H * scale) / 2));
  Object.assign(box.style, { left: `${left}px`, top: `${topAt}px`, width: `${W * scale}px`, height: `${H * scale}px` });
  box.style.setProperty("--k", String(scale));
  if (opsBox) {
    opsBox.style.display = ops.column > 0 ? "" : "none";
    Object.assign(opsBox.style, { left: `${left + W * scale + GAP}px`, width: `${ops.column}px`, top: `${topAt}px`, height: `${H * scale}px` });
  } else if (nowCard) {
    // centred in the black space left of the board; hidden when that space is too narrow
    const room = left;
    nowCard.style.display = room >= 200 ? "" : "none";
    const width = Math.min(300, room - 32);
    Object.assign(nowCard.style, { left: `${Math.max(16, Math.floor((room - width) / 2))}px`, width: `${width}px`,
      top: `${topAt + Math.floor(H * scale / 2)}px` });
  }
  platesBox.style.transform = `scale(${scale / 2})`;
  // what lies over the stage's top edge, in pixels of the doubled stage
  const cover = Math.max(0, topH - topAt) * (2 / scale);
  for (const p of plates) {
    const at = plateAt(p.tr.plate, cover > 0 ? cover + 6 : 0);
    p.el.style.left = `${at.left}px`;
    p.el.style.top = `${at.top}px`;
  }
}

// ----------------------------------------------------------------- the clock

let clock = createClock(show);
let started = false;
let frame = null, drawnT = null, dirty = true;
const hint = $("hint"), dialNote = $("dialnote");

const bar = mountControls($("bar"), {
  getClock: () => clock,
  getShow: () => show,
  onAction: (action) => { clock = apply(clock, action, times); },
  onLatency: (step) => turnDial(step),
  view: VIEW,
});

// Two more buttons on the bar: the scoreboard and the closing card.
const ctlBar = $("bar").querySelector(".ctl-bar");
const panelGroup = document.createElement("div");
panelGroup.className = "ctl-group ctl-panels";
panelGroup.setAttribute("role", "group");
panelGroup.setAttribute("aria-label", "panels");
const panelButton = (label, hint, onPress) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "ctl-button";
  b.textContent = label;
  b.title = hint;
  b.addEventListener("click", (event) => { if (event.detail > 0) b.blur(); onPress(); });
  panelGroup.append(b);
  return b;
};
const scoreButton = panelButton("scoreboard", "key: S", () => toggleScore());
const closingButton = panelButton("closing card", "key: C", () => toggleClosing());
if (TALK) {
  // The talk view: the round on one small line at the end of the bar, and nothing else.
  const line = document.createElement("span");
  line.className = "talk-round";
  line.textContent = roundCaption(loaded.meta);
  ctlBar.append(line);
  $("caption").style.display = "none";
} else {
  ctlBar.append(panelGroup);
  $("caption").append(ctlBar.querySelector(".ctl-readout"));
}

function turnDial(step) {
  const next = reresolve(loaded, step, CONFIG); // throws: the dial stays where it was
  dial = step;
  ({ round, show, summary } = next);
  clock = forShow(clock, show);
  times = attackTimes(show, loaded.events);
  if (OPS) feed = lookoutFeed(round, loaded.answersByModel, dial);
  stage.setShow(show);
  dirty = true;
  const words = dialCaption(step);
  dialNote.hidden = words === null;
  dialNote.textContent = words ?? "";
  if (picked) showReport(picked.eventId, picked.castle, false);
  if (!closingBox.hidden) fillClosing();
}

// ---------------------------------------------------------------- the panels

const scoreBox = $("score");
const scoreboard = mountScoreboard($("score-table"));
function toggleScore(open = scoreBox.hidden) {
  scoreBox.hidden = !open;
  scoreButton.setAttribute("aria-pressed", open ? "true" : "false");
  dirty = true;
}
$("score-close").addEventListener("click", () => toggleScore(false));

const closingBox = $("closing");
function fillClosing() {
  $("closing-card").innerHTML = renderClosing({ paper: PAPER, summary, meta: loaded.meta, latencyScale: dial, config: CONFIG });
}
function toggleClosing(open = closingBox.hidden) {
  if (open) fillClosing();
  closingBox.hidden = !open;
  closingButton.setAttribute("aria-pressed", open ? "true" : "false");
  if (open) closingBox.scrollTop = 0;
}
$("closing-close").addEventListener("click", () => toggleClosing(false));

// The talk view's end card, over the stage.
const endBox = $("endcard");
function toggleEnd(open) {
  if (open) endBox.innerHTML = renderEndCard({ summary });
  endBox.hidden = !open;
}

// Escape closes the one on top: the closing card, then the report (panel.js
// closes the drawer itself), then the scoreboard. This listener comes before
// the drawer's, so it can keep a press for itself.
document.addEventListener("keydown", (event) => {
  if (TALK) return;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
  if (event.key === "Escape") {
    if (!closingBox.hidden) { toggleClosing(false); event.preventDefault(); }
    else if (drawer.isOpen()) { /* panel.js closes it */ }
    else if (!scoreBox.hidden) { toggleScore(false); event.preventDefault(); }
  } else if ((event.key === "s" || event.key === "S") && !event.repeat) {
    toggleScore();
    event.preventDefault();
  } else if ((event.key === "c" || event.key === "C") && !event.repeat) {
    toggleClosing();
    event.preventDefault();
  }
});

// The report: a tab per castle, the same visitor at each.
const drawerBox = $("drawer");
let picked = null; // { eventId, castle }: the visitor whose report is open, at the castle whose tab is on
const drawer = mountDrawer(drawerBox, {
  config: CONFIG,
  onClose: () => {
    picked = null;
    stage.setMark(null);
    dirty = true;
  },
});

function showReport(eventId, castle, side = true) {
  picked = { eventId, castle };
  const index = stage.names.indexOf(castle);
  if (side) drawerBox.dataset.side = sideAway(index < 0 ? 0 : index);
  drawer.open(reportFor(loaded, castle, eventId, { round, config: configNow() }));
  const head = drawerBox.querySelector(".board-drawer-head");
  const tabs = document.createElement("div");
  tabs.className = "drawer-tabs";
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "the same visitor at each castle");
  for (const name of stage.names) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "drawer-tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", name === castle ? "true" : "false");
    // a castle that had fallen before this visitor came never looked at it
    if (!round.timeline.some((o) => o.model === name && o.eventId === eventId)) {
      tab.dataset.out = "1";
      tab.title = "this castle had fallen before this visitor came";
    }
    tab.textContent = loaded.lookouts.find((lookout) => lookout.name === name)?.label ?? name;
    tab.dataset.lookout = name;
    tab.addEventListener("click", (event) => {
      if (event.detail > 0) tab.blur();
      if (name !== picked?.castle) showReport(eventId, name, false);
    });
    tabs.append(tab);
  }
  head?.prepend(tabs);
  if (head) drawerBox.style.setProperty("--drawer-head", `${head.offsetHeight}px`);
  stage.setMark(picked);
  dirty = true;
}

if (!TALK) canvas.addEventListener("click", (event) => {
  const at = toStage(canvas.getBoundingClientRect(), event.clientX, event.clientY, W, H);
  if (!at) return;
  if (!clock.paused) clock = apply(clock, { type: "toggle" }, times);
  const placed = stage.placedAt(clock.t);
  const castle = stage.names[territoryAt(stage.board, at.sx, at.sy)];
  const hit = pickAt(placed, at.sx, at.sy) ?? nearest(placed, at.sx, at.sy, NEAR, { castle });
  if (hit) showReport(hit.eventId, hit.castle);
});

// ------------------------------------------------------------------ a frame

function updatePanels() {
  const model = scoreModel(frame, loaded, { latencyScale: dial, round, config: CONFIG });
  const rows = new Map(model.rows.map((row) => [row.name, row]));
  for (const p of plates) {
    const row = rows.get(p.name());
    const html = row ? renderNameplate(row) : "";
    if (html !== p.shown) p.el.innerHTML = p.shown = html;
  }
  if (!scoreBox.hidden) scoreboard.update(model, { selected: picked?.castle ?? null, round: roundCaption(loaded.meta) });
}

function render() {
  if (clock.t !== drawnT || dirty) {
    frame = stage.draw(clock.t);
    drawnT = clock.t;
    dirty = false;
    updatePanels();
  }
  bar.update(clock, frame);
  if (nowCard) {
    const now = attackNow(show.events, clock.t);
    if (OPS) nowCard.classList.toggle("empty", !now);
    else nowCard.hidden = !now;
    if (now) {
      if (now.event !== nowShown) {
        nowShown = now.event;
        const w = nowWords(now.event);
        nowCard.querySelector(".now-name").textContent = w.name;
        nowCard.querySelector(".now-real").textContent = w.real;
        nowCard.querySelector(".now-family").textContent = w.wave ? `wave ${w.wave} · ${w.family}` : w.family;
      }
      nowCard.classList.toggle("stale", !now.fresh);
      nowCard.querySelector(".now-k").textContent = now.fresh ? "attacking now" : "last attacker";
      paint(nowCtx, now.event, clock.t);
    }
  }
  if (opsBox) {
    const log = renderLog(logAt(loaded.events, clock.t, 14));
    if (log !== opsLogShown) opsLog.innerHTML = opsLogShown = log;
    const rows = renderLookouts(stage.names.map((name) => {
      const looks = feed[name] ?? [];
      const end = looks.length > 0 ? looks[looks.length - 1].t : 0;
      return {
        label: loaded.lookouts.find((lookout) => lookout.name === name)?.label ?? name,
        fallen: round.castles[name]?.alive === false && clock.t > end,
        at: lookoutAt(looks, clock.t),
      };
    }));
    if (rows !== opsLooksShown) opsLooks.innerHTML = opsLooksShown = rows;
  }
  if (!clock.paused) started = true;
  if (hint.hidden !== started) hint.hidden = started;
}

let last = performance.now(), wasPaused = clock.paused;
function loop(now) {
  const before = clock;
  clock = tick(clock, (now - last) / 1000);
  last = now;
  // played again (a key or the bar may have started the clock since the last frame): the card goes
  if (!closingBox.hidden && wasPaused && !clock.paused) toggleClosing(false);
  if (!endBox.hidden && wasPaused && !clock.paused) toggleEnd(false);
  wasPaused = clock.paused;
  render();
  if (!BENCH && reachedEnd(before, clock)) {
    if (TALK) toggleEnd(true);
    else toggleClosing(true);
  }
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------- start, switches

layout();
addEventListener("resize", layout);
document.fonts?.ready.then(layout);

// A still for checking (any of the switches below): no slides and no fades, so a screenshot shows where things end up.
if (["t", "dial", "score", "closing", "click"].some((name) => query.has(name))) document.body.classList.add("still");

const askedT = query.get("t");
if (askedT !== null) clock = seek(clock, askedT === "end" ? clock.duration : Number(askedT) || 0);
if (clock.t > 0) started = true;
const askedSpeed = Number(query.get("speed"));
if (SPEEDS.includes(askedSpeed)) clock = apply(clock, { type: "speed", speed: askedSpeed });
const askedDial = Number(query.get("dial"));
if (query.has("dial") && LATENCY_STEPS.includes(askedDial) && askedDial !== 1) { turnDial(askedDial); bar.setLatency(askedDial); }
if (query.get("play") === "1") clock = apply(clock, { type: "toggle" });
render();
if (!TALK && query.get("score") === "1") toggleScore(true);
if (!TALK && query.get("closing") === "1") toggleClosing(true);
if (TALK && clock.t >= clock.duration) toggleEnd(true);
render();

const askedClick = TALK ? null : query.get("click");
if (askedClick) {
  let sx = NaN, sy = NaN;
  const who = /^(visitor|defender):([0-3])$/.exec(askedClick);
  if (who) {
    // the frontmost body of that kind in that territory, clicked in the middle of what shows of it
    const castle = stage.names[Number(who[2])];
    const wanted = (a) => (who[1] === "visitor" ? a.role === "visitor" : a.role !== "visitor");
    const found = stage.placed().filter((it) => it.actor.castle === castle && wanted(it.actor)).sort((a, b) => b.sy - a.sy)[0];
    if (found) { sx = found.sx; sy = found.sy - 8; }
    else complain(`click=${askedClick}: nobody of that kind is on the board at t = ${clock.t}.`);
  } else {
    [sx, sy] = askedClick.split(",").map(Number);
  }
  if (Number.isFinite(sx) && Number.isFinite(sy)) {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: rect.left + (sx + 0.5) * scale, clientY: rect.top + (sy + 0.5) * scale, detail: 1 }));
    const tab = query.get("tab");
    if (tab && picked) [...drawerBox.querySelectorAll(".drawer-tab")].find((b) => b.dataset.lookout === tab || b.textContent === tab)?.click();
    const jump = query.get("jump");
    if (jump && picked) [...drawerBox.querySelectorAll(".drawer-jump")].find((b) => b.dataset.jump === jump)?.click();
    render();
  }
}

if (BENCH) {
  // Frames the browser drew, counted over 5 s of real play, three times.
  const out = $("bench");
  const from = Number(query.get("at")) || 30;
  const runs = [["1x", 1, 1], ["4x", 4, 1], ["1x, lookouts 4x slower", 1, 4]];
  const results = [];
  const measure = ([label, speed, step]) => new Promise((done) => {
    if (step !== dial) { turnDial(step); bar.setLatency(step); }
    clock = { ...seek(clock, from), paused: false, speed };
    let frames = 0, work = 0, worst = 0;
    const t0 = performance.now();
    let prev = t0;
    const count = (now) => {
      const a = performance.now();
      clock = tick(clock, (now - prev) / 1000);
      prev = now;
      render();
      const ms = performance.now() - a;
      work += ms;
      if (ms > worst) worst = ms;
      frames++;
      if (now - t0 < 5000) requestAnimationFrame(count);
      else {
        const secs = (now - t0) / 1000;
        results.push(`${label}: ${(frames / secs).toFixed(1)} frames a second (${frames} in ${secs.toFixed(2)} s), page work ${(work / frames).toFixed(2)} ms a frame, worst ${worst.toFixed(1)} ms`);
        done();
      }
    };
    requestAnimationFrame(count);
  });
  (async () => {
    out.textContent = "measuring...";
    for (const run of runs) await measure(run);
    clock = { ...clock, paused: true };
    out.textContent = results.join("\n");
    document.body.dataset.bench = results.join(" | ");
  })();
} else {
  requestAnimationFrame((now) => { last = now; wasPaused = clock.paused; requestAnimationFrame(loop); });
}
document.body.dataset.ready = "1";
