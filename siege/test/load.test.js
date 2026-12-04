import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { CONFIG } from "../src/config.js";
import { isAttack } from "../src/rules.js";
import { resolve } from "../src/sim.js";
import { badgeFor, buildRound, checkRound, loadRound, parseJsonl, sha256Hex } from "../src/load.js";

// Tiny scenario and recording texts built here, so these tests do not depend
// on scenarios/ or recordings/ existing. The expected hash comes from
// node:crypto, not from the code under test.

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const eid = (n) => `e${String(n).padStart(4, "0")}`;

const TRUTHS = ["benign", "scouts", "benign", "festival", "ladder_crew"];

const scenarioEvents = (count = 45) =>
  Array.from({ length: count }, (_, i) => ({
    id: eid(i + 1),
    wave: 1,
    t: i * 0.5,
    truth: TRUTHS[i % TRUTHS.length],
    record: { method: "GET", path: `/p/${i}`, query: "", headers: {}, source_ip: "10.0.0.1", body: "" },
    facts: {
      requests_from_source_10s: 1,
      failed_logins_60s: 0,
      session_origin_changed: false,
      site_requests_10s: 1,
      distinct_sources_10s: 1,
    },
  }));

// A lookout that is always right, at 0.3 s and no cost. Every line says which
// model answered and carries the hash of the scenario it was recorded from.
const answersFor = (events, modelId = "fake:steady", scenarioHash = sha(jsonl(events))) =>
  events.map((event) => {
    const attack = isAttack(event.truth);
    return {
      event_id: event.id,
      model: modelId,
      scenario_sha256: scenarioHash,
      ok: true,
      error: null,
      any_attack: attack ? 0.95 : 0.05,
      hostile: attack ? 0.95 : 0.05,
      kind: attack ? event.truth : "scouts",
      kind_probs: { [attack ? event.truth : "scouts"]: 1 },
      severity: 1,
      latency_s: 0.3,
      input_tokens: 100,
      output_tokens: 0,
      cost_usd: 0,
    };
  });

const fixtureLookout = (name) => ({ name, model_id: `fake:${name.replace("fixture-", "")}`, file: `${name}.jsonl`, fixture: true });
const liveLookout = (name, modelId) => ({ name, model_id: modelId, file: `${name}.jsonl`, fixture: false });

const metaFor = (scenarioText, models, over = {}) => ({
  round: "fixture",
  scenario_file: "scenarios/siege-v1.jsonl",
  scenario_sha256: sha(scenarioText),
  created: "2026-11-27T17:05:00Z",
  models,
  prices: {},
  ...over,
});

// One fixture lookout, everything lined up.
const goodRound = () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [fixtureLookout("fixture-steady")]);
  const recordings = { "fixture-steady.jsonl": jsonl(answersFor(events)) };
  return { events, scenarioText, meta, recordings };
};

// ---------------------------------------------------------------- parseJsonl

test("parseJsonl reads one object per line and ignores blank lines", () => {
  assert.deepEqual(parseJsonl('{"a":1}\n\n{"a":2}\r\n   \n{"a":3}'), [{ a: 1 }, { a: 2 }, { a: 3 }]);
  assert.deepEqual(parseJsonl(""), []);
  assert.deepEqual(parseJsonl("﻿" + '{"a":1}\n'), [{ a: 1 }]);
});

test("parseJsonl names the line that is not JSON", () => {
  assert.throws(() => parseJsonl('{"a":1}\n\n{"a":'), /line 3/);
  assert.throws(() => parseJsonl('{"a":1}\n42\n'), /line 2/, "a line must be an object, not a bare value");
});

test("sha256Hex matches node:crypto", async () => {
  assert.equal(await sha256Hex("siege\n"), sha("siege\n"));
  assert.equal(await sha256Hex("Zinnen ü\n"), sha("Zinnen ü\n"), "hashes the UTF-8 bytes");
});

// ---------------------------------------------------------------- checkRound

test("a round whose recordings line up with the scenario passes the check", async () => {
  const { meta, scenarioText, recordings } = goodRound();
  assert.deepEqual(await checkRound(meta, scenarioText, recordings), { ok: true });
});

test("a recording missing e0042 is refused, naming the event and the file", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events).filter((a) => a.event_id !== "e0042");
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e0042/);
  assert.match(check.message, /fixture-steady\.jsonl/);
});

test("the message names the FIRST missing event, in scenario order", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events)
    .filter((a) => !["e0007", "e0003", "e0042"].includes(a.event_id))
    .reverse();
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e0003/);
  assert.doesNotMatch(check.message, /e0007|e0042/);
});

