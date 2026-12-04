// The talk view (index.html?view=talk): the page as it is shown in a talk,
// embedded in a slide. Only play and the speeds on the bar, no panels, and a
// boiled-down end card. What is pure is tested here: which controls and keys
// the view has, how the stage fits, and the end card's numbers and order.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, dirname } from "node:path";

import { CONFIG } from "../src/config.js";
import { buildRound } from "../src/load.js";
import { summarise } from "../src/report.js";
import { SPEEDS, apply, controlSet, createClock, eventAction, mountControls } from "../src/controls.js";
import { TUNED_LINE, endCardRows, endCardVerdict, renderEndCard, talkFit, viewOf } from "../src/talk.js";

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function load(name) {
  const dir = resolvePath(REPO, "recordings", name);
  const meta = JSON.parse(readFileSync(resolvePath(dir, "meta.json"), "utf8"));
  const recordings = {};
  for (const model of meta.models) {
    recordings[model.file] = readFileSync(resolvePath(dir, model.file), "utf8");
    if (model.v2_file) recordings[model.v2_file] = readFileSync(resolvePath(dir, model.v2_file), "utf8");
  }
  const questions = JSON.parse(readFileSync(resolvePath(dir, "questions.json"), "utf8"));
  return buildRound(meta, readFileSync(resolvePath(REPO, meta.scenario_file), "utf8"), recordings, CONFIG, questions);
}

const live = await load("live/2026-12-03-jev-v2");
const summary = summarise(live);

// ------------------------------------------------------------------ the view

test("view=talk is the talk view; anything else is the full page", () => {
  assert.equal(viewOf(new URLSearchParams("view=talk")), "talk");
  assert.equal(viewOf(new URLSearchParams("round=x&view=talk&t=end")), "talk");
  assert.equal(viewOf(new URLSearchParams("")), "full");
  assert.equal(viewOf(new URLSearchParams("view=TALK")), "full");
  assert.equal(viewOf(new URLSearchParams("view=other")), "full");
  assert.equal(viewOf(null), "full");
});

// ---------------------------------------------------------- the control set

test("the full page keeps every control; the talk view has play and the speeds only", () => {
  assert.deepEqual(controlSet("full"), {
    moves: ["prev", "play", "next", "restart"],
    speeds: true,
    dial: true,
    readout: true,
    keys: ["toggle", "next", "prev", "restart", "speed"],
  });
  assert.deepEqual(controlSet(), controlSet("full"));
  assert.deepEqual(controlSet("talk"), { moves: ["play"], speeds: true, dial: false, readout: false, keys: ["toggle", "speed"] });
  assert.throws(() => controlSet("kiosk"), RangeError);
});

const key = (k) => ({ key: k, target: { tagName: "BODY" }, preventDefault() {} });

test("in the talk view space and 1 to 4 still work, the jumps and start again do not", () => {
  assert.deepEqual(eventAction(key(" "), "talk"), { type: "toggle" });
  SPEEDS.forEach((speed, i) => assert.deepEqual(eventAction(key(String(i + 1)), "talk"), { type: "speed", speed }));
  for (const k of ["ArrowLeft", "ArrowRight", "r", "R"]) assert.equal(eventAction(key(k), "talk"), null, k);
  // the full page is as it was
  assert.deepEqual(eventAction(key("ArrowRight")), { type: "next" });
  assert.deepEqual(eventAction(key("r"), "full"), { type: "restart" });
});

