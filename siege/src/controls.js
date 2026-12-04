// The clock and the controls.
//
// The show is a pure function of time (anim.js frameAt). This file owns that
// time: a clock the page ticks once a frame, the buttons and keys that move
// it, and the latency dial, which resolves the same recorded answers again
// with every lookout made slower or faster. Nothing here draws the board and
// nothing here decides an outcome.
//
// A clock is plain data and is never changed in place: every function below
// returns a new one.
//
//   clock = {t, speed, paused, duration}
//     t         seconds into the show, 0..duration
//     speed     one of SPEEDS; show seconds per second of real time
//     paused    true when time stands still
//     duration  show.duration of anim.js buildShow(): the moment the last
//               thing on screen has finished, plus 2 s
//
//   createClock(show)            -> clock at 0, paused, speed 1
//   forShow(clock, show)         -> the same clock on another show (after the dial)
//   tick(clock, dtSeconds)       -> clock, dt * speed later
//   toggle(clock)                -> play or pause; at the end, play again from 0
//   restart(clock)               -> back at 0
//   setSpeed(clock, speed)       -> clock at that speed, when it is one of SPEEDS
//   seek(clock, t)               -> clock at t, held inside the show
//   attackTimes(show, events)    -> [seconds], when each attacker appears, sorted
//   nextAttack(clock, times)     -> clock LEAD_S before the next attack
//   prevAttack(clock, times)     -> clock LEAD_S before this attack or one before it
//   keyAction(key)               -> action or null
//   eventAction(keydownEvent, view) -> action or null: keyAction, minus the key
//                                   presses that belong to a field, a focused
//                                   button or the browser, and minus the
//                                   actions the view has no key for
//   controlSet(view)             -> what the bar of a view is made of and which
//                                   actions its keys may ask for. VIEWS: "full"
//                                   (the page), "talk" (index.html?view=talk:
//                                   play and the speeds, nothing else)
//   apply(clock, action, times)  -> clock
//
//   action = {type: "toggle"} | {type: "next"} | {type: "prev"} | {type: "restart"}
//          | {type: "speed", speed} | {type: "seek", t}
//
//   reresolve(loaded, latencyScale, config) -> {round, show, summary}
//       the latency dial: the rules of sim.js run again on the same recorded
//       answers, with every recorded latency multiplied by latencyScale (one
//       of LATENCY_STEPS). No answer is made up and none is changed; `loaded`
//       is what load.js loadRound() returned and is left as it is.
//
//   formatTime(seconds)          -> "1:04", cut to the whole second
//   readout(clock, frame, show)  -> "wave 2 of 5, 1:04 of 3:20"
//   playLabel(clock)             -> "play" | "pause" | "play again"
//   speedLabel(speed)            -> "2x"
//   latencyLabel(step)           -> "lookouts 4x slower" | "as recorded" | ...
//   dialLabel(step)              -> "4x slower" | "as recorded" | ...: the same
//                                   step for a button under the caption
//                                   "lookouts answer"
//
//   mountControls(element, {getClock, onAction, onLatency, getShow, latencyScale, view})
//       -> {update(clock, frame), setLatency(step), destroy()}
//       the bar, as real buttons, and the keyboard. The only function here
//       that touches a DOM, and it gets the element it works in.
//
// What the bar is made of, which siege/board.css styles by these names:
//
//   div.ctl-bar
//     div.ctl-group.ctl-moves    button.ctl-button .ctl-prev .ctl-play .ctl-next .ctl-restart
//     div.ctl-group.ctl-speeds   span.ctl-caption, then button.ctl-button.ctl-speed x 4
//     div.ctl-group.ctl-dial     span.ctl-caption, then button.ctl-button.ctl-latency x 5
//     span.ctl-readout
//   The speed that is on and the dial's step carry aria-pressed="true".
//
// The bar is built from elements and textContent, never from an HTML string,
// and the only thing of a scenario it shows is a wave: its place in the show
// (a count), or its own label when that is a number. No string from a
// scenario or a recording reaches the page here.

