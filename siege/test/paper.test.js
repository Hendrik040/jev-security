import { test } from "node:test";
import assert from "node:assert/strict";

import { PAPER } from "../src/paper.js";

// The expected numbers are typed here from Tables 2 and 4 of the paper, not
// read from the code under test.

const row = (id) => PAPER.rows.find((candidate) => candidate.id === id);

test("the source line names the paper, its arXiv version and the tables", () => {
  assert.equal(PAPER.source, "Jev-IDS, arXiv:2610.01079v1, Tables 2-4");
});

test("the dataset is NSL-KDD with 2,000 flows", () => {
  assert.equal(PAPER.dataset.name, "NSL-KDD");
  assert.equal(PAPER.dataset.flows, 2000);
  assert.equal(PAPER.dataset.text, "NSL-KDD, 2,000 flows");
  assert.match(PAPER.dataset.where, /^Table 2\b/);
});

test("the two detectors are named as the tables name them, at k = 1", () => {
  assert.deepEqual(PAPER.detectors, { jev: "Jev", gemini: "Gemini 3.6 Flash" });
  assert.equal(PAPER.k, 1);
});

test("rows hold the k = 1 numbers of Tables 2 and 4, value and text", () => {
  assert.deepEqual(
    PAPER.rows.map((r) => r.id),
    ["f1", "precision", "recall", "latency", "cost"],
  );
  const got = Object.fromEntries(PAPER.rows.map((r) => [r.id, [r.jev.value, r.jev.text, r.gemini.value, r.gemini.text]]));
  assert.deepEqual(got, {
    f1: [0.856, "0.856", 0.88, "0.880"],
    precision: [0.953, "0.953", 0.942, "0.942"],
    recall: [0.778, "0.778", 0.826, "0.826"],
    latency: [0.315, "315 ms", 2.42, "2.42 s"],
    cost: [74, "$74", 1651, "$1,651"],
  });
});

test("every number says where it stands, and only Tables 2 to 4 are quoted", () => {
  for (const r of PAPER.rows) {
    assert.match(r.where, /^Table [234], k = 1$/, r.id);
    assert.ok(typeof r.label === "string" && r.label !== "", r.id);
    assert.ok(typeof r.unit === "string", r.id);
  }
  assert.equal(row("f1").where, "Table 2, k = 1");
  assert.equal(row("precision").where, "Table 2, k = 1");
  assert.equal(row("recall").where, "Table 2, k = 1");
  assert.equal(row("latency").where, "Table 4, k = 1");
  assert.equal(row("cost").where, "Table 4, k = 1");
  assert.match(row("cost").label, /per million/i);
});

test("each row says who is ahead, and that is computed from the two numbers", () => {
  // Higher is better for F1, precision and recall; lower for latency and cost.
  assert.deepEqual(
    PAPER.rows.map((r) => [r.id, r.better, r.ahead]),
    [
      ["f1", "higher", "gemini"],
      ["precision", "higher", "jev"],
      ["recall", "higher", "gemini"],
      ["latency", "lower", "jev"],
      ["cost", "lower", "jev"],
    ],
  );
  for (const r of PAPER.rows) {
    const jevAhead = r.better === "higher" ? r.jev.value > r.gemini.value : r.jev.value < r.gemini.value;
    assert.equal(r.ahead, jevAhead ? "jev" : "gemini", r.id);
  }
});

test("one note says in plain words that Jev is not the more accurate of the two", () => {
  assert.ok(Array.isArray(PAPER.notes) && PAPER.notes.length >= 1);
  const plain = PAPER.notes.find((note) => /not the more accurate/.test(note));
  assert.ok(plain, "a note says Jev is not the more accurate");
  assert.match(plain, /Jev/);
  assert.match(plain, /speed and price/);
  assert.match(plain, /0\.880/);
  assert.match(plain, /0\.856/);
});

test("one note says the paper's test and ours are different tests", () => {
  assert.ok(PAPER.notes.some((note) => /our own/.test(note) && /NSL-KDD/.test(note)));
});

test("nothing from the abstract or the conclusion: no other model, no 'best', no '5,400'", () => {
  const all = JSON.stringify(PAPER);
  assert.doesNotMatch(all, /GPT|Luna|5,400|best overall|outperform/i);
});

test("the paper's numbers cannot be edited by the page", () => {
  assert.ok(Object.isFrozen(PAPER) && Object.isFrozen(PAPER.rows) && Object.isFrozen(PAPER.rows[0].jev));
});