// As much of a document as mountControls uses (the same fake as controls.test.js, cut down).
const fakeDocument = () => {
  const keys = new Set();
  const doc = {
    createElement(tag) {
      const attributes = new Map();
      const listeners = new Map();
      const node = {
        tagName: tag.toUpperCase(), ownerDocument: doc, className: "", textContent: "", title: "", dataset: {}, children: [], parent: null,
        setAttribute: (name, value) => attributes.set(name, String(value)),
        getAttribute: (name) => attributes.get(name) ?? null,
        addEventListener: (type, listener) => listeners.set(type, listener),
        append(...kids) { for (const kid of kids) { kid.parent = node; node.children.push(kid); } },
        remove() { if (node.parent) node.parent.children = node.parent.children.filter((kid) => kid !== node); },
        blur() {},
        click: (detail = 1) => listeners.get("click")?.({ detail }),
      };
      return node;
    },
    addEventListener: (type, listener) => type === "keydown" && keys.add(listener),
    removeEventListener: (type, listener) => type === "keydown" && keys.delete(listener),
    press(k) {
      const event = { key: k, target: { tagName: "BODY" }, preventDefault() {} };
      for (const listener of [...keys]) listener(event);
    },
  };
  return doc;
};
const everyNode = (node) => [node, ...node.children.flatMap(everyNode)];

test("the talk view's bar is the play button and the four speeds, nothing else", () => {
  const doc = fakeDocument();
  const host = doc.createElement("div");
  let clock = createClock({ duration: 100 });
  const actions = [];
  mountControls(host, {
    view: "talk",
    getClock: () => clock,
    onAction: (action) => { actions.push(action); clock = apply(clock, action, [10, 20]); },
  });
  const root = host.children[0];
  const buttons = everyNode(root).filter((node) => node.tagName === "BUTTON").map((node) => node.textContent);
  assert.deepEqual(buttons, ["play", "0.5x", "1x", "2x", "4x"]);
  assert.equal(everyNode(root).some((node) => node.className.includes("ctl-readout")), false);
  assert.equal(everyNode(root).some((node) => node.className.includes("ctl-dial")), false);
  doc.press("ArrowRight");
  doc.press("r");
  doc.press("3");
  doc.press(" ");
  assert.deepEqual(actions, [{ type: "speed", speed: 2 }, { type: "toggle" }]);
});

// ---------------------------------------------------------------- the fit

test("the stage fits by a whole multiple when one is close, else it is contained", () => {
  assert.equal(talkFit(1920, 1080), 2);
  assert.equal(talkFit(1920, 1200), 2);
  assert.equal(talkFit(3840, 2160), 4);
  assert.equal(talkFit(960, 540), 1);
  // a whole multiple within a tenth of what fits is kept: crisp pixels
  assert.equal(talkFit(2000, 1100), 2);
  // in a slide's iframe 2 would not fit and 1 would leave a third empty: contain
  assert.equal(talkFit(1700, 780), 780 / 540);
  assert.equal(talkFit(1600, 1000), 1600 / 960);
  assert.equal(talkFit(480, 400), 0.5);
  assert.equal(talkFit(0, 0), 1);
});

// ------------------------------------------------------------- the end card

test("the end card has one line per castle, the winner first, with the round's numbers", () => {
  const rows = endCardRows(summary);
  assert.deepEqual(rows.map((row) => row.name), ["jev-v2", "haiku-5.5", "sol-6.2", "sonnet-5.5"]);
  const [jev, haiku, sol, sonnet] = rows;
  assert.deepEqual(
    { stands: jev.stands, outOfGold: jev.outOfGold, stopped: jev.stopped, attackers: jev.attackers, late: jev.late, letThrough: jev.letThrough, falseAlarms: jev.falseAlarms, tuned: jev.tuned },
    { stands: true, outOfGold: false, stopped: 70, attackers: 72, late: 0, letThrough: 2, falseAlarms: 1, tuned: true },
  );
  assert.equal(jev.label, "jev (questions v2)");
  assert.equal(jev.medianS, 0.0685);
  assert.equal(jev.perMillionUsd, 62.09448);
  assert.deepEqual([haiku.stands, haiku.outOfGold, haiku.stopped, haiku.late, haiku.letThrough, haiku.tuned], [true, false, 47, 16, 9, false]);
  // fallen castles: the one that lasted longer comes first; both ran out of gold
  assert.deepEqual([sol.stands, sol.outOfGold, sol.stopped, sol.late, sol.letThrough, sol.falseAlarms], [false, true, 43, 6, 10, 0]);
  assert.deepEqual([sonnet.stands, sonnet.outOfGold, sonnet.stopped, sonnet.late, sonnet.letThrough], [false, true, 33, 2, 14]);
  assert.equal(sonnet.medianS, 1.229);
});