test("a recording with an event the scenario does not have is refused, naming it and the file", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events);
  answers.splice(10, 0, { ...answers[0], event_id: "e9999" });
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e9999/);
  assert.match(check.message, /fixture-steady\.jsonl/);
});

test("a recording that answers one event twice is refused", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events);
  answers.push({ ...answers[4], hostile: 0.99 });
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e0005/);
  assert.match(check.message, /fixture-steady\.jsonl/);
});

test("a recording in another order than the scenario is still the same recording", async () => {
  const { events, meta, scenarioText } = goodRound();
  // A resumed recorder run appends what was missing, so order is not a mismatch.
  const answers = answersFor(events);
  const moved = [...answers.slice(5), ...answers.slice(0, 5)];
  assert.deepEqual(await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(moved) }), { ok: true });
});

test("failed calls (ok:false) are part of a recording, not a mismatch", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events);
  answers[1] = {
    ...answers[1],
    ok: false,
    error: "timeout",
    any_attack: null,
    hostile: null,
    kind: null,
    kind_probs: null,
    severity: null,
  };
  assert.deepEqual(await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) }), { ok: true });
});

test("a recording made from another scenario is refused on the hash", async () => {
  const { events, scenarioText, recordings } = goodRound();
  // Same event ids, one changed request: only the hash can tell.
  const other = structuredClone(events);
  other[3].record.path = "/somewhere/else";
  const otherText = jsonl(other);
  const meta = metaFor(otherText, [fixtureLookout("fixture-steady")]);

  const check = await checkRound(meta, scenarioText, recordings);
  assert.equal(check.ok, false);
  assert.match(check.message, /siege-v1\.jsonl/);
  assert.match(check.message, /sha256/i);
  assert.ok(check.message.includes(sha(otherText).slice(0, 12)), "shows the hash meta.json expects");
  assert.ok(check.message.includes(sha(scenarioText).slice(0, 12)), "shows the hash the file has");
});

test("the hash is checked before the event ids", async () => {
  const { events, scenarioText } = goodRound();
  const meta = metaFor("another scenario\n", [fixtureLookout("fixture-steady")]);
  const answers = answersFor(events).filter((a) => a.event_id !== "e0042");
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) });
  assert.equal(check.ok, false);
  assert.match(check.message, /sha256/i);
  assert.doesNotMatch(check.message, /e0042/);
});

test("the hash in meta.json may be upper case", async () => {
  const { meta, scenarioText, recordings } = goodRound();
  const upper = { ...meta, scenario_sha256: meta.scenario_sha256.toUpperCase() };
  assert.deepEqual(await checkRound(upper, scenarioText, recordings), { ok: true });
});

test("a recording line that is not JSON is refused, naming the file and the line", async () => {
  const { events, meta, scenarioText } = goodRound();
  const text = jsonl(answersFor(events)) + '{"event_id": "e00';
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": text });
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-steady\.jsonl/);
  assert.match(check.message, /line 46/);
});

test("a second lookout's mismatch names that lookout's file, not the first", async () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [fixtureLookout("fixture-steady"), fixtureLookout("fixture-slow")]);
  const check = await checkRound(meta, scenarioText, {
    "fixture-steady.jsonl": jsonl(answersFor(events)),
    "fixture-slow.jsonl": jsonl(answersFor(events, "fake:slow").filter((a) => a.event_id !== "e0020")),
  });
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-slow\.jsonl/);
  assert.match(check.message, /e0020/);
  assert.doesNotMatch(check.message, /fixture-steady\.jsonl/);
});

test("a scenario that lists one event id twice is refused", async () => {
  const events = scenarioEvents(6);
  events[4].id = "e0002";
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [fixtureLookout("fixture-steady")]);
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answersFor(events)) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e0002/);
  assert.match(check.message, /siege-v1\.jsonl/);
});

test("meta.json must say for every lookout whether it is a fixture", async () => {
  const { meta, scenarioText, recordings } = goodRound();
  const { fixture: _dropped, ...unlabelled } = meta.models[0];
  const check = await checkRound({ ...meta, models: [unlabelled] }, scenarioText, recordings);
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-steady/);
  assert.match(check.message, /fixture/);
});

test("a meta.json without lookouts, or with two of one name, is refused", async () => {
  const { meta, scenarioText, recordings } = goodRound();
  for (const models of [undefined, [], [meta.models[0], meta.models[0]]]) {
    const check = await checkRound({ ...meta, models }, scenarioText, recordings);
    assert.equal(check.ok, false);
    assert.match(check.message, /meta\.json/);
  }
  const noMeta = await checkRound(null, scenarioText, recordings);
  assert.equal(noMeta.ok, false);
});

