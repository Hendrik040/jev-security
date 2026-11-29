import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/config.js";
import { NON_ATTACKS } from "../src/rules.js";
import { resolve } from "../src/sim.js";
import { buildRound } from "../src/load.js";
import { buildShow, frameAt } from "../src/anim.js";
import { summarise } from "../src/report.js";
import {
  LATENCY_STEPS,
  AGAIN_S,
  LEAD_S,
  MAX_TICK_S,
  SPEEDS,
  apply,
  attackTimes,
  createClock,
  dialLabel,
  eventAction,
  forShow,
  formatTime,
  keyAction,
  latencyLabel,
  mountControls,
  nextAttack,
  playLabel,
  prevAttack,
  readout,
  reresolve,
  restart,
  seek,
  setSpeed,
  speedLabel,
  tick,
  toggle,
} from "../src/controls.js";

// The clock and the keys are tested on the fixture round, loaded from disk the
// way the page loads it. Its four lookouts are fakes ("fixture, not a model"):
// nothing here says anything about a model.

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(resolvePath(REPO, ...parts), "utf8");

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

const loadFixture = async () => {
  const meta = JSON.parse(read("recordings", "fixture", "meta.json"));
  const scenarioText = read("scenarios", "siege-v1.jsonl");
  const questions = JSON.parse(read("recordings", "fixture", "questions.json"));
  const recordings = {};
  for (const model of meta.models) recordings[model.file] = read("recordings", "fixture", model.file);
  return buildRound(meta, scenarioText, recordings, CONFIG, questions);
};

const loaded = deepFreeze(await loadFixture());
const show = deepFreeze(buildShow(loaded, CONFIG));

// A clock that is running, frozen so that a function which changed it in
// place would throw.
const playing = (over = {}) => Object.freeze({ ...createClock(show), paused: false, ...over });
const paused = (over = {}) => Object.freeze({ ...createClock(show), ...over });

// ------------------------------------------------------------------ the clock

test("the speeds are half, one, two and four times", () => {
  assert.deepEqual([...SPEEDS], [0.5, 1, 2, 4]);
  assert.ok(Object.isFrozen(SPEEDS));
});

test("a new clock stands at the start, paused, at speed 1, with the show's duration", () => {
  const clock = createClock(show);
  assert.deepEqual(clock, { t: 0, speed: 1, paused: true, duration: show.duration });
  // The show ends after its last visitor has appeared, not before.
  assert.ok(clock.duration > show.events[show.events.length - 1].t);
});

test("a clock cannot be made from something that is not a show", () => {
  assert.throws(() => createClock({}), TypeError);
  assert.throws(() => createClock({ duration: Number.NaN }), TypeError);
  assert.throws(() => createClock({ duration: -1 }), TypeError);
  assert.throws(() => createClock(null), TypeError);
});

test("a paused clock does not move", () => {
  const clock = paused({ t: 12 });
  const after = tick(clock, 0.05);
  assert.deepEqual(after, clock);
  assert.notEqual(after, clock);
});

test("a running clock moves by the time passed times its speed, and tick returns a new clock", () => {
  const clock = playing({ t: 10, speed: 2 });
  const after = tick(clock, 0.05);
  assert.equal(after.t, 10 + 0.05 * 2);
  assert.equal(after.paused, false);
  assert.equal(after.speed, 2);
  assert.equal(after.duration, show.duration);
  assert.notEqual(after, clock);
  assert.equal(clock.t, 10);
});

test("one tick never counts more than a tenth of a second of real time", () => {
  assert.equal(MAX_TICK_S, 0.1);
  // A background tab coming back after a minute.
  assert.equal(tick(playing({ t: 10 }), 60).t, 10 + 0.1);
  assert.equal(tick(playing({ t: 10, speed: 4 }), 60).t, 10 + 0.1 * 4);
  assert.equal(tick(playing({ t: 10 }), Number.POSITIVE_INFINITY).t, 10 + 0.1);
});

test("a negative or broken time step moves nothing and stops nothing", () => {
  for (const dt of [-5, -0.001, 0, Number.NaN, undefined, null, "0.05", Number.NEGATIVE_INFINITY]) {
    const after = tick(playing({ t: 10 }), dt);
    assert.equal(after.t, 10, `dt ${String(dt)}`);
    assert.equal(after.paused, false, `dt ${String(dt)}`);
  }
});

test("the clock stops at the end of the show and pauses itself", () => {
  const nearEnd = playing({ t: show.duration - 0.03 });
  const ended = tick(nearEnd, 0.05);
  assert.equal(ended.t, show.duration);
  assert.equal(ended.paused, true);
  // And it stays there.
  assert.deepEqual(tick(ended, 0.05), ended);
});

test("played through at 4x the fixture show ends exactly at its duration", () => {
  let clock = setSpeed(toggle(createClock(show)), 4);
  let ticks = 0;
  let before = clock.t;
  while (!clock.paused) {
    clock = tick(clock, 1 / 60);
    assert.ok(clock.t >= before, "the clock never runs backwards");
    assert.ok(clock.t <= show.duration, "the clock never passes the end");
    before = clock.t;
    ticks += 1;
    assert.ok(ticks < 100000, "the show ends");
  }
  assert.equal(clock.t, show.duration);
  // About duration / 4 seconds of real time at 60 frames a second.
  assert.ok(Math.abs(ticks - (show.duration / 4) * 60) <= 2, `${ticks} ticks`);
});

test("toggle starts and stops the clock", () => {
  const clock = paused({ t: 30 });
  const running = toggle(clock);
  assert.deepEqual(running, { ...clock, paused: false });
  assert.deepEqual(toggle(running), { ...clock });
});