test("the order: standing before fallen, then the king's health, then the stops", () => {
  const entry = (name, alive, kingHp, stopped, faced, skipped = 0) => ({
    name, label: name, questions: "v1", costPerMillionUsd: 100, medianLatencyS: 1,
    final: { alive, kingHp, wallHp: 0, gold: 0 },
    stats: { stopped, missed: 0, wrongKind: 0, lateStops: 0, falseAlarms: 0, skipped },
    game: { visitors: 10, faced, looked: faced - skipped, skipped, notReached: 10 - faced, attackers: 5, attackersUnjudged: 0, medianLatencyS: 1, fell: !alive },
  });
  const rows = endCardRows([entry("a", false, 0, 4, 8), entry("b", true, 50, 2, 10), entry("c", true, 50, 3, 10), entry("d", true, 90, 1, 10), entry("e", false, 0, 4, 9)]);
  assert.deepEqual(rows.map((row) => row.name), ["d", "c", "b", "e", "a"]);
  // a castle without a castle (no game) is left off
  assert.deepEqual(endCardRows([{ name: "x", game: null, final: null, stats: null }]), []);
});

test("the sentence names who held out and why, from the numbers", () => {
  const rows = endCardRows(summary);
  assert.equal(
    endCardVerdict(rows),
    "jev (questions v2) held out best, the fastest and cheapest lookout: it could pay to look at all 200 visitors and it never answered too late.",
  );
  // nobody standing: who lasted longest
  const fallen = rows.filter((row) => !row.stands);
  assert.equal(endCardVerdict(fallen), "No castle held out; sol-6.2 lasted longest, to visitor 152 of 200.");
  // only the second fastest and not the cheapest
  const one = [{ ...rows[1] }, { ...rows[0], stands: false }];
  assert.equal(endCardVerdict(one), "haiku-5.5 held out: it could pay to look at all 200 visitors.");
  assert.equal(endCardVerdict([]), "");
});

test("the end card says each castle's line in plain words, money and time from format.js", () => {
  const html = renderEndCard({ summary });
  for (const text of ["stands", "fell<span class=\"end-gold\"> ran out of gold</span>", "70 of 72", "68 ms", "2.17 s", "$62.09", "$411.70", "$6185.61", "$4119.66"]) {
    assert.ok(html.includes(text), text);
  }
  assert.equal(TUNED_LINE, "Jev's questions were tuned on this scenario.");
  assert.ok(html.includes("Jev&#39;s questions were tuned on this scenario."));
  // the winner's line comes first
  assert.ok(html.indexOf("jev (questions v2)") < html.indexOf("haiku-5.5"));
  assert.ok(html.indexOf("sol-6.2") < html.indexOf("sonnet-5.5"));
  // no dash used as punctuation in what the room reads
  const text = html.replace(/<[^>]*>/g, " ");
  assert.doesNotMatch(text, /[‒-―]| - |--/);
});

test("the tuned line is there only when a lookout was asked questions v2", () => {
  const v1 = summary.map((entry) => ({ ...entry, questions: "v1" }));
  assert.equal(renderEndCard({ summary: v1 }).includes("tuned"), false);
});

test("strings from the recording are escaped on the end card", () => {
  const bad = summary.map((entry, i) => (i === 0 ? { ...entry, label: "<img src=x onerror=alert(1)>" } : entry));
  const html = renderEndCard({ summary: bad });
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
});