// ------------------------------------- a recording is tied to its scenario

// Every scenario numbers its events e0001, e0002, ... so the ids alone cannot
// tell two scenarios apart. Each answer line says which scenario it answers.

const truthsEvents = (truths) => scenarioEvents(truths.length).map((event, i) => ({ ...event, truth: truths[i] }));

test("a recording of another scenario with the same event ids is refused, naming the file and the event", async () => {
  const eventsA = truthsEvents(["ram", "benign", "catapult", "benign"]);
  const eventsB = truthsEvents(["benign", "knights", "benign", "scouts"]);
  const textA = jsonl(eventsA);
  const meta = metaFor(textA, [liveLookout("jev", "jev-1.14.0")], { round: "2026-11-27" });
  // Perfect answers, to the other scenario.
  const recordings = { "jev.jsonl": jsonl(answersFor(eventsB, "jev-1.14.0")) };

  const check = await checkRound(meta, textA, recordings);
  assert.equal(check.ok, false);
  assert.match(check.message, /jev\.jsonl/);
  assert.match(check.message, /e0001/);
  assert.match(check.message, /siege-v1\.jsonl/);
  assert.ok(check.message.includes(sha(jsonl(eventsB)).slice(0, 12)), "shows the scenario the answer was recorded from");
  assert.ok(check.message.includes(sha(textA).slice(0, 12)), "shows the scenario being played");
  await assert.rejects(buildRound(meta, textA, recordings), /jev\.jsonl/);
});

test("a recording whose lines do not say which scenario they answer is refused", async () => {
  const { events, meta, scenarioText } = goodRound();
  const bare = answersFor(events).map(({ scenario_sha256: _dropped, ...rest }) => rest);
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(bare) });
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-steady\.jsonl/);
  assert.match(check.message, /e0001/);
  assert.match(check.message, /scenario_sha256/);
});

test("answers left over from before the scenario was rebuilt are refused, naming the first stale event", async () => {
  // The recorder resumed into the same folder after the scenario changed:
  // meta.json has the new hash, most lines are answers to the old events.
  const before = scenarioEvents();
  const events = structuredClone(before);
  events[30].truth = "catapult";
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [fixtureLookout("fixture-steady")]);
  const stale = answersFor(before).slice(6, 40);
  const fresh = [...answersFor(events).slice(0, 6), ...answersFor(events).slice(40)];
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl([...stale.reverse(), ...fresh]) });
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-steady\.jsonl/);
  assert.match(check.message, /e0007/, "the first stale event in scenario order");
  assert.doesNotMatch(check.message, /e0040/);
});

test("the scenario hash in a recording line may be upper case", async () => {
  const { events, meta, scenarioText } = goodRound();
  const upper = answersFor(events).map((a) => ({ ...a, scenario_sha256: a.scenario_sha256.toUpperCase() }));
  assert.deepEqual(await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(upper) }), { ok: true });
});

test("the scenario a line names is checked before missing events are counted", async () => {
  const eventsA = scenarioEvents(45);
  const eventsB = scenarioEvents(40).map((event) => ({ ...event, truth: "benign" }));
  const textA = jsonl(eventsA);
  const meta = metaFor(textA, [fixtureLookout("fixture-steady")]);
  const check = await checkRound(meta, textA, { "fixture-steady.jsonl": jsonl(answersFor(eventsB)) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e0001/);
  assert.doesNotMatch(check.message, /e0041/);
});

// ---------------------------------------- a recording is tied to its model

test("a recording whose lines name another model than meta.json gives the lookout is refused", async () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [liveLookout("jev", "jev-1.14.0")], { round: "2026-11-27" });

  const opus = await checkRound(meta, scenarioText, { "jev.jsonl": jsonl(answersFor(events, "claude-opus-5-5")) });
  assert.equal(opus.ok, false);
  assert.match(opus.message, /jev\.jsonl/);
  assert.match(opus.message, /e0001/);
  assert.match(opus.message, /claude-opus-5-5/);
  assert.match(opus.message, /jev-1\.14\.0/);

  // The fixture's lines under a lookout that would be badged as recorded.
  const recordings = { "jev.jsonl": jsonl(answersFor(events, "fake:steady")) };
  const fixture = await checkRound(meta, scenarioText, recordings);
  assert.equal(fixture.ok, false);
  assert.match(fixture.message, /fake:steady/);
  await assert.rejects(buildRound(meta, scenarioText, recordings), /jev\.jsonl/);
});

