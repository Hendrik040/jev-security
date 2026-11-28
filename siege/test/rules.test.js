import { test } from "node:test";
import assert from "node:assert/strict";

import { CONFIG } from "../src/config.js";
import { COUNTERS, KINDS, NON_ATTACKS, SCOUT, decide } from "../src/rules.js";

const answer = (over = {}) => ({
  event_id: "e0001",
  model: "test-lookout",
  ok: true,
  error: null,
  any_attack: 0.9,
  hostile: 0.9,
  kind: "ram",
  kind_probs: { ram: 1 },
  severity: 2,
  latency_s: 0.3,
  input_tokens: 100,
  output_tokens: 0,
  cost_usd: 0.00008,
  ...over,
});

const failed = (over = {}) =>
  answer({
    ok: false,
    error: "timeout",
    any_attack: null,
    hostile: null,
    kind: null,
    kind_probs: null,
    severity: null,
    ...over,
  });

test("the eight attack kinds and two non-attacks, in the plan's order", () => {
  assert.deepEqual(KINDS, [
    "scouts",
    "swarm",
    "ram",
    "knights",
    "ladder_crew",
    "archers",
    "impostor",
    "catapult",
  ]);
  assert.deepEqual(NON_ATTACKS, ["benign", "festival"]);
});

test("decide rings the bell at hostile 0.7 and above", () => {
  assert.equal(decide(answer({ hostile: 0.71 })).action, "alarm");
  assert.equal(decide(answer({ hostile: 0.7 })).action, "alarm");
  assert.equal(decide(answer({ hostile: 1 })).action, "alarm");
});

test("decide is unsure from 0.3 up to, not including, 0.7", () => {
  assert.equal(decide(answer({ hostile: 0.69 })).action, "unsure");
  assert.equal(decide(answer({ hostile: 0.5 })).action, "unsure");
  assert.equal(decide(answer({ hostile: 0.3 })).action, "unsure");
});

test("decide lets through below 0.3", () => {
  assert.equal(decide(answer({ hostile: 0.29 })).action, "pass");
  assert.equal(decide(answer({ hostile: 0 })).action, "pass");
});

test("a failed call is silent, never a pass", () => {
  const d = decide(failed());
  assert.equal(d.action, "silent");
  assert.equal(d.counter, null);
  // Even if a failed line carried a low number, it is still not a "no".
  assert.equal(decide(failed({ hostile: 0 })).action, "silent");
  assert.equal(decide(failed({ hostile: 0.99, kind: "ram" })).action, "silent");
});

test("no answer at all, or an ok answer without a usable number, is silent", () => {
  assert.equal(decide(undefined).action, "silent");
  assert.equal(decide(null).action, "silent");
  assert.equal(decide(answer({ hostile: null })).action, "silent");
  assert.equal(decide(answer({ hostile: Number.NaN })).action, "silent");
});

test("every kind has a counter with the plan's unit and price", () => {
  const expected = {
    scouts: ["patrol", 20],
    swarm: ["barricade", 40],
    ram: ["brace", 30],
    knights: ["portcullis", 30],
    ladder_crew: ["archers+mason", 50],
    archers: ["shields+mason", 50],
    impostor: ["gatekeeper", 20],
    catapult: ["knights_sortie", 80],
  };
  assert.deepEqual(Object.keys(COUNTERS), KINDS);
  for (const kind of KINDS) {
    const c = COUNTERS[kind];
    assert.ok(c, `no counter for ${kind}`);
    assert.deepEqual([c.unit, c.price], expected[kind], kind);
    assert.ok(Number.isFinite(c.damage) && c.damage > 0, `${kind} damage`);
  }
  for (const label of NON_ATTACKS) assert.equal(COUNTERS[label], undefined);
});

test("an alarm sends the counter for the kind the lookout named", () => {
  for (const kind of KINDS) {
    assert.equal(decide(answer({ hostile: 0.9, kind })).counter, COUNTERS[kind].unit);
  }
});

test("an alarm with a kind that has no counter sends nothing", () => {
  assert.deepEqual(decide(answer({ hostile: 0.9, kind: "dragon", severity: 0 })), {
    action: "alarm",
    counter: null,
    squad: 1,
  });
  assert.equal(decide(answer({ hostile: 0.9, kind: null })).counter, null);
  // Not fooled by names every object inherits.
  assert.equal(decide(answer({ hostile: 0.9, kind: "toString" })).counter, null);
});

