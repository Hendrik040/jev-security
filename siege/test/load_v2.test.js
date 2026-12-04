// A round whose lookouts were asked different question sets: version 1 (the
// four questions shared with the language models) and version 2 (Jev's seven
// narrow questions and a truth table, recorder/questions_v2.py). A v2 lookout
// keeps its answer line in the usual format and has a sidecar file with the
// raw v2 answers, each line pinned to the v2 questions hash.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, dirname } from "node:path";

import { CONFIG } from "../src/config.js";
import { buildRound, checkRound, loadRound } from "../src/load.js";

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const eid = (n) => `e${String(n).padStart(4, "0")}`;

const V1 = "c0a8bb7a3e48455787d550b708df7fa8c51ddf54c52fb56fdbee2a25f76ee131";
const V2 = "bf7c50614e587a2f10971f7094168be141d14d74cd4cbd397a16f57a7f2dc6ba";

const events = Array.from({ length: 12 }, (_, i) => ({
  id: eid(i + 1),
  wave: 1,
  t: i,
  truth: i % 3 === 0 ? "scouts" : "benign",
  record: { method: "GET", path: `/p/${i}`, query: "", headers: {}, source_ip: "10.0.0.1", body: "" },
  facts: { requests_from_source_10s: 1, failed_logins_60s: 0, session_origin_changed: false, site_requests_10s: 1, distinct_sources_10s: 1 },
}));
const scenarioText = jsonl(events);
const SCENARIO = sha(scenarioText);

const line = (event, model) => ({
  event_id: event.id, model, ok: true, error: null, any_attack: 0.1, hostile: 0.1, kind: "scouts", kind_probs: null,
  severity: 0.2, latency_s: 0.1, input_tokens: 1500, output_tokens: 0, cost_usd: 0.00006, scenario_sha256: SCENARIO,
});
const side = (event, over = {}) => ({
  event_id: event.id,
  values: { non_public: 0.1, code_in_data: 0.1, code_kind: "database_query_or_file_path", junk_values: 0.1, access_change: 0.01, sends_value: 0.01, takes_data: 0.01, severity: 0.2 },
  probabilities: null, action: "pass", kind: null, rule: "every question below 0.3",
  entered_values: {}, worded_counts: { requests_from_this_address: "about what one person sends" },
  questions_sha256: V2, scenario_sha256: SCENARIO, ...over,
});

const round = (over = {}) => {
  const meta = {
    round: "live/test", scenario_file: "scenarios/siege-v1.jsonl", scenario_sha256: SCENARIO,
    questions_sha256: V1, questions_v2_sha256: V2, created: "2026-12-03T10:00:00Z",
    models: [
      { name: "jev-v2", model_id: "jev-1.14.0", file: "jev-v2.jsonl", fixture: false, questions: "v2", v2_file: "jev-v2.v2.jsonl", last_recorded: "2026-12-03T10:00:00Z" },
      { name: "haiku-5.5", model_id: "claude-haiku-5-5", file: "haiku-5.5.jsonl", fixture: false, questions: "v1", copied_from: "live/2026-11-29-sol", last_recorded: "2026-11-29T09:29:03-08:00" },
    ],
    prices: {},
    ...over.meta,
  };
  const recordings = {
    "jev-v2.jsonl": jsonl(events.map((e) => line(e, "jev-1.14.0"))),
    "jev-v2.v2.jsonl": jsonl(events.map((e) => side(e))),
    "haiku-5.5.jsonl": jsonl(events.map((e) => line(e, "claude-haiku-5-5"))),
    ...over.recordings,
  };
  const questions = over.questions === undefined ? { questions_sha256: V1, questions: {}, jev_v2: { questions_sha256: V2, questions: {}, truth_table: [] } } : over.questions;
  return { meta, recordings, questions };
};

const refusal = async ({ meta, recordings, questions }) => {
  const found = await checkRound(meta, scenarioText, recordings, questions);
  assert.equal(found.ok, false);
  return found.message;
};

test("a round with a v2 lookout loads; each lookout says which questions it was asked and how it is named", async () => {
  const { meta, recordings, questions } = round();
  const loaded = await buildRound(meta, scenarioText, recordings, CONFIG, questions);
  const [jev, haiku] = loaded.lookouts;
  assert.equal(jev.questions, "v2");
  assert.equal(jev.label, "jev (questions v2)");
  assert.equal(haiku.questions, "v1");
  assert.equal(haiku.label, "haiku-5.5");
  assert.equal(haiku.copiedFrom, "live/2026-11-29-sol");
  assert.equal(loaded.v2ByModel["jev-v2"][eid(3)].rule, "every question below 0.3");
  assert.equal(loaded.v2ByModel["haiku-5.5"], undefined);
});

test("a round without any v2 lookout needs none of it", async () => {
  const { meta, recordings } = round();
  const v1 = { ...meta, models: [meta.models[1]] };
  delete v1.questions_v2_sha256;
  delete v1.models[0].questions;
  const loaded = await buildRound(v1, scenarioText, { "haiku-5.5.jsonl": recordings["haiku-5.5.jsonl"] });
  assert.equal(loaded.lookouts[0].questions, "v1");
  assert.deepEqual(loaded.v2ByModel, {});
});