test("toggle at the end of the show plays it again from the start", () => {
  const ended = tick(playing({ t: show.duration - 0.01, speed: 2 }), 0.1);
  assert.equal(ended.paused, true);
  assert.deepEqual(toggle(ended), { t: 0, speed: 2, paused: false, duration: show.duration });
});

test("restart goes back to the start and keeps the speed and whether it is running", () => {
  assert.deepEqual(restart(playing({ t: 40, speed: 4 })), { t: 0, speed: 4, paused: false, duration: show.duration });
  assert.deepEqual(restart(paused({ t: 40, speed: 0.5 })), { t: 0, speed: 0.5, paused: true, duration: show.duration });
});

test("setSpeed takes the four speeds and nothing else", () => {
  const clock = playing({ t: 40 });
  for (const speed of SPEEDS) {
    assert.deepEqual(setSpeed(clock, speed), { ...clock, speed });
  }
  for (const other of [3, 0, -1, 8, "2", Number.NaN, undefined, null]) {
    assert.deepEqual(setSpeed(clock, other), { ...clock }, `speed ${String(other)}`);
  }
});

test("seek jumps to a moment of the show, never outside it", () => {
  const clock = playing({ t: 40, speed: 2 });
  assert.deepEqual(seek(clock, 61.5), { ...clock, t: 61.5 });
  assert.equal(seek(clock, -3).t, 0);
  assert.equal(seek(clock, show.duration + 100).t, show.duration);
  assert.equal(seek(clock, Number.POSITIVE_INFINITY).t, show.duration);
  for (const other of [Number.NaN, undefined, null, "12"]) {
    assert.equal(seek(clock, other).t, 40, `t ${String(other)}`);
  }
  assert.equal(seek(paused({ t: 40 }), 61.5).paused, true);
});

test("forShow keeps the moment, the speed and the state for a show resolved again", () => {
  const clock = playing({ t: 40, speed: 2 });
  assert.deepEqual(forShow(clock, show), { ...clock });
  // A shorter show: the clock is held inside it.
  const shorter = { ...show, duration: 30 };
  assert.deepEqual(forShow(clock, shorter), { t: 30, speed: 2, paused: false, duration: 30 });
  assert.throws(() => forShow(clock, {}), TypeError);
});

// ------------------------------------------------------------ the attacks

const attackEvents = loaded.events.filter((event) => !NON_ATTACKS.includes(event.truth));

test("attackTimes gives the start of every attacker of the round, in time order", () => {
  const times = attackTimes(show, loaded.events);
  assert.equal(times.length, attackEvents.length);
  assert.equal(times.length, 72);
  assert.deepEqual(
    times,
    attackEvents.map((event) => event.t).sort((a, b) => a - b),
  );
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] >= times[i - 1]);
  // No harmless visitor is in the list.
  const harmless = new Set(loaded.events.filter((event) => NON_ATTACKS.includes(event.truth)).map((event) => event.t));
  const attackT = new Set(attackEvents.map((event) => event.t));
  for (const t of harmless) if (!attackT.has(t)) assert.ok(!times.includes(t));
});

test("attackTimes sorts whatever order the events come in and leaves out events the show does not have", () => {
  const reversed = [...loaded.events].reverse();
  assert.deepEqual(attackTimes(show, reversed), attackTimes(show, loaded.events));
  const stranger = { id: "e9999", wave: 1, t: 1, truth: "ram" };
  assert.deepEqual(attackTimes(show, [stranger, ...loaded.events]), attackTimes(show, loaded.events));
  assert.deepEqual(attackTimes(show, []), []);
});

const times = attackTimes(show, loaded.events);

test("next attack goes to half a second before the next attacker appears", () => {
  assert.equal(LEAD_S, 0.5);
  const clock = nextAttack(createClock(show), times);
  assert.equal(clock.t, times[0] - 0.5);
  assert.equal(clock.paused, true);
  assert.equal(clock.speed, 1);
  // The attacker is not on the board yet, half a second later it is.
  const eventId = attackEvents.find((event) => event.t === times[0]).id;
  const onBoard = (t) => frameAt(show, t).actors.some((actor) => actor.eventId === eventId && actor.role === "visitor");
  assert.equal(onBoard(clock.t), false);
  assert.equal(onBoard(clock.t + 0.5), true);
});

test("pressing next again and again visits every attack once, in order, and then stays", () => {
  let clock = createClock(show);
  const visited = [];
  for (let i = 0; i < times.length; i += 1) {
    clock = nextAttack(clock, times);
    visited.push(clock.t);
  }
  assert.equal(visited.length, 72);
  assert.deepEqual(
    visited,
    times.map((t) => t - 0.5),
  );
  assert.deepEqual(nextAttack(clock, times), clock);
});

test("pressing previous again and again walks the same attacks back", () => {
  let clock = seek(createClock(show), times[times.length - 1] - 0.5);
  const visited = [];
  for (let i = 0; i < times.length - 1; i += 1) {
    clock = prevAttack(clock, times);
    visited.push(clock.t);
  }
  assert.deepEqual(
    visited,
    times
      .slice(0, -1)
      .map((t) => t - 0.5)
      .reverse(),
  );
  // Before the first attack there is nothing to go back to.
  assert.deepEqual(prevAttack(clock, times), clock);
  assert.deepEqual(prevAttack(createClock(show), times), createClock(show));
});