test("one line from another model among the right ones is enough, and it is the one named", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events);
  answers[11] = { ...answers[11], model: "claude-opus-5-5" };
  answers[30] = { ...answers[30], model: "claude-opus-5-5" };
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers.reverse()) });
  assert.equal(check.ok, false);
  assert.match(check.message, /e0012/);
  assert.doesNotMatch(check.message, /e0031/);
});

test("a recording line that names no model is refused", async () => {
  const { events, meta, scenarioText } = goodRound();
  const answers = answersFor(events).map(({ model: _dropped, ...rest }) => rest);
  const check = await checkRound(meta, scenarioText, { "fixture-steady.jsonl": jsonl(answers) });
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-steady\.jsonl/);
  assert.match(check.message, /e0001/);
  assert.match(check.message, /model/);
});

test("meta.json must give every lookout a model_id, or its recording cannot be checked", async () => {
  const { meta, scenarioText, recordings } = goodRound();
  const { model_id: _dropped, ...noId } = meta.models[0];
  const check = await checkRound({ ...meta, models: [noId] }, scenarioText, recordings);
  assert.equal(check.ok, false);
  assert.match(check.message, /fixture-steady/);
  assert.match(check.message, /model_id/);
});

test("one recording file listed for two lookouts is refused", async () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const text = jsonl(answersFor(events, "jev-1.14.0"));
  for (const secondFile of ["jev.jsonl", "live/jev.jsonl"]) {
    const meta = metaFor(scenarioText, [
      liveLookout("jev", "jev-1.14.0"),
      { ...liveLookout("gemini-flash", "jev-1.14.0"), file: secondFile },
    ]);
    const check = await checkRound(meta, scenarioText, { "jev.jsonl": text, [secondFile]: text });
    assert.equal(check.ok, false, secondFile);
    assert.match(check.message, /jev\.jsonl/);
    assert.match(check.message, /gemini-flash/);
    await assert.rejects(buildRound(meta, scenarioText, { "jev.jsonl": text, [secondFile]: text }), /jev\.jsonl/);
  }
});

// ---------------------------------------------------------------- buildRound

test("a round with only one fixture lookout loads one castle, badged as a fixture", async () => {
  const { events, meta, scenarioText, recordings } = goodRound();
  const loaded = await buildRound(meta, scenarioText, recordings);

  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-steady"]);
  assert.equal(loaded.meta, meta);
  assert.deepEqual(loaded.events, events);
  assert.deepEqual(Object.keys(loaded.answersByModel), ["fixture-steady"]);
  assert.equal(loaded.answersByModel["fixture-steady"].length, events.length);
  assert.deepEqual(loaded.lookouts, [
    {
      name: "fixture-steady",
      label: "fixture-steady",
      questions: "v1",
      copiedFrom: null,
      modelId: "fake:steady",
      file: "fixture-steady.jsonl",
      fixture: true,
      badge: "fixture, not a model",
      unpricedLooks: 0,
    },
  ]);
  assert.deepEqual(loaded.missing, []);
  assert.ok(loaded.round.timeline.length > 0, "the board has something to play");
});

test("the loaded round is exactly what resolve makes of the scenario and the recordings", async () => {
  const { events, meta, scenarioText, recordings } = goodRound();
  const loaded = await buildRound(meta, scenarioText, recordings);
  assert.deepEqual(loaded.round, resolve(events, { "fixture-steady": answersFor(events) }, CONFIG));

  const slowStage = { ...CONFIG, latencyScale: 20 };
  const slowed = await buildRound(meta, scenarioText, recordings, slowStage);
  assert.deepEqual(slowed.round, resolve(events, { "fixture-steady": answersFor(events) }, slowStage));
  assert.notDeepEqual(slowed.round, loaded.round);
});

test("fewer than four recordings load the castles there are, in meta.json's order", async () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const meta = metaFor(
    scenarioText,
    [liveLookout("opus-5.5", "claude-opus-5-5"), liveLookout("jev", "jev-1.14.0")],
    { round: "2026-11-27" },
  );
  const loaded = await buildRound(meta, scenarioText, {
    "opus-5.5.jsonl": jsonl(answersFor(events, "claude-opus-5-5")),
    "jev.jsonl": jsonl(answersFor(events, "jev-1.14.0")),
  });
  assert.deepEqual(Object.keys(loaded.round.castles), ["opus-5.5", "jev"]);
  assert.deepEqual(
    loaded.lookouts.map((l) => [l.name, l.modelId, l.fixture, l.badge]),
    [
      ["opus-5.5", "claude-opus-5-5", false, "recorded 2026-11-27"],
      ["jev", "jev-1.14.0", false, "recorded 2026-11-27"],
    ],
  );
});