import { buildShow, eventStart } from "./anim.js";
import { CONFIG } from "./config.js";
import { summarise } from "./report.js";
import { isAttack } from "./rules.js";
import { resolve } from "./sim.js";

// Show seconds per second of real time. The keys 1 to 4 pick them in this order.
export const SPEEDS = Object.freeze([0.5, 1, 2, 4]);

// One tick counts at most this much real time. A tab that was in the
// background for a minute comes back with one huge frame; the show must not
// jump a minute for it.
export const MAX_TICK_S = 0.1;

// A jump to an attack lands this long before the attacker appears, so the
// audience sees it arrive.
export const LEAD_S = 0.5;
// While the show runs, time passes between two presses of "previous". An
// attack that began less than this much real time ago counts as the one the
// press before jumped to, so the next press goes on to the one before it.
export const AGAIN_S = 0.6;

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

function durationOf(show) {
  const duration = show?.duration;
  if (!isNumber(duration) || duration < 0) {
    throw new TypeError("controls.js: the clock needs the show buildShow() returned (it has no duration)");
  }
  return duration;
}

const hold = (t, duration) => Math.min(duration, Math.max(0, t));

// ------------------------------------------------------------------ the clock

export function createClock(show) {
  return { t: 0, speed: 1, paused: true, duration: durationOf(show) };
}

// After the latency dial the round is resolved again and the show built
// again. The clock goes on where it was, at its speed, on the new show.
export function forShow(clock, show) {
  const duration = durationOf(show);
  return { ...clock, t: hold(clock.t, duration), duration };
}

export function tick(clock, dtSeconds) {
  if (clock.paused) return { ...clock };
  // NaN, a negative step and anything that is not a number count as no time.
  const dt = typeof dtSeconds === "number" && dtSeconds > 0 ? Math.min(MAX_TICK_S, dtSeconds) : 0;
  const t = clock.t + dt * clock.speed;
  if (t >= clock.duration) return { ...clock, t: clock.duration, paused: true };
  return { ...clock, t };
}

export function toggle(clock) {
  // At the end "play" would stop again at once: play the show again instead.
  if (clock.paused && clock.t >= clock.duration) return { ...clock, t: 0, paused: false };
  return { ...clock, paused: !clock.paused };
}

// Back to the start. A running clock keeps running, a paused one stays paused.
export function restart(clock) {
  return { ...clock, t: 0 };
}

export function setSpeed(clock, speed) {
  return SPEEDS.includes(speed) ? { ...clock, speed } : { ...clock };
}

export function seek(clock, t) {
  if (typeof t !== "number" || Number.isNaN(t)) return { ...clock };
  return { ...clock, t: hold(t, clock.duration) };
}

// ---------------------------------------------------------------- the attacks

// When each attacker of the round appears, earliest first. `events` are the
// scenario's events (loaded.events): they carry the truth label.
export function attackTimes(show, events) {
  const times = [];
  for (const event of events ?? []) {
    if (!isAttack(event?.truth)) continue;
    const start = eventStart(show, event.id);
    if (start !== null) times.push(start);
  }
  return times.sort((a, b) => a - b);
}

// Where a jump to the attack that starts at `start` lands.
const landing = (start, clock) => hold(start - LEAD_S, clock.duration);

export function nextAttack(clock, times) {
  const next = (times ?? []).find((start) => landing(start, clock) > clock.t);
  return next === undefined ? { ...clock } : seek(clock, landing(next, clock));
}

