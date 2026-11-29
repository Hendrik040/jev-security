import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/config.js";
import { CAST } from "../src/cast.js";
import { KINDS } from "../src/rules.js";
import { buildRound } from "../src/load.js";
import { HARMLESS_TRAVEL_S, buildShow, frameAt } from "../src/anim.js";
import { RESULTS, SECTIONS, renderClosing, renderReport, reportFor, summarise } from "../src/report.js";
import { PAPER } from "../src/paper.js";
import {
  formatGold,
  formatMoney,
  formatMs,
  mountDrawer,
  mountScoreboard,
  renderDrawerHead,
  renderNameplate,
  renderScoreboard,
  scoreModel,
} from "../src/panel.js";

// The scoreboard, tested on the fixture round as the page loads it, driven
// through frameAt. The four fixture lookouts are fakes ("fixture, not a
// model"); nothing here is a recording of a model.

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(resolvePath(REPO, ...parts), "utf8");

const fixtureTexts = () => {
  const meta = JSON.parse(read("recordings", "fixture", "meta.json"));
  const scenarioText = read("scenarios", "siege-v1.jsonl");
  const recordings = {};
  for (const model of meta.models) recordings[model.file] = read("recordings", "fixture", model.file);
  const questions = JSON.parse(read("recordings", "fixture", "questions.json"));
  return { meta, scenarioText, recordings, questions };
};

const loadFixture = async (config = CONFIG, change = (texts) => texts) => {
  const { meta, scenarioText, recordings, questions } = change(fixtureTexts());
  return buildRound(meta, scenarioText, recordings, config, questions);
};

const loaded = await loadFixture();
const show = buildShow(loaded, CONFIG);
const NAMES = loaded.lookouts.map((lookout) => lookout.name);
const MID = show.duration / 2;
const END = show.duration;
// Moments across the whole round, the first, the middle and the last included.
const MOMENTS = [0, 0.478, 5, 20, 31.9, 40, MID, 65.378, 70, 89.753, 100, END];

// Every model in these tests has its four rows: a loop over no rows proves nothing.
const whole = (model) => {
  assert.equal(model.rows.length, NAMES.length, "one row per lookout");
  return model;
};
const modelAt = (t) => whole(scoreModel(frameAt(show, t), loaded));
const rowAt = (t, name) => modelAt(t).rows.find((row) => row.name === name);
const near = (actual, expected, message) =>
  assert.ok(
    typeof actual === "number" && Math.abs(actual - expected) <= 1e-9,
    `${message ?? "value"}: ${actual} is not ${expected}`,
  );

