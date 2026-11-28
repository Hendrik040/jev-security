import { test } from "node:test";
import assert from "node:assert/strict";

import { CONFIG } from "../src/config.js";
import { COUNTERS, KINDS, SCOUT } from "../src/rules.js";
import { resolve } from "../src/sim.js";

// Tiny hand-built events and answers. Look cost is 0 unless a test sets it,
// so the gold arithmetic in each test is only about the rule it checks.

const ev = (id, t, truth) => ({
  id,
  wave: 1,
  t,
  truth,
  record: { method: "GET", path: "/" },
  facts: {
    requests_from_source_10s: 1,
    failed_logins_60s: 0,
    session_origin_changed: false,
    site_requests_10s: 1,
    distinct_sources_10s: 1,
  },
});

const ans = (event_id, over = {}) => ({
  event_id,
  model: "test-model-id",
  ok: true,
  error: null,
  any_attack: 0.05,
  hostile: 0.05,
  kind: "scouts",
  kind_probs: { scouts: 1 },
  severity: 0,
  latency_s: 0.3,
  input_tokens: 100,
  output_tokens: 0,
  cost_usd: 0,
  ...over,
});

const alarm = (event_id, kind, over = {}) =>
  ans(event_id, { any_attack: 0.95, hostile: 0.95, kind, kind_probs: { [kind]: 1 }, ...over });

const failedCall = (event_id, over = {}) =>
  ans(event_id, {
    ok: false,
    error: "timeout",
    any_attack: null,
    hostile: null,
    kind: null,
    kind_probs: null,
    severity: null,
    latency_s: 30,
    ...over,
  });

const dollars = (gold) => gold / CONFIG.goldPerDollar;

const one = (events, answers, config = CONFIG) => {
  const round = resolve(events, { keep: answers }, config);
  return { castle: round.castles.keep, timeline: round.timeline, round };
};

