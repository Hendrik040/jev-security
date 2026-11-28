import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/config.js";
import { COUNTERS, isAttack, squadFor } from "../src/rules.js";
import { resolve } from "../src/sim.js";

// The numbers in config.js against the committed scenario. The rules are
// tested in sim.test.js with tiny hand-built rounds; these tests ask whether
// the round those rules make of scenarios/siege-v1.jsonl can be played to the
// end at all, and whether what tells two lookouts apart is how right, how
// fast and how dear they are, not the price list of the defenders.
//
// Every lookout here is made up in this file. Nothing is a recording.

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const events = readFileSync(resolvePath(REPO, "scenarios", "siege-v1.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line));

const attackers = events.filter((event) => isAttack(event.truth));
const lastWave = Math.max(...events.map((event) => event.wave));
const waveOf = new Map(events.map((event) => [event.id, event.wave]));

// What one look costs the cheapest lookout, in dollars (about 1,900 tokens at
// $0.042 per million). Other lookouts are priced as multiples of it.
const CHEAP_LOOK_USD = 0.00008;

// The level of recorder/questions.py's SEVERITY_LEVELS each attack belongs to.
const SEVERITY_OF = {
  scouts: 1,
  swarm: 2,
  ram: 2,
  knights: 3,
  impostor: 3,
  archers: 3,
  ladder_crew: 4,
  catapult: 4,
};

// A lookout that is right about every visitor.
const rightAbout = (event, { severity, latency_s = 0, cost_usd = 0 }) => {
  const attack = isAttack(event.truth);
  return {
    event_id: event.id,
    model: "made-up",
    ok: true,
    error: null,
    any_attack: attack ? 0.95 : 0.02,
    hostile: attack ? 0.95 : 0.02,
    kind: attack ? event.truth : "scouts",
    kind_probs: null,
    severity: severity === "fitting" ? (attack ? SEVERITY_OF[event.truth] : 0) : severity,
    latency_s,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd,
  };
};

const play = (options) => {
  const round = resolve(events, { keep: events.map((event) => rightAbout(event, options)) }, CONFIG);
  const outcomes = round.timeline;
  return { castle: round.castles.keep, outcomes, lastWavePlayed: waveOf.get(outcomes.at(-1).eventId) };
};

test("the scenario is the one these numbers were set for", () => {
  assert.equal(events.length, 200);
  assert.equal(attackers.length, 72);
  assert.equal(lastWave, 5);
});

for (const severity of [0, "fitting", 4]) {
  test(`a lookout that is always right, instant and free plays all five waves unhurt (severity ${severity})`, () => {
    const { castle, outcomes, lastWavePlayed } = play({ severity });
    assert.equal(outcomes.length, events.length, "every event is played");
    assert.equal(lastWavePlayed, lastWave);
    assert.equal(castle.alive, true);
    assert.equal(castle.stats.stopped, attackers.length, "every attacker it named is stopped");
    assert.equal(castle.stats.missed, 0, "no counter was unaffordable");
    assert.equal(castle.stats.skipped, 0);
    assert.equal(castle.wallHp, CONFIG.wallHp);
    assert.equal(castle.kingHp, CONFIG.kingHp);
  });
}

test("the purse covers the right counter for every attacker at the largest squad, with something over", () => {
  const dearest = attackers.reduce((sum, event) => sum + COUNTERS[event.truth].price * squadFor(4), 0);
  assert.ok(CONFIG.startGold > dearest, `startGold ${CONFIG.startGold} against ${dearest} gold of counters`);
});

test("the same lookout at the cheapest lookout's price and speed loses nothing either", () => {
  const { castle, outcomes } = play({ severity: "fitting", latency_s: 0.3, cost_usd: CHEAP_LOOK_USD });
  assert.equal(outcomes.length, events.length);
  assert.equal(castle.stats.stopped, attackers.length);
  assert.equal(castle.stats.skipped, 0);
  assert.equal(castle.alive, true);
});

test("a lookout that never raises the alarm still loses its king", () => {
  const quiet = events.map((event) => ({ ...rightAbout(event, { severity: 0 }), any_attack: 0.01, hostile: 0.01 }));
  const round = resolve(events, { keep: quiet }, CONFIG);
  assert.equal(round.castles.keep.alive, false);
  assert.equal(round.castles.keep.stats.stopped, 0);
  assert.ok(round.timeline.length < events.length, "its round ends early");
});

test("price shows: 20 times the price is paid for out of the purse, 60 times the price has to skip", () => {
  const cheap = play({ severity: "fitting", latency_s: 0.3, cost_usd: CHEAP_LOOK_USD });
  const twenty = play({ severity: "fitting", latency_s: 0.3, cost_usd: 20 * CHEAP_LOOK_USD });
  const sixty = play({ severity: "fitting", latency_s: 0.3, cost_usd: 60 * CHEAP_LOOK_USD });

  assert.equal(twenty.castle.stats.skipped, 0);
  assert.equal(twenty.castle.alive, true);
  assert.ok(twenty.castle.gold < cheap.castle.gold, "looking was paid for");

  assert.ok(sixty.castle.stats.skipped > 0, "it could not afford to look at everyone");
  assert.ok(sixty.castle.stats.stopped < cheap.castle.stats.stopped);
  assert.ok(sixty.castle.wallHp < CONFIG.wallHp, "skipped attackers walked in");
  // It is the looking that broke it, not the defenders: it gets well into the
  // round before the purse is empty.
  const firstSkip = sixty.outcomes.find((outcome) => outcome.result === "skipped");
  assert.ok(waveOf.get(firstSkip.eventId) >= 3, `first skip in wave ${waveOf.get(firstSkip.eventId)}`);
});

test("one cheap look costs less than a harmless visitor brings in; a look at 60 times the price costs more", () => {
  const look = (usd) => usd * CONFIG.goldPerDollar;
  assert.ok(look(CHEAP_LOOK_USD) < CONFIG.incomePerBenign);
  assert.ok(look(60 * CHEAP_LOOK_USD) > CONFIG.incomePerBenign);
});

test("speed shows: the same right answers 2.4 s later arrive late for the fastest attackers", () => {
  const fast = play({ severity: "fitting", latency_s: 0.3, cost_usd: CHEAP_LOOK_USD });
  const slow = play({ severity: "fitting", latency_s: 2.4, cost_usd: CHEAP_LOOK_USD });
  assert.equal(fast.castle.stats.lateStops, 0);
  assert.ok(slow.castle.stats.lateStops > 0);
  assert.ok(slow.castle.wallHp < fast.castle.wallHp);
  assert.equal(slow.castle.alive, true);
  assert.equal(slow.outcomes.length, events.length);
});

test("the size of the squad is paid for, but does not decide who lives", () => {
  const one = play({ severity: 0, latency_s: 0.3, cost_usd: CHEAP_LOOK_USD });
  const three = play({ severity: 4, latency_s: 0.3, cost_usd: CHEAP_LOOK_USD });
  assert.ok(three.castle.gold < one.castle.gold);
  assert.equal(three.castle.stats.stopped, one.castle.stats.stopped);
  assert.equal(three.castle.alive, true);
});