// What a castle has looked at by second t, worked out here from the resolved
// round and the recording, without panel.js: the outcomes with a decision
// whose visitor has appeared, each with the first answer recorded for it.
const eventById = new Map(loaded.events.map((event) => [event.id, event]));
const looksBy = (name, t, from = loaded) => {
  const answerFor = new Map();
  for (const answer of from.answersByModel[name]) {
    if (!answerFor.has(answer.event_id)) answerFor.set(answer.event_id, answer);
  }
  return from.round.timeline
    .filter((outcome) => outcome.model === name && outcome.decision !== null && outcome.t <= t)
    .map((outcome) => answerFor.get(outcome.eventId));
};
const medianOf = (numbers) => {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

const ROW_KEYS = [
  "name", "modelId", "badge", "fixture", "alive", "fell", "kingHp", "kingMax", "wallHp", "wallMax", "gold",
  "stopped", "late", "wrongKind", "missed", "falseAlarms", "festivalTurnedAway", "skipped", "looks",
  "unpricedLooks", "spendDollars", "medianLatencyMs", "lamp", "cannotPay",
];

// ------------------------------------------------------------------ scoreModel

test("scoreModel gives one row per lookout, in the board's order, with every field", () => {
  for (const t of MOMENTS) {
    const model = modelAt(t);
    assert.deepEqual(model.rows.map((row) => row.name), NAMES, `t = ${t}`);
    for (const row of model.rows) {
      for (const key of ROW_KEYS) assert.ok(Object.hasOwn(row, key), `t = ${t}: ${row.name} has no ${key}`);
    }
    assert.equal(model.wave, frameAt(show, t).wave);
  }
});

test("a row names its lookout as load.js gives it: model id, fixture flag and badge", () => {
  for (const row of modelAt(MID).rows) {
    const lookout = loaded.lookouts.find((candidate) => candidate.name === row.name);
    assert.equal(row.modelId, lookout.modelId);
    assert.equal(row.fixture, true);
    assert.equal(row.badge, lookout.badge);
    assert.equal(row.badge, "fixture, not a model");
  }
});

test("a lookout that is not plainly a recording is badged a fixture, whatever its badge says", () => {
  const dressedUp = {
    ...loaded,
    lookouts: loaded.lookouts.map((lookout, index) =>
      index === 0 ? { ...lookout, badge: "recorded 2026-11-27" } : index === 1 ? { ...lookout, fixture: undefined, badge: "" } : lookout,
    ),
  };
  const rows = scoreModel(frameAt(show, MID), dressedUp).rows;
  assert.equal(rows[0].fixture, true);
  assert.equal(rows[0].badge, "fixture, not a model");
  assert.equal(rows[1].fixture, true);
  assert.equal(rows[1].badge, "fixture, not a model");

  // A recorded lookout keeps the badge load.js gave it.
  const recorded = {
    ...loaded,
    lookouts: loaded.lookouts.map((lookout, index) => (index === 0 ? { ...lookout, fixture: false, badge: "recorded 2026-11-27" } : lookout)),
  };
  const row = scoreModel(frameAt(show, MID), recorded).rows[0];
  assert.equal(row.fixture, false);
  assert.equal(row.badge, "recorded 2026-11-27");
});

test("at t = 0 nothing has happened: full castles, the start purse, no looks, nothing spent", () => {
  const model = modelAt(0);
  assert.equal(model.wave, null);
  for (const row of model.rows) {
    assert.equal(row.alive, true);
    assert.equal(row.fell, null);
    assert.equal(row.kingHp, CONFIG.kingHp);
    assert.equal(row.kingMax, CONFIG.kingHp);
    assert.equal(row.wallHp, CONFIG.wallHp);
    assert.equal(row.wallMax, CONFIG.wallHp);
    assert.equal(row.gold, CONFIG.startGold);
    for (const key of ["stopped", "late", "wrongKind", "missed", "falseAlarms", "festivalTurnedAway", "skipped", "looks", "unpricedLooks"]) {
      assert.equal(row[key], 0, `${row.name}.${key}`);
    }
    // No look, so nothing was spent: an exact zero, not a missing price.
    assert.equal(row.spendDollars, 0);
    assert.equal(row.medianLatencyMs, null);
    assert.equal(row.lamp, "idle");
  }
});

test("what the frame carries is taken from the frame, at every moment", () => {
  for (const t of MOMENTS) {
    const frame = frameAt(show, t);
    for (const row of whole(scoreModel(frame, loaded)).rows) {
      const castle = frame.castles[row.name];
      assert.equal(row.alive, castle.alive);
      assert.equal(row.kingHp, castle.kingHp);
      assert.equal(row.wallHp, castle.wallHp);
      assert.equal(row.gold, castle.gold);
      assert.equal(row.lamp, castle.lamp);
      assert.equal(row.looks, castle.looks);
      assert.equal(row.stopped, castle.stats.stopped);
      assert.equal(row.late, castle.stats.lateStops);
      assert.equal(row.wrongKind, castle.stats.wrongKind);
      assert.equal(row.missed, castle.stats.missed);
      assert.equal(row.falseAlarms, castle.stats.falseAlarms);
      assert.equal(row.skipped, castle.stats.skipped);
    }
  }
});

test("mid-round the counts are part-way: more than nothing, less than the end", () => {
  const mid = modelAt(MID);
  const end = modelAt(END);
  const steadyMid = mid.rows[0];
  const steadyEnd = end.rows[0];
  assert.ok(steadyMid.looks > 0 && steadyMid.looks < steadyEnd.looks);
  assert.ok(steadyMid.stopped > 0 && steadyMid.stopped < steadyEnd.stopped);
  assert.ok(steadyMid.spendDollars > 0 && steadyMid.spendDollars < steadyEnd.spendDollars);
  assert.equal(typeof mid.wave, "number");
});

test("spendDollars is the recorded cost of the looks made so far, added up", () => {
  for (const t of MOMENTS) {
    for (const name of NAMES) {
      const looks = looksBy(name, t);
      const row = rowAt(t, name);
      assert.equal(row.looks, looks.length, `${name} at ${t}: looks`);
      near(row.spendDollars, looks.reduce((total, answer) => total + answer.cost_usd, 0), `${name} at ${t}: spend`);
    }
  }
});

test("at the end spendDollars is what report.js says the castle paid for looks", () => {
  const summary = summarise(loaded);
  for (const row of modelAt(END).rows) {
    const entry = summary.find((candidate) => candidate.name === row.name);
    assert.equal(row.spendDollars, entry.game.paidUsd, row.name);
    assert.equal(row.looks, entry.game.looked, row.name);
  }
});

test("medianLatencyMs is the median recorded latency of the answered looks so far, in ms", () => {
  for (const t of [5, 31.9, MID, END]) {
    for (const name of NAMES) {
      const latencies = looksBy(name, t)
        .filter((answer) => answer.ok === true)
        .map((answer) => answer.latency_s);
      near(rowAt(t, name).medianLatencyMs, medianOf(latencies) * 1000, `${name} at ${t}`);
    }
  }
  // A castle that looked at every visitor shows the median of its recording.
  const steady = summarise(loaded).find((entry) => entry.name === "fixture-steady");
  near(rowAt(END, "fixture-steady").medianLatencyMs, steady.medianLatencyS * 1000, "steady at the end");
});

test("the speed dial does not change a recorded latency or a recorded cost", async () => {
  const config = { ...CONFIG, latencyScale: 3 };
  const slowed = await loadFixture(config);
  const slowedShow = buildShow(slowed, config);
  const end = scoreModel(frameAt(slowedShow, slowedShow.duration), slowed, { latencyScale: 3, config });
  for (const row of end.rows) {
    const looks = looksBy(row.name, slowedShow.duration, slowed);
    const answered = looks.filter((answer) => answer.ok === true).map((answer) => answer.latency_s);
    near(row.medianLatencyMs, medianOf(answered) * 1000, `${row.name}: median`);
    near(row.spendDollars, looks.reduce((total, answer) => total + answer.cost_usd, 0), `${row.name}: spend`);
  }
  // The fixture's steady lookout looks at everyone at any dial.
  near(end.rows[0].medianLatencyMs, rowAt(END, "fixture-steady").medianLatencyMs, "steady");
});

test("at the end every row is the castle resolve() ended with", () => {
  for (const row of modelAt(END).rows) {
    const castle = loaded.round.castles[row.name];
    assert.equal(row.alive, castle.alive, row.name);
    assert.equal(row.kingHp, castle.kingHp, row.name);
    assert.equal(row.wallHp, castle.wallHp, row.name);
    assert.equal(row.gold, castle.gold, row.name);
    assert.deepEqual(
      { stopped: row.stopped, missed: row.missed, falseAlarms: row.falseAlarms, wrongKind: row.wrongKind, skipped: row.skipped, lateStops: row.late },
      castle.stats,
      row.name,
    );
  }
});

test("festivalTurnedAway counts the festival crowds turned away so far, and is part of falseAlarms", () => {
  const turnedAway = (name) =>
    loaded.round.timeline.filter((outcome) => outcome.model === name && outcome.result === "turned_away_festival");
  assert.ok(turnedAway("fixture-steady").length > 0, "the fixture has a festival that is turned away");

  for (const name of NAMES) {
    let before = 0;
    for (let t = 0; t <= END; t += 0.25) {
      const row = rowAt(t, name);
      assert.ok(row.festivalTurnedAway >= before, `${name} at ${t}: never goes down`);
      assert.ok(row.festivalTurnedAway <= row.falseAlarms, `${name} at ${t}: part of the false alarms`);
      before = row.festivalTurnedAway;
    }
    assert.equal(rowAt(END, name).festivalTurnedAway, turnedAway(name).length, name);
  }

  // It is counted when the board has shown it: the crowd is at the gate and
  // the lookout has answered (statT of anim.js), not when the crowd appears.
  const first = turnedAway("fixture-steady")[0];
  const answer = loaded.answersByModel["fixture-steady"].find((candidate) => candidate.event_id === first.eventId);
  const shownAt = Math.max(first.t + HARMLESS_TRAVEL_S, first.t + answer.latency_s * CONFIG.latencyScale);
  const countBefore = turnedAway("fixture-steady").filter((outcome) => outcome !== first && outcome.t < first.t).length;
  assert.equal(rowAt(shownAt - 0.01, "fixture-steady").festivalTurnedAway, countBefore);
  assert.equal(rowAt(shownAt, "fixture-steady").festivalTurnedAway, countBefore + 1);
  assert.equal(rowAt(shownAt, "fixture-steady").falseAlarms, frameAt(show, shownAt).castles["fixture-steady"].stats.falseAlarms);
});

test("a castle whose king fell is out, says to which visitor, and keeps its final numbers", () => {
  const sloppyDeath = show.plans["fixture-sloppy"].deathT;
  assert.equal(typeof sloppyDeath, "number", "the fixture's sloppy lookout loses its king");

  // Doomed but the blows have not landed: still in.
  const before = rowAt(sloppyDeath - 0.01, "fixture-sloppy");
  assert.equal(before.alive, true);
  assert.equal(before.fell, null);

  const at = rowAt(sloppyDeath, "fixture-sloppy");
  assert.equal(at.alive, false);
  assert.equal(at.kingHp, 0);
  assert.equal(at.lamp, "dark");
  const doomedBy = frameAt(show, sloppyDeath).castles["fixture-sloppy"].doomedBy;
  const visitor = eventById.get(doomedBy);
  assert.deepEqual(at.fell, { eventId: doomedBy, truth: visitor.truth, wave: visitor.wave, t: visitor.t });

  for (const t of [sloppyDeath + 0.5, 80, 100, END]) {
    assert.deepEqual(rowAt(t, "fixture-sloppy"), at, `sloppy at ${t}`);
  }
});

test("a castle that went broke shows its skipped visitors and keeps its numbers after its fall", () => {
  const priceyDeath = show.plans["fixture-pricey"].deathT;
  const at = rowAt(priceyDeath, "fixture-pricey");
  assert.equal(at.alive, false);
  assert.ok(at.skipped > 0, "the fixture's pricey lookout has to skip visitors");
  assert.equal(at.skipped, loaded.round.castles["fixture-pricey"].stats.skipped);
  // A skipped visitor was not looked at, so it is not paid for.
  const faced = loaded.round.timeline.filter((outcome) => outcome.model === "fixture-pricey").length;
  assert.equal(at.looks + at.skipped, faced);
  for (const t of [priceyDeath + 1, 110, END]) {
    assert.deepEqual(rowAt(t, "fixture-pricey"), at, `pricey at ${t}`);
  }
});

// --------------------------------------------------------------- unpriced looks

// The fixture round with the price taken off some of the steady lookout's
// answers: the recording then does not know what those looks cost.
const withoutPrice = (strip) =>
  loadFixture(CONFIG, (texts) => {
    const lines = texts.recordings["fixture-steady.jsonl"].split("\n").filter((line) => line.trim() !== "");
    const edited = lines.map((line, index) => {
      const answer = JSON.parse(line);
      if (strip(answer, index)) delete answer.cost_usd;
      return JSON.stringify(answer);
    });
    return { ...texts, recordings: { ...texts.recordings, "fixture-steady.jsonl": edited.join("\n") + "\n" } };
  });

test("a look without a recorded price is counted as unpriced, never added as free", async () => {
  const stripped = new Set(loaded.events.slice(0, 12).map((event) => event.id));
  const round = await withoutPrice((answer) => stripped.has(answer.event_id));
  assert.equal(round.lookouts[0].unpricedLooks, 12);
  const roundShow = buildShow(round, CONFIG);

  // After the fifth visitor has appeared and before the sixth: five so far.
  const fifth = scoreModel(frameAt(roundShow, round.events[4].t), round).rows[0];
  assert.equal(fifth.looks, 5);
  assert.equal(fifth.unpricedLooks, 5);
  assert.equal(fifth.spendDollars, null, "five looks, none with a price: no sum can be shown");

  const end = scoreModel(frameAt(roundShow, roundShow.duration), round).rows[0];
  assert.equal(end.looks, 200);
  assert.equal(end.unpricedLooks, round.lookouts[0].unpricedLooks);
  const priced = round.answersByModel["fixture-steady"].filter((answer) => typeof answer.cost_usd === "number");
  assert.equal(priced.length, 188);
  near(end.spendDollars, priced.reduce((total, answer) => total + answer.cost_usd, 0), "the sum of the priced looks");
  // The other castles are untouched.
  assert.equal(scoreModel(frameAt(roundShow, roundShow.duration), round).rows[1].unpricedLooks, 0);

  const html = renderScoreboard(scoreModel(frameAt(roundShow, roundShow.duration), round));
  assert.match(html, /12 looks without a recorded price/);
});

test("a lookout with no priced look at all shows no sum, and never $0", async () => {
  const round = await withoutPrice(() => true);
  const roundShow = buildShow(round, CONFIG);
  const model = scoreModel(frameAt(roundShow, roundShow.duration), round);
  assert.equal(model.rows[0].spendDollars, null);
  assert.equal(model.rows[0].unpricedLooks, 200);
  const html = renderScoreboard(model);
  const steadyRow = html.slice(html.indexOf("<tbody"), html.indexOf("fixture-slow"));
  assert.match(steadyRow, /no price recorded/);
  assert.match(steadyRow, /200 looks without a recorded price/);
  assert.doesNotMatch(steadyRow, /\$0/);
});

// ----------------------------------------------------------------- formatting

test("formatMoney shows a recorded cost in dollars, cut and never rounded up", () => {
  assert.equal(formatMoney(0.0042), "$0.0042");
  assert.equal(formatMoney(0.00429999), "$0.0042");
  assert.equal(formatMoney(0.99999), "$0.9999");
  assert.equal(formatMoney(0.65), "$0.6500");
  assert.equal(formatMoney(1.23456), "$1.2345");
  assert.equal(formatMoney(12), "$12.0000");
  assert.equal(formatMoney(0.30000000000000004), "$0.3000");
});

test("formatMoney keeps enough digits to show a cost that is not zero", () => {
  assert.equal(formatMoney(0.00008765), "$0.000087");
  assert.equal(formatMoney(8.86e-5), "$0.000088");
  assert.equal(formatMoney(1e-7), "$0.0000001");
  assert.equal(formatMoney(0.00001), "$0.00001");
  assert.equal(formatMoney(2.5e-9), "$0.0000000025");
});

test("formatMoney says $0 only for an exact zero, and names a missing price", () => {
  assert.equal(formatMoney(0), "$0");
  for (const missing of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, "0.004"]) {
    assert.equal(formatMoney(missing), "no price recorded");
  }
  for (const tiny of [1e-12, 4e-9, 0.00004999]) assert.notEqual(formatMoney(tiny), "$0");
});