test("a lookout whose recording file is not there is left out and reported, the rest still load", async () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [
    liveLookout("jev", "jev-1.14.0"),
    liveLookout("terra-medium", "terra"),
    liveLookout("opus-5.5", "claude-opus-5-5"),
  ]);
  const loaded = await buildRound(meta, scenarioText, {
    "jev.jsonl": jsonl(answersFor(events, "jev-1.14.0")),
    "opus-5.5.jsonl": jsonl(answersFor(events, "claude-opus-5-5")),
  });
  assert.deepEqual(Object.keys(loaded.round.castles), ["jev", "opus-5.5"]);
  assert.deepEqual(loaded.lookouts.map((l) => l.name), ["jev", "opus-5.5"]);
  assert.deepEqual(loaded.missing, [{ name: "terra-medium", file: "terra-medium.jsonl" }]);
});

test("a round with no recording at all is refused with a message, not an empty board", async () => {
  const { meta, scenarioText } = goodRound();
  await assert.rejects(buildRound(meta, scenarioText, {}), /fixture-steady\.jsonl/);
});

test("buildRound refuses a mismatching round with checkRound's message", async () => {
  const { events, meta, scenarioText } = goodRound();
  const recordings = { "fixture-steady.jsonl": jsonl(answersFor(events).filter((a) => a.event_id !== "e0042")) };
  const check = await checkRound(meta, scenarioText, recordings);
  await assert.rejects(buildRound(meta, scenarioText, recordings), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, check.message);
    return true;
  });
});

// ------------------------------------------------------------------ badgeFor

test("the badge is 'fixture, not a model' for a fixture and the recording date otherwise", () => {
  const meta = { created: "2026-11-27T17:05:00Z" };
  assert.equal(badgeFor(meta, { name: "fixture-slow", fixture: true }), "fixture, not a model");
  assert.equal(badgeFor(meta, { name: "jev", fixture: false }), "recorded 2026-11-27");
  assert.equal(badgeFor({ created: "2026-12-01" }, { name: "jev", fixture: false }), "recorded 2026-12-01");
  assert.equal(badgeFor({}, { name: "jev", fixture: false }), "recorded, date unknown");
  // Anything that does not plainly say "not a fixture" is never shown as a model.
  assert.equal(badgeFor(meta, { name: "jev" }), "fixture, not a model");
});

// ----------------------------------------------------------------- loadRound

// A stand-in for fetch that serves texts from a map and records what was asked.
const fakeFetch = (files) => {
  const asked = [];
  const fetch = async (url) => {
    asked.push(String(url));
    const body = files[String(url)];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body, { status: 200 });
  };
  return { fetch, asked };
};

const servedRound = (base = "") => {
  const { events, meta, scenarioText, recordings } = goodRound();
  return {
    events,
    meta,
    files: {
      [`${base}/recordings/fixture/meta.json`]: JSON.stringify(meta),
      [`${base}/scenarios/siege-v1.jsonl`]: scenarioText,
      [`${base}/recordings/fixture/fixture-steady.jsonl`]: recordings["fixture-steady.jsonl"],
    },
  };
};

test("loadRound fetches meta.json, the scenario it names and each recording, then resolves", async () => {
  const { events, meta, files } = servedRound("http://127.0.0.1:8770");
  const { fetch, asked } = fakeFetch(files);

  const loaded = await loadRound("http://127.0.0.1:8770/", "fixture", { fetch });

  assert.deepEqual(asked.sort(), Object.keys(files).sort());
  assert.deepEqual(loaded.meta, meta);
  assert.deepEqual(loaded.events, events);
  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-steady"]);
  assert.equal(loaded.lookouts[0].badge, "fixture, not a model");
  assert.deepEqual(loaded.round, resolve(events, loaded.answersByModel, CONFIG));
});

test("loadRound works with an empty base (same origin) and whatever path form meta.json uses", async () => {
  for (const scenarioFile of ["siege-v1.jsonl", "scenarios/siege-v1.jsonl", "/Users/someone/repo/scenarios/siege-v1.jsonl"]) {
    const { meta, files } = servedRound("");
    files["/recordings/fixture/meta.json"] = JSON.stringify({ ...meta, scenario_file: scenarioFile });
    const { fetch, asked } = fakeFetch(files);
    const loaded = await loadRound("", "fixture", { fetch });
    assert.ok(asked.includes("/scenarios/siege-v1.jsonl"), scenarioFile);
    assert.equal(Object.keys(loaded.round.castles).length, 1);
  }
});

