// The ops view (index.html?view=ops): the request log and what each lookout
// is doing, from the scenario and the recorded answers only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COLUMN_MAX, COLUMN_MIN, isOps, logAt, logLine, lookoutAt, lookoutFeed, opsFit, renderLog, renderLookouts, verdictWords } from "../src/ops.js";

const events = [
  { id: "a", t: 1, truth: "benign", record: { method: "GET", path: "/cart", query: "", source_ip: "192.0.2.1" } },
  { id: "b", t: 2, truth: "swarm", record: { method: "POST", path: "/api/quote", query: "", source_ip: "192.0.2.2" } },
  { id: "c", t: 3, truth: "benign", record: { method: "GET", path: "/search", query: "q=<b>", source_ip: "192.0.2.3" } },
];

test("view=ops is the ops view", () => {
  assert.equal(isOps(new URLSearchParams("view=ops")), true);
  assert.equal(isOps(new URLSearchParams("view=talk")), false);
  assert.equal(isOps(new URLSearchParams("")), false);
});

test("the stage keeps room for the column; a narrow page has no column", () => {
  const wide = opsFit(1728, 662);
  assert.ok(wide.column >= COLUMN_MIN && wide.column <= COLUMN_MAX);
  assert.ok(wide.scale * 960 + wide.column + 32 <= 1728);
  assert.equal(opsFit(500, 600).column, 0);
});

test("a log line is the request as recorded; the attack mark is the scenario's label", () => {
  assert.deepEqual(logLine(events[1]), { id: "b", t: 2, ip: "192.0.2.2", method: "POST", path: "/api/quote", attack: true, name: "Swarm" });
  assert.equal(logLine(events[2]).path, "/search?q=<b>");
  assert.equal(logLine(events[0]).attack, false);
});

test("the log holds the last n requests that have come in, oldest first", () => {
  assert.deepEqual(logAt(events, 0.5), []);
  assert.deepEqual(logAt(events, 2).map((l) => l.id), ["a", "b"]);
  assert.deepEqual(logAt(events, 9, 2).map((l) => l.id), ["b", "c"]);
});

const round = {
  timeline: [
    { t: 1, model: "fast", eventId: "a", truth: "benign", decision: { action: "pass" }, result: "passed" },
    { t: 1, model: "slow", eventId: "a", truth: "benign", decision: { action: "pass" }, result: "passed" },
    { t: 2, model: "fast", eventId: "b", truth: "swarm", decision: { action: "alarm" }, result: "stopped" },
    { t: 2, model: "slow", eventId: "b", truth: "swarm", decision: { action: "alarm" }, result: "late" },
    { t: 3, model: "fast", eventId: "c", truth: "benign", decision: null, result: "skipped" },
  ],
};
const answers = {
  fast: [{ event_id: "a", latency_s: 0.1 }, { event_id: "b", latency_s: 0.1 }, { event_id: "c", latency_s: 0.1 }],
  slow: [{ event_id: "a", latency_s: 2 }, { event_id: "b", latency_s: 3 }],
};

test("a look is answered when its recorded answer time has passed", () => {
  const feed = lookoutFeed(round, answers, 1);
  assert.equal(feed.fast.length, 2); // the visitor it could not afford to look at is not a look
  assert.deepEqual(feed.slow.map((l) => l.answerT), [3, 5]);

  assert.deepEqual(lookoutAt(feed.fast, 2.05), { waiting: 1, answered: 1, last: null });
  assert.equal(lookoutAt(feed.fast, 2.2).last.result, "stopped");
  assert.deepEqual(lookoutAt(feed.slow, 2.5), { waiting: 2, answered: 0, last: null });
  assert.equal(lookoutAt(feed.slow, 4).waiting, 1);
  assert.equal(lookoutAt(feed.slow, 5).last.result, "late");
});

test("the dial stretches the answer times", () => {
  assert.deepEqual(lookoutFeed(round, answers, 2).slow.map((l) => l.answerT), [5, 8]);
});

test("the verdict says who, what came of it and how long the answer took", () => {
  const feed = lookoutFeed(round, answers, 1);
  assert.deepEqual(verdictWords(feed.fast[1]), { mark: "ok", text: "Swarm: stopped · 100 ms" });
  assert.equal(verdictWords(feed.slow[1]).mark, "bad");
  assert.equal(verdictWords(null).mark, "none");
});

test("what comes from the scenario is escaped", () => {
  const html = renderLog(logAt(events, 9));
  assert.ok(html.includes("/search?q=&lt;b&gt;"));
  assert.ok(html.includes('class="ops-line attack"'));
  const rows = renderLookouts([{ label: "<i>x</i>", fallen: false, at: { waiting: 3, answered: 0, last: null } }, { label: "y", fallen: true, at: null }]);
  assert.ok(rows.includes("&lt;i&gt;x&lt;/i&gt;"));
  assert.ok(rows.includes("judging 3"));
  assert.ok(rows.includes("castle fallen"));
});