test("formatMoney reads the recorded digits, not the binary fraction behind them", () => {
  // (0.0042).toFixed(20) is 0.00419999...: cutting that would show $0.0041.
  for (let i = 1; i <= 9999; i += 1) {
    const text = `$0.${String(i).padStart(4, "0")}`;
    assert.equal(formatMoney(i / 10000), text);
  }
});

test("formatMs shows milliseconds below a second and seconds from there, cut", () => {
  assert.equal(formatMs(315), "315 ms");
  assert.equal(formatMs(999.9), "999 ms");
  assert.equal(formatMs(1000), "1.00 s");
  assert.equal(formatMs(2420), "2.42 s");
  assert.equal(formatMs(2429.9), "2.42 s");
  assert.equal(formatMs(1999.99), "1.99 s");
  assert.equal(formatMs(10000), "10.00 s");
  assert.equal(formatMs(0), "0 ms");
  assert.equal(formatMs(0.4), "under 1 ms");
  for (const missing of [null, undefined, Number.NaN]) assert.equal(formatMs(missing), "no answer");
});

test("formatMs does not lose a millisecond to the way seconds turn into ms", () => {
  // 1.001 * 1000 is 1000.9999999999999 in floating point: every whole
  // millisecond up to three seconds has to come out as itself.
  for (let i = 0; i <= 2999; i += 1) {
    const expected = i < 1000 ? `${i} ms` : `${String(Math.floor(i / 10)).replace(/(\d\d)$/, ".$1")} s`;
    assert.equal(formatMs((i / 1000) * 1000), expected, `${i} ms`);
  }
});

test("formatGold cuts to whole gold and never shows 0 while something is left", () => {
  assert.equal(formatGold(10000), "10000");
  assert.equal(formatGold(7392.0225), "7392");
  assert.equal(formatGold(6.999), "6");
  assert.equal(formatGold(0.325), "under 1");
  assert.equal(formatGold(0), "0");
});

// ------------------------------------------------------------ renderScoreboard

const COLUMNS = [
  "lookout",
  "king",
  "walls",
  "gold",
  "median answer time",
  "spent on looking",
  "stopped",
  "too late",
  "wrong unit sent",
  "got through",
  "false alarms",
  "could not afford a look",
];