test("loadRound reads a round kept in a subfolder (recordings/live/<date>/)", async () => {
  const { meta, files } = servedRound("");
  const { fetch } = fakeFetch({
    "/recordings/live/2026-11-27/meta.json": JSON.stringify({ ...meta, round: "2026-11-27" }),
    "/scenarios/siege-v1.jsonl": files["/scenarios/siege-v1.jsonl"],
    "/recordings/live/2026-11-27/fixture-steady.jsonl": files["/recordings/fixture/fixture-steady.jsonl"],
  });
  const loaded = await loadRound("", "live/2026-11-27", { fetch });
  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-steady"]);
});

test("loadRound says which file is not there", async () => {
  const noRound = fakeFetch({});
  await assert.rejects(loadRound("", "fixture", { fetch: noRound.fetch }), /recordings\/fixture\/meta\.json/);

  const { files } = servedRound("");
  delete files["/scenarios/siege-v1.jsonl"];
  await assert.rejects(loadRound("", "fixture", { fetch: fakeFetch(files).fetch }), /scenarios\/siege-v1\.jsonl/);
});

test("loadRound leaves out a lookout whose recording is a 404 and loads the rest", async () => {
  const events = scenarioEvents();
  const scenarioText = jsonl(events);
  const meta = metaFor(scenarioText, [fixtureLookout("fixture-steady"), fixtureLookout("fixture-slow")]);
  const { fetch } = fakeFetch({
    "/recordings/fixture/meta.json": JSON.stringify(meta),
    "/scenarios/siege-v1.jsonl": scenarioText,
    "/recordings/fixture/fixture-slow.jsonl": jsonl(answersFor(events, "fake:slow")),
  });
  const loaded = await loadRound("", "fixture", { fetch });
  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-slow"]);
  assert.deepEqual(loaded.missing, [{ name: "fixture-steady", file: "fixture-steady.jsonl" }]);
});

test("loadRound refuses a mismatching recording with the file and the event id", async () => {
  const { events, files } = servedRound("");
  files["/recordings/fixture/fixture-steady.jsonl"] = jsonl(answersFor(events).filter((a) => a.event_id !== "e0042"));
  await assert.rejects(loadRound("", "fixture", { fetch: fakeFetch(files).fetch }), (error) => {
    assert.match(error.message, /e0042/);
    assert.match(error.message, /fixture-steady\.jsonl/);
    return true;
  });
});

test("loadRound reports a server error or a dead server instead of an empty board", async () => {
  const broken = async () => new Response("boom", { status: 500 });
  await assert.rejects(loadRound("", "fixture", { fetch: broken }), /500/);

  const down = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(loadRound("", "fixture", { fetch: down }), /meta\.json/);

  const { files } = servedRound("");
  files["/recordings/fixture/meta.json"] = "<html>not json</html>";
  await assert.rejects(loadRound("", "fixture", { fetch: fakeFetch(files).fetch }), /meta\.json/);
});

test("loadRound never asks for a path outside recordings/ and scenarios/", async () => {
  for (const bad of ["..", "../docs", "fixture/../..", ".git", "", "a//b", "/etc", "a\\b", "fixture?x=1", null]) {
    const { fetch, asked } = fakeFetch({});
    await assert.rejects(loadRound("", bad, { fetch }), /round/i, String(bad));
    assert.deepEqual(asked, [], `nothing fetched for ${String(bad)}`);
  }

  // A meta.json that points somewhere else is still only read from the two folders.
  const { meta, files } = servedRound("");
  const sly = {
    ...meta,
    scenario_file: "../../.env",
    models: [{ ...meta.models[0], file: "../../.env" }],
  };
  files["/recordings/fixture/meta.json"] = JSON.stringify(sly);
  const { fetch, asked } = fakeFetch(files);
  await assert.rejects(loadRound("", "fixture", { fetch }));
  for (const url of asked) {
    assert.match(url, /^\/(recordings\/fixture|scenarios)\/[^/]+$/);
    assert.doesNotMatch(url, /\.env|\.\./);
  }
});

// ---- looks without a price, and the date a lookout was recorded ----

test("answered looks without a recorded cost are counted per lookout, so the board can say so", async () => {
  const events = scenarioEvents(10);
  const scenarioText = jsonl(events);
  const priced = answersFor(events, "model-a").map((answer) => ({ ...answer, cost_usd: 0.0001 }));
  const unpriced = answersFor(events, "model-b").map((answer, i) => ({ ...answer, cost_usd: i < 3 ? null : 0.0001 }));
  const meta = metaFor(scenarioText, [liveLookout("a", "model-a"), liveLookout("b", "model-b")]);
  const loaded = await buildRound(meta, scenarioText, { "a.jsonl": jsonl(priced), "b.jsonl": jsonl(unpriced) });
  assert.equal(loaded.lookouts[0].unpricedLooks, 0);
  assert.equal(loaded.lookouts[1].unpricedLooks, 3);
});