test("previous while the show stands still: back to the start of this attack, pressed again the one before", () => {
  // An attack more than a second from its neighbours, so neither comes into it.
  const i = times.findIndex((t, index) => index > 0 && t - times[index - 1] > 1 && times[index + 1] - t > 1);
  assert.ok(i > 0, "the fixture round has such an attack");
  const at = (t) => paused({ t });
  // Anywhere after its landing point: this attack again, from its landing point.
  assert.equal(prevAttack(at(times[i] + 0.2), times).t, times[i] - 0.5);
  assert.equal(prevAttack(at(times[i] - 0.2), times).t, times[i] - 0.5);
  assert.equal(prevAttack(at(times[i] - 0.5 + 0.001), times).t, times[i] - 0.5);
  // On the landing point itself: the attack before it.
  assert.equal(prevAttack(at(times[i] - 0.5), times).t, times[i - 1] - 0.5);
  assert.equal(prevAttack(at(times[i] - 0.5), times).paused, true);
});

test("previous while the show runs allows for the time between two presses", () => {
  assert.equal(AGAIN_S, 0.6);
  // An attack with quiet before and after it, so no other attack comes into it.
  const i = times.findIndex(
    (t, index) => index > 0 && index < times.length - 1 && times[index + 1] - t > 3 && t - times[index - 1] > 3,
  );
  assert.ok(i > 0, "the fixture round has such an attack");
  const landed = times[i] - 0.5;
  const before = times[i - 1] - 0.5;
  // Just jumped here and pressed again within 0.6 s: the attack before.
  assert.equal(prevAttack(playing({ t: landed }), times).t, before);
  assert.equal(prevAttack(playing({ t: landed + 0.3 }), times).t, before);
  assert.equal(prevAttack(playing({ t: landed + 0.6 }), times).t, before);
  // Later than that: this attack again.
  assert.equal(prevAttack(playing({ t: landed + 0.61 }), times).t, landed);
  assert.equal(prevAttack(playing({ t: landed + 2 }), times).t, landed);
  assert.equal(prevAttack(playing({ t: landed + 2 }), times).paused, false);
  // The 0.6 s are real time: at 4x they are 2.4 s of the show, at half speed 0.3 s.
  assert.equal(prevAttack(playing({ t: landed + 2.4, speed: 4 }), times).t, before);
  assert.equal(prevAttack(playing({ t: landed + 2.41, speed: 4 }), times).t, landed);
  assert.equal(prevAttack(playing({ t: landed + 0.3, speed: 0.5 }), times).t, before);
  assert.equal(prevAttack(playing({ t: landed + 0.31, speed: 0.5 }), times).t, landed);
});

// The show runs on between two presses of "previous". Each press must still
// get further back, whatever the speed and however close the attacks are.
const walkBack = (speed, everyS, frameS = 1 / 60) => {
  let clock = playing({ t: show.duration - 0.01, speed });
  const stops = [];
  for (let presses = 0; presses < times.length + 5; presses += 1) {
    clock = prevAttack(clock, times);
    stops.push(clock.t);
    if (clock.t === times[0] - 0.5) break;
    for (let passed = 0; passed < everyS - 1e-9; passed += frameS) clock = tick(clock, Math.min(frameS, everyS - passed));
  }
  return stops;
};

test("pressing previous again and again while the show runs is never held on one attack", () => {
  // The case from the review: playing at 1x, 0.3 s after the jump the clock has
  // run past the landing point of the next attack, 0.286 s later.
  const stuck = times.findIndex((t, index) => index > 0 && times[index + 1] - t < 0.3 && t - times[index - 1] > 0.6);
  assert.ok(stuck > 0, "the fixture round has attacks less than 0.3 s apart");
  let clock = playing({ t: times[stuck] - 0.5 });
  for (let i = 0; i < 3; i += 1) clock = tick(clock, 0.1);
  assert.ok(clock.t >= times[stuck + 1] - 0.5, "the clock has reached the next landing point");
  assert.equal(prevAttack(clock, times).t, times[stuck - 1] - 0.5);

  for (const speed of SPEEDS) {
    for (const everyS of [0.2, 0.3, 0.5]) {
      const stops = walkBack(speed, everyS);
      const what = `${speed}x, a press every ${everyS} s`;
      assert.equal(stops[stops.length - 1], times[0] - 0.5, `${what}: reaches the first attack`);
      for (let i = 1; i < stops.length; i += 1) {
        assert.ok(stops[i] < stops[i - 1], `${what}: press ${i + 1} went back from ${stops[i - 1]} to ${stops[i]}`);
      }
      // Every stop is the landing point of an attack.
      for (const stop of stops) assert.ok(times.some((t) => t - 0.5 === stop), `${what}: ${stop} is a landing point`);
    }
  }
  // A held key repeats about every 33 ms.
  for (const speed of [1, 4]) {
    const stops = walkBack(speed, 0.033, 0.033);
    assert.equal(stops[stops.length - 1], times[0] - 0.5, `held key at ${speed}x`);
    for (let i = 1; i < stops.length; i += 1) assert.ok(stops[i] < stops[i - 1], `held key at ${speed}x, press ${i + 1}`);
  }
});

test("at 1x with a press every 0.3 s no attack is passed over unless it began in those 0.6 s", () => {
  const stops = walkBack(1, 0.3);
  assert.equal(stops[stops.length - 1], times[0] - 0.5);
  assert.ok(stops.length > 40, `${stops.length} stops`);
  for (let i = 1; i < stops.length; i += 1) {
    const between = times.map((t) => t - 0.5).filter((landing) => landing > stops[i] && landing < stops[i - 1]);
    // What lies between two stops landed within the 0.6 s before the press.
    for (const landing of between) assert.ok(landing >= stops[i - 1] + 0.3 - 0.6 - 1e-9, `${landing} was passed over`);
  }
});