test("unsure sends one scout; pass and silent send nobody", () => {
  assert.equal(SCOUT.price, 5);
  assert.deepEqual(decide(answer({ hostile: 0.5, severity: 4 })), {
    action: "unsure",
    counter: SCOUT.unit,
    squad: 1,
  });
  assert.deepEqual(decide(answer({ hostile: 0.1, severity: 4 })), {
    action: "pass",
    counter: null,
    squad: 1,
  });
  assert.deepEqual(decide(failed()), { action: "silent", counter: null, squad: 1 });
});

test("squad size follows severity: 0-1 one, 2-3 two, 4 three", () => {
  const squad = (severity) => decide(answer({ hostile: 0.9, severity })).squad;
  assert.deepEqual([0, 1, 2, 3, 4].map(squad), [1, 1, 2, 2, 3]);
  // A probability-weighted score is a fraction; it counts as its nearest level.
  assert.equal(squad(1.4), 1);
  assert.equal(squad(1.6), 2);
  assert.equal(squad(3.4), 2);
  assert.equal(squad(3.6), 3);
  assert.equal(squad(null), 1);
});

test("decide takes its thresholds from the config it is given", () => {
  const strict = { alarm: 0.9, unsure: 0.5 };
  assert.equal(decide(answer({ hostile: 0.8 }), strict).action, "unsure");
  assert.equal(decide(answer({ hostile: 0.4 }), strict).action, "pass");
});

// The purse, the income and goldPerDollar are not the plan's 500, 2 and 1250:
// with those no castle could pay for its defenders past wave 2 of siege-v1
// (see balance.test.js). The thresholds, hit points and timings are the plan's.
test("config carries the round's fixed numbers", () => {
  assert.deepEqual(CONFIG.thresholds, { alarm: 0.7, unsure: 0.3 });
  assert.equal(CONFIG.startGold, 10000);
  assert.equal(CONFIG.incomePerBenign, 20);
  assert.equal(CONFIG.kingHp, 100);
  assert.equal(CONFIG.wallHp, 300);
  assert.equal(CONFIG.latencyScale, 1);
  assert.equal(CONFIG.spawnS, 0.5);
});

test("travel time: every kind 2 to 8 s, heavy units slowest, light ones fastest", () => {
  assert.deepEqual(Object.keys(CONFIG.travelS).sort(), [...KINDS].sort());
  for (const kind of KINDS) {
    const s = CONFIG.travelS[kind];
    assert.ok(s >= 2 && s <= 8, `${kind} travels ${s} s`);
  }
  const heavy = ["catapult", "ram"];
  const light = ["scouts", "archers"];
  const middle = KINDS.filter((k) => !heavy.includes(k) && !light.includes(k));
  for (const m of middle) {
    for (const h of heavy) assert.ok(CONFIG.travelS[h] > CONFIG.travelS[m], `${h} vs ${m}`);
    for (const l of light) assert.ok(CONFIG.travelS[l] < CONFIG.travelS[m], `${l} vs ${m}`);
  }
  assert.equal(CONFIG.travelS.ladder_crew, 4);
});

test("gold per dollar: 200 looks at $0.00008 cost about 200 gold", () => {
  const total = 200 * 0.00008 * CONFIG.goldPerDollar;
  assert.ok(Math.abs(total - 200) < 1, `200 looks cost ${total} gold`);
});

// ---- the companion noul: the choice has no "none" option ----

test("an alarm whose companion noul says the request shows no attack sends the scout, not the counter the choice was forced to name", () => {
  const answer = { ok: true, hostile: 0.9, any_attack: 0.1, kind: "catapult", severity: 4 };
  assert.deepEqual(decide(answer), { action: "unsure", counter: "scout", squad: 1 });
});

test("the companion noul only overrules the choice below the unsure threshold", () => {
  const at = (any_attack) => decide({ ok: true, hostile: 0.9, any_attack, kind: "ram", severity: 0 });
  assert.equal(at(0.3).action, "alarm");
  assert.equal(at(0.3).counter, "brace");
  assert.equal(at(0.29).action, "unsure");
  assert.equal(at(0.95).counter, "brace");
});

test("an answer without a usable companion noul is decided on hostile and kind alone", () => {
  const base = { ok: true, hostile: 0.9, kind: "ram", severity: 0 };
  assert.equal(decide(base).action, "alarm");
  assert.equal(decide({ ...base, any_attack: null }).action, "alarm");
  assert.equal(decide({ ...base, any_attack: "no" }).action, "alarm");
});

test("the companion noul never turns a pass or an unsure into anything else", () => {
  assert.equal(decide({ ok: true, hostile: 0.1, any_attack: 0.99, kind: "ram", severity: 0 }).action, "pass");
  assert.equal(decide({ ok: true, hostile: 0.5, any_attack: 0.01, kind: "ram", severity: 0 }).action, "unsure");
});