test("a failed call without a cost is not an unpriced look", async () => {
  const events = scenarioEvents(5);
  const scenarioText = jsonl(events);
  const answers = answersFor(events, "model-a").map((answer, i) =>
    i === 0 ? { ...answer, ok: false, error: "timeout", cost_usd: null } : { ...answer, cost_usd: 0.0001 },
  );
  const meta = metaFor(scenarioText, [liveLookout("a", "model-a")]);
  const loaded = await buildRound(meta, scenarioText, { "a.jsonl": jsonl(answers) });
  assert.equal(loaded.lookouts[0].unpricedLooks, 0);
});

test("the badge of a recorded lookout shows the day it was last recorded, not the day the round was created", () => {
  const meta = { created: "2026-11-27T17:05:00Z" };
  const lookout = { fixture: false, first_recorded: "2026-11-28T09:00:00-06:00", last_recorded: "2026-11-29T10:00:00-06:00" };
  assert.equal(badgeFor(meta, lookout), "recorded 2026-11-29");
  assert.equal(badgeFor(meta, { fixture: false }), "recorded 2026-11-27");
  assert.equal(badgeFor(meta, { ...lookout, fixture: true }), "fixture, not a model");
});

// ---- questions.json: the wording the lookouts were asked ----

const QUESTIONS_HASH = "c0a8bb7a3e48455787d550b708df7fa8c51ddf54c52fb56fdbee2a25f76ee131";

const questionsDoc = (hash = QUESTIONS_HASH) => ({
  questions_sha256: hash,
  jev_model: "jev-1.14.0",
  questions: {
    any_attack: { type: "noul", instructions: "Is it part of an attack?", criteria: { true: "yes", false: "no" } },
    hostile: { type: "noul", instructions: "Is the sender hostile?", criteria: { true: "yes", false: "no" } },
    kind: { type: "choice", instructions: "Which kind?", criteria: { reconnaissance_probe: "probing" } },
    severity: { type: "score", instructions: "How much harm?", criteria: ["none", "some"] },
  },
  kind_options: { scouts: "reconnaissance_probe" },
  severity_levels: ["none", "some"],
  state_constants: { shop: { about: "a shop", edge: "an edge" }, facts_guide: {} },
  llm_system: "You are the lookout.",
});

const pinnedRound = () => {
  const round = goodRound();
  return { ...round, meta: { ...round.meta, questions_sha256: QUESTIONS_HASH } };
};

const servedPinnedRound = () => {
  const { events, meta, files } = servedRound("");
  const pinned = { ...meta, questions_sha256: QUESTIONS_HASH };
  files["/recordings/fixture/meta.json"] = JSON.stringify(pinned);
  return { events, meta: pinned, files };
};

test("buildRound hands back the questions it was given, as loaded.questions", async () => {
  const { meta, scenarioText, recordings } = pinnedRound();
  const questions = questionsDoc();
  const loaded = await buildRound(meta, scenarioText, recordings, CONFIG, questions);
  assert.equal(loaded.questions, questions);
  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-steady"]);
});

test("without questions the round still loads and loaded.questions is null", async () => {
  const { meta, scenarioText, recordings } = pinnedRound();
  assert.equal((await buildRound(meta, scenarioText, recordings)).questions, null);
  assert.equal((await buildRound(meta, scenarioText, recordings, CONFIG, null)).questions, null);
  assert.equal((await buildRound(meta, scenarioText, recordings, CONFIG, undefined)).questions, null);
});

test("questions with another hash than meta.json pins are refused, naming questions.json", async () => {
  const { meta, scenarioText, recordings } = pinnedRound();
  const other = questionsDoc("0".repeat(64));
  await assert.rejects(buildRound(meta, scenarioText, recordings, CONFIG, other), (error) => {
    assert.match(error.message, /questions\.json/);
    assert.match(error.message, /0{64}/, "says which hash the file has");
    assert.match(error.message, new RegExp(QUESTIONS_HASH), "says which hash meta.json expects");
    return true;
  });
  const check = await checkRound(meta, scenarioText, recordings, other);
  assert.equal(check.ok, false);
  assert.match(check.message, /questions\.json/);
  assert.deepEqual(await checkRound(meta, scenarioText, recordings, questionsDoc()), { ok: true });
});