test("previous shortly after the first attack began plays the first attack again", () => {
  // Nothing lies before it, so the 0.6 s do not send the press nowhere.
  assert.equal(prevAttack(playing({ t: times[0] - 0.5 + 0.2 }), times).t, times[0] - 0.5);
  assert.equal(prevAttack(playing({ t: times[0] + 1, speed: 4 }), times).t, times[0] - 0.5);
  // Before it there is nothing to go back to, running or not.
  assert.deepEqual(prevAttack(playing({ t: times[0] - 0.6 }), times), playing({ t: times[0] - 0.6 }));
});

test("previous just after the first attack replays the first attack", () => {
  assert.equal(prevAttack(playing({ t: times[0] + 0.3 }), times).t, times[0] - 0.5);
});

test("next and previous hold on a round without attacks, and never leave the show", () => {
  const clock = playing({ t: 20 });
  assert.deepEqual(nextAttack(clock, []), { ...clock });
  assert.deepEqual(prevAttack(clock, []), { ...clock });
  // An attack in the first half second: the clock goes to the start, not before it.
  assert.equal(nextAttack(playing({ t: 0 }), [0.2, 9]).t, 9 - 0.5);
  assert.equal(prevAttack(playing({ t: 5 }), [0.2, 9]).t, 0);
  // Two attackers at the same moment are one stop.
  const twins = [5, 5, 12];
  assert.equal(nextAttack(paused({ t: 4.5 }), twins).t, 11.5);
  assert.equal(prevAttack(paused({ t: 11.5 }), twins).t, 4.5);
});

// ----------------------------------------------------------------- the keys

test("keyAction names what each key does", () => {
  assert.deepEqual(keyAction(" "), { type: "toggle" });
  assert.deepEqual(keyAction("Spacebar"), { type: "toggle" });
  assert.deepEqual(keyAction("ArrowRight"), { type: "next" });
  assert.deepEqual(keyAction("ArrowLeft"), { type: "prev" });
  assert.deepEqual(keyAction("1"), { type: "speed", speed: 0.5 });
  assert.deepEqual(keyAction("2"), { type: "speed", speed: 1 });
  assert.deepEqual(keyAction("3"), { type: "speed", speed: 2 });
  assert.deepEqual(keyAction("4"), { type: "speed", speed: 4 });
  assert.deepEqual(keyAction("r"), { type: "restart" });
  assert.deepEqual(keyAction("R"), { type: "restart" });
});

test("every other key does nothing", () => {
  for (const key of ["a", "Enter", "0", "5", "ArrowUp", "ArrowDown", "Escape", "Tab", "", "  ", "12", undefined, null, 1, "toString"]) {
    assert.equal(keyAction(key), null, `key ${String(key)}`);
  }
});

test("apply carries out an action on the clock", () => {
  const clock = paused({ t: 20, speed: 2 });
  assert.deepEqual(apply(clock, { type: "toggle" }, times), toggle(clock));
  assert.deepEqual(apply(clock, { type: "restart" }, times), restart(clock));
  assert.deepEqual(apply(clock, { type: "next" }, times), nextAttack(clock, times));
  assert.deepEqual(apply(clock, { type: "prev" }, times), prevAttack(clock, times));
  assert.deepEqual(apply(clock, { type: "speed", speed: 4 }, times), setSpeed(clock, 4));
  assert.deepEqual(apply(clock, { type: "seek", t: 33 }, times), seek(clock, 33));
  assert.notDeepEqual(apply(clock, { type: "next" }, times), clock);
});

test("apply leaves the clock as it is for no action or one it does not know", () => {
  const clock = paused({ t: 20, speed: 2 });
  for (const action of [null, undefined, {}, { type: "explode" }, { type: "speed", speed: 3 }, "toggle"]) {
    const after = apply(clock, action, times);
    assert.deepEqual(after, { ...clock });
    assert.notEqual(after, clock);
  }
  // Without a list of attacks next and previous have nowhere to go.
  assert.deepEqual(apply(clock, { type: "next" }), { ...clock });
  assert.deepEqual(apply(clock, { type: "prev" }), { ...clock });
});

test("a run from the keyboard: play, faster, next attack, back, pause, start again", () => {
  const press = (clock, key) => apply(clock, keyAction(key), times);
  let clock = createClock(show);
  clock = press(clock, " ");
  assert.equal(clock.paused, false);
  clock = press(clock, "4");
  assert.equal(clock.speed, 4);
  clock = tick(clock, 0.05);
  assert.equal(clock.t, 0.05 * 4);
  clock = press(clock, "ArrowRight");
  assert.equal(clock.t, times[0] - 0.5);
  clock = press(clock, "ArrowRight");
  assert.equal(clock.t, times[1] - 0.5);
  clock = press(clock, "ArrowLeft");
  assert.equal(clock.t, times[0] - 0.5);
  clock = press(clock, "x");
  assert.equal(clock.t, times[0] - 0.5);
  clock = press(clock, "Spacebar");
  assert.equal(clock.paused, true);
  clock = press(clock, "R");
  assert.deepEqual(clock, { t: 0, speed: 4, paused: true, duration: show.duration });
});

// What the page's keydown listener asks: is this key press one of ours?
const keydown = (key, over = {}) => ({ key, target: { tagName: "BODY" }, ...over });

test("a key pressed on the page is an action", () => {
  assert.deepEqual(eventAction(keydown(" ")), { type: "toggle" });
  assert.deepEqual(eventAction(keydown("ArrowRight")), { type: "next" });
  assert.deepEqual(eventAction(keydown("3")), { type: "speed", speed: 2 });
  assert.deepEqual(eventAction(keydown("r", { target: null })), { type: "restart" });
  assert.equal(eventAction(keydown("q")), null);
  assert.equal(eventAction(null), null);
});