// Back to the last attack whose landing point lies behind the clock.
//
// Standing still, "behind" is exact: anywhere inside an attack the press goes
// to that attack's landing point, and on a landing point to the one before.
// Attackers that appear at the same moment are one stop.
//
// Running, the clock has moved on since the last press, and may have passed
// the landing point of the next attack already (17 of the 71 gaps between the
// fixture's attacks are under half a second). Taking "the attack the clock is
// at" would then send every press to the same spot. So a landing point counts
// as behind the clock only when the clock passed it more than AGAIN_S of real
// time ago: each press lands at least that far back, and pressed again within
// that time gets further back. What it passes over on the way are attacks that
// began within those AGAIN_S; paused, every attack is a stop.
export function prevAttack(clock, times) {
  const list = times ?? [];
  if (list.length === 0) return { ...clock };
  const behind = clock.t - (clock.paused ? 0 : AGAIN_S * clock.speed);
  let target = null;
  for (const start of list) {
    const at = landing(start, clock);
    if (at < behind) target = target === null ? at : Math.max(target, at);
  }
  if (target === null) {
    // Nothing that far back. The first attack again when the clock is past
    // its landing point; before it there is nowhere to go.
    const first = Math.min(...list.map((start) => landing(start, clock)));
    if (first >= clock.t) return { ...clock };
    target = first;
  }
  return seek(clock, target);
}

// ------------------------------------------------------------------- the keys

const KEYS = new Map([
  [" ", { type: "toggle" }],
  ["Spacebar", { type: "toggle" }],
  ["ArrowRight", { type: "next" }],
  ["ArrowLeft", { type: "prev" }],
  ["r", { type: "restart" }],
  ["R", { type: "restart" }],
  ...SPEEDS.map((speed, index) => [String(index + 1), { type: "speed", speed }]),
]);

// The views of the page and what each one's bar and keys have.
export const VIEWS = Object.freeze(["full", "talk"]);
const CONTROL_SETS = {
  full: { moves: ["prev", "play", "next", "restart"], speeds: true, dial: true, readout: true, keys: ["toggle", "next", "prev", "restart", "speed"] },
  // In a talk, embedded in a slide: play and pause, and the speeds.
  talk: { moves: ["play"], speeds: true, dial: false, readout: false, keys: ["toggle", "speed"] },
};

export function controlSet(view = "full") {
  if (!VIEWS.includes(view)) throw new RangeError(`controls.js: ${String(view)} is not a view of the page (${VIEWS.join(", ")})`);
  const set = CONTROL_SETS[view];
  return { ...set, moves: [...set.moves], keys: [...set.keys] };
}

export function keyAction(key) {
  const action = typeof key === "string" ? KEYS.get(key) : undefined;
  return action ? { ...action } : null;
}

const tagOf = (target) => (typeof target?.tagName === "string" ? target.tagName.toUpperCase() : "");
// Somewhere a key press is typing.
const typesInto = (target) =>
  ["INPUT", "TEXTAREA", "SELECT"].includes(tagOf(target)) || target?.isContentEditable === true;
// Something that space presses when it has the focus.
const pressedBySpace = (target) => ["BUTTON", "A", "SUMMARY"].includes(tagOf(target));