test("the questions hash may be upper case on either side", async () => {
  const { meta, scenarioText, recordings } = pinnedRound();
  const upper = questionsDoc(QUESTIONS_HASH.toUpperCase());
  assert.equal((await buildRound(meta, scenarioText, recordings, CONFIG, upper)).questions, upper);
  const upperMeta = { ...meta, questions_sha256: QUESTIONS_HASH.toUpperCase() };
  const lower = questionsDoc();
  assert.equal((await buildRound(upperMeta, scenarioText, recordings, CONFIG, lower)).questions, lower);
});

test("questions that cannot be checked or read are refused, naming questions.json", async () => {
  const { meta, scenarioText, recordings } = pinnedRound();
  // meta.json without the pin cannot vouch for a questions.json.
  const { questions_sha256: _pin, ...unpinned } = meta;
  await assert.rejects(buildRound(unpinned, scenarioText, recordings, CONFIG, questionsDoc()), /questions\.json/);
  // No hash of its own, not an object, or no questions in it.
  const { questions_sha256: _own, ...noHash } = questionsDoc();
  for (const bad of [noHash, [], "text", 7, { ...questionsDoc(), questions: null }, { ...questionsDoc(), questions: [] }]) {
    await assert.rejects(
      buildRound(meta, scenarioText, recordings, CONFIG, bad),
      /questions\.json/,
      JSON.stringify(bad).slice(0, 60),
    );
  }
});

test("a scenario mismatch is still reported first when the questions do not fit either", async () => {
  const { meta, scenarioText, recordings } = pinnedRound();
  const check = await checkRound(meta, scenarioText + "\n", recordings, questionsDoc("0".repeat(64)));
  assert.equal(check.ok, false);
  assert.match(check.message, /siege-v1\.jsonl is not the scenario/);
});

test("loadRound fetches questions.json from the round's folder when meta.json pins its hash", async () => {
  const { files } = servedPinnedRound();
  files["/recordings/fixture/questions.json"] = JSON.stringify(questionsDoc(), null, 2) + "\n";
  const { fetch, asked } = fakeFetch(files);
  const loaded = await loadRound("", "fixture", { fetch });
  assert.deepEqual(asked.sort(), Object.keys(files).sort());
  assert.deepEqual(loaded.questions, questionsDoc());
  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-steady"]);
});

test("loadRound: a round without questions.json (404) still loads, with questions null", async () => {
  const { files } = servedPinnedRound();
  const { fetch, asked } = fakeFetch(files);
  const loaded = await loadRound("", "fixture", { fetch });
  assert.ok(asked.includes("/recordings/fixture/questions.json"), "it was asked for");
  assert.equal(loaded.questions, null);
  assert.deepEqual(Object.keys(loaded.round.castles), ["fixture-steady"]);
});

test("loadRound refuses a questions.json with another hash, or one that is not JSON, naming the file", async () => {
  const { files } = servedPinnedRound();
  files["/recordings/fixture/questions.json"] = JSON.stringify(questionsDoc("f".repeat(64)));
  await assert.rejects(loadRound("", "fixture", { fetch: fakeFetch(files).fetch }), /questions\.json/);

  files["/recordings/fixture/questions.json"] = "<html>not json</html>";
  await assert.rejects(loadRound("", "fixture", { fetch: fakeFetch(files).fetch }), /questions\.json is not valid JSON/);
});

test("loadRound does not ask for questions.json when meta.json has no hash to check it against", async () => {
  const { files } = servedRound("");
  files["/recordings/fixture/questions.json"] = JSON.stringify(questionsDoc());
  const { fetch, asked } = fakeFetch(files);
  const loaded = await loadRound("", "fixture", { fetch });
  assert.ok(!asked.some((url) => url.endsWith("questions.json")));
  assert.equal(loaded.questions, null);
});

test("the committed fixture round loads with its questions.json", async () => {
  const { readFile } = await import("node:fs/promises");
  const root = new URL("../../", import.meta.url);
  const fetch = async (url) => {
    try {
      return new Response(await readFile(new URL(`.${url}`, root), "utf8"), { status: 200 });
    } catch {
      return new Response("not found", { status: 404 });
    }
  };
  const loaded = await loadRound("", "fixture", { fetch });
  assert.equal(loaded.questions.questions_sha256, loaded.meta.questions_sha256);
  assert.deepEqual(Object.keys(loaded.questions.questions), ["any_attack", "hostile", "kind", "severity"]);
  assert.equal(loaded.lookouts.length, 4);
});