test("keys typed into a field are left to the field", () => {
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "input"]) {
    for (const key of [" ", "r", "1", "ArrowLeft"]) {
      assert.equal(eventAction(keydown(key, { target: { tagName } })), null, `${key} in ${tagName}`);
    }
  }
  assert.equal(eventAction(keydown(" ", { target: { tagName: "DIV", isContentEditable: true } })), null);
});

test("a key held with ctrl, cmd or alt belongs to the browser", () => {
  // Cmd+R reloads the page; it must not start the show again instead.
  assert.equal(eventAction(keydown("r", { metaKey: true })), null);
  assert.equal(eventAction(keydown("r", { ctrlKey: true })), null);
  assert.equal(eventAction(keydown("ArrowLeft", { altKey: true })), null);
  assert.deepEqual(eventAction(keydown("R", { shiftKey: true })), { type: "restart" });
});

test("space on a focused button presses that button, the other keys still work there", () => {
  for (const tagName of ["BUTTON", "A", "SUMMARY"]) {
    assert.equal(eventAction(keydown(" ", { target: { tagName } })), null, tagName);
    assert.deepEqual(eventAction(keydown("ArrowRight", { target: { tagName } })), { type: "next" }, tagName);
    assert.deepEqual(eventAction(keydown("r", { target: { tagName } })), { type: "restart" }, tagName);
  }
});

test("a key something else already handled is not handled twice", () => {
  assert.equal(eventAction(keydown(" ", { defaultPrevented: true })), null);
  assert.equal(eventAction(keydown("a", { isComposing: true })), null);
  assert.equal(eventAction(keydown("1", { isComposing: true })), null);
});

// ------------------------------------------------------------ the latency dial

const SLOW = "fixture-slow";
const STEADY = "fixture-steady";

test("the dial has five steps, from four times faster to four times slower", () => {
  assert.deepEqual([...LATENCY_STEPS], [0.25, 0.5, 1, 2, 4]);
  assert.ok(Object.isFrozen(LATENCY_STEPS));
});

test("with the dial at 1 the round, the show and the summary are the loaded ones", () => {
  const again = reresolve(loaded, 1);
  assert.deepEqual(Object.keys(again).sort(), ["round", "show", "summary"]);
  assert.deepEqual(again.round, loaded.round);
  assert.deepEqual(again.show, show);
  assert.deepEqual(again.summary, summarise(loaded));
  // Equal, and not the same objects.
  assert.notEqual(again.round, loaded.round);
  assert.notEqual(again.round.castles, loaded.round.castles);
  assert.notEqual(again.round.timeline, loaded.round.timeline);
});

test("the same step twice gives equal results in new objects", () => {
  for (const step of LATENCY_STEPS) {
    const first = reresolve(loaded, step);
    const second = reresolve(loaded, step);
    assert.deepEqual(second, first, `step ${step}`);
    assert.notEqual(second.round, first.round);
    assert.notEqual(second.show, first.show);
    assert.notEqual(second.summary, first.summary);
  }
});

test("turning the dial changes nothing in the loaded round", () => {
  // `loaded` is frozen all the way down, so a write would have thrown above.
  const mine = structuredClone(loaded);
  const before = JSON.stringify(mine);
  for (const step of LATENCY_STEPS) reresolve(mine, step);
  assert.equal(JSON.stringify(mine), before);
});

test("every step is the rules run again on the recorded answers with that latency scale", () => {
  for (const step of LATENCY_STEPS) {
    const stage = { ...CONFIG, latencyScale: step };
    const round = resolve(loaded.events, loaded.answersByModel, stage);
    const again = reresolve(loaded, step);
    assert.deepEqual(again.round, round, `step ${step}`);
    assert.deepEqual(again.show, buildShow({ ...loaded, round }, stage), `step ${step}`);
    assert.deepEqual(again.summary, summarise(loaded, { round }), `step ${step}`);
  }
});

test("the slow fixture lookout stops fewer attacks in time the slower the dial makes it", () => {
  const fast = reresolve(loaded, 0.25);
  const recorded = reresolve(loaded, 1);
  const slow = reresolve(loaded, 4);
  const castle = (result) => result.round.castles[SLOW];

  assert.ok(castle(slow).stats.stopped < castle(recorded).stats.stopped);
  assert.ok(castle(recorded).stats.stopped < castle(fast).stats.stopped);
  // What really changes: four times faster it is never late and its king
  // lives; four times slower the right counters come late, and the king falls.
  assert.equal(castle(fast).stats.lateStops, 0);
  assert.equal(castle(fast).alive, true);
  assert.ok(castle(slow).stats.lateStops > castle(recorded).stats.lateStops);
  assert.equal(castle(slow).alive, false);

  // Checked against the recording itself: a stop is in time exactly when the
  // recorded latency times the dial, plus the spawn time, fits into the
  // attacker's way to the wall.
  const answerOf = new Map(loaded.answersByModel[SLOW].map((answer) => [answer.event_id, answer]));
  for (const [step, result] of [[0.25, fast], [1, recorded], [4, slow]]) {
    const rows = result.round.timeline.filter((outcome) => outcome.model === SLOW);
    const inTime = (outcome) =>
      answerOf.get(outcome.eventId).latency_s * step + CONFIG.spawnS <= CONFIG.travelS[outcome.truth];
    const stopped = rows.filter((outcome) => outcome.result === "stopped");
    const late = rows.filter((outcome) => outcome.result === "late");
    assert.equal(stopped.length, castle(result).stats.stopped);
    assert.equal(late.length, castle(result).stats.lateStops);
    assert.ok(stopped.every(inTime), `step ${step}: every stop was in time`);
    assert.ok(late.every((outcome) => !inTime(outcome)), `step ${step}: every late stop was late`);
  }

  // The summary and the show say the same as the round.
  const entry = (result) => result.summary.find((candidate) => candidate.name === SLOW);
  assert.deepEqual(entry(slow).stats, castle(slow).stats);
  assert.equal(entry(slow).game.fell, true);
  assert.equal(entry(fast).game.fell, false);
  const lastFrame = (result) => frameAt(result.show, result.show.duration).castles[SLOW];
  assert.equal(lastFrame(slow).alive, false);
  assert.equal(lastFrame(fast).alive, true);
  assert.deepEqual(lastFrame(fast).stats, castle(fast).stats);
});