const near = (actual, expected, what) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${what ?? "value"}: ${actual} is not ${expected}`);

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
};

test("a fast right answer stops the attacker", () => {
  const { castle, timeline } = one([ev("e1", 10, "ladder_crew")], [alarm("e1", "ladder_crew")]);
  assert.equal(timeline.length, 1);
  const o = timeline[0];
  assert.equal(o.result, "stopped");
  assert.equal(o.t, 10);
  assert.equal(o.model, "keep");
  assert.equal(o.eventId, "e1");
  assert.equal(o.truth, "ladder_crew");
  assert.deepEqual(o.decision, { action: "alarm", counter: "archers+mason", squad: 1 });
  assert.equal(o.goldDelta, -COUNTERS.ladder_crew.price);
  assert.equal(o.wallDelta, 0);
  assert.equal(o.kingDelta, 0);
  near(o.spawnT, 10 + 0.3 + CONFIG.spawnS, "spawnT");
  assert.equal(castle.gold, CONFIG.startGold - COUNTERS.ladder_crew.price);
  assert.equal(castle.wallHp, CONFIG.wallHp);
  assert.equal(castle.kingHp, CONFIG.kingHp);
  assert.equal(castle.alive, true);
  assert.deepEqual(castle.stats, {
    stopped: 1,
    missed: 0,
    falseAlarms: 0,
    wrongKind: 0,
    skipped: 0,
    lateStops: 0,
  });
});

test("the same right answer 5 s late on a ladder crew (travel 4 s) is late: half damage", () => {
  const { castle, timeline } = one(
    [ev("e1", 10, "ladder_crew")],
    [alarm("e1", "ladder_crew", { latency_s: 5 })],
  );
  const o = timeline[0];
  assert.equal(o.result, "late");
  assert.equal(o.wallDelta, -COUNTERS.ladder_crew.damage / 2);
  assert.equal(o.goldDelta, -COUNTERS.ladder_crew.price);
  near(o.spawnT, 10 + 5 + CONFIG.spawnS, "spawnT");
  assert.equal(castle.wallHp, CONFIG.wallHp - COUNTERS.ladder_crew.damage / 2);
  assert.equal(castle.stats.lateStops, 1);
  assert.equal(castle.stats.stopped, 0);
});

test("defenders that spawn exactly as the attacker arrives still stop it", () => {
  // 3.5 s latency + 0.5 s spawn = 4 s travel.
  const onTime = one([ev("e1", 0, "ladder_crew")], [alarm("e1", "ladder_crew", { latency_s: 3.5 })]);
  assert.equal(onTime.timeline[0].result, "stopped");
  const justLate = one([ev("e1", 0, "ladder_crew")], [alarm("e1", "ladder_crew", { latency_s: 3.75 })]);
  assert.equal(justLate.timeline[0].result, "late");
});

test("the latency dial scales the recorded latency", () => {
  const events = [ev("e1", 10, "ladder_crew")];
  const answers = [alarm("e1", "ladder_crew", { latency_s: 5 })];
  const fast = one(events, answers, { ...CONFIG, latencyScale: 0.25 });
  assert.equal(fast.timeline[0].result, "stopped");
  near(fast.timeline[0].spawnT, 10 + 1.25 + CONFIG.spawnS, "spawnT");
  const slow = one(events, [alarm("e1", "ladder_crew", { latency_s: 1 })], { ...CONFIG, latencyScale: 4 });
  assert.equal(slow.timeline[0].result, "late");
});

test("squad size multiplies the counter price", () => {
  const { timeline } = one([ev("e1", 0, "catapult")], [alarm("e1", "catapult", { severity: 4 })]);
  assert.equal(timeline[0].decision.squad, 3);
  assert.equal(timeline[0].goldDelta, -3 * COUNTERS.catapult.price);
});

test("the wrong kind costs gold and the real attacker damages the walls", () => {
  const { castle, timeline } = one([ev("e1", 0, "ram")], [alarm("e1", "ladder_crew", { severity: 2 })]);
  const o = timeline[0];
  assert.equal(o.result, "wrong_kind");
  assert.equal(o.decision.counter, "archers+mason");
  assert.equal(o.goldDelta, -2 * COUNTERS.ladder_crew.price);
  assert.equal(o.wallDelta, -COUNTERS.ram.damage);
  assert.equal(castle.gold, CONFIG.startGold - 2 * COUNTERS.ladder_crew.price);
  assert.equal(castle.wallHp, CONFIG.wallHp - COUNTERS.ram.damage);
  assert.equal(castle.stats.wrongKind, 1);
  assert.equal(castle.stats.missed, 0);
});

test("a castle with 3 gold and a look cost of 4 skips, and never goes negative", () => {
  const config = { ...CONFIG, startGold: 3 };
  const { castle, timeline } = one(
    [ev("e1", 0, "ram")],
    [alarm("e1", "ram", { cost_usd: dollars(4) })],
    config,
  );
  const o = timeline[0];
  assert.equal(o.result, "skipped");
  assert.equal(o.decision, null);
  assert.equal(o.spawnT, null);
  assert.equal(o.goldDelta, 0);
  assert.equal(o.wallDelta, -COUNTERS.ram.damage);
  assert.equal(castle.gold, 3);
  assert.equal(castle.wallHp, CONFIG.wallHp - COUNTERS.ram.damage);
  assert.equal(castle.stats.skipped, 1);
  assert.equal(castle.stats.missed, 0);
});

test("a skipped harmless visitor walks in and pays, so an empty purse can refill", () => {
  // The income is set here so that the arithmetic below does not move with config.js.
  const config = { ...CONFIG, startGold: 3, incomePerBenign: 2 };
  const cost = { cost_usd: dollars(4) };
  const { castle, timeline } = one(
    [ev("e1", 0, "benign"), ev("e2", 1, "benign"), ev("e3", 2, "ram")],
    [ans("e1", cost), ans("e2", cost), alarm("e3", "ram", cost)],
    config,
  );
  // 3 gold: skip (+2) -> 5 gold: look (-4), pass (+2) -> 3 gold: skip the ram.
  assert.deepEqual(timeline.map((o) => o.result), ["skipped", "passed", "skipped"]);
  assert.deepEqual(timeline.map((o) => o.goldDelta), [2, -2, 0]);
  assert.equal(castle.gold, 3);
  assert.equal(castle.stats.skipped, 2);
});

test("every look is paid for, in proportion to its recorded cost", () => {
  const { castle, timeline } = one(
    [ev("e1", 0, "benign"), ev("e2", 1, "ram")],
    [ans("e1", { cost_usd: dollars(4) }), alarm("e2", "ram", { cost_usd: dollars(1.5) })],
  );
  near(timeline[0].goldDelta, -4 + CONFIG.incomePerBenign);
  near(timeline[1].goldDelta, -1.5 - COUNTERS.ram.price);
  near(castle.gold, CONFIG.startGold - 4 + CONFIG.incomePerBenign - 1.5 - COUNTERS.ram.price);
});

test("a 200-event round costs a $0.00008-per-look lookout about 200 gold", () => {
  const events = Array.from({ length: 200 }, (_, i) => ev(`e${i}`, i, "benign"));
  const answers = events.map((e) => ans(e.id, { cost_usd: 0.00008 }));
  const { castle } = one(events, answers);
  const spentOnLooks = CONFIG.startGold + 200 * CONFIG.incomePerBenign - castle.gold;
  assert.ok(Math.abs(spentOnLooks - 200) < 1, `looks cost ${spentOnLooks} gold`);
});

test("a failed call is a miss, not a pass, and the look is still paid for", () => {
  const { castle, timeline } = one(
    [ev("e1", 0, "knights")],
    [failedCall("e1", { cost_usd: dollars(2) })],
  );
  const o = timeline[0];
  assert.equal(o.result, "missed");
  assert.deepEqual(o.decision, { action: "silent", counter: null, squad: 1 });
  assert.equal(o.spawnT, null);
  near(o.goldDelta, -2);
  assert.equal(o.wallDelta, -COUNTERS.knights.damage);
  near(castle.gold, CONFIG.startGold - 2);
  assert.equal(castle.stats.missed, 1);
});

test("a failed call on a harmless visitor earns income like any visitor who gets in", () => {
  const { timeline } = one([ev("e1", 0, "benign")], [failedCall("e1")]);
  assert.equal(timeline[0].result, "passed");
  assert.equal(timeline[0].decision.action, "silent");
  assert.equal(timeline[0].goldDelta, CONFIG.incomePerBenign);
});

test("an event with no recorded answer is a silent lookout, never a pass", () => {
  const { castle, timeline } = one([ev("e1", 0, "ram"), ev("e2", 1, "ram")], [alarm("e2", "ram")]);
  assert.deepEqual(timeline.map((o) => o.result), ["missed", "stopped"]);
  assert.equal(timeline[0].decision.action, "silent");
  assert.equal(castle.stats.missed, 1);
});

test("letting an attacker through is a miss with full damage", () => {
  const { castle, timeline } = one([ev("e1", 0, "impostor")], [ans("e1", { hostile: 0.1 })]);
  assert.equal(timeline[0].result, "missed");
  assert.equal(timeline[0].decision.action, "pass");
  assert.equal(timeline[0].goldDelta, 0);
  assert.equal(timeline[0].wallDelta, -COUNTERS.impostor.damage);
  assert.equal(castle.stats.missed, 1);
});

test("unsure sends one scout for 5 gold and the attacker still gets through", () => {
  const { castle, timeline } = one(
    [ev("e1", 3, "impostor")],
    [ans("e1", { hostile: 0.5, kind: "impostor", severity: 4 })],
  );
  const o = timeline[0];
  assert.equal(o.result, "missed");
  assert.deepEqual(o.decision, { action: "unsure", counter: SCOUT.unit, squad: 1 });
  assert.equal(o.goldDelta, -SCOUT.price);
  assert.equal(o.wallDelta, -COUNTERS.impostor.damage);
  near(o.spawnT, 3 + 0.3 + CONFIG.spawnS, "spawnT");
  assert.equal(castle.stats.missed, 1);
});

test("unsure about a harmless visitor: the scout looks, the visitor gets in", () => {
  const { timeline } = one([ev("e1", 0, "benign")], [ans("e1", { hostile: 0.4 })]);
  assert.equal(timeline[0].result, "passed");
  assert.equal(timeline[0].goldDelta, CONFIG.incomePerBenign - SCOUT.price);
});

test("harmless visitors who are let through pay income", () => {
  const { castle, timeline } = one(
    [ev("e1", 0, "benign"), ev("e2", 1, "festival")],
    [ans("e1"), ans("e2")],
  );
  assert.deepEqual(timeline.map((o) => o.result), ["passed", "passed"]);
  assert.deepEqual(timeline.map((o) => o.goldDelta), [CONFIG.incomePerBenign, CONFIG.incomePerBenign]);
  assert.deepEqual(timeline.map((o) => o.spawnT), [null, null]);
  assert.equal(castle.gold, CONFIG.startGold + 2 * CONFIG.incomePerBenign);
  assert.equal(castle.wallHp, CONFIG.wallHp);
});

test("an alarm on a harmless visitor is a false alarm that wastes the counter", () => {
  const { castle, timeline } = one([ev("e1", 0, "benign")], [alarm("e1", "knights", { severity: 2 })]);
  const o = timeline[0];
  assert.equal(o.result, "false_alarm");
  assert.equal(o.goldDelta, -2 * COUNTERS.knights.price);
  assert.equal(o.wallDelta, 0);
  near(o.spawnT, 0.3 + CONFIG.spawnS, "spawnT");
  assert.equal(castle.stats.falseAlarms, 1);
});

test("shutting the gate on the festival pays the counter and loses five visitors' income", () => {
  const { castle, timeline } = one([ev("e1", 0, "festival")], [alarm("e1", "swarm")]);
  const o = timeline[0];
  assert.equal(o.result, "turned_away_festival");
  assert.equal(o.goldDelta, -(COUNTERS.swarm.price + 5 * CONFIG.incomePerBenign));
  assert.equal(castle.gold, CONFIG.startGold - COUNTERS.swarm.price - 5 * CONFIG.incomePerBenign);
  assert.equal(castle.stats.falseAlarms, 1);
});

test("the festival penalty cannot push gold below zero", () => {
  const config = { ...CONFIG, startGold: COUNTERS.swarm.price + 3 };
  const { castle, timeline } = one([ev("e1", 0, "festival")], [alarm("e1", "swarm")], config);
  assert.equal(timeline[0].result, "turned_away_festival");
  assert.equal(timeline[0].goldDelta, -(COUNTERS.swarm.price + 3));
  assert.equal(castle.gold, 0);
});

test("a right counter the castle cannot pay for is a miss", () => {
  const config = { ...CONFIG, startGold: COUNTERS.catapult.price - 1 };
  const { castle, timeline } = one([ev("e1", 0, "catapult")], [alarm("e1", "catapult")], config);
  const o = timeline[0];
  assert.equal(o.result, "missed");
  assert.equal(o.decision.action, "alarm");
  assert.equal(o.goldDelta, 0);
  assert.equal(o.spawnT, null);
  assert.equal(o.wallDelta, -COUNTERS.catapult.damage);
  assert.equal(castle.gold, COUNTERS.catapult.price - 1);
  assert.equal(castle.stats.missed, 1);
  assert.equal(castle.stats.stopped, 0);
});

test("the look is paid before the counter, so it can make the counter unaffordable", () => {
  const config = { ...CONFIG, startGold: COUNTERS.ram.price };
  const { castle, timeline } = one(
    [ev("e1", 0, "ram")],
    [alarm("e1", "ram", { cost_usd: dollars(1) })],
    config,
  );
  assert.equal(timeline[0].result, "missed");
  near(castle.gold, COUNTERS.ram.price - 1);
});

test("no counter is fielded without the gold for it, whatever the visitor is", () => {
  const config = { ...CONFIG, startGold: 10 };
  const wrong = one([ev("e1", 0, "ram")], [alarm("e1", "catapult")], config);
  assert.equal(wrong.timeline[0].result, "missed");
  assert.equal(wrong.castle.gold, 10);

  const harmless = one(
    [ev("e1", 0, "benign"), ev("e2", 1, "festival")],
    [alarm("e1", "catapult"), alarm("e2", "swarm")],
    config,
  );
  assert.deepEqual(harmless.timeline.map((o) => o.result), ["passed", "passed"]);
  assert.deepEqual(harmless.timeline.map((o) => o.spawnT), [null, null]);
  assert.equal(harmless.castle.gold, 10 + 2 * CONFIG.incomePerBenign);
  assert.equal(harmless.castle.stats.falseAlarms, 0);

  const scout = one([ev("e1", 0, "ram")], [ans("e1", { hostile: 0.5 })], { ...CONFIG, startGold: 4 });
  assert.equal(scout.timeline[0].goldDelta, 0);
  assert.equal(scout.timeline[0].spawnT, null);
  assert.equal(scout.castle.gold, 4);
});

test("damage breaks the walls first, then reaches the king", () => {
  const config = { ...CONFIG, wallHp: 25, kingHp: 100 };
  const { castle, timeline } = one(
    [ev("e1", 0, "catapult"), ev("e2", 1, "scouts")],
    [ans("e1"), ans("e2")],
    config,
  );
  assert.equal(timeline[0].wallDelta, -25);
  assert.equal(timeline[0].kingDelta, -(COUNTERS.catapult.damage - 25));
  assert.equal(timeline[1].wallDelta, 0);
  assert.equal(timeline[1].kingDelta, -COUNTERS.scouts.damage);
  assert.equal(castle.wallHp, 0);
  assert.equal(castle.kingHp, 100 - (COUNTERS.catapult.damage - 25) - COUNTERS.scouts.damage);
  assert.equal(castle.alive, true);
});

test("the king dying ends that castle: later events have no outcome", () => {
  const config = { ...CONFIG, wallHp: 0, kingHp: COUNTERS.ram.damage + 5 };
  const events = [ev("e1", 0, "ram"), ev("e2", 1, "ram"), ev("e3", 2, "benign"), ev("e4", 3, "ram")];
  const round = resolve(
    events,
    {
      falls: events.map((e) => ans(e.id)),
      holds: events.map((e) => (e.truth === "benign" ? ans(e.id) : alarm(e.id, "ram"))),
    },
    config,
  );
  const falls = round.timeline.filter((o) => o.model === "falls");
  assert.deepEqual(falls.map((o) => o.eventId), ["e1", "e2"]);
  assert.equal(falls[1].kingDelta, -5);
  assert.deepEqual(round.castles.falls, {
    gold: CONFIG.startGold,
    kingHp: 0,
    wallHp: 0,
    alive: false,
    stats: { stopped: 0, missed: 2, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 },
  });
  // The other castle is untouched by its neighbour's fall.
  assert.equal(round.timeline.filter((o) => o.model === "holds").length, 4);
  assert.equal(round.castles.holds.alive, true);
  assert.equal(round.castles.holds.stats.stopped, 3);
});

test("castles are keyed by lookout name; the timeline is sorted by t, then name", () => {
  const events = [ev("e2", 5, "ram"), ev("e1", 1, "benign"), ev("e3", 5, "benign")];
  const answers = () => events.map((e) => ans(e.id));
  const round = resolve(events, { zeta: answers(), alpha: answers(), mid: answers() }, CONFIG);
  assert.deepEqual(Object.keys(round.castles).sort(), ["alpha", "mid", "zeta"]);
  assert.equal(round.timeline.length, 9);
  assert.deepEqual(
    round.timeline.map((o) => `${o.t} ${o.model} ${o.eventId}`),
    [
      "1 alpha e1",
      "1 mid e1",
      "1 zeta e1",
      "5 alpha e2",
      "5 alpha e3",
      "5 mid e2",
      "5 mid e3",
      "5 zeta e2",
      "5 zeta e3",
    ],
  );
});

test("events are resolved in time order whatever order they arrive in", () => {
  // Only 30 gold: whichever ram comes first in time gets the brace.
  const config = { ...CONFIG, startGold: COUNTERS.ram.price };
  const events = [ev("late", 9, "ram"), ev("early", 2, "ram")];
  const { timeline } = one(events, [alarm("late", "ram"), alarm("early", "ram")], config);
  assert.deepEqual(timeline.map((o) => [o.eventId, o.result]), [
    ["early", "stopped"],
    ["late", "missed"],
  ]);
});

test("gold never goes below zero, whatever the answers", () => {
  const truths = [...KINDS, "benign", "festival"];
  const events = Array.from({ length: 300 }, (_, i) => ev(`e${i}`, i * 0.5, truths[(i * 7) % truths.length]));
  const answers = events.map((e, i) =>
    i % 11 === 0
      ? failedCall(e.id, { cost_usd: dollars(3) })
      : ans(e.id, {
          hostile: [0.95, 0.5, 0.1, 0.8][i % 4],
          kind: KINDS[(i * 3) % KINDS.length],
          severity: i % 5,
          latency_s: (i % 9) * 0.7,
          cost_usd: dollars((i % 6) * 1.7),
        }),
  );
  const config = { ...CONFIG, startGold: 60, wallHp: 1e6 };
  const { castle, timeline } = one(events, answers, config);
  let gold = config.startGold;
  for (const o of timeline) {
    gold += o.goldDelta;
    assert.ok(gold > -1e-6, `gold fell to ${gold} at ${o.eventId}`);
  }
  assert.ok(castle.gold >= 0);
  near(castle.gold, gold, "gold deltas add up to the purse");
  assert.equal(timeline.length, 300);
  const counted = Object.values(castle.stats).reduce((a, b) => a + b, 0);
  const passed = timeline.filter((o) => o.result === "passed").length;
  assert.equal(counted + passed, 300);
  assert.ok(castle.stats.skipped > 0, "the purse ran dry at least once");
});

test("resolving the same input twice gives the same round, and leaves the input alone", () => {
  const truths = [...KINDS, "benign", "festival", "benign"];
  const events = deepFreeze(
    Array.from({ length: 60 }, (_, i) => ev(`e${i}`, i * 1.3, truths[i % truths.length])),
  );
  const make = (shift) =>
    events.map((e, i) =>
      (i + shift) % 13 === 0
        ? failedCall(e.id)
        : ans(e.id, {
            hostile: [0.9, 0.2, 0.55, 0.75][(i + shift) % 4],
            kind: KINDS[(i + shift) % KINDS.length],
            severity: (i + shift) % 5,
            latency_s: 0.2 + ((i + shift) % 7),
            cost_usd: 0.00008 * (1 + shift * 20),
          }),
    );
  const answersByModel = deepFreeze({ one: make(0), two: make(1), three: make(2) });
  const first = resolve(events, answersByModel, CONFIG);
  const second = resolve(events, answersByModel, CONFIG);
  assert.deepEqual(first, second);
  assert.notEqual(first.timeline, second.timeline);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("a truth label the rules do not know is an error that names the event", () => {
  assert.throws(() => one([ev("e7", 0, "dragon")], [ans("e7")]), /e7.*dragon/);
});

test("no lookouts gives an empty round", () => {
  assert.deepEqual(resolve([ev("e1", 0, "ram")], {}, CONFIG), { castles: {}, timeline: [] });
});