const stripTags = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const headersOf = (html) => [...html.matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/gs)].map((match) => stripTags(match[1]));
const bodyRowsOf = (html) => {
  const body = html.slice(html.indexOf("<tbody"), html.indexOf("</tbody>"));
  return [...body.matchAll(/<tr[^>]*>.*?<\/tr>/gs)].map((match) => match[0]);
};
const cellsOf = (row) => [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map((match) => stripTags(match[1]));

test("renderScoreboard is one table with the twelve columns in order and a row per castle", () => {
  for (const t of [0, MID, END]) {
    const html = renderScoreboard(modelAt(t));
    assert.equal(typeof html, "string");
    assert.equal(html.match(/<table/g).length, 1);
    assert.match(html, /^<table[^>]* class="sb"/);
    assert.deepEqual(headersOf(html), COLUMNS);
    const rows = bodyRowsOf(html);
    assert.equal(rows.length, NAMES.length);
    rows.forEach((row, index) => {
      const cells = cellsOf(row);
      assert.equal(cells.length, COLUMNS.length);
      const lookout = loaded.lookouts[index];
      assert.ok(cells[0].includes(lookout.name));
      assert.ok(cells[0].includes(lookout.modelId));
      assert.ok(cells[0].includes("fixture, not a model"));
    });
  }
});

test("what the lookout is like stands before what happened: answer time and spend follow the gold", () => {
  // A window too narrow for the table cuts it off on the right. What goes
  // first must not be the two numbers the talk is about.
  const headers = headersOf(renderScoreboard(modelAt(MID)));
  assert.deepEqual(headers.slice(0, 6), ["lookout", "king", "walls", "gold", "median answer time", "spent on looking"]);
});

test("the cells show the row's numbers, cut", () => {
  const model = modelAt(MID);
  const rows = bodyRowsOf(renderScoreboard(model));
  model.rows.forEach((row, index) => {
    const cells = cellsOf(rows[index]);
    assert.ok(cells[1].startsWith(`${row.kingHp} of ${row.kingMax}`), `king: ${cells[1]}`);
    assert.ok(cells[2].startsWith(`${row.wallHp} of ${row.wallMax}`), `walls: ${cells[2]}`);
    assert.equal(cells[3], formatGold(row.gold));
    assert.equal(cells[4], formatMs(row.medianLatencyMs));
    assert.ok(cells[5].startsWith(formatMoney(row.spendDollars)), `spent: ${cells[5]}`);
    assert.ok(cells[5].includes(`${row.looks} looks`), `spent: ${cells[5]}`);
    assert.equal(cells[6], String(row.stopped));
    assert.equal(cells[7], String(row.late));
    assert.equal(cells[8], String(row.wrongKind));
    assert.equal(cells[9], String(row.missed));
    assert.ok(cells[10].startsWith(String(row.falseAlarms)));
    assert.equal(cells[11], String(row.skipped));
  });
  // The steady fixture's purse mid-round is 7392.0225 gold: shown cut.
  assert.equal(cellsOf(rows[0])[3], "7392");
});

test("a cell that holds words where a number would stand is marked, so the words can be set smaller", () => {
  const cellTags = (row) => [...row.matchAll(/<td[^>]*>/g)].map((match) => match[0]);
  // Before the first look there is no answer time: "no answer" is words.
  for (const row of bodyRowsOf(renderScoreboard(modelAt(0)))) {
    assert.match(cellTags(row)[3], /class="sb-num sb-time" data-words="1"/);
    assert.doesNotMatch(cellTags(row)[4], /data-words/);
  }
  for (const row of bodyRowsOf(renderScoreboard(modelAt(MID)))) {
    for (const tag of cellTags(row)) assert.doesNotMatch(tag, /data-words/);
  }
  // Looks without a single recorded price: "no price recorded" is words.
  const unpriced = { ...modelAt(MID).rows[0], spendDollars: null, unpricedLooks: 107 };
  assert.match(cellTags(bodyRowsOf(renderScoreboard({ wave: 3, rows: [unpriced] }))[0])[4], /class="sb-num sb-money" data-words="1"/);
});

test("a castle that is out carries data-out and a plain reason; the others do not", () => {
  const mid = bodyRowsOf(renderScoreboard(modelAt(MID)));
  for (const row of mid) assert.doesNotMatch(row, /data-out=/);

  const end = bodyRowsOf(renderScoreboard(modelAt(END)));
  const out = NAMES.filter((name) => !loaded.round.castles[name].alive);
  assert.deepEqual(out, ["fixture-sloppy", "fixture-pricey"]);
  end.forEach((row, index) => {
    const isOut = out.includes(NAMES[index]);
    assert.equal(/^<tr[^>]* data-out="1"/.test(row), isOut, NAMES[index]);
    assert.equal(stripTags(row).includes("king fell"), isOut, NAMES[index]);
  });
  // Which visitor: the one anim.js names as the king's last.
  assert.ok(stripTags(end[2]).includes("e0100"));
});

const outOf = (row) => /<span class="sb-out">(.*?)<\/span>\s*<\/th>/s.exec(row)?.[1] ?? null;

test("a fallen castle says in a sentence when and to what the king fell, and the visitor's id after it", () => {
  const model = modelAt(END);
  const end = bodyRowsOf(renderScoreboard(model));
  const sloppy = model.rows[2];
  assert.deepEqual([sloppy.fell.eventId, sloppy.fell.truth, sloppy.fell.wave], ["e0100", "ram", 3]);
  assert.equal(stripTags(outOf(end[2])), "king fell in wave 3 to a battering ram visitor e0100");
  // The sentence is one piece and the id is marked off inside it, so the
  // stylesheet can show the sentence in white and the id in grey.
  assert.match(outOf(end[2]), /^king fell in wave 3 to a battering ram <span class="sb-out-at">visitor e0100<\/span>$/);

  const pricey = model.rows[3];
  const words = stripTags(outOf(end[3]));
  assert.ok(words.startsWith(`king fell in wave ${pricey.fell.wave} to `), words);
  assert.ok(words.endsWith(`visitor ${pricey.fell.eventId}`), words);
  // The castles that stand have no such line.
  assert.equal(outOf(end[0]), null);
  assert.equal(outOf(end[1]), null);
});

test("every attack has words for a king falling to it, in lower case with its article", () => {
  const base = modelAt(END).rows[2];
  const said = (truth) => stripTags(outOf(bodyRowsOf(renderScoreboard({ wave: 3, rows: [{ ...base, fell: { ...base.fell, truth } }] }))[0]));
  const expected = {
    scouts: "to scouts",
    swarm: "to a swarm",
    ram: "to a battering ram",
    knights: "to knights",
    ladder_crew: "to a ladder crew",
    archers: "to archers",
    impostor: "to an impostor",
    catapult: "to a catapult",
  };
  assert.deepEqual(Object.keys(expected).sort(), [...KINDS].sort());
  for (const kind of KINDS) {
    assert.equal(said(kind), `king fell in wave 3 ${expected[kind]} visitor e0100`, kind);
    // The words are the cast's own name for the attacker.
    assert.ok(expected[kind].includes(CAST[kind].name.toLowerCase()), kind);
  }
});

test("a fall says no more than the frame knows", () => {
  const base = modelAt(END).rows[2];
  const said = (fell) => stripTags(outOf(bodyRowsOf(renderScoreboard({ wave: 3, rows: [{ ...base, fell }] }))[0]));
  assert.equal(said(null), "king fell");
  assert.equal(said({ eventId: null, truth: null, wave: null, t: null }), "king fell");
  assert.equal(said({ eventId: "e0007", truth: null, wave: null, t: 1 }), "king fell visitor e0007");
  assert.equal(said({ eventId: "e0007", truth: "dragon", wave: 2, t: 1 }), "king fell in wave 2 visitor e0007");
  // A harmless visitor takes no king; if a frame ever named one, it is not called an attacker.
  assert.equal(said({ eventId: "e0007", truth: "festival", wave: 2, t: 1 }), "king fell in wave 2 visitor e0007");
  assert.equal(said({ eventId: "e0007", truth: "toString", wave: 2, t: 1 }), "king fell in wave 2 visitor e0007");
});

test("the model id and the badge follow the name in every row, fallen or not, and nothing stands between them", () => {
  for (const t of [MID, END]) {
    for (const row of bodyRowsOf(renderScoreboard(modelAt(t)))) {
      assert.match(row, /<span class="sb-name">[^<]*<\/span> <span class="sb-model">[^<]*<\/span> <span class="sb-badge" data-fixture="true">fixture, not a model<\/span>/);
    }
  }
});

test("everything from a recording is escaped", () => {
  const hostile = {
    ...modelAt(END).rows[2],
    name: `<img src=x onerror=alert(1)>`,
    modelId: `"><script>alert(2)</script>`,
    badge: `a & b <b>`,
    fell: { eventId: `e"1<i>`, truth: "<svg onload=1>", wave: `<u>`, t: 1 },
  };
  for (const html of [renderScoreboard({ wave: `<w>`, rows: [hostile] }), renderNameplate(hostile)]) {
    assert.doesNotMatch(html, /<img|<script|<b>|<i>|<svg|<u>|<w>/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(html, /a &amp; b &lt;b&gt;/);
    // No attribute is closed early: every quote from the data is an entity.
    assert.doesNotMatch(html, /="[^"]*"[^\s>/]/);
  }
});

test("one unpriced look is written in the singular", () => {
  const row = { ...modelAt(END).rows[0], unpricedLooks: 1 };
  assert.match(renderScoreboard({ wave: 5, rows: [row] }), /1 look without a recorded price/);
  assert.doesNotMatch(renderScoreboard(modelAt(END)), /without a recorded price/);
});

test("turning the festival away is named beside the false alarms", () => {
  const model = modelAt(END);
  assert.equal(model.rows[0].festivalTurnedAway, 1);
  const cells = cellsOf(bodyRowsOf(renderScoreboard(model))[0]);
  assert.equal(cells[10], `${model.rows[0].falseAlarms} 1 was the festival crowd`);
  assert.equal(cellsOf(bodyRowsOf(renderScoreboard(model))[1])[10], String(model.rows[1].falseAlarms));
});

test("a lamp that shows an alarm is marked on the row, and only then", () => {
  let seen = 0;
  for (let t = 0; t <= END; t += 0.5) {
    const model = modelAt(t);
    const rows = bodyRowsOf(renderScoreboard(model));
    model.rows.forEach((row, index) => {
      assert.match(rows[index], new RegExp(`^<tr[^>]* data-lamp="${row.lamp}"`));
      if (row.lamp === "alarm") seen += 1;
    });
  }
  assert.ok(seen > 0, "the fixture round raises alarms");
});

test("the caption has a key for the lamp, one word per state, each with its lamp", () => {
  for (const t of [0, MID, END]) {
    const html = renderScoreboard(modelAt(t));
    const caption = html.slice(html.indexOf("<caption"), html.indexOf("</caption>"));
    const key = [...caption.matchAll(/<span class="sb-key-item"><span class="sb-key-lamp" data-lamp="([a-z]+)"><\/span>([^<]*)<\/span>/g)].map((match) => [match[1], match[2]]);
    assert.deepEqual(key, [["idle", "quiet"], ["looking", "looking"], ["alarm", "alarm"], ["broke", "cannot pay to look"], ["dark", "king fell"]]);
  }
});

test("a lamp says in words what it shows", () => {
  let seen = new Set();
  for (let t = 0; t <= END; t += 2.5) {
    const model = modelAt(t);
    const rows = bodyRowsOf(renderScoreboard(model));
    model.rows.forEach((row, index) => {
      const words = { idle: "quiet", looking: "looking", alarm: "alarm", broke: "cannot pay to look", dark: "king fell" }[row.lamp];
      assert.ok(rows[index].includes(`<span class="sb-lamp" data-lamp="${row.lamp}" role="img" aria-label="${words}"></span>`), `${row.name} at ${t}`);
      seen.add(row.lamp);
    });
  }
  assert.deepEqual([...seen].sort(), ["alarm", "broke", "dark", "idle", "looking"]);
});

test("the caption can carry the page's note on which round is playing, escaped, and has none unasked", () => {
  const model = modelAt(MID);
  assert.doesNotMatch(renderScoreboard(model), /sb-round/);
  const html = renderScoreboard(model, { round: "round fixture, 2026-11-27, our own test set" });
  const caption = html.slice(html.indexOf("<caption"), html.indexOf("</caption>"));
  assert.ok(caption.includes(`<span class="sb-round">round fixture, 2026-11-27, our own test set</span>`));
  // The rest of the table is the same with or without it.
  assert.equal(html.replace(/ ?<span class="sb-round">[^<]*<\/span>/, ""), renderScoreboard(model));

  // meta.json is a file of the recording: its strings are text here.
  const hostile = renderScoreboard(model, { round: `<img src=x onerror=alert(1)> "round" & more` });
  assert.doesNotMatch(hostile, /<img/);
  assert.ok(hostile.includes(`<span class="sb-round">&lt;img src=x onerror=alert(1)&gt; &quot;round&quot; &amp; more</span>`));
  for (const nothing of ["", "   ", null, undefined, 12, {}]) assert.doesNotMatch(renderScoreboard(model, { round: nothing }), /sb-round/);

  // mountScoreboard hands the option on.
  let written = "";
  const board = mountScoreboard({ set innerHTML(value) { written = value; } });
  board.update(model, { round: "round fixture" });
  assert.ok(written.includes(`<span class="sb-round">round fixture</span>`));
});

test("the row of the selected lookout is marked, and no other", () => {
  const model = modelAt(MID);
  const plain = bodyRowsOf(renderScoreboard(model));
  for (const row of plain) assert.doesNotMatch(row, /data-selected=/);
  const picked = bodyRowsOf(renderScoreboard(model, { selected: "fixture-slow" }));
  assert.deepEqual(
    picked.map((row) => /^<tr[^>]* data-selected="1"/.test(row)),
    [false, true, false, false],
  );
});

test("with the speed dial off 1 the caption says the answer times are the recorded ones", () => {
  const model = modelAt(MID);
  assert.equal(model.latencyScale, 1);
  assert.doesNotMatch(renderScoreboard(model), /as recorded/);
  const slowed = scoreModel(frameAt(show, MID), loaded, { latencyScale: 3 });
  assert.equal(slowed.latencyScale, 3);
  assert.match(renderScoreboard(slowed), /answer times are as recorded; the stage plays them 3 times as long/);
  // The number in the cell is the same recorded median either way.
  assert.equal(slowed.rows[0].medianLatencyMs, model.rows[0].medianLatencyMs);
});

// -------------------------------------------------------------- renderNameplate

const widthsOf = (html) =>
  Object.fromEntries(
    [...html.matchAll(/data-meter="(king|walls|gold)"[^>]*>\s*<span class="np-fill" style="width:(\d+)%"/g)].map((match) => [
      match[1],
      Number(match[2]),
    ]),
  );

test("renderNameplate has the name, the badge and three meters with a width in percent", () => {
  const row = rowAt(MID, "fixture-steady");
  const html = renderNameplate(row);
  assert.match(html, /^<div class="np"/);
  assert.ok(stripTags(html).includes("fixture-steady"));
  assert.ok(stripTags(html).includes("fixture, not a model"));
  // 100 of 100, 220 of 300, 7392.0225 of 10000: cut to whole percent.
  assert.deepEqual(widthsOf(html), { king: 100, walls: 73, gold: 73 });
  assert.doesNotMatch(html, /data-out=/);
});

test("a meter is cut, is never empty while something is left and never over full", () => {
  const base = rowAt(0, "fixture-steady");
  assert.deepEqual(widthsOf(renderNameplate(base)), { king: 100, walls: 100, gold: 100 });
  assert.deepEqual(widthsOf(renderNameplate({ ...base, kingHp: 99.9, wallHp: 1, gold: 12500 })), { king: 99, walls: 1, gold: 100 });
  assert.deepEqual(widthsOf(renderNameplate({ ...base, kingHp: 0.4, wallHp: 0, gold: 0.325 })), { king: 1, walls: 0, gold: 1 });
});

test("the nameplate of a castle that is out says so", () => {
  const html = renderNameplate(rowAt(END, "fixture-sloppy"));
  assert.match(html, /^<div class="np"[^>]* data-out="1"/);
  assert.ok(stripTags(html).includes("king fell"));
  assert.equal(widthsOf(html).king, 0);
});

// -------------------------------------------------------------- mountScoreboard

test("mountScoreboard rewrites the element only when the rendered table changed", () => {
  const writes = [];
  const element = {
    set innerHTML(value) {
      writes.push(value);
    },
  };
  const board = mountScoreboard(element);
  board.update(modelAt(MID));
  assert.equal(writes.length, 1);
  assert.equal(writes[0], renderScoreboard(modelAt(MID)));

  // The same moment again, as a new model object: nothing to write.
  board.update(modelAt(MID));
  board.update(modelAt(MID));
  assert.equal(writes.length, 1);

  board.update(modelAt(END));
  assert.equal(writes.length, 2);
  assert.equal(writes[1], renderScoreboard(modelAt(END)));
});

// ------------------------------------------------------------------ the drawer

const alarmOutcome = loaded.round.timeline.find((outcome) => outcome.decision?.action === "alarm" && outcome.result === "stopped");
const alarmReport = reportFor(loaded, alarmOutcome.model, alarmOutcome.eventId);

test("the drawer's head has a jump button for each of the report's five steps, in order, and a close button", () => {
  const html = renderDrawerHead(alarmReport);
  assert.match(html, /^<div class="board-drawer-head">/);
  const jumps = [...html.matchAll(/<button type="button" class="drawer-jump" data-jump="([a-z]+)"[^>]*><span class="drawer-step">(\d)<\/span>([^<]*)<\/button>/g)];
  assert.deepEqual(jumps.map((match) => match[1]), [...SECTIONS]);
  assert.deepEqual(jumps.map((match) => match[2]), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(jumps.map((match) => match[3].trim()), ["seen", "questions", "code", "table", "result"]);
  assert.equal(html.match(/<button type="button" class="drawer-close"[^>]*>close<\/button>/g).length, 1);
  // Every section the buttons name is in the report that follows.
  const report = renderReport(alarmReport);
  for (const section of SECTIONS) assert.ok(report.includes(`data-section="${section}"`), section);
});

test("the drawer's head says what came of it, so the result is the first thing read", () => {
  const html = renderDrawerHead(alarmReport);
  assert.equal(alarmReport.happened.result, "stopped");
  assert.ok(html.includes(`<p class="drawer-result" data-result="stopped">${alarmReport.happened.sentence}</p>`));

  // Every kind of report the fixture round has: the head carries its sentence.
  for (const name of NAMES) {
    for (const result of RESULTS) {
      const outcome = loaded.round.timeline.find((candidate) => candidate.model === name && candidate.result === result);
      if (!outcome) continue;
      const report = reportFor(loaded, name, outcome.eventId);
      const head = renderDrawerHead(report);
      assert.ok(stripTags(head).includes(report.happened.sentence), `${name} ${result}`);
      assert.ok(head.includes(` data-result="${result}"`), `${name} ${result}`);
    }
  }
  // A visitor after the fall: nobody looked, and the head says so.
  const after = reportFor(loaded, "fixture-sloppy", loaded.events[loaded.events.length - 1].id);
  assert.equal(after.happened.result, null);
  assert.ok(renderDrawerHead(after).includes(`<p class="drawer-result" data-result="none">${after.happened.sentence}</p>`));
});

test("the drawer's head escapes what it is given and holds without a report", () => {
  const hostile = { happened: { result: `"><script>`, sentence: `<img src=x onerror=alert(1)> & more` } };
  const html = renderDrawerHead(hostile);
  assert.doesNotMatch(html, /<img|<script/);
  assert.ok(html.includes(`<p class="drawer-result" data-result="other">&lt;img src=x onerror=alert(1)&gt; &amp; more</p>`));
  for (const nothing of [null, undefined, {}, { happened: {} }]) {
    const bare = renderDrawerHead(nothing);
    assert.doesNotMatch(bare, /drawer-result/);
    assert.equal(bare.match(/class="drawer-jump"/g).length, 5);
  }
});

// What mountDrawer needs of the element it is given, and no more.
const fakeDrawer = () => {
  const listeners = { element: new Map(), document: new Map() };
  const scrolled = [];
  const properties = new Map();
  const attributes = new Map();
  const element = {
    innerHTML: "",
    scrollTop: 99,
    style: { setProperty: (name, value) => properties.set(name, value) },
    setAttribute: (name, value) => attributes.set(name, String(value)),
    removeAttribute: (name) => attributes.delete(name),
    getAttribute: (name) => attributes.get(name) ?? null,
    addEventListener: (type, listener) => listeners.element.set(type, listener),
    removeEventListener: (type, listener) => listeners.element.get(type) === listener && listeners.element.delete(type),
    contains: () => true,
    querySelector(selector) {
      const section = /^\[data-section="([a-z]+)"\]$/.exec(selector)?.[1];
      if (section && element.innerHTML.includes(`data-section="${section}"`)) return { scrollIntoView: (how) => scrolled.push([section, how]) };
      return null;
    },
    ownerDocument: {
      addEventListener: (type, listener) => listeners.document.set(type, listener),
      removeEventListener: (type, listener) => listeners.document.get(type) === listener && listeners.document.delete(type),
    },
  };
  // A click on a button of the head, as the browser hands it over.
  const click = (button) =>
    listeners.element.get("click")?.({
      target: {
        closest: (selector) => {
          assert.equal(selector, "[data-jump], .drawer-close");
          return {
            dataset: button.jump === undefined ? {} : { jump: button.jump },
            classList: { contains: (name) => name === "drawer-close" && button.close === true },
          };
        },
      },
    });
  const key = (name, over = {}) => listeners.document.get("keydown")?.({ key: name, ...over });
  return { element, attributes, properties, scrolled, listeners, click, key };
};

test("mountDrawer shows a report under its head, opens the drawer at the top and closes it again", () => {
  const { element, attributes } = fakeDrawer();
  const drawer = mountDrawer(element);
  assert.equal(drawer.isOpen(), false);
  assert.equal(attributes.has("data-open"), false);

  drawer.open(alarmReport);
  assert.equal(element.innerHTML, renderDrawerHead(alarmReport) + renderReport(alarmReport));
  assert.equal(attributes.get("data-open"), "1");
  assert.equal(element.scrollTop, 0);
  assert.equal(drawer.isOpen(), true);

  drawer.close();
  assert.equal(attributes.has("data-open"), false);
  assert.equal(drawer.isOpen(), false);
});

test("a jump button brings its step of the report to the top of the drawer", () => {
  const { element, scrolled, click } = fakeDrawer();
  mountDrawer(element).open(alarmReport);
  for (const section of SECTIONS) click({ jump: section });
  assert.deepEqual(scrolled, SECTIONS.map((section) => [section, { block: "start" }]));
  // A name that is not a step of the report is not looked for.
  click({ jump: 'x"],[data-x="' });
  click({ jump: "constructor" });
  assert.equal(scrolled.length, SECTIONS.length);
});

test("the close button and the escape key close the drawer and tell the page, once", () => {
  const { element, attributes, click, key } = fakeDrawer();
  let closed = 0;
  const drawer = mountDrawer(element, { onClose: () => (closed += 1) });
  // Closed: escape is nobody's business here.
  key("Escape");
  assert.equal(closed, 0);

  drawer.open(alarmReport);
  click({ close: true });
  assert.equal(attributes.has("data-open"), false);
  assert.equal(closed, 1);

  drawer.open(alarmReport);
  key("a");
  key("Escape", { defaultPrevented: true });
  assert.equal(drawer.isOpen(), true);
  key("Escape");
  assert.equal(drawer.isOpen(), false);
  assert.equal(closed, 2);
  key("Escape");
  assert.equal(closed, 2);
});

test("mountDrawer gives the noul bar the truth table's two lines from the config", () => {
  const { element, properties } = fakeDrawer();
  mountDrawer(element);
  assert.equal(Number(properties.get("--line-unsure")), CONFIG.thresholds.unsure * 100);
  assert.equal(Number(properties.get("--line-alarm")), CONFIG.thresholds.alarm * 100);
  const other = fakeDrawer();
  mountDrawer(other.element, { config: { ...CONFIG, thresholds: { unsure: 0.2, alarm: 0.9 } } });
  assert.equal(Number(other.properties.get("--line-unsure")), 20);
  assert.equal(Number(other.properties.get("--line-alarm")), 90);
});

test("destroy takes the drawer's listeners away", () => {
  const { element, listeners } = fakeDrawer();
  const drawer = mountDrawer(element);
  assert.equal(listeners.element.size, 1);
  assert.equal(listeners.document.size, 1);
  drawer.destroy();
  assert.equal(listeners.element.size, 0);
  assert.equal(listeners.document.size, 0);
});

// -------------------------------------------------------------------- board.css

const css = read("siege", "board.css");
// Without comments, so a class named in a comment does not count as styled.
const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");

const classesIn = (html) => {
  const names = new Set();
  for (const match of html.matchAll(/ class="([^"]*)"/g)) {
    for (const name of match[1].split(/\s+/)) if (name !== "") names.add(name);
  }
  return names;
};
const dataAttributesIn = (html) => new Set([...html.matchAll(/ (data-[a-z-]+)="/g)].map((match) => match[1]));

// One report per result the fixture round has, per lookout, and one for a
// visitor that came after a castle fell: every branch of renderReport.
const reportHtml = () => {
  const pieces = [];
  for (const name of NAMES) {
    for (const result of RESULTS) {
      const outcome = loaded.round.timeline.find((candidate) => candidate.model === name && candidate.result === result);
      if (outcome) pieces.push(renderReport(reportFor(loaded, name, outcome.eventId)));
    }
    for (const action of ["alarm", "unsure", "pass", "silent"]) {
      const outcome = loaded.round.timeline.find((candidate) => candidate.model === name && candidate.decision?.action === action);
      if (outcome) pieces.push(renderReport(reportFor(loaded, name, outcome.eventId)));
    }
  }
  pieces.push(renderReport(reportFor(loaded, "fixture-sloppy", loaded.events[loaded.events.length - 1].id)));
  return pieces.join("\n");
};
const closingHtml = () => renderClosing({ paper: PAPER, summary: summarise(loaded), meta: loaded.meta });
const ownHtml = () =>
  renderScoreboard(modelAt(END)) +
  renderScoreboard(modelAt(MID), { selected: NAMES[0], round: "round fixture" }) +
  NAMES.map((name) => renderNameplate(rowAt(END, name))).join("") +
  renderDrawerHead(alarmReport);

const hasClassRule = (name) => new RegExp(`\\.${name.replace(/[-]/g, "\\-")}(?![A-Za-z0-9_-])`).test(rules);
const hasAttributeRule = (name) => rules.includes(`[${name}`);

test("board.css has a rule for every class the report, the closing card and the scoreboard emit", () => {
  for (const [what, html] of [["report", reportHtml()], ["closing card", closingHtml()], ["scoreboard", ownHtml()]]) {
    const names = [...classesIn(html)];
    assert.ok(names.length > 5, `${what}: classes were found`);
    const unstyled = names.filter((name) => !hasClassRule(name));
    assert.deepEqual(unstyled, [], `${what}: classes without a rule in board.css`);
  }
});

test("board.css has a rule for every data attribute they emit", () => {
  for (const [what, html] of [["report", reportHtml()], ["closing card", closingHtml()], ["scoreboard", ownHtml()]]) {
    const names = [...dataAttributesIn(html)];
    assert.ok(names.length > 2, `${what}: data attributes were found`);
    const unstyled = names.filter((name) => !hasAttributeRule(name));
    assert.deepEqual(unstyled, [], `${what}: data attributes without a rule in board.css`);
  }
});

test("board.css sets no text under 13px", () => {
  const sizes = [...rules.matchAll(/font-size:\s*([0-9.]+)px/g)].map((match) => Number(match[1]));
  assert.ok(sizes.length > 10);
  assert.deepEqual(sizes.filter((size) => size < 13), []);
  // No shorthand that could hide a size, and no size in units that scale down.
  assert.doesNotMatch(rules, /(^|[;{\s])font:\s/);
  assert.doesNotMatch(rules, /font-size:\s*[0-9.]+(em|rem|%|vw|vh)/);
});

test("board.css keeps to the brand: one pink, pixelated stage, visible focus, reduced motion", () => {
  const colours = new Set([...rules.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0].toLowerCase()));
  // Black, white, the two greys of style.css and the one pink.
  assert.deepEqual([...colours].sort(), ["#000000", "#3a3a3a", "#9a9a9a", "#f386a1", "#fefefe"]);
  assert.match(rules, /image-rendering:\s*pixelated/);
  assert.match(rules, /:focus-visible/);
  assert.match(rules, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(rules, /font-variant-numeric:\s*tabular-nums/);
  // The noul bar reads its width from the whole percent report.js writes.
  for (const percent of [0, 1, 37, 69, 100]) assert.ok(rules.includes(`[data-pct="${percent}"]`), `data-pct ${percent}`);
});

// Every rule of the sheet as [selector, declarations], media queries opened up.
const ruleList = (() => {
  const list = [];
  const walk = (text, media) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let close = open + 1;
      while (close < text.length && depth > 0) {
        if (text[close] === "{") depth += 1;
        else if (text[close] === "}") depth -= 1;
        close += 1;
      }
      const body = text.slice(open + 1, close - 1);
      if (head.startsWith("@media")) walk(body, head);
      else list.push({ selector: head.replace(/\s+/g, " "), body, media });
      i = close;
    }
  };
  walk(rules, null);
  return list;
})();

test("pink is the alarm and nothing else: what is picked or pressed is not pink", () => {
  assert.ok(ruleList.length > 200, `${ruleList.length} rules read`);
  const pink = ruleList.filter((rule) => rule.selector !== ":root" && /var\(--pink\)|#f386a1/i.test(rule.body));
  assert.ok(pink.length >= 4, "the alarm is shown in pink");
  for (const rule of pink) {
    for (const selector of rule.selector.split(",")) assert.match(selector, /alarm/, `pink in a rule that is not about an alarm: ${selector.trim()}`);
  }
  // The picked row is marked, and in white.
  const picked = ruleList.filter((rule) => rule.selector.includes('[data-selected="1"]'));
  assert.ok(picked.length >= 2);
  assert.ok(picked.some((rule) => /box-shadow:[^;]*var\(--paper\)/.test(rule.body)), "a white bar on the picked row");
});

test("the scoreboard fits a 1280px window", () => {
  const table = ruleList.find((rule) => rule.selector === ".sb");
  const min = Number(/min-width:\s*([0-9.]+)px/.exec(table.body)[1]);
  const box = ruleList.find((rule) => rule.selector === ".board-score");
  const padding = /padding:\s*0 ([0-9.]+)px/.exec(box.body);
  assert.ok(padding, "the box's side padding is read");
  // The table, the box's padding on both sides and a scroll bar.
  assert.ok(min + 2 * Number(padding[1]) + 16 <= 1280, `${min}px of table`);
  // The shares of the twelve columns add up to the whole table.
  const width = (selector) => Number(/width:\s*([0-9.]+)%/.exec(ruleList.find((rule) => rule.selector === selector).body)[1]);
  const shares = Array.from({ length: 12 }, (_, index) => (index === 0 ? width(".sb-h-lookout") : width(".sb-h-num")));
  for (const rule of ruleList) {
    const share = /(?:^|;|\s)width:\s*([0-9.]+)%/.exec(rule.body);
    const children = [...rule.selector.matchAll(/\.sb-h:nth-child\((\d+)\)/g)].map((match) => Number(match[1]));
    if (share && children.length > 0 && !rule.body.includes("border")) for (const child of children) shares[child - 1] = Number(share[1]);
  }
  assert.equal(Math.round(shares.reduce((total, share) => total + share, 0) * 100) / 100, 100, shares.join(" + "));
});

test("the stage takes a multiple only where the bar and the scoreboard still fit under and over it", () => {
  const scaled = ruleList
    .map((rule) => ({
      scale: Number(/--stage-scale:\s*(\d+)/.exec(rule.body)?.[1]),
      width: Number(/min-width:\s*(\d+)px/.exec(rule.media ?? "")?.[1]),
      height: Number(/min-height:\s*(\d+)px/.exec(rule.media ?? "")?.[1]),
      rule,
    }))
    .filter((entry) => entry.rule.selector === ":root" && entry.rule.media !== null && entry.scale > 1);
  assert.deepEqual(scaled.map((entry) => entry.scale), [2, 3, 4]);
  for (const { scale, width, height } of scaled) {
    assert.ok(width >= 960 * scale, `${scale}x needs ${960 * scale}px of width`);
    // 540px of stage per multiple, and at least 440px for the bar, the gaps
    // and four rows of scoreboard. At 1080px of height the stage is not doubled.
    assert.ok(height >= 540 * scale + 440, `${scale}x from a height of ${height}px`);
  }
});

test("with a report open the page stands beside the drawer, not under it", () => {
  const open = ruleList.filter((rule) => rule.selector.includes('.board-drawer[data-open="1"]') && /padding-right:\s*var\(--drawer-w\)/.test(rule.body));
  assert.equal(open.length, 1);
  // From the width that holds the stage and the drawer, which a 1600px window has.
  const from = Number(/min-width:\s*(\d+)px/.exec(open[0].media)[1]);
  const drawer = Number(/--drawer-w:\s*(\d+)px/.exec(rules)[1]);
  assert.ok(from >= 960 + drawer && from <= 1600, `from ${from}px`);
  assert.match(open[0].selector, /^\.board-page:has\(/);
});

test("in the truth table a row that did not fire is grey, the unsure middle too", () => {
  const middle = ruleList.filter((rule) => rule.selector.includes('.truth-row[data-middle="true"]'));
  assert.ok(middle.length >= 4);
  for (const rule of middle) {
    if (rule.selector.includes('[data-active="true"]')) continue;
    assert.doesNotMatch(rule.body, /var\(--paper\)/, `white in ${rule.selector}`);
  }
  const quiet = ruleList.find((rule) => rule.selector === '.report .truth-row[data-middle="true"][data-active="false"]');
  assert.ok(quiet, "a rule for the middle row that did not fire");
  assert.match(quiet.body, /(^|;|\s)color:\s*var\(--mute\)/);
  assert.match(quiet.body, /outline-color:\s*var\(--mute\)/);
});

// ------------------------------------------- fix round: a castle that cannot pay

test("a castle that cannot pay to look says so on its row, its lamp and its plate", () => {
  const broke = rowAt(70, "fixture-pricey");
  assert.equal(broke.cannotPay, true);
  assert.equal(broke.lamp, "broke");
  const plate = renderNameplate(broke);
  assert.match(plate, /^<div class="np"[^>]* data-broke="1"/);
  assert.ok(stripTags(plate).includes("cannot pay to look"), "the gold meter's label says it");
  // The gold meter is still there, labelled in words.
  assert.equal(Object.keys(widthsOf(plate)).length, 3);
  const row = bodyRowsOf(renderScoreboard(modelAt(70)))[3];
  assert.match(row, /<span class="sb-lamp" data-lamp="broke" role="img" aria-label="cannot pay to look"><\/span>/);

  const paying = rowAt(MID, "fixture-steady");
  assert.equal(paying.cannotPay, false);
  assert.doesNotMatch(renderNameplate(paying), /data-broke|cannot pay/);
  assert.equal(rowAt(END, "fixture-pricey").cannotPay, false, "a castle that is out has nothing to pay for");
});