// What a keydown on the page means for the show, or null when the key press
// is not ours: typed into a field, held with ctrl, cmd or alt (cmd+R reloads
// the page), already handled by something else, or space on a focused button,
// which presses that button.
export function eventAction(event, view = "full") {
  if (!event || event.defaultPrevented || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (typesInto(event.target)) return null;
  const action = keyAction(event.key);
  if (action === null) return null;
  if (action.type === "toggle" && pressedBySpace(event.target)) return null;
  if (!controlSet(view).keys.includes(action.type)) return null;
  return action;
}

export function apply(clock, action, times = []) {
  switch (action?.type) {
    case "toggle":
      return toggle(clock);
    case "restart":
      return restart(clock);
    case "next":
      return nextAttack(clock, times);
    case "prev":
      return prevAttack(clock, times);
    case "speed":
      return setSpeed(clock, action.speed);
    case "seek":
      return seek(clock, action.t);
    default:
      return { ...clock };
  }
}

// ----------------------------------------------------------- the latency dial

// What the dial multiplies every recorded latency by. 1 is the recording.
export const LATENCY_STEPS = Object.freeze([0.25, 0.5, 1, 2, 4]);

function checkStep(step) {
  if (!LATENCY_STEPS.includes(step)) {
    throw new RangeError(`controls.js: ${String(step)} is not a step of the latency dial (${LATENCY_STEPS.join(", ")})`);
  }
}

// The round played again with the lookouts slower or faster. Same events,
// same recorded answers, same rules; only config.latencyScale differs. The
// recording side of the summary (median latency, cost per look) is measured
// from the recording and does not move with the dial.
export function reresolve(loaded, latencyScale, config = CONFIG) {
  checkStep(latencyScale);
  const stage = { ...config, latencyScale };
  const round = resolve(loaded.events, loaded.answersByModel, stage);
  const show = buildShow(
    { events: loaded.events, answersByModel: loaded.answersByModel, round, lookouts: loaded.lookouts },
    stage,
  );
  const summary = summarise(loaded, { round });
  return { round, show, summary };
}

// ------------------------------------------------------------------ the words

// Minutes and seconds of show time. Cut to the whole second, never rounded
// up: 59.999 s is "0:59", the minute has not been reached.
export function formatTime(seconds) {
  const whole = isNumber(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

// "wave 2 of 5, 1:04 of 3:20". The wave is the frame's (anim.js frameAt) and
// is given as its place among the show's waves, which is a count and holds
// whatever the scenario calls its waves. Without the show there is no "of";
// without a frame there is no wave. A wave label that is not a number is
// never written out.
export function readout(clock, frame, show) {
  const time = `${formatTime(clock.t)} of ${formatTime(clock.duration)}`;
  if (frame === null || frame === undefined) return time;
  const wave = frame.wave;
  if (wave === null || wave === undefined) return `before the first wave, ${time}`;
  const waves = Array.isArray(show?.waves) ? show.waves : [];
  const place = waves.findIndex((entry) => entry?.wave === wave);
  if (place >= 0) return `wave ${place + 1} of ${waves.length}, ${time}`;
  return isNumber(wave) ? `wave ${wave}, ${time}` : time;
}

export function playLabel(clock) {
  if (!clock.paused) return "pause";
  return clock.t >= clock.duration ? "play again" : "play";
}

export function speedLabel(speed) {
  if (!SPEEDS.includes(speed)) throw new RangeError(`controls.js: ${String(speed)} is not a speed of the show`);
  return `${speed}x`;
}

// A latency scale of 4 makes every lookout four times slower, 0.25 four
// times faster.
export function latencyLabel(step) {
  checkStep(step);
  if (step === 1) return "as recorded";
  return step > 1 ? `lookouts ${step}x slower` : `lookouts ${1 / step}x faster`;
}

// What a button of the dial says on the bar, where the caption before the
// buttons reads "lookouts answer".
export const DIAL_CAPTION = "lookouts answer";
export function dialLabel(step) {
  checkStep(step);
  if (step === 1) return "as recorded";
  return step > 1 ? `${step}x slower` : `${1 / step}x faster`;
}

// -------------------------------------------------------------------- the bar

const KEY_HINTS = Object.freeze({
  toggle: "key: space",
  restart: "key: R",
  prev: "key: left arrow",
  next: "key: right arrow",
});

// Holding a key down repeats it. Jumping on through the attacks that way is
// fine; play, start again and the speeds act once per press.
const repeats = (action) => action.type === "next" || action.type === "prev";

// The bar inside `element`, and the keyboard of its document.
//
//   getClock()         the clock as it is now; read after every press so the
//                      bar is right even when the page draws nothing
//   onAction(action)   a button or a key asked for this; the page answers
//                      with clock = apply(clock, action, times)
//   onLatency(step)    the dial was turned to this step of LATENCY_STEPS; the
//                      page answers with reresolve(loaded, step). When it
//                      throws, the dial stays where it was.
//   getShow()          optional: the show, for "of 5" in the readout
//   latencyScale       optional: where the dial stands at first (default 1)
//
//   update(clock, frame)   call once a frame; writes only what changed. A
//                          frame left out keeps the wave of the last one.
//   setLatency(step)       show the dial at this step without calling onLatency
//   destroy()              take the bar and the key listener away
export function mountControls(element, { getClock, onAction, onLatency, getShow, latencyScale = 1, view = "full" } = {}) {
  const parts = controlSet(view);
  const doc = element.ownerDocument;
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const group = (className, name) => {
    const node = make("div", `ctl-group ${className}`);
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", name);
    return node;
  };
  // A click with the mouse leaves the focus on the button, and the next space
  // would press it again instead of pausing the show. So a mouse click gives
  // the focus back; a button reached with the tab key keeps it.
  const button = (className, label, hint, onPress) => {
    const node = make("button", `ctl-button ${className}`, label);
    node.type = "button";
    if (hint) node.title = hint;
    node.addEventListener("click", (event) => {
      if (event.detail > 0) node.blur();
      onPress();
    });
    return node;
  };

  let lastFrame = null;
  let dial = LATENCY_STEPS.includes(latencyScale) ? latencyScale : 1;

  const written = new Map();
  const write = (node, text) => {
    if (written.get(node) === text) return;
    written.set(node, text);
    node.textContent = text;
  };
  const press = (node, on) => {
    const value = on ? "true" : "false";
    if (node.getAttribute("aria-pressed") !== value) node.setAttribute("aria-pressed", value);
  };

  function update(clock, frame) {
    if (frame !== undefined) lastFrame = frame;
    if (!clock) return;
    write(play, playLabel(clock));
    for (const [speed, node] of speedButtons) press(node, clock.speed === speed);
    if (parts.readout) write(time, readout(clock, lastFrame, getShow?.()));
  }
  const refresh = () => update(getClock?.());
  const act = (action) => {
    onAction?.(action);
    refresh();
  };
  const paintDial = () => {
    for (const [step, node] of dialButtons) press(node, step === dial);
  };
  const turn = (step) => {
    if (step === dial) return;
    onLatency?.(step);
    dial = step;
    paintDial();
    refresh();
  };

  const bar = make("div", "ctl-bar");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "show controls");

  const moves = group("ctl-moves", "play and jump");
  const play = button("ctl-play", "play", KEY_HINTS.toggle, () => act({ type: "toggle" }));
  const moveButtons = {
    prev: () => button("ctl-prev", "previous attack", KEY_HINTS.prev, () => act({ type: "prev" })),
    play: () => play,
    next: () => button("ctl-next", "next attack", KEY_HINTS.next, () => act({ type: "next" })),
    restart: () => button("ctl-restart", "start again", KEY_HINTS.restart, () => act({ type: "restart" })),
  };
  moves.append(...parts.moves.map((name) => moveButtons[name]()));

  const speeds = group("ctl-speeds", "show speed");
  speeds.append(make("span", "ctl-caption", "show speed"));
  const speedButtons = SPEEDS.map((speed, index) => {
    const node = button("ctl-speed", speedLabel(speed), `key: ${index + 1}`, () => act({ type: "speed", speed }));
    node.dataset.speed = String(speed);
    speeds.append(node);
    return [speed, node];
  });

  // The caption says what the dial turns; a button says how far. Its full
  // name ("lookouts 4x slower") is kept for whoever cannot see the caption.
  const dials = group("ctl-dial", "how fast the lookouts answer");
  dials.append(make("span", "ctl-caption", DIAL_CAPTION));
  const dialButtons = (parts.dial ? LATENCY_STEPS : []).map((step) => {
    const node = button("ctl-latency", dialLabel(step), "", () => turn(step));
    node.setAttribute("aria-label", latencyLabel(step));
    node.dataset.step = String(step);
    dials.append(node);
    return [step, node];
  });

  const time = make("span", "ctl-readout");

  bar.append(moves, ...(parts.speeds ? [speeds] : []), ...(parts.dial ? [dials] : []), ...(parts.readout ? [time] : []));
  element.append(bar);
  paintDial();
  refresh();

  const onKey = (event) => {
    const action = eventAction(event, view);
    if (action === null) return;
    // Ours: space must not scroll the page, an arrow must not move it.
    event.preventDefault();
    if (event.repeat && !repeats(action)) return;
    act(action);
  };
  doc.addEventListener("keydown", onKey);

  return {
    update,
    setLatency(step) {
      checkStep(step);
      dial = step;
      paintDial();
    },
    destroy() {
      doc.removeEventListener("keydown", onKey);
      bar.remove();
    },
  };
}