test("the dial changes the game, not the recording", () => {
  const fast = reresolve(loaded, 0.25);
  const slow = reresolve(loaded, 4);
  const measured = ({ name, badge, fixture, looks, answered, failedCalls, medianLatencyS, totalCostUsd, costPerLookUsd, unpricedLooks }) => ({
    name, badge, fixture, looks, answered, failedCalls, medianLatencyS, totalCostUsd, costPerLookUsd, unpricedLooks,
  });
  assert.deepEqual(slow.summary.map(measured), fast.summary.map(measured));
  assert.deepEqual(slow.summary.map(measured), summarise(loaded).map(measured));
  // The badge is the one load.js gave: these lookouts are fixtures.
  for (const entry of slow.summary) assert.equal(entry.badge, "fixture, not a model");
  assert.deepEqual(
    slow.summary.map((entry) => entry.badge),
    loaded.lookouts.map((lookout) => lookout.badge),
  );
});

test("a fixture lookout that answers in a third of a second plays the same round at every step", () => {
  const rounds = LATENCY_STEPS.map((step) => reresolve(loaded, step).round.castles[STEADY]);
  for (const castle of rounds) assert.deepEqual(castle, loaded.round.castles[STEADY]);
});

test("the dial does not move when the attackers appear, and the clock goes on where it was", () => {
  const slow = reresolve(loaded, 4);
  assert.deepEqual(attackTimes(slow.show, loaded.events), times);
  const clock = playing({ t: 61.5, speed: 2 });
  assert.deepEqual(forShow(clock, slow.show), { ...clock, duration: slow.show.duration });
});

test("the dial takes its five steps and nothing else", () => {
  for (const other of [3, 0, -1, 0.3, 8, "1", Number.NaN, undefined, null]) {
    assert.throws(() => reresolve(loaded, other), RangeError, `step ${String(other)}`);
  }
});

test("reresolve plays by the config it is given, with the dial's latency scale", () => {
  const rich = { ...CONFIG, startGold: 20000 };
  assert.deepEqual(
    reresolve(loaded, 2, rich).round,
    resolve(loaded.events, loaded.answersByModel, { ...rich, latencyScale: 2 }),
  );
  // The step wins over a latency scale the config brings along.
  assert.deepEqual(reresolve(loaded, 1, { ...CONFIG, latencyScale: 4 }).round, loaded.round);
  assert.equal(CONFIG.latencyScale, 1);
});

// ------------------------------------------------------------------ the words

test("show time is written as minutes and seconds, cut and never rounded up", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(9), "0:09");
  assert.equal(formatTime(59.999), "0:59");
  assert.equal(formatTime(60), "1:00");
  assert.equal(formatTime(64.9), "1:04");
  assert.equal(formatTime(200), "3:20");
  assert.equal(formatTime(3600), "60:00");
  for (const other of [-1, Number.NaN, undefined, null, "64"]) assert.equal(formatTime(other), "0:00");
});

test("the readout names the wave and the time of the fixture show", () => {
  const at = (t) => readout(seek(createClock(show), t), frameAt(show, t), show);
  assert.equal(show.waves.length, 5);
  assert.equal(at(0), "before the first wave, 0:00 of 2:02");
  assert.equal(at(show.waves[0].t0), "wave 1 of 5, 0:00 of 2:02");
  assert.equal(at(30), "wave 2 of 5, 0:30 of 2:02");
  assert.equal(at(64.9), "wave 3 of 5, 1:04 of 2:02");
  assert.equal(at(show.duration), "wave 5 of 5, 2:02 of 2:02");
});

test("the readout never says more than it knows", () => {
  const clock = seek(createClock(show), 30);
  // No show: the wave's own number, no "of".
  assert.equal(readout(clock, frameAt(show, 30)), "wave 2, 0:30 of 2:02");
  // No frame yet: the time alone.
  assert.equal(readout(clock, null, show), "0:30 of 2:02");
  assert.equal(readout(clock), "0:30 of 2:02");
  // A wave the show does not list: its number without a count.
  assert.equal(readout(clock, { wave: 9 }, show), "wave 9, 0:30 of 2:02");
  // A wave label that is not a number is not put on the page.
  const label = '<img src=x onerror="alert(1)">';
  assert.equal(readout(clock, { wave: label }), "0:30 of 2:02");
  assert.equal(readout(clock, { wave: label }, { waves: [{ wave: "a" }, { wave: label }] }), "wave 2 of 2, 0:30 of 2:02");
});