test("a v2 lookout without its sidecar file is refused, naming the file", async () => {
  const r = round();
  delete r.recordings["jev-v2.v2.jsonl"];
  assert.match(await refusal(r), /jev-v2\.v2\.jsonl/);
});

test("a sidecar line given to other v2 questions is refused, naming file and event", async () => {
  const lines = events.map((e, i) => side(e, i === 4 ? { questions_sha256: "0".repeat(64) } : {}));
  const message = await refusal(round({ recordings: { "jev-v2.v2.jsonl": jsonl(lines) } }));
  assert.match(message, /jev-v2\.v2\.jsonl/);
  assert.match(message, /e0005/);
  assert.match(message, /version 2/);
});

test("a sidecar line from another scenario is refused", async () => {
  const lines = events.map((e, i) => side(e, i === 2 ? { scenario_sha256: "1".repeat(64) } : {}));
  assert.match(await refusal(round({ recordings: { "jev-v2.v2.jsonl": jsonl(lines) } })), /e0003/);
});

test("a sidecar that misses an event or answers one twice is refused", async () => {
  const missing = jsonl(events.slice(0, -1).map((e) => side(e)));
  assert.match(await refusal(round({ recordings: { "jev-v2.v2.jsonl": missing } })), /e0012/);
  const twice = jsonl([...events.map((e) => side(e)), side(events[1])]);
  assert.match(await refusal(round({ recordings: { "jev-v2.v2.jsonl": twice } })), /e0002/);
});

test("meta.json must name a known question set, a v2 lookout its sidecar, and the round its v2 hash", async () => {
  const r = round();
  r.meta.models[1] = { ...r.meta.models[1], questions: "v3" };
  assert.match(await refusal(r), /v3/);
  const s = round();
  delete s.meta.models[0].v2_file;
  assert.match(await refusal(s), /jev-v2/);
  const t = round();
  delete t.meta.questions_v2_sha256;
  assert.match(await refusal(t), /questions_v2_sha256/);
});

test("questions.json must hold the v2 questions the round pins", async () => {
  const none = round({ questions: { questions_sha256: V1, questions: {} } });
  assert.match(await refusal(none), /version 2/);
  const other = round({ questions: { questions_sha256: V1, questions: {}, jev_v2: { questions_sha256: "2".repeat(64), questions: {} } } });
  assert.match(await refusal(other), /version 2/);
  assert.deepEqual(await checkRound(round().meta, scenarioText, round().recordings, null), { ok: true });
});

test("loadRound fetches the sidecar of a v2 lookout", async () => {
  const { meta, recordings, questions } = round();
  const base = "/recordings/live/test";
  const files = {
    [`${base}/meta.json`]: JSON.stringify(meta),
    [`${base}/questions.json`]: JSON.stringify(questions),
    "/scenarios/siege-v1.jsonl": scenarioText,
    ...Object.fromEntries(Object.entries(recordings).map(([file, text]) => [`${base}/${file}`, text])),
  };
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    return files[url] === undefined ? new Response("", { status: 404 }) : new Response(files[url]);
  };
  const loaded = await loadRound("", "live/test", { fetch });
  assert.ok(asked.includes(`${base}/jev-v2.v2.jsonl`));
  assert.equal(Object.keys(loaded.v2ByModel["jev-v2"]).length, events.length);
});

// ---- the rounds in recordings/ ----

const readRound = (name) => {
  const dir = resolvePath(REPO, "recordings", name);
  const meta = JSON.parse(readFileSync(resolvePath(dir, "meta.json"), "utf8"));
  const recordings = {};
  for (const model of meta.models) {
    recordings[model.file] = readFileSync(resolvePath(dir, model.file), "utf8");
    if (model.v2_file) recordings[model.v2_file] = readFileSync(resolvePath(dir, model.v2_file), "utf8");
  }
  const questions = JSON.parse(readFileSync(resolvePath(dir, "questions.json"), "utf8"));
  const scenario = readFileSync(resolvePath(REPO, meta.scenario_file), "utf8");
  return { meta, recordings, questions, scenario };
};

test("the recorded round live/2026-12-03-jev-v2 loads with jev-v2 and three copied lookouts", async () => {
  const { meta, recordings, questions, scenario } = readRound("live/2026-12-03-jev-v2");
  const loaded = await buildRound(meta, scenario, recordings, CONFIG, questions);
  assert.deepEqual(loaded.lookouts.map((l) => l.label), ["jev (questions v2)", "haiku-5.5", "sonnet-5.5", "sol-6.2"]);
  assert.equal(Object.keys(loaded.v2ByModel["jev-v2"]).length, 200);
  assert.ok(questions.jev_v2.truth_table.length > 0);
});

for (const name of ["fixture", "live/2026-11-29-sol"]) {
  test(`the round ${name} of before still loads, every lookout asked version 1`, async () => {
    const { meta, recordings, questions, scenario } = readRound(name);
    const loaded = await buildRound(meta, scenario, recordings, CONFIG, questions);
    assert.ok(loaded.lookouts.every((l) => l.questions === "v1" && l.label === l.name));
  });
}
