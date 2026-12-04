// The page for a lookout asked the version 2 questions: its name says so, its
// report shows the v2 cards, the code facts and the v2 truth table (the row
// that fired highlighted), and the closing card says its questions were tuned
// on this scenario. The other lookouts' reports stay as they were.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, dirname } from "node:path";

import { CONFIG } from "../src/config.js";
import { buildRound } from "../src/load.js";
import { renderClosing, renderReport, reportFor, summarise } from "../src/report.js";
import { renderNameplate, renderScoreboard, scoreModel } from "../src/panel.js";
import { PAPER } from "../src/paper.js";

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

const loaded = await load("live/2026-12-03-jev-v2");
const sides = loaded.v2ByModel["jev-v2"];
const looked = (eventId) => loaded.round.timeline.some((o) => o.model === "jev-v2" && o.eventId === eventId && o.decision);
const firstWhere = (fits) => Object.values(sides).find((row) => fits(row) && looked(row.event_id));

test("a jev-v2 report shows the v2 cards with the values from the sidecar", () => {
  const side = firstWhere((row) => row.rule === "code_in_data >= 0.7");
  const report = reportFor(loaded, "jev-v2", side.event_id);
  assert.equal(report.questionSet, "v2");
  assert.equal(report.lookout.label, "jev (questions v2)");
  assert.deepEqual(
    report.cards.map((card) => card.id),
    Object.keys(loaded.questions.jev_v2.questions),
  );
  const code = report.cards.find((card) => card.id === "code_in_data");
  assert.equal(code.answer, side.values.code_in_data);
  const kind = report.cards.find((card) => card.id === "code_kind");
  assert.equal(kind.answer, side.values.code_kind);
  assert.ok(kind.top.length === 3 && kind.top[0].option === side.values.code_kind);
  assert.equal(kind.criteria.filter((c) => c.picked).length, 1);
});

test("a jev-v2 report shows the code facts the questions were asked over", () => {
  const side = firstWhere((row) => Object.keys(row.entered_values).length > 0);
  const report = reportFor(loaded, "jev-v2", side.event_id);
  assert.deepEqual(
    report.codeFacts.counts.map((row) => [row.label, row.value]),
    Object.entries(side.worded_counts),
  );
  assert.deepEqual(
    report.codeFacts.entered.map((row) => [row.label, row.value]),
    Object.entries(side.entered_values),
  );
  assert.ok(report.codeFacts.numbers.some((row) => row.label === "requests_from_source_10s"));
  const html = renderReport(report);
  // step 3 of the drawer ("code") jumps to it: it is what code did for this lookout
  assert.match(html, /class="report-code-facts" data-section="code"/);
  assert.doesNotMatch(html, /forcedPick/);
});

for (const [what, fits, rowRule] of [
  ["an alarm on a payload", (row) => row.rule === "code_in_data >= 0.7", "code_in_data >= 0.7"],
  ["the ram code rule", (row) => row.rule.startsWith("requests_from_source_10s"), "requests_from_source_10s > 40"],
  ["unsure", (row) => row.action === "unsure", "between 0.3 and 0.7"],
  ["a pass", (row) => row.action === "pass", "every question below 0.3"],
]) {
  test(`the v2 truth table lights the row that fired: ${what}`, () => {
    const side = firstWhere(fits);
    const report = reportFor(loaded, "jev-v2", side.event_id);
    assert.equal(report.table.length, loaded.questions.jev_v2.truth_table.length);
    const active = report.table.filter((row) => row.active);
    assert.equal(active.length, 1);
    assert.equal(active[0].rule, rowRule);
    assert.equal(report.fired, side.rule);
    assert.equal(report.action, side.action); // rules.js on the line agrees with the truth table
    const html = renderReport(report);
    assert.match(html, /truth-row[^>]*data-active="true"/);
    assert.ok(html.includes("jev (questions v2)"));
  });
}

test("the other lookouts' reports on the same visitor stay version 1", () => {
  const side = firstWhere((row) => row.action === "alarm");
  const report = reportFor(loaded, "haiku-5.5", side.event_id);
  assert.equal(report.questionSet, "v1");
  assert.deepEqual(report.cards.map((card) => card.id), ["any_attack", "hostile", "kind", "severity"]);
  assert.equal(report.codeFacts, null);
  assert.match(renderReport(report), /forcedPick/);
});

test("nameplate and scoreboard name the lookout jev (questions v2)", () => {
  const frame = { castles: loaded.round.castles };
  const model = scoreModel(frame, loaded, {});
  const row = model.rows.find((r) => r.name === "jev-v2");
  assert.equal(row.label, "jev (questions v2)");
  assert.match(renderNameplate(row), /np-name">jev \(questions v2\)</);
  assert.match(renderScoreboard(model), /sb-name">jev \(questions v2\)</);
  assert.equal(model.rows.find((r) => r.name === "haiku-5.5").label, "haiku-5.5");
});

test("the closing card says jev-v2's questions were tuned on this scenario, and which lookouts were copied", () => {
  const html = renderClosing({ paper: PAPER, summary: summarise(loaded), meta: loaded.meta });
  assert.match(html, /jev \(questions v2\)/);
  assert.equal((html.match(/class="own-tuned"/g) ?? []).length, 1);
  assert.match(html, /tuned on this scenario/);
  assert.match(html, /copied from round live\/2026-11-29-sol/);
});

test("a round of before has no such sentence on its closing card", async () => {
  const before = await load("live/2026-11-29-sol");
  const html = renderClosing({ paper: PAPER, summary: summarise(before), meta: before.meta });
  assert.doesNotMatch(html, /own-tuned|own-copied/);
});