test("the buttons are labelled in plain words", () => {
  assert.deepEqual(SPEEDS.map(speedLabel), ["0.5x", "1x", "2x", "4x"]);
  assert.deepEqual(LATENCY_STEPS.map(latencyLabel), [
    "lookouts 4x faster",
    "lookouts 2x faster",
    "as recorded",
    "lookouts 2x slower",
    "lookouts 4x slower",
  ]);
  assert.throws(() => latencyLabel(3), RangeError);
  assert.throws(() => speedLabel(3), RangeError);

  assert.equal(playLabel(createClock(show)), "play");
  assert.equal(playLabel(toggle(createClock(show))), "pause");
  assert.equal(playLabel(tick(playing({ t: show.duration }), 0.05)), "play again");

  // On the bar the dial has a caption that says "lookouts answer", so a
  // button carries only its step.
  assert.deepEqual(LATENCY_STEPS.map(dialLabel), ["4x faster", "2x faster", "as recorded", "2x slower", "4x slower"]);
  assert.throws(() => dialLabel(3), RangeError);
  for (const step of LATENCY_STEPS) assert.ok(latencyLabel(step).endsWith(dialLabel(step)), `step ${step}`);

  const words = [...SPEEDS.map(speedLabel), ...LATENCY_STEPS.map(latencyLabel), ...LATENCY_STEPS.map(dialLabel), "play", "pause", "play again"];
  for (const label of words) assert.doesNotMatch(label, /[‒-―]| - |--/, label);
});

// -------------------------------------------------------------------- the bar

// As much of a document as mountControls uses, and no more: elements with a
// class, a text, attributes, children and listeners.
const fakeDocument = () => {
  const keys = new Set();
  const doc = {
    createElement(tag) {
      const attributes = new Map();
      const listeners = new Map();
      const node = {
        tagName: tag.toUpperCase(),
        ownerDocument: doc,
        className: "",
        textContent: "",
        title: "",
        dataset: {},
        children: [],
        parent: null,
        blurred: 0,
        setAttribute: (name, value) => attributes.set(name, String(value)),
        getAttribute: (name) => attributes.get(name) ?? null,
        addEventListener: (type, listener) => listeners.set(type, listener),
        append(...kids) {
          for (const kid of kids) {
            kid.parent = node;
            node.children.push(kid);
          }
        },
        remove() {
          if (node.parent) node.parent.children = node.parent.children.filter((kid) => kid !== node);
          node.parent = null;
        },
        blur: () => (node.blurred += 1),
        // detail 1: a click with the mouse; 0: the button was pressed with a key.
        click: (detail = 1) => listeners.get("click")?.({ detail }),
      };
      return node;
    },
    addEventListener: (type, listener) => type === "keydown" && keys.add(listener),
    removeEventListener: (type, listener) => type === "keydown" && keys.delete(listener),
    press(key, over = {}) {
      const event = { key, target: { tagName: "BODY" }, prevented: false, preventDefault: () => (event.prevented = true), ...over };
      for (const listener of [...keys]) listener(event);
      return event;
    },
    keyListeners: keys,
  };
  return doc;
};

const everyNode = (node) => [node, ...node.children.flatMap(everyNode)];
const classesOf = (node) => node.className.split(/\s+/).filter((name) => name !== "");
const withClass = (root, name) => everyNode(root).filter((node) => classesOf(node).includes(name));

// The bar mounted the way the page mounts it: the page owns the clock.
const mountBar = (options = {}) => {
  const doc = fakeDocument();
  const host = doc.createElement("div");
  const state = { clock: createClock(show), actions: [], dial: [] };
  const bar = mountControls(host, {
    getClock: () => state.clock,
    getShow: () => show,
    onAction: (action) => {
      state.actions.push(action);
      state.clock = apply(state.clock, action, times);
    },
    onLatency: (step) => state.dial.push(step),
    ...options,
  });
  return { doc, host, state, bar, root: host.children[0] };
};

test("the bar is real buttons in three groups, with the readout after them", () => {
  const { host, root } = mountBar();
  assert.equal(host.children.length, 1);
  assert.deepEqual(classesOf(root), ["ctl-bar"]);
  assert.deepEqual(root.children.map((node) => classesOf(node).join(" ")), [
    "ctl-group ctl-moves",
    "ctl-group ctl-speeds",
    "ctl-group ctl-dial",
    "ctl-readout",
  ]);
  const buttons = everyNode(root).filter((node) => node.tagName === "BUTTON");
  assert.deepEqual(buttons.map((node) => node.textContent), [
    "previous attack", "play", "next attack", "start again",
    "0.5x", "1x", "2x", "4x",
    "4x faster", "2x faster", "as recorded", "2x slower", "4x slower",
  ]);
  for (const button of buttons) {
    assert.equal(button.type, "button");
    assert.ok(classesOf(button).includes("ctl-button"), button.textContent);
  }
  // Until the page hands over a frame the readout knows the time and no wave.
  assert.equal(withClass(root, "ctl-readout")[0].textContent, "0:00 of 2:02");
});

test("each group whose buttons do not say what they set has a caption the room can read", () => {
  const { root } = mountBar();
  const captionOf = (group) => withClass(withClass(root, group)[0], "ctl-caption").map((node) => node.textContent);
  assert.deepEqual(captionOf("ctl-speeds"), ["show speed"]);
  // The dial had a name for a screen reader only: nobody in the room could
  // tell what "4x slower" slowed.
  assert.deepEqual(captionOf("ctl-dial"), ["lookouts answer"]);
  assert.equal(withClass(root, "ctl-dial")[0].children[0].textContent, "lookouts answer");
  // A dial button is still named in full for whoever cannot see the caption.
  assert.deepEqual(
    withClass(root, "ctl-latency").map((node) => node.getAttribute("aria-label")),
    LATENCY_STEPS.map(latencyLabel),
  );
});

test("the speed that is on and the dial's step are marked as pressed, and only those", () => {
  const { root, state, bar } = mountBar({ latencyScale: 4 });
  const pressed = (name) => withClass(root, name).filter((node) => node.getAttribute("aria-pressed") === "true").map((node) => node.textContent);
  const unpressed = (name) => withClass(root, name).filter((node) => node.getAttribute("aria-pressed") === "false").length;
  assert.deepEqual(pressed("ctl-speed"), ["1x"]);
  assert.equal(unpressed("ctl-speed"), 3);
  assert.deepEqual(pressed("ctl-latency"), ["4x slower"]);
  assert.equal(unpressed("ctl-latency"), 4);

  withClass(root, "ctl-speed")[3].click();
  assert.deepEqual(state.actions, [{ type: "speed", speed: 4 }]);
  assert.deepEqual(pressed("ctl-speed"), ["4x"]);

  withClass(root, "ctl-latency")[0].click();
  assert.deepEqual(state.dial, [0.25]);
  assert.deepEqual(pressed("ctl-latency"), ["4x faster"]);
  // The same step again asks for nothing.
  withClass(root, "ctl-latency")[0].click();
  assert.deepEqual(state.dial, [0.25]);
  bar.setLatency(1);
  assert.deepEqual(pressed("ctl-latency"), ["as recorded"]);
  assert.deepEqual(state.dial, [0.25]);
});

test("a dial the page could not turn stays where it was", () => {
  const { root } = mountBar({
    onLatency: () => {
      throw new Error("the round could not be resolved");
    },
  });
  assert.throws(() => withClass(root, "ctl-latency")[4].click(), /could not be resolved/);
  assert.deepEqual(
    withClass(root, "ctl-latency").map((node) => node.getAttribute("aria-pressed")),
    ["false", "false", "true", "false", "false"],
  );
});

test("the play button says what it will do, and the readout follows the clock", () => {
  const { root, state, bar } = mountBar();
  bar.update(state.clock, frameAt(show, 0));
  assert.equal(withClass(root, "ctl-readout")[0].textContent, "before the first wave, 0:00 of 2:02");
  const play = withClass(root, "ctl-play")[0];
  play.click();
  assert.equal(state.clock.paused, false);
  assert.equal(play.textContent, "pause");
  // A click with the mouse gives the focus back, so the next space pauses.
  assert.equal(play.blurred, 1);
  play.click(0);
  assert.equal(play.blurred, 1);
  assert.equal(play.textContent, "play");

  state.clock = seek(state.clock, 30);
  bar.update(state.clock, frameAt(show, 30));
  assert.equal(withClass(root, "ctl-readout")[0].textContent, "wave 2 of 5, 0:30 of 2:02");
  // The page may leave the frame out: the wave of the last one is kept.
  state.clock = seek(state.clock, 31);
  bar.update(state.clock);
  assert.equal(withClass(root, "ctl-readout")[0].textContent, "wave 2 of 5, 0:31 of 2:02");
});

test("the keys work through the bar, and destroy takes bar and keys away", () => {
  const { doc, host, state, bar } = mountBar();
  const space = doc.press(" ");
  assert.equal(space.prevented, true);
  assert.equal(state.clock.paused, false);
  doc.press("ArrowRight");
  assert.equal(state.clock.t, times[0] - 0.5);
  // A held key repeats a jump, and nothing else.
  doc.press("ArrowRight", { repeat: true });
  assert.equal(state.clock.t, times[1] - 0.5);
  doc.press(" ", { repeat: true });
  assert.equal(state.clock.paused, false);
  // Not ours: left alone, and not prevented.
  assert.equal(doc.press("q").prevented, false);
  assert.equal(doc.press("r", { metaKey: true }).prevented, false);

  const before = state.actions.length;
  bar.destroy();
  assert.equal(host.children.length, 0);
  assert.equal(doc.keyListeners.size, 0);
  doc.press(" ");
  assert.equal(state.actions.length, before);
});

// ------------------------------------------------------------------ board.css

const css = read("siege", "board.css").replace(/\/\*[\s\S]*?\*\//g, "");
const hasRule = (className) => new RegExp(`\\.${className}(?![A-Za-z0-9_-])`).test(css);

test("board.css has a rule for every class the bar writes", () => {
  const { root } = mountBar();
  const written = [...new Set(everyNode(root).flatMap(classesOf))].sort();
  assert.ok(written.length >= 14, `${written.length} classes`);
  assert.deepEqual(written.filter((name) => !hasRule(name)), []);
});

test("board.css styles no control the bar does not write", () => {
  // The first bar on the check page was written by hand: play and pause as
  // two buttons, wave buttons, a scrub line, a badge. None of it exists.
  const { root } = mountBar();
  const written = new Set(everyNode(root).flatMap(classesOf));
  const styled = [...new Set([...css.matchAll(/\.(ctl-[a-z-]+)/g)].map((match) => match[1]))].sort();
  assert.ok(styled.length >= 10, `${styled.length} control classes in board.css`);
  assert.deepEqual(styled.filter((name) => !written.has(name)), []);
});

test("board.css shows a pressed button as pressed and a focused one with a ring", () => {
  // Without this rule every speed and every step of the dial looked the same.
  const pressed = /\.ctl-button\[aria-pressed="true"\]\s*\{([^}]*)\}/.exec(css);
  assert.ok(pressed, "a rule for .ctl-button[aria-pressed=\"true\"]");
  assert.match(pressed[1], /background:\s*var\(--paper\)/);
  assert.match(pressed[1], /color:\s*var\(--ink\)/);
  const plain = /\.ctl-button\s*\{([^}]*)\}/.exec(css);
  assert.ok(plain, "a rule for .ctl-button");
  assert.match(plain[1], /appearance:\s*none/);
  assert.match(plain[1], /font-family:\s*var\(--font-mono\)/);
  assert.match(css, /:focus-visible/);
});
