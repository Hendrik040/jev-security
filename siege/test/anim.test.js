import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/config.js";
import { COUNTERS, SCOUT, isAttack } from "../src/rules.js";
import { resolve } from "../src/sim.js";
import { buildRound } from "../src/load.js";
import { UNITS } from "../src/units.js";
import {
  COUNTER_UNITS,
  DEFENDER_OUT_S,
  DEFENDER_REACH,
  EFFECT_S,
  HARMLESS_TRAVEL_S,
  TAIL_S,
  buildShow,
  eventStart,
  frameAt,
  waveStart,
} from "../src/anim.js";

// anim.js turns a resolved round into a show: a pure function of time. These
// tests ask two things. Against the committed fixture round: does the show end
// where resolve() ended, and is every number on the way there one that an
// Outcome, an answer or the scenario gave, at the moment the contract names?
// Against tiny hand-made rounds: does each result play the way the contract
// says?
//
// The four fixture lookouts are fakes ("fixture, not a model"). The lookouts
// of the hand-made rounds are made up in this file. Nothing here is a
// recording of a model.

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(resolvePath(REPO, ...parts), "utf8");

const STEP = 0.25;
const NEAR = 1e-6;
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) <= NEAR, `${message ?? "value"}: ${actual} is not ${expected}`);

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

// ---------------------------------------------------------------------------
// The fixture round, loaded the way the page loads it.

const loadFixture = async (config = CONFIG) => {
  const meta = JSON.parse(read("recordings", "fixture", "meta.json"));
  const scenarioText = read("scenarios", "siege-v1.jsonl");
  const recordings = {};
  for (const model of meta.models) recordings[model.file] = read("recordings", "fixture", model.file);
  return buildRound(meta, scenarioText, recordings, config);
};

const fixture = await loadFixture();
const fixtureShow = deepFreeze(buildShow(fixture, CONFIG));

// What the contract says happens when, worked out here from the event, the
// answer and the Outcome, without anim.js. One entry per Outcome.
//
//   t0      the visitor appears. resolve() books the whole goldDelta here, so
//           the board does too: gold is the purse the rules decide with.
//   hitT    the visitor is at the gate; its damage lands.
//   statT   the result is counted: when what it names has happened on the
//           board and the lookout has answered.
const STAT_FOR = {
  stopped: "stopped",
  late: "lateStops",
  wrong_kind: "wrongKind",
  missed: "missed",
  false_alarm: "falseAlarms",
  turned_away_festival: "falseAlarms",
  skipped: "skipped",
};
const finite = (x) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
// Gold to a millionth, as sim.js keeps it.
const tidy = (x) => Math.round(x * 1e6) / 1e6;

const beatsOf = (loaded, config) => {
  const eventOf = new Map(loaded.events.map((event) => [event.id, event]));
  const beats = [];
  for (const outcome of loaded.round.timeline) {
    const event = eventOf.get(outcome.eventId);
    const answer = loaded.answersByModel[outcome.model].find((candidate) => candidate.event_id === event.id);
    const looked = outcome.result !== "skipped";
    const travel = isAttack(event.truth) ? config.travelS[event.truth] : HARMLESS_TRAVEL_S;
    const look = looked ? tidy(Math.max(0, finite(answer?.cost_usd)) * config.goldPerDollar) : 0;
    const fielded =
      outcome.spawnT === null
        ? 0
        : outcome.decision.action === "alarm"
          ? COUNTERS[answer.kind].price * outcome.decision.squad
          : SCOUT.price;
    const t0 = event.t;
    const hitT = t0 + travel;
    const answerT = looked ? t0 + finite(answer?.latency_s) * config.latencyScale : null;
    const result = outcome.result;
    const statT =
      result === "skipped"
        ? t0
        : result === "stopped"
          ? hitT
          : result === "late"
            ? Math.max(hitT, outcome.spawnT)
            : Math.max(hitT, answerT);
    beats.push({
      castle: outcome.model,
      eventId: event.id,
      outcome,
      t0,
      hitT,
      answerT,
      statT,
      alarm: looked && outcome.decision.action === "alarm",
      look,
      looked,
      fielded,
      rest: outcome.goldDelta + look + fielded,
      damage: 0 - outcome.wallDelta - outcome.kingDelta,
    });
  }
  return beats;
};

// The moment the board shows the king dead: when the damage that has landed
// is the walls and the king together. null when that never happens.
const deathOf = (beats, name, config) => {
  const landings = beats
    .filter((beat) => beat.castle === name && beat.damage > 0)
    .map((beat) => [beat.hitT, beat.damage])
    .sort((a, b) => a[0] - b[0]);
  let landed = 0;
  for (const [t, damage] of landings) {
    landed += damage;
    if (landed >= config.wallHp + config.kingHp) return t;
  }
  return null;
};

// The visitor at whose appearance resolve() counted the king dead, or null.
const sealOf = (loaded, name) => {
  if (loaded.round.castles[name].alive) return null;
  const own = loaded.round.timeline.filter((outcome) => outcome.model === name);
  const last = own[own.length - 1];
  return { t: last.t, eventId: last.eventId };
};

const expectedCastle = (beats, name, t, config) => {
  const stats = { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 };
  const deathT = deathOf(beats, name, config);
  // From the moment the castle is out its books are closed: whatever the
  // rules decided about visitors still on its road is entered there.
  const out = deathT !== null && t >= deathT;
  let gold = config.startGold;
  let landed = 0;
  let looks = 0;
  let goldOnLooks = 0;
  let goldOnDefenders = 0;
  let income = 0;
  let penalties = 0;
  const pending = { income: 0, defenders: 0, penalties: 0 };
  for (const beat of beats) {
    if (beat.castle !== name || beat.t0 > t) continue;
    gold += beat.outcome.goldDelta;
    goldOnLooks += beat.look;
    goldOnDefenders += beat.fielded;
    if (beat.looked) looks += 1;
    if (beat.rest > 0) income += beat.rest;
    else penalties -= beat.rest;
    if (beat.hitT <= t) landed += beat.damage;
    const stat = STAT_FOR[beat.outcome.result];
    if (stat && (out || beat.statT <= t)) stats[stat] += 1;
    if (out) continue;
    if (beat.rest > 0 && t < beat.hitT) pending.income += beat.rest;
    if (beat.outcome.spawnT !== null && t < beat.outcome.spawnT) pending.defenders += beat.fielded;
    if (beat.rest < 0 && t < beat.statT) pending.penalties -= beat.rest;
  }
  // Walls first, whatever order the blows were decided in.
  const wallHp = Math.max(0, config.wallHp - landed);
  const kingHp = Math.max(0, config.kingHp - Math.max(0, landed - config.wallHp));
  return { gold, wallHp, kingHp, stats, looks, goldOnLooks, goldOnDefenders, income, penalties, pending, deathT };
};

// Compares one castle of a frame with the ledger worked out above.
const checkCastle = (shown, expected, config, name, t) => {
  const at = `${name} at ${t}`;
  near(shown.gold, expected.gold, `${at}: gold`);
  near(shown.goldOnLooks, expected.goldOnLooks, `${at}: goldOnLooks`);
  near(shown.goldOnDefenders, expected.goldOnDefenders, `${at}: goldOnDefenders`);
  near(shown.income, expected.income, `${at}: income`);
  near(shown.penalties, expected.penalties, `${at}: penalties`);
  assert.equal(shown.looks, expected.looks, `${at}: looks`);
  assert.equal(shown.wallHp, expected.wallHp, `${at}: wallHp`);
  assert.equal(shown.kingHp, expected.kingHp, `${at}: kingHp`);
  assert.deepEqual(shown.stats, expected.stats, `${at}: stats`);
  assert.deepEqual(Object.keys(shown.pending), ["income", "defenders", "penalties"], `${at}: pending`);
  near(shown.pending.income, expected.pending.income, `${at}: pending.income`);
  near(shown.pending.defenders, expected.pending.defenders, `${at}: pending.defenders`);
  near(shown.pending.penalties, expected.pending.penalties, `${at}: pending.penalties`);
  // The purse splits into what the board shows next to it.
  near(
    shown.gold,
    config.startGold - shown.goldOnLooks - shown.goldOnDefenders + shown.income - shown.penalties,
    `${at}: the parts add up`,
  );
  // What sim.js promises of its purse holds for the shown one.
  assert.ok(shown.gold >= 0, `${at}: gold ${shown.gold} is below 0`);
  // The walls shield the king until they break.
  assert.ok(shown.kingHp === config.kingHp || shown.wallHp === 0, `${at}: king ${shown.kingHp} behind a wall of ${shown.wallHp}`);
  assert.equal(shown.alive, shown.kingHp > 0, `${at}: alive`);
  assert.equal(shown.alive, expected.deathT === null || t < expected.deathT, `${at}: out from the last blow on`);
  assert.ok(LAMPS.includes(shown.lamp));
  assert.equal(shown.lamp === "dark", !shown.alive, `${at}: lamp is dark exactly when the castle is out`);
};

const fixtureBeats = beatsOf(fixture, CONFIG);
const sampleTimes = (show) => {
  const times = [];
  for (let t = 0; t <= show.duration + 1; t += STEP) times.push(t);
  return times;
};

const VISITOR_PHASES = ["approach", "leave", "enter", "strike", "wait"];
const DEFENDER_PHASES = ["out", "hold", "back"];
const EFFECT_TYPES = ["beam", "ring", "burst", "coin", "hit", "dark"];
const LAMPS = ["idle", "looking", "alarm", "broke", "dark"];

test("the exported tables name sprites that units.js draws", () => {
  assert.equal(HARMLESS_TRAVEL_S, 4);
  assert.deepEqual(
    { ...COUNTER_UNITS },
    {
      patrol: ["patrol"],
      barricade: ["barricade"],
      brace: ["brace"],
      portcullis: ["portcullis"],
      "archers+mason": ["def_archers", "mason"],
      "shields+mason": ["shields", "mason"],
      gatekeeper: ["gatekeeper"],
      knights_sortie: ["sortie"],
      scout: ["lone_scout"],
    },
  );
  // Every counter rules.js can send has its sprites.
  for (const counter of [...Object.values(COUNTERS).map((entry) => entry.unit), SCOUT.unit]) {
    assert.ok(Array.isArray(COUNTER_UNITS[counter]), `no sprites for the counter ${counter}`);
    for (const unit of COUNTER_UNITS[counter]) assert.ok(Object.hasOwn(UNITS, unit), `units.js has no ${unit}`);
  }
  for (const unit of [...Object.keys(COUNTERS), "villager", "festival"]) {
    assert.ok(Object.hasOwn(UNITS, unit), `units.js has no ${unit}`);
  }
  assert.ok(Object.isFrozen(COUNTER_UNITS));
});

test("the fixture show is plain data: castles in the lookouts' order, waves, events, a duration", () => {
  const show = fixtureShow;
  assert.deepEqual(
    show.castles,
    fixture.lookouts.map((lookout) => lookout.name),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(show)), show, "survives JSON unchanged");

  assert.equal(show.events.length, fixture.events.length);
  for (const [i, entry] of show.events.entries()) {
    const event = fixture.events.find((candidate) => candidate.id === entry.eventId);
    assert.deepEqual(entry, { eventId: event.id, t: event.t, wave: event.wave, truth: event.truth });
    if (i > 0) assert.ok(show.events[i - 1].t <= entry.t, "events are in time order");
  }

  const waves = [...new Set(fixture.events.map((event) => event.wave))].sort((a, b) => a - b);
  assert.deepEqual(
    show.waves.map((entry) => entry.wave),
    waves,
  );
  for (const entry of show.waves) {
    const inWave = fixture.events.filter((event) => event.wave === entry.wave);
    assert.equal(entry.t0, Math.min(...inWave.map((event) => event.t)));
    const lastArrival = Math.max(
      ...inWave.map((event) => event.t + (isAttack(event.truth) ? CONFIG.travelS[event.truth] : HARMLESS_TRAVEL_S)),
    );
    assert.equal(entry.t1, lastArrival, "t1 is the wave's last arrival at a gate");
  }

  assert.ok(Number.isFinite(show.duration));
  const lastHit = Math.max(...fixtureBeats.map((beat) => beat.hitT));
  assert.ok(show.duration >= lastHit + 2, "the show outlasts the last arrival by at least 2 s");
});

test("eventStart and waveStart give the moment to jump to, and null for what is not in the show", () => {
  for (const event of fixture.events) assert.equal(eventStart(fixtureShow, event.id), event.t);
  for (const entry of fixtureShow.waves) assert.equal(waveStart(fixtureShow, entry.wave), entry.t0);
  assert.equal(eventStart(fixtureShow, "e9999"), null);
  assert.equal(eventStart(fixtureShow, "__proto__"), null);
  assert.equal(waveStart(fixtureShow, 99), null);
});

test("before the first event every castle is in its start state and the board is empty", () => {
  const first = Math.min(...fixture.events.map((event) => event.t));
  for (const t of [0, first / 2, first - 1e-9]) {
    const frame = frameAt(fixtureShow, t);
    assert.equal(frame.t, t);
    assert.equal(frame.wave, null);
    assert.deepEqual(frame.actors, []);
    assert.deepEqual(frame.effects, []);
    assert.deepEqual(Object.keys(frame.castles), fixtureShow.castles);
    for (const name of fixtureShow.castles) {
      assert.deepEqual(frame.castles[name], {
        gold: CONFIG.startGold,
        wallHp: CONFIG.wallHp,
        kingHp: CONFIG.kingHp,
        alive: true,
        doomed: false,
        doomedBy: null,
        lamp: "idle",
        cannotPay: false,
        stats: { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 },
        looks: 0,
        goldOnLooks: 0,
        goldOnDefenders: 0,
        income: 0,
        penalties: 0,
        pending: { income: 0, defenders: 0, penalties: 0 },
      });
    }
  }
});

test("from show.duration on every castle stands where resolve() left it", () => {
  for (const t of [fixtureShow.duration, fixtureShow.duration + 0.5, fixtureShow.duration + 1000]) {
    const frame = frameAt(fixtureShow, t);
    for (const name of fixtureShow.castles) {
      const end = fixture.round.castles[name];
      const shown = frame.castles[name];
      near(shown.gold, end.gold, `${name} gold`);
      assert.equal(shown.wallHp, end.wallHp, `${name} wallHp`);
      assert.equal(shown.kingHp, end.kingHp, `${name} kingHp`);
      assert.equal(shown.alive, end.alive, `${name} alive`);
      assert.deepEqual(shown.stats, end.stats, `${name} stats`);
      assert.equal(shown.lamp, end.alive ? "idle" : "dark");
    }
    assert.deepEqual(frame.actors, [], "nobody is left on the board");
    assert.deepEqual(frame.effects, []);
  }
});

test("duration is the moment the last thing on screen has finished, plus 2 s", () => {
  const busy = (frame) =>
    frame.actors.length > 0 ||
    frame.effects.length > 0 ||
    Object.values(frame.castles).some((castle) => castle.lamp === "looking" || castle.lamp === "alarm");
  const end = fixtureShow.duration - 2;
  assert.ok(busy(frameAt(fixtureShow, end - 1e-6)), "something is still on screen just before");
  for (let t = end; t <= fixtureShow.duration; t += 0.125) {
    assert.equal(busy(frameAt(fixtureShow, t)), false, `nothing is on screen at ${t}`);
  }
});

test("at every sampled moment the castle's numbers are the ones the contract names", () => {
  for (const t of sampleTimes(fixtureShow)) {
    const frame = frameAt(fixtureShow, t);
    for (const name of fixtureShow.castles) {
      checkCastle(frame.castles[name], expectedCastle(fixtureBeats, name, t, CONFIG), CONFIG, name, t);
    }
  }
});

// Every moment anything is due at a castle, and the instant before it.
const momentsOf = (beats) => {
  const moments = new Set();
  for (const beat of beats) {
    for (const t of [beat.t0, beat.answerT, beat.outcome.spawnT, beat.hitT, beat.statT]) {
      if (t === null) continue;
      moments.add(t);
      moments.add(t - 1e-6);
    }
  }
  return [...moments].sort((a, b) => a - b);
};

test("the numbers change at the named moment, not a sample later: every look, answer, spawn and arrival", () => {
  for (const name of fixtureShow.castles) {
    const own = fixtureBeats.filter((beat) => beat.castle === name);
    for (const t of momentsOf(own)) {
      checkCastle(frameAt(fixtureShow, t).castles[name], expectedCastle(own, name, t, CONFIG), CONFIG, name, t);
    }
  }
});

test("the shown purse is the purse resolve() decided with: start gold plus every goldDelta so far", () => {
  // Replayed from the timeline alone: no answer, no price list.
  for (const name of fixtureShow.castles) {
    const own = fixture.round.timeline.filter((outcome) => outcome.model === name);
    let purse = CONFIG.startGold;
    for (const [i, outcome] of own.entries()) {
      near(frameAt(fixtureShow, outcome.t - 1e-6).castles[name].gold, purse, `${name} before ${outcome.eventId}`);
      purse = tidy(purse + outcome.goldDelta);
      // Two visitors can appear in the same instant: read after the last of them.
      if (own[i + 1]?.t === outcome.t) continue;
      near(frameAt(fixtureShow, outcome.t).castles[name].gold, purse, `${name} at ${outcome.eventId}`);
    }
    near(purse, fixture.round.castles[name].gold);
  }
});

test("walls and kings never mend", () => {
  let before = null;
  for (const t of sampleTimes(fixtureShow)) {
    const frame = frameAt(fixtureShow, t);
    if (before) {
      for (const name of fixtureShow.castles) {
        assert.ok(frame.castles[name].wallHp <= before.castles[name].wallHp, `${name} wallHp rose at ${t}`);
        assert.ok(frame.castles[name].kingHp <= before.castles[name].kingHp, `${name} kingHp rose at ${t}`);
      }
    }
    before = frame;
  }
});

test("every actor and effect on the board belongs to an Outcome, and says only what its answer said", () => {
  const beatOf = new Map(fixtureBeats.map((beat) => [`${beat.castle}|${beat.eventId}`, beat]));
  const truthOf = new Map(fixture.events.map((event) => [event.id, event.truth]));
  const defenderSprites = new Set(Object.values(COUNTER_UNITS).flat());
  let seen = 0;
  let flagged = 0;
  let unjudged = 0;
  const roles = new Set();

  for (const t of sampleTimes(fixtureShow)) {
    const frame = frameAt(fixtureShow, t);
    const keys = new Set();
    for (const actor of frame.actors) {
      seen += 1;
      roles.add(actor.role);
      const at = `${actor.key} at ${t}`;
      const beat = beatOf.get(`${actor.castle}|${actor.eventId}`);
      if (!beat) {
        // The one kind of actor with no Outcome: a visitor who set out after
        // the rules had counted its castle out and before it falls on the
        // board. It walks, and nothing about it is judged.
        const event = fixture.events.find((candidate) => candidate.id === actor.eventId);
        const castle = frame.castles[actor.castle];
        assert.ok(castle.doomed, `${at}: there is no Outcome for this castle and event`);
        assert.ok(event.t >= eventStart(fixtureShow, castle.doomedBy) && t >= event.t, `${at}: no Outcome, and not after the seal`);
        assert.deepEqual([actor.role, actor.flagged, actor.count], ["visitor", false, 1], at);
        assert.ok(actor.phase === "approach" || actor.phase === "wait", `${at}: phase ${actor.phase}`);
        unjudged += 1;
        continue;
      }
      assert.equal(actor.key, `${actor.castle}|${actor.eventId}|${actor.unit}`);
      assert.ok(!keys.has(actor.key), `${at}: the key is on the board twice`);
      keys.add(actor.key);
      assert.ok(Object.hasOwn(UNITS, actor.unit), `${at}: units.js has no ${actor.unit}`);
      assert.ok(actor.along >= 0 && actor.along <= 1, `${at}: along ${actor.along}`);
      assert.ok(actor.p >= 0 && actor.p <= 1, `${at}: p ${actor.p}`);
      assert.ok(Number.isInteger(actor.count) && actor.count >= 1);

      if (actor.role === "visitor") {
        const truth = truthOf.get(actor.eventId);
        assert.equal(actor.unit, isAttack(truth) ? truth : truth === "festival" ? "festival" : "villager");
        assert.ok(VISITOR_PHASES.includes(actor.phase), `${at}: phase ${actor.phase}`);
        assert.ok(t >= beat.t0, `${at}: on the road before the event`);
        assert.equal(actor.count, 1);
        if (actor.flagged) {
          flagged += 1;
          assert.ok(beat.alarm, `${at}: flagged, but the answer was no alarm`);
          assert.ok(t >= beat.answerT, `${at}: flagged before the answer came`);
        } else if (beat.alarm && frame.castles[actor.castle].alive) {
          assert.ok(t < beat.answerT, `${at}: the alarm has been raised but the visitor is not flagged`);
        }
        if (actor.phase === "approach") assert.ok(t < beat.hitT, `${at}: still approaching after hitT`);
        else assert.ok(t >= beat.hitT, `${at}: ${actor.phase} before hitT`);
      } else {
        assert.ok(actor.role === "defender" || actor.role === "scout", `${at}: role ${actor.role}`);
        assert.ok(DEFENDER_PHASES.includes(actor.phase), `${at}: phase ${actor.phase}`);
        assert.equal(actor.flagged, false);
        assert.notEqual(beat.outcome.spawnT, null, `${at}: nobody was sent`);
        assert.ok(t >= beat.outcome.spawnT, `${at}: out before spawnT`);
        assert.ok(defenderSprites.has(actor.unit));
        assert.ok(COUNTER_UNITS[beat.outcome.decision.counter].includes(actor.unit), `${at}: not the counter sent`);
        assert.equal(actor.role, beat.outcome.decision.action === "unsure" ? "scout" : "defender");
        assert.equal(actor.count, beat.outcome.decision.squad);
        assert.ok(actor.along <= DEFENDER_REACH + NEAR);
      }
    }

    for (const effect of frame.effects) {
      const at = `${effect.type} for ${effect.castle}|${effect.eventId} at ${t}`;
      const beat = beatOf.get(`${effect.castle}|${effect.eventId}`);
      assert.ok(beat, `${at}: there is no Outcome for this castle and event`);
      assert.ok(EFFECT_TYPES.includes(effect.type), at);
      assert.ok(effect.p >= 0 && effect.p <= 1, `${at}: p ${effect.p}`);
      assert.deepEqual(
        Object.keys(effect),
        effect.type === "dark"
          ? ["castle", "eventId", "type", "p", "along", "purse", "price"]
          : ["castle", "eventId", "type", "p", "along"],
        at,
      );
      const result = beat.outcome.result;
      if (effect.type === "beam" || effect.type === "ring") {
        assert.ok(beat.alarm && t >= beat.answerT && t < beat.answerT + EFFECT_S, at);
      } else if (effect.type === "dark") {
        assert.equal(result, "skipped", at);
        assert.ok(t >= beat.t0 && t < beat.t0 + EFFECT_S, at);
      } else if (effect.type === "coin") {
        assert.ok(result === "passed" || (result === "skipped" && beat.outcome.goldDelta > 0), at);
        assert.ok(t >= beat.hitT, at);
      } else if (effect.type === "hit") {
        assert.ok(beat.outcome.wallDelta + beat.outcome.kingDelta < 0, `${at}: a hit without damage`);
        assert.ok(t >= beat.hitT, at);
      } else {
        assert.ok(result === "stopped" || result === "late", `${at}: burst on a ${result}`);
        assert.ok(t >= beat.hitT && t >= beat.outcome.spawnT, at);
      }
    }

    for (const name of fixtureShow.castles) {
      const lamp = frame.castles[name].lamp;
      const open = fixtureBeats.some(
        (beat) => beat.castle === name && beat.answerT !== null && beat.t0 <= t && t < beat.answerT,
      );
      const ringing = fixtureBeats.some(
        (beat) => beat.castle === name && beat.alarm && beat.answerT <= t && t < beat.answerT + EFFECT_S,
      );
      if (lamp === "dark") continue;
      const broke = frame.castles[name].cannotPay;
      assert.equal(lamp, ringing ? "alarm" : open ? "looking" : broke ? "broke" : "idle", `${name} lamp at ${t}`);
    }
  }

  assert.ok(seen > 1000, "the fixture round puts actors on the board");
  assert.ok(flagged > 0, "some visitor was flagged");
  assert.ok(unjudged > 0, "a doomed castle's road still has visitors on it");
  assert.deepEqual([...roles].sort(), ["defender", "scout", "visitor"]);
});

test("frameAt is pure: any order, any number of times, and the show is left as it was", () => {
  const before = JSON.stringify(fixtureShow);
  const times = sampleTimes(fixtureShow);
  const inOrder = times.map((t) => frameAt(fixtureShow, t));

  // A fixed shuffle: step through the times by a stride coprime to their number.
  let stride = 7919;
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  while (gcd(stride, times.length) !== 1) stride += 1;
  for (let i = 0; i < times.length; i += 1) {
    const k = (i * stride) % times.length;
    assert.deepEqual(frameAt(fixtureShow, times[k]), inOrder[k], `frame at ${times[k]} depends on the order of calls`);
  }
  for (let k = times.length - 1; k >= 0; k -= 1) assert.deepEqual(frameAt(fixtureShow, times[k]), inOrder[k]);

  // A caller that scribbles on a frame does not change the next one.
  const mid = times[Math.floor(times.length / 2)];
  const scribbled = frameAt(fixtureShow, mid);
  for (const castle of Object.values(scribbled.castles)) {
    castle.gold = -1;
    castle.stats.stopped = 999;
  }
  scribbled.actors.length = 0;
  assert.deepEqual(frameAt(fixtureShow, mid), inOrder[Math.floor(times.length / 2)]);

  assert.equal(JSON.stringify(fixtureShow), before);
  // buildShow is as repeatable as resolve().
  assert.deepEqual(buildShow(fixture, CONFIG), fixtureShow);
});

test("frame.wave is the wave of the latest event that has started", () => {
  for (const t of sampleTimes(fixtureShow)) {
    const started = fixture.events.filter((event) => event.t <= t);
    const expected = started.length === 0 ? null : started.reduce((a, b) => (b.t >= a.t ? b : a)).wave;
    assert.equal(frameAt(fixtureShow, t).wave, expected, `wave at ${t}`);
  }
});

test("20,000 frames of the fixture show take less than 2 s", () => {
  const calls = 20000;
  let actors = 0;
  const started = performance.now();
  for (let i = 0; i < calls; i += 1) actors += frameAt(fixtureShow, (i / calls) * fixtureShow.duration).actors.length;
  const ms = performance.now() - started;
  assert.ok(actors > 0);
  assert.ok(ms < 2000, `20,000 frameAt calls took ${ms.toFixed(0)} ms`);
});

const SCALES = [0.25, 1, 4];
const scaled = new Map();
const atScale = async (latencyScale) => {
  if (!scaled.has(latencyScale)) {
    const config = { ...CONFIG, latencyScale };
    const loaded = await loadFixture(config);
    scaled.set(latencyScale, { config, loaded, show: buildShow(loaded, config), beats: beatsOf(loaded, config) });
  }
  return scaled.get(latencyScale);
};

test("the fixture replayed at another latencyScale still ends where its own resolve() ended", async () => {
  for (const latencyScale of [0.25, 4]) {
    const { config, loaded, show, beats } = await atScale(latencyScale);
    const end = frameAt(show, show.duration);
    for (const name of show.castles) {
      near(end.castles[name].gold, loaded.round.castles[name].gold, `${name} gold at scale ${latencyScale}`);
      assert.equal(end.castles[name].wallHp, loaded.round.castles[name].wallHp);
      assert.equal(end.castles[name].kingHp, loaded.round.castles[name].kingHp);
      assert.equal(end.castles[name].alive, loaded.round.castles[name].alive);
      assert.deepEqual(end.castles[name].stats, loaded.round.castles[name].stats);
      assert.deepEqual(end.castles[name].pending, { income: 0, defenders: 0, penalties: 0 });
    }
    assert.deepEqual(end.actors, []);
    for (let t = 0; t <= show.duration; t += 1.25) {
      const frame = frameAt(show, t);
      for (const name of show.castles) {
        checkCastle(frame.castles[name], expectedCastle(beats, name, t, config), config, name, t);
      }
    }
    for (const name of show.castles) {
      const own = beats.filter((beat) => beat.castle === name);
      for (const t of momentsOf(own)) {
        checkCastle(frameAt(show, t).castles[name], expectedCastle(own, name, t, config), config, name, t);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// What the reviewers of the first version found, on the fixture round.

test("a castle that cannot afford the look is never shown beside a purse that could", async () => {
  let skips = 0;
  for (const latencyScale of SCALES) {
    const { config, loaded, show, beats } = await atScale(latencyScale);
    for (const beat of beats) {
      if (beat.outcome.result !== "skipped") continue;
      skips += 1;
      const answer = loaded.answersByModel[beat.castle].find((candidate) => candidate.event_id === beat.eventId);
      const price = answer.cost_usd * config.goldPerDollar;
      const at = `${beat.castle}, ${beat.eventId}, scale ${latencyScale}`;
      // The purse the look was refused from.
      const before = frameAt(show, beat.t0 - 1e-6).castles[beat.castle];
      assert.ok(before.gold < price, `${at}: ${before.gold} gold would pay for a look of ${price}`);
      // In the frame that shows the lamp go dark, the purse holds nothing but
      // what this unjudged visitor itself paid on top.
      const frame = frameAt(show, beat.t0);
      const dark = frame.effects.find(
        (effect) => effect.castle === beat.castle && effect.eventId === beat.eventId && effect.type === "dark",
      );
      assert.ok(dark, `${at}: no dark effect`);
      assert.ok(frame.castles[beat.castle].gold - Math.max(0, beat.outcome.goldDelta) < price, at);
      // An unjudged harmless visitor pays as it appears, so the purse beside
      // the dark lamp can already hold its 20 gold. The effect itself says
      // what the look was refused from, and what it would have cost.
      const purse = loaded.round.timeline
        .filter((outcome) => outcome.model === beat.castle && outcome.t < beat.t0)
        .reduce((gold, outcome) => gold + outcome.goldDelta, config.startGold);
      near(dark.purse, purse, `${at}: the purse the look was refused from`);
      near(dark.price, price, `${at}: the price of the look`);
      assert.ok(dark.purse < dark.price, `${at}: ${dark.purse} would pay for ${dark.price}`);
      assert.equal(frame.castles[beat.castle].stats.skipped, before.stats.skipped + 1, `${at}: counted as it happens`);
    }
  }
  assert.ok(skips >= 10, "the fixture round has castles that run dry");

  // The reviewer's case: the ram that kills fixture-pricey's king at 4 times
  // the latency. Its look costs 64.84 gold; the rules' purse held 35.54.
  const { show, loaded } = await atScale(4);
  const ram = loaded.round.timeline.find((outcome) => outcome.model === "fixture-pricey" && outcome.eventId === "e0119");
  assert.equal(ram.result, "skipped");
  const frame = frameAt(show, 66.625);
  assert.deepEqual(
    frame.effects
      .filter((effect) => effect.castle === "fixture-pricey" && effect.type === "dark")
      .map((effect) => effect.eventId),
    ["e0119"],
  );
  // 650.9625 in the first version.
  near(frame.castles["fixture-pricey"].gold, 35.5375);
});

test("the shown purse is never below 0, at any latency scale", async () => {
  for (const latencyScale of SCALES) {
    const { show } = await atScale(latencyScale);
    for (let t = 0; t <= show.duration; t += 0.125) {
      const frame = frameAt(show, t);
      for (const name of show.castles) {
        assert.ok(frame.castles[name].gold >= 0, `${name} at ${t}, scale ${latencyScale}: ${frame.castles[name].gold}`);
      }
    }
  }
  // The reviewer's moment: -93.675 in the first version.
  near(frameAt(fixtureShow, 82.02).castles["fixture-pricey"].gold, 6.325);
});

test("the king is never hurt behind a standing wall, and a castle is never out with wall left", async () => {
  for (const latencyScale of SCALES) {
    const { config, show } = await atScale(latencyScale);
    for (let t = 0; t <= show.duration; t += 0.05) {
      const frame = frameAt(show, t);
      for (const name of show.castles) {
        const castle = frame.castles[name];
        const at = `${name} at ${t}, scale ${latencyScale}`;
        assert.ok(castle.kingHp === config.kingHp || castle.wallHp === 0, `${at}: king ${castle.kingHp}, wall ${castle.wallHp}`);
        assert.ok(castle.alive || castle.wallHp === 0, `${at}: out with a wall of ${castle.wallHp}`);
      }
    }
  }
  // The reviewer's moments. The swarm (30) lands at 86.158, ahead of the
  // catapult (60) that appeared before it: the wall takes both, in that order.
  let castle = frameAt(fixtureShow, 86.16).castles["fixture-pricey"];
  assert.deepEqual([castle.wallHp, castle.kingHp], [20, 100]);
  castle = frameAt(fixtureShow, 86.61).castles["fixture-pricey"];
  assert.deepEqual([castle.wallHp, castle.kingHp], [0, 60]);
  const slow = (await atScale(4)).show;
  castle = frameAt(slow, 36).castles["fixture-slow"];
  assert.deepEqual([castle.wallHp, castle.kingHp], [5, 100]);
  castle = frameAt(slow, 39.1).castles["fixture-slow"];
  assert.deepEqual([castle.wallHp, castle.kingHp], [0, 75]);
});

test("no result is counted before it has happened on the board and the lookout has answered", async () => {
  let lateAfterArrival = 0;
  let answeredAfterArrival = 0;
  for (const latencyScale of SCALES) {
    const { show, beats } = await atScale(latencyScale);
    for (const beat of beats) {
      const stat = STAT_FOR[beat.outcome.result];
      if (!stat) continue;
      const at = `${beat.castle}, ${beat.eventId} (${beat.outcome.result}), scale ${latencyScale}`;
      // Counted when the castle is still up at that moment; otherwise its
      // books were closed when it went out.
      const deathT = deathOf(beats, beat.castle, CONFIG);
      if (deathT !== null && beat.statT >= deathT) continue;
      const before = frameAt(show, beat.statT - 1e-6);
      const now = frameAt(show, beat.statT);
      const sameMoment = beats.filter(
        (other) => other.castle === beat.castle && other.statT === beat.statT && STAT_FOR[other.outcome.result] === stat,
      ).length;
      assert.equal(now.castles[beat.castle].stats[stat], before.castles[beat.castle].stats[stat] + sameMoment, at);

      if (beat.outcome.result === "skipped") continue;
      // The lookout has answered: its look is closed.
      assert.ok(beat.answerT <= beat.statT, `${at}: counted before the answer`);
      assert.ok(beat.hitT <= beat.statT, `${at}: counted before the visitor is at the gate`);
      if (beat.outcome.result === "late") {
        // The stop is the defenders: they are on the board in the frame that counts it.
        assert.ok(beat.outcome.spawnT > beat.hitT);
        assert.equal(beat.statT, beat.outcome.spawnT);
        assert.ok(
          now.actors.some((actor) => actor.castle === beat.castle && actor.eventId === beat.eventId && actor.role === "defender"),
          `${at}: a late stop counted with no defender on the board`,
        );
        assert.ok(
          now.effects.some((effect) => effect.castle === beat.castle && effect.eventId === beat.eventId && effect.type === "burst"),
          at,
        );
        lateAfterArrival += 1;
      }
      if (beat.answerT > beat.hitT) {
        answeredAfterArrival += 1;
        // At the gate with the look still open: not counted yet.
        const waiting = frameAt(show, (beat.hitT + beat.answerT) / 2);
        const counted = beats.filter(
          (other) =>
            other.castle === beat.castle &&
            STAT_FOR[other.outcome.result] === stat &&
            other.statT <= (beat.hitT + beat.answerT) / 2,
        ).length;
        assert.equal(waiting.castles[beat.castle].stats[stat], counted, `${at}: counted while the lookout is still looking`);
      }
    }
  }
  assert.ok(lateAfterArrival > 20, "the fixture round has late stops");
  assert.ok(answeredAfterArrival > 20, "the fixture round has answers that come after the visitor");

  // The reviewer's case: fixture-slow's scouts e0088 are at the wall at 54.54,
  // the answer comes at 55.27 and the patrol at 55.77.
  const of = (t) => frameAt(fixtureShow, t).castles["fixture-slow"];
  assert.equal(of(54.91).stats.lateStops, of(54.53).stats.lateStops);
  assert.equal(of(54.91).lamp, "looking");
  assert.equal(of(55.78).stats.lateStops, of(54.53).stats.lateStops + 1);
});

test("a castle the rules have counted out is marked doomed from the visitor that seals it", async () => {
  let windows = 0;
  for (const latencyScale of SCALES) {
    const { loaded, show, beats } = await atScale(latencyScale);
    for (const name of show.castles) {
      const seal = sealOf(loaded, name);
      const deathT = deathOf(beats, name, CONFIG);
      if (seal === null) {
        assert.equal(deathT, null);
        for (let t = 0; t <= show.duration; t += 0.5) {
          const castle = frameAt(show, t).castles[name];
          assert.deepEqual([castle.doomed, castle.doomedBy, castle.alive], [false, null, true], `${name} at ${t}`);
        }
        continue;
      }
      windows += 1;
      assert.ok(seal.t < deathT, `${name}: the blow needs time to land`);
      const at = (t) => frameAt(show, t).castles[name];
      assert.deepEqual([at(seal.t - 1e-6).doomed, at(seal.t - 1e-6).doomedBy], [false, null]);
      // The window the first version had no word for: no visitor is sent to
      // this castle any more, and the board still shows it standing.
      for (const t of [seal.t, (seal.t + deathT) / 2, deathT - 1e-6]) {
        assert.deepEqual([at(t).doomed, at(t).doomedBy, at(t).alive], [true, seal.eventId, true], `${name} at ${t}`);
        assert.notEqual(at(t).lamp, "dark");
      }
      for (const t of [deathT, deathT + 5, show.duration]) {
        assert.deepEqual([at(t).doomed, at(t).doomedBy, at(t).alive], [true, seal.eventId, false], `${name} at ${t}`);
      }
      // The visitors who set out in that window are on its road like
      // everywhere else; the rules judge none of them: no look, nobody sent
      // out, nothing flashes, and they are gone a tail after the fall. Those
      // who would set out after the fall never appear.
      const own = new Set(loaded.round.timeline.filter((o) => o.model === name).map((o) => o.eventId));
      for (const event of loaded.events) {
        if (event.t <= seal.t || own.has(event.id)) continue;
        const mine = (t) => frameAt(show, t).actors.filter((actor) => actor.castle === name && actor.eventId === event.id);
        if (event.t >= deathT) {
          assert.deepEqual(mine(event.t + 0.01), [], `${name}: ${event.id} sets out after the fall`);
          continue;
        }
        const seen = mine(event.t + 0.01);
        assert.equal(seen.length, 1, `${name}: ${event.id} sets out at ${event.t}, before the fall at ${deathT}`);
        assert.deepEqual([seen[0].role, seen[0].phase, seen[0].flagged], ["visitor", "approach", false]);
        for (let t = event.t; t < deathT + TAIL_S + 0.5; t += 0.25) {
          const frame = frameAt(show, t);
          assert.equal(frame.effects.some((effect) => effect.castle === name && effect.eventId === event.id), false);
          for (const actor of mine(t)) assert.deepEqual([actor.role, actor.flagged], ["visitor", false], `${name} ${event.id} at ${t}`);
        }
        assert.deepEqual(mine(deathT + TAIL_S), [], `${name}: ${event.id} is gone a tail after the fall`);
      }
    }
  }
  assert.ok(windows >= 2, "the fixture round has castles that fall");

  // The reviewer's case: the ram e0100 appears at 58.378 and seals
  // fixture-sloppy; the last blow lands 7 s later.
  const sloppy = frameAt(fixtureShow, 61.9).castles["fixture-sloppy"];
  assert.deepEqual([sloppy.alive, sloppy.doomed, sloppy.doomedBy], [true, true, "e0100"]);
  assert.equal(frameAt(fixtureShow, 58.37).castles["fixture-sloppy"].doomed, false);
  assert.equal(frameAt(fixtureShow, 65.378).castles["fixture-sloppy"].alive, false);
});

test("every actor says how many seconds its phase lasts, so a body can keep a pace of its own", () => {
  let checked = 0;
  for (const name of fixtureShow.castles) {
    for (const beat of fixtureShow.plans[name].beats) {
      for (const [stretches, role] of [[beat.visitor, "visitor"], [beat.defender, "other"]]) {
        for (const part of stretches) {
          const t = (part.from + part.to) / 2;
          if (t >= beat.end) continue;
          const actor = frameAt(fixtureShow, t).actors.find(
            (candidate) => candidate.castle === name && candidate.eventId === beat.eventId && (role === "visitor") === (candidate.role === "visitor"),
          );
          assert.ok(actor, `${name} ${beat.eventId} ${part.phase} at ${t}`);
          near(actor.dur, part.to - part.from, `${name} ${beat.eventId} ${part.phase}: dur`);
          // p of the way through it: the seconds left are (1 - p) * dur
          near(actor.p * actor.dur, t - part.from, `${name} ${beat.eventId} ${part.phase}: p`);
          near(actor.due, beat.hitT - t, `${name} ${beat.eventId} ${part.phase}: due`);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 500, `${checked} phases checked`);
});

test("defenders of one kind out at the same moment have slots of their own", () => {
  let crowded = 0;
  for (const name of fixtureShow.castles) {
    for (let t = 0; t < fixtureShow.duration; t += 0.1) {
      const out = frameAt(fixtureShow, t).actors.filter((actor) => actor.castle === name && actor.role !== "visitor");
      const seen = new Map();
      for (const actor of out) {
        assert.ok(Number.isInteger(actor.slot) && actor.slot >= 0);
        const was = seen.get(`${actor.unit}|${actor.slot}`);
        assert.ok(was === undefined || was === actor.eventId, `${name} at ${t.toFixed(1)}: ${actor.unit} of ${actor.eventId} and of ${was} both in slot ${actor.slot}`);
        seen.set(`${actor.unit}|${actor.slot}`, actor.eventId);
        if (actor.slot > 0) crowded += 1;
      }
    }
  }
  assert.ok(crowded > 0, "the fixture round has moments with two of a kind out");
  for (const actor of frameAt(fixtureShow, 30).actors) if (actor.role === "visitor" && actor.unit !== "ram") assert.equal(actor.slot, 0);
  // two rams on one road at once: slots of their own
  let rams = 0;
  for (const name of fixtureShow.castles) {
    for (let t = 0; t < fixtureShow.duration; t += 0.1) {
      const mine = frameAt(fixtureShow, t).actors.filter((actor) => actor.castle === name && actor.unit === "ram" && actor.role === "visitor");
      assert.equal(new Set(mine.map((actor) => actor.slot)).size, mine.length, `${name} at ${t.toFixed(1)}: two rams in one slot`);
      if (mine.length > 1) rams += 1;
    }
  }
  assert.ok(rams > 0, "the fixture round has two rams on a road at once");
});

test("a doomed castle's road is as busy as a standing castle's until the king falls", () => {
  // The critic's case: once the ram that seals fixture-sloppy had set out, its
  // road emptied (11, 6, 3, 2, 1 visitors at 56, 60, 62, 64, 65 against 10, 9,
  // 11, 9, 10 at fixture-steady) and the castle fell before an empty field.
  const beats = beatsOf(fixture, CONFIG);
  const fallen = fixtureShow.castles.filter((name) => deathOf(beats, name, CONFIG) !== null);
  assert.ok(fallen.length >= 2, "the fixture round has castles that fall");
  const visitors = (frame, name) => frame.actors.filter((actor) => actor.castle === name && actor.role === "visitor").length;
  for (const name of fallen) {
    const deathT = deathOf(beats, name, CONFIG);
    const from = Math.max(0, deathT - 8);
    const standing = fixtureShow.castles.filter((other) => {
      const fell = deathOf(beats, other, CONFIG);
      return fell === null || fell > deathT + 1;
    });
    assert.ok(standing.length > 0);
    for (const other of standing) {
      let mine = 0, theirs = 0, samples = 0;
      for (let t = from; t < deathT; t += 0.25) {
        const frame = frameAt(fixtureShow, t);
        const a = visitors(frame, name), b = visitors(frame, other);
        // second by second it is the same stream of visitors, give or take a few
        assert.ok(a >= b - 4, `${name} at ${t.toFixed(2)}: ${a} visitors against ${b} at ${other}`);
        mine += a; theirs += b; samples += 1;
      }
      assert.ok(mine >= 0.8 * theirs, `${name}: ${mine / samples} visitors a moment before the fall against ${theirs / samples} at ${other}`);
    }
  }
});

test("once a castle is out its numbers stand still and its board empties after the tail", async () => {
  for (const latencyScale of SCALES) {
    const { loaded, show, beats } = await atScale(latencyScale);
    for (const name of show.castles) {
      const deathT = deathOf(beats, name, CONFIG);
      if (deathT === null) continue;
      const closed = frameAt(show, deathT).castles[name];
      const end = loaded.round.castles[name];
      near(closed.gold, end.gold);
      assert.deepEqual(
        [closed.wallHp, closed.kingHp, closed.alive, closed.stats],
        [end.wallHp, end.kingHp, end.alive, end.stats],
        `${name}: the books are closed when the castle goes out`,
      );
      assert.deepEqual(closed.pending, { income: 0, defenders: 0, penalties: 0 });
      for (let t = deathT; t <= show.duration; t += 0.2) {
        const frame = frameAt(show, t);
        assert.deepEqual(frame.castles[name], closed, `${name} changed at ${t}, after it went out`);
        if (t >= deathT + TAIL_S) {
          assert.equal(frame.actors.some((actor) => actor.castle === name), false);
          assert.equal(frame.effects.some((effect) => effect.castle === name), false);
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Hand-made rounds: one castle, "keep", and a lookout made up here.

const event = (id, t, truth, wave = 1) => ({ id, wave, t, truth, record: {}, facts: {} });

// One look costs 1 gold at CONFIG.goldPerDollar.
const LOOK_USD = 1 / CONFIG.goldPerDollar;

const answer = (event_id, over = {}) => ({
  event_id,
  model: "made-up",
  ok: true,
  error: null,
  any_attack: null,
  hostile: 0.05,
  kind: "scouts",
  kind_probs: null,
  severity: 0,
  latency_s: 0.3,
  input_tokens: 0,
  output_tokens: 0,
  cost_usd: LOOK_USD,
  ...over,
});

const alarm = (event_id, kind, over = {}) => answer(event_id, { hostile: 0.95, kind, ...over });

const stage = (events, answersByModel, config = CONFIG, lookouts) => {
  const loaded = {
    events,
    answersByModel,
    round: resolve(events, answersByModel, config),
    lookouts: lookouts ?? Object.keys(answersByModel).map((name) => ({ name })),
  };
  return { loaded, show: deepFreeze(buildShow(loaded, config)) };
};

const one = (truth, reply, config = CONFIG, t = 10) => {
  const events = [event("e1", t, truth)];
  const { loaded, show } = stage(events, { keep: reply ? [reply] : [] }, config);
  const outcome = loaded.round.timeline[0];
  const at = (time) => {
    const frame = frameAt(show, time);
    return {
      frame,
      castle: frame.castles.keep,
      visitor: frame.actors.find((actor) => actor.role === "visitor") ?? null,
      defenders: frame.actors.filter((actor) => actor.role !== "visitor"),
      effects: frame.effects.map((effect) => effect.type).sort(),
    };
  };
  return { show, outcome, castle: loaded.round.castles.keep, at };
};

const EPS = 1e-6;

test("stopped: the look, the alarm, the defenders in the way, a burst at the meeting, no damage", () => {
  const { show, outcome, at } = one("scouts", alarm("e1", "scouts"));
  assert.equal(outcome.result, "stopped");
  const answerT = 10 + 0.3;
  const spawnT = outcome.spawnT;
  const hitT = 10 + CONFIG.travelS.scouts;
  near(spawnT, 10.8);

  // The visitor appears at t0; the lookout looks until the answer comes.
  assert.equal(at(10 - EPS).visitor, null);
  let now = at(10);
  assert.deepEqual(now.visitor, {
    key: "keep|e1|scouts",
    castle: "keep",
    eventId: "e1",
    role: "visitor",
    unit: "scouts",
    phase: "approach",
    along: 0,
    p: 0,
    flagged: false,
    skipped: false,
    count: 1,
    dur: CONFIG.travelS.scouts,
    due: CONFIG.travelS.scouts,
    slot: 0,
  });
  assert.equal(now.castle.lamp, "looking");
  assert.deepEqual(now.effects, []);
  // resolve() books the look and the patrol the moment the visitor appears,
  // and decides the next visitor from that purse: so does the board. What it
  // has paid for and nobody has seen yet stands under `pending`.
  assert.equal(at(10 - EPS).castle.gold, CONFIG.startGold);
  assert.equal(now.castle.looks, 1);
  near(now.castle.gold, CONFIG.startGold + outcome.goldDelta);
  near(now.castle.gold, CONFIG.startGold - 1 - COUNTERS.scouts.price);
  near(now.castle.goldOnLooks, 1);
  near(now.castle.goldOnDefenders, COUNTERS.scouts.price);
  assert.deepEqual(now.castle.pending, { income: 0, defenders: COUNTERS.scouts.price, penalties: 0 });

  now = at(answerT - EPS);
  assert.equal(now.castle.lamp, "looking");
  assert.equal(now.visitor.flagged, false);
  assert.deepEqual(now.effects, []);

  // At answerT the lamp rings and the visitor is flagged.
  now = at(answerT);
  assert.equal(now.castle.lamp, "alarm");
  assert.equal(now.castle.looks, 1);
  near(now.castle.gold, CONFIG.startGold - 1 - COUNTERS.scouts.price);
  assert.equal(now.visitor.flagged, true);
  assert.deepEqual(now.effects, ["beam", "ring"]);
  assert.deepEqual(now.defenders, []);
  for (const effect of now.frame.effects) {
    assert.equal(effect.castle, "keep");
    assert.equal(effect.eventId, "e1");
    assert.equal(effect.p, 0);
    near(effect.along, now.visitor.along, "beam and ring are where the visitor is");
  }
  near(at(answerT + EFFECT_S / 2).frame.effects[0].p, 0.5);
  assert.equal(at(answerT + EFFECT_S - EPS).castle.lamp, "alarm");
  assert.deepEqual(at(answerT + EFFECT_S - EPS).effects, ["beam", "ring"]);
  // After 0.8 s the bell is quiet again; the flag stays.
  now = at(answerT + EFFECT_S + EPS);
  assert.equal(now.castle.lamp, "idle");
  assert.deepEqual(now.effects, []);
  assert.equal(now.visitor.flagged, true);

  // At spawnT the defenders stand at the gate: nothing is pending any more.
  now = at(spawnT - EPS);
  assert.deepEqual(now.defenders, []);
  near(now.castle.pending.defenders, COUNTERS.scouts.price);
  now = at(spawnT);
  assert.deepEqual(now.defenders, [
    {
      key: "keep|e1|patrol",
      castle: "keep",
      eventId: "e1",
      role: "defender",
      unit: "patrol",
      phase: "out",
      along: 0,
      p: 0,
      flagged: false,
      skipped: false,
      count: 1,
      dur: outcome.spawnT + DEFENDER_OUT_S - outcome.spawnT, // the phase as anim.js times it: 0.6 s, to the last bit
      due: hitT - outcome.spawnT,
      slot: 0,
    },
  ]);
  near(now.castle.gold, CONFIG.startGold - 1 - COUNTERS.scouts.price);
  near(now.castle.goldOnDefenders, COUNTERS.scouts.price);
  assert.deepEqual(now.castle.pending, { income: 0, defenders: 0, penalties: 0 });

  // They walk out and hold.
  now = at(spawnT + DEFENDER_OUT_S / 2);
  assert.equal(now.defenders[0].phase, "out");
  near(now.defenders[0].along, DEFENDER_REACH / 2);
  now = at(spawnT + DEFENDER_OUT_S + 0.1);
  assert.equal(now.defenders[0].phase, "hold");
  near(now.defenders[0].along, DEFENDER_REACH);

  // Just before hitT the visitor has reached them: the two meet on the road.
  now = at(hitT - EPS);
  assert.equal(now.visitor.phase, "approach");
  assert.ok(Math.abs(now.visitor.along + now.defenders[0].along - 1) < 1e-4, "visitor and defenders meet");
  assert.deepEqual(now.castle.stats, { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 });

  // At hitT: burst where they met, the visitor is gone, nothing is damaged.
  now = at(hitT);
  assert.equal(now.visitor, null);
  assert.deepEqual(now.effects, ["burst"]);
  near(now.frame.effects[0].along, 1 - DEFENDER_REACH);
  assert.equal(now.castle.stats.stopped, 1);
  assert.equal(now.castle.wallHp, CONFIG.wallHp);
  assert.equal(now.castle.kingHp, CONFIG.kingHp);
  assert.equal(now.defenders[0].phase, "back");

  // The defenders walk back for the tail, then everything is gone.
  now = at(hitT + TAIL_S / 2);
  assert.equal(now.defenders[0].phase, "back");
  near(now.defenders[0].along, DEFENDER_REACH / 2);
  near(now.defenders[0].p, 0.5);
  now = at(hitT + TAIL_S + EPS);
  assert.deepEqual(now.frame.actors, []);
  assert.deepEqual(now.effects, []);
  near(show.duration, hitT + TAIL_S + 2);
});

test("stopped at the last moment: defenders that appear as the visitor arrives meet it at the gate", () => {
  // spawnT = t0 + 1.5 + 0.5 = hitT for scouts (2 s).
  const { outcome, at } = one("scouts", alarm("e1", "scouts", { latency_s: 1.5 }));
  assert.equal(outcome.result, "stopped");
  const hitT = 12;
  const before = at(hitT - EPS);
  assert.deepEqual(before.defenders, []);
  near(before.visitor.along, 1);
  const now = at(hitT);
  assert.equal(now.visitor, null);
  // The bell rang half a second ago and is still ringing.
  assert.deepEqual(now.effects, ["beam", "burst", "ring"]);
  near(now.frame.effects.find((effect) => effect.type === "burst").along, 1);
  assert.equal(now.defenders[0].along, 0);
  assert.equal(now.castle.wallHp, CONFIG.wallHp);
  assert.equal(now.castle.stats.stopped, 1);
});

test("a squad and a two-sprite counter: one actor per sprite, count is the squad size", () => {
  const { outcome, at } = one("ladder_crew", alarm("e1", "ladder_crew", { severity: 4 }));
  assert.equal(outcome.result, "stopped");
  const now = at(outcome.spawnT + 1);
  assert.deepEqual(
    now.defenders.map((actor) => [actor.key, actor.unit, actor.role, actor.count]),
    [
      ["keep|e1|def_archers", "def_archers", "defender", 3],
      ["keep|e1|mason", "mason", "defender", 3],
    ],
  );
  near(now.castle.goldOnDefenders, COUNTERS.ladder_crew.price * 3);
});

test("late: the hit at hitT with halved damage; the stop is counted when the defenders make it", () => {
  // The scouts are at the wall at 12; the answer comes at 12.2, the patrol at 12.7.
  const { outcome, at } = one("scouts", alarm("e1", "scouts", { latency_s: 2.2 }));
  assert.equal(outcome.result, "late");
  const hitT = 12;
  const answerT = 10 + 2.2;
  const spawnT = outcome.spawnT;
  near(spawnT, 12.7);
  const halved = COUNTERS.scouts.damage * CONFIG.lateDamageFactor;

  let now = at(hitT - EPS);
  assert.equal(now.visitor.phase, "approach");
  near(now.visitor.along, 1, "nobody is in the way: the visitor walks up to the gate");
  assert.equal(now.castle.wallHp, CONFIG.wallHp);
  assert.equal(now.castle.stats.lateStops, 0);

  now = at(hitT);
  assert.deepEqual(now.effects, ["hit"]);
  assert.equal(now.frame.effects[0].along, 1);
  assert.equal(now.castle.wallHp, CONFIG.wallHp - halved);
  assert.equal(now.castle.stats.lateStops, 0, "nothing has stopped it yet, and the lookout has not answered");
  assert.equal(now.visitor.phase, "strike");
  assert.equal(now.visitor.along, 1);
  assert.equal(now.visitor.flagged, false, "the answer is still on its way");
  assert.equal(now.castle.lamp, "looking");
  assert.deepEqual(now.defenders, []);
  near(now.castle.pending.defenders, COUNTERS.scouts.price, "paid for in the rules, not on the board yet");

  now = at(answerT + EPS);
  assert.equal(now.visitor.flagged, true);
  assert.equal(now.castle.lamp, "alarm");
  assert.equal(now.castle.stats.lateStops, 0);

  now = at(spawnT - EPS);
  assert.equal(now.visitor.phase, "strike");
  assert.deepEqual(now.defenders, []);
  assert.deepEqual(now.effects, ["beam", "hit", "ring"]);
  assert.deepEqual(now.castle.stats, { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 });

  now = at(spawnT);
  assert.equal(now.castle.stats.lateStops, 1, "counted with the burst");
  near(now.castle.pending.defenders, 0);
  assert.equal(now.visitor, null);
  assert.deepEqual(now.effects, ["beam", "burst", "hit", "ring"]);
  assert.equal(now.frame.effects.find((effect) => effect.type === "burst").along, 1);
  assert.deepEqual(
    now.defenders.map((actor) => [actor.unit, actor.phase, actor.along]),
    [["patrol", "hold", 0]],
  );
  near(now.castle.goldOnDefenders, COUNTERS.scouts.price);
  assert.equal(now.castle.wallHp, CONFIG.wallHp - halved, "the burst does no second damage");

  now = at(spawnT + TAIL_S + EPS);
  assert.deepEqual(now.frame.actors, []);
  assert.deepEqual(now.effects, []);
});

test("wrong_kind: the wrong defenders stand there, the visitor walks past, hit with full damage", () => {
  // A ram (7 s) called scouts: a patrol is out long before it arrives.
  const { outcome, at } = one("ram", alarm("e1", "scouts"));
  assert.equal(outcome.result, "wrong_kind");
  const hitT = 10 + CONFIG.travelS.ram;

  let now = at(hitT - EPS);
  assert.deepEqual(
    now.defenders.map((actor) => [actor.unit, actor.phase]),
    [["patrol", "hold"]],
  );
  near(now.defenders[0].along, DEFENDER_REACH);
  assert.equal(now.visitor.unit, "ram");
  assert.equal(now.visitor.phase, "approach");
  near(now.visitor.along, 1, "the wrong counter does not hold it up");
  assert.equal(now.visitor.flagged, true);
  assert.equal(now.castle.wallHp, CONFIG.wallHp);
  near(now.castle.goldOnDefenders, COUNTERS.scouts.price, "the wrong counter was paid for");

  now = at(hitT);
  assert.deepEqual(now.effects, ["hit"]);
  assert.equal(now.castle.wallHp, CONFIG.wallHp - COUNTERS.ram.damage);
  assert.equal(now.castle.stats.wrongKind, 1);
  assert.equal(now.visitor.phase, "strike");
  assert.equal(now.defenders[0].phase, "back");

  now = at(hitT + TAIL_S + EPS);
  assert.deepEqual(now.frame.actors, []);
});

test("missed on a pass: no flag, no beam, nobody sent, hit with full damage", () => {
  const { outcome, at } = one("knights", answer("e1", { hostile: 0.1 }));
  assert.equal(outcome.result, "missed");
  const hitT = 10 + CONFIG.travelS.knights;

  assert.equal(at(10.1).castle.lamp, "looking");
  let now = at(10 + 0.3);
  assert.equal(now.castle.lamp, "idle");
  assert.equal(now.castle.looks, 1);
  assert.deepEqual(now.effects, []);
  assert.equal(now.visitor.flagged, false);

  now = at(hitT - EPS);
  assert.deepEqual(now.defenders, []);
  assert.equal(now.visitor.flagged, false);
  assert.equal(now.castle.wallHp, CONFIG.wallHp);

  now = at(hitT);
  assert.deepEqual(now.effects, ["hit"]);
  assert.equal(now.visitor.phase, "strike");
  assert.equal(now.visitor.along, 1);
  assert.equal(now.castle.wallHp, CONFIG.wallHp - COUNTERS.knights.damage);
  assert.equal(now.castle.stats.missed, 1);
  near(at(hitT + TAIL_S / 2).visitor.p, 0.5);
  assert.equal(at(hitT + TAIL_S + EPS).visitor, null);
});

test("missed when unsure: one scout goes out, changes nothing, and costs its price", () => {
  const { outcome, at } = one("knights", answer("e1", { hostile: 0.5 }));
  assert.equal(outcome.result, "missed");
  assert.equal(outcome.decision.action, "unsure");
  const hitT = 10 + CONFIG.travelS.knights;

  let now = at(10 + 0.3);
  assert.equal(now.castle.lamp, "idle", "unsure is no alarm");
  assert.deepEqual(now.effects, []);
  assert.equal(now.visitor.flagged, false);

  now = at(outcome.spawnT);
  assert.deepEqual(now.defenders, [
    {
      key: "keep|e1|lone_scout",
      castle: "keep",
      eventId: "e1",
      role: "scout",
      unit: "lone_scout",
      phase: "out",
      along: 0,
      p: 0,
      flagged: false,
      skipped: false,
      count: 1,
      dur: outcome.spawnT + DEFENDER_OUT_S - outcome.spawnT, // the phase as anim.js times it: 0.6 s, to the last bit
      due: hitT - outcome.spawnT,
      slot: 0,
    },
  ]);
  near(now.castle.goldOnDefenders, SCOUT.price);

  now = at(hitT);
  assert.deepEqual(now.effects, ["hit"]);
  assert.equal(now.visitor.phase, "strike");
  assert.equal(now.defenders[0].phase, "back");
  assert.equal(now.castle.wallHp, CONFIG.wallHp - COUNTERS.knights.damage);
});

test("silent: a failed answer is looked at and paid for, and shows nothing when it comes", () => {
  const failed = answer("e1", { ok: false, error: "timeout", hostile: null, kind: null, latency_s: 1.2 });
  const { outcome, at } = one("knights", failed);
  assert.equal(outcome.result, "missed");
  assert.equal(outcome.decision.action, "silent");

  assert.equal(at(11.1).castle.lamp, "looking");
  const now = at(10 + 1.2);
  assert.equal(now.castle.lamp, "idle");
  assert.deepEqual(now.effects, []);
  assert.equal(now.visitor.flagged, false);
  assert.equal(now.castle.looks, 1);
  near(now.castle.goldOnLooks, 1);
  assert.deepEqual(at(15).effects, ["hit"]);
});

test("a missing answer and a cost that is no number are a free look that answers at once", () => {
  const missing = one("knights", null);
  assert.equal(missing.outcome.decision.action, "silent");
  let now = missing.at(10);
  assert.equal(now.castle.lamp, "idle");
  assert.equal(now.castle.looks, 1);
  assert.equal(now.castle.gold, CONFIG.startGold);

  const unpriced = one("knights", alarm("e1", "knights", { cost_usd: null }));
  now = unpriced.at(10 + 0.3);
  assert.equal(now.castle.looks, 1);
  assert.equal(now.castle.goldOnLooks, 0);
  assert.equal(now.castle.gold, CONFIG.startGold - COUNTERS.knights.price, "only the portcullis was paid for");
});

test("skipped attacker: no look, a dark lamp effect at t0, the visitor walks in unjudged and hits", () => {
  const broke = { ...CONFIG, startGold: 0.5 };
  const { outcome, at } = one("archers", alarm("e1", "archers"), broke);
  assert.equal(outcome.result, "skipped");
  const hitT = 10 + CONFIG.travelS.archers;

  assert.equal(at(10 - EPS).castle.stats.skipped, 0);
  let now = at(10);
  assert.deepEqual(now.effects, ["dark"]);
  assert.deepEqual(now.frame.effects[0], {
    castle: "keep",
    eventId: "e1",
    type: "dark",
    p: 0,
    along: null,
    purse: 0.5,
    price: 1,
  });
  assert.equal(now.castle.lamp, "broke", "there is no look: the castle cannot pay");
  assert.equal(now.castle.cannotPay, true);
  assert.equal(now.visitor.skipped, true);
  assert.equal(now.castle.stats.skipped, 1, "the skip is counted when the lamp stays dark");
  assert.equal(now.visitor.phase, "approach");
  assert.deepEqual(at(10 + EFFECT_S + EPS).effects, []);

  now = at(10 + 0.3);
  assert.equal(now.castle.looks, 0);
  assert.equal(now.castle.gold, 0.5);
  assert.equal(now.visitor.flagged, false, "the recorded answer was never asked for");
  assert.deepEqual(now.effects, ["dark"]);

  now = at(hitT - EPS);
  assert.deepEqual(now.defenders, []);
  assert.equal(now.castle.wallHp, CONFIG.wallHp);
  now = at(hitT);
  assert.deepEqual(now.effects, ["hit"]);
  assert.equal(now.visitor.phase, "strike");
  assert.equal(now.castle.wallHp, CONFIG.wallHp - COUNTERS.archers.damage);
  assert.equal(now.castle.stats.skipped, 1);
});

test("skipped harmless visitor: dark at t0, then it enters and pays", () => {
  const broke = { ...CONFIG, startGold: 0.5 };
  const { outcome, at } = one("benign", answer("e1"), broke);
  assert.equal(outcome.result, "skipped");
  const hitT = 10 + HARMLESS_TRAVEL_S;
  assert.deepEqual(at(10).effects, ["dark"]);
  assert.equal(at(10 - EPS).castle.gold, 0.5);
  // The rules bank what an unjudged visitor pays as it appears: the purse
  // beside the dark lamp holds it already. The effect keeps the purse the
  // look was refused from.
  let now = at(10);
  assert.deepEqual([now.frame.effects[0].purse, now.frame.effects[0].price], [0.5, 1]);
  near(now.castle.gold, 0.5 + CONFIG.incomePerBenign);
  near(now.castle.pending.income, CONFIG.incomePerBenign);
  assert.equal(now.castle.stats.skipped, 1);
  now = at(hitT - EPS);
  near(now.castle.pending.income, CONFIG.incomePerBenign);
  now = at(hitT);
  assert.deepEqual(now.effects, ["coin"]);
  assert.equal(now.visitor.unit, "villager");
  assert.equal(now.visitor.phase, "enter");
  near(now.castle.gold, 0.5 + CONFIG.incomePerBenign);
  near(now.castle.pending.income, 0);
  assert.equal(now.castle.stats.skipped, 1);
  assert.equal(now.castle.looks, 0);
});

test("passed: the harmless visitor walks 4 s to the gate, enters, and a coin drops", () => {
  const { outcome, at } = one("benign", answer("e1"));
  assert.equal(outcome.result, "passed");
  const hitT = 10 + HARMLESS_TRAVEL_S;

  let now = at(12);
  assert.equal(now.visitor.unit, "villager");
  assert.equal(now.visitor.phase, "approach");
  near(now.visitor.along, 0.5);
  near(now.visitor.p, 0.5);
  // Banked by the rules already; the coin is still walking up the road.
  near(now.castle.gold, CONFIG.startGold - 1 + CONFIG.incomePerBenign);
  near(now.castle.income, CONFIG.incomePerBenign);
  assert.deepEqual(now.castle.pending, { income: CONFIG.incomePerBenign, defenders: 0, penalties: 0 });

  now = at(hitT - EPS);
  assert.equal(now.visitor.phase, "approach");
  assert.deepEqual(now.effects, [], "no coin before the gate");
  near(now.castle.pending.income, CONFIG.incomePerBenign);

  now = at(hitT);
  near(now.castle.pending.income, 0);
  assert.deepEqual(now.effects, ["coin"]);
  assert.equal(now.frame.effects[0].along, 1);
  assert.equal(now.visitor.phase, "enter");
  assert.equal(now.visitor.along, 1);
  assert.equal(now.visitor.p, 0);
  near(now.castle.income, CONFIG.incomePerBenign);
  near(now.castle.gold, CONFIG.startGold - 1 + CONFIG.incomePerBenign);
  assert.deepEqual(now.castle.stats, { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 });

  near(at(hitT + TAIL_S / 2).visitor.p, 0.5);
  now = at(hitT + TAIL_S + EPS);
  assert.deepEqual(now.frame.actors, []);
  assert.deepEqual(now.effects, []);

  const festival = one("festival", answer("e1"));
  assert.equal(festival.outcome.result, "passed");
  assert.equal(festival.at(12).visitor.unit, "festival");
  assert.deepEqual(festival.at(hitT).effects, ["coin"]);
});

test("passed when unsure: the scout goes to look and the visitor still enters", () => {
  const { outcome, at } = one("benign", answer("e1", { hostile: 0.5 }));
  assert.equal(outcome.result, "passed");
  const hitT = 10 + HARMLESS_TRAVEL_S;
  let now = at(hitT - EPS);
  assert.deepEqual(
    now.defenders.map((actor) => [actor.role, actor.unit, actor.phase]),
    [["scout", "lone_scout", "hold"]],
  );
  near(now.visitor.along, 1);
  now = at(hitT);
  assert.deepEqual(now.effects, ["coin"]);
  assert.equal(now.visitor.phase, "enter");
  assert.equal(now.defenders[0].phase, "back");
  near(now.castle.gold, CONFIG.startGold - 1 - SCOUT.price + CONFIG.incomePerBenign);
});

test("false_alarm: the visitor turns round at the defenders and walks back; no coin", () => {
  const { show, outcome, at } = one("benign", alarm("e1", "swarm", { severity: 2 }));
  assert.equal(outcome.result, "false_alarm");
  const hitT = 10 + HARMLESS_TRAVEL_S;
  const paid = 1 + COUNTERS.swarm.price * 2;

  let now = at(hitT - EPS);
  assert.equal(now.visitor.phase, "approach");
  assert.equal(now.visitor.flagged, true);
  assert.deepEqual(
    now.defenders.map((actor) => [actor.unit, actor.count, actor.phase]),
    [["barricade", 2, "hold"]],
  );
  assert.ok(Math.abs(now.visitor.along + now.defenders[0].along - 1) < 1e-4, "it is stopped at the defenders");
  assert.equal(now.castle.stats.falseAlarms, 0);

  now = at(hitT);
  assert.equal(now.visitor.phase, "leave");
  near(now.visitor.along, 1 - DEFENDER_REACH);
  assert.deepEqual(now.effects, [], "no coin");
  assert.equal(now.castle.stats.falseAlarms, 1);
  assert.equal(now.castle.income, 0);
  near(now.castle.gold, CONFIG.startGold - paid);
  assert.equal(now.defenders[0].phase, "back");

  // It walks back at the pace it came.
  now = at(hitT + 1);
  assert.equal(now.visitor.phase, "leave");
  near(now.visitor.along, 1 - DEFENDER_REACH - 1 / HARMLESS_TRAVEL_S);
  assert.deepEqual(now.defenders, []);
  const gone = hitT + HARMLESS_TRAVEL_S * (1 - DEFENDER_REACH);
  near(at(gone - 0.01).visitor.along, 0.01 / HARMLESS_TRAVEL_S);
  assert.equal(at(gone + EPS).visitor, null);
  near(show.duration, gone + 2);
});

test("false_alarm by a slow lookout: the visitor waits at the gate until the defenders come", () => {
  // answerT 14.2, spawnT 14.7; the villager is at the gate at 14.
  const { outcome, at } = one("benign", alarm("e1", "swarm", { latency_s: 4.2 }));
  assert.equal(outcome.result, "false_alarm");
  const hitT = 14;
  near(outcome.spawnT, 14.7);

  let now = at(hitT);
  assert.equal(now.visitor.phase, "wait");
  assert.equal(now.visitor.along, 1);
  assert.equal(now.visitor.flagged, false, "the answer is still on its way");
  assert.equal(now.castle.lamp, "looking");
  assert.equal(now.castle.stats.falseAlarms, 0, "the lookout has not said anything yet");
  assert.deepEqual(now.effects, []);
  assert.deepEqual(now.defenders, []);
  assert.equal(at(10 + 4.2 - EPS).castle.stats.falseAlarms, 0);

  now = at(10 + 4.2);
  assert.equal(now.castle.stats.falseAlarms, 1, "counted when the alarm is raised");
  assert.equal(now.castle.lamp, "alarm");
  assert.equal(now.visitor.phase, "wait");
  assert.equal(now.visitor.flagged, true);
  assert.deepEqual(now.effects, ["beam", "ring"]);
  assert.equal(now.frame.effects[0].along, 1);

  now = at(outcome.spawnT);
  assert.equal(now.visitor.phase, "leave");
  assert.equal(now.visitor.along, 1);
  assert.deepEqual(
    now.defenders.map((actor) => [actor.unit, actor.phase, actor.along]),
    [["barricade", "hold", 0]],
  );
  near(at(outcome.spawnT + 2).visitor.along, 0.5);
  assert.deepEqual(at(outcome.spawnT + 2).effects, []);
});

test("turned_away_festival: the penalty is in the purse from t0 and pending until the crowd turns round", () => {
  const { outcome, at } = one("festival", alarm("e1", "swarm"));
  assert.equal(outcome.result, "turned_away_festival");
  const hitT = 10 + HARMLESS_TRAVEL_S;
  const penalty = CONFIG.festivalPenaltyIncomes * CONFIG.incomePerBenign;

  let now = at(hitT - EPS);
  assert.equal(now.visitor.unit, "festival");
  assert.equal(now.visitor.phase, "approach");
  near(now.castle.gold, CONFIG.startGold - 1 - COUNTERS.swarm.price - penalty);
  near(now.castle.gold, CONFIG.startGold + outcome.goldDelta);
  near(now.castle.penalties, penalty);
  assert.deepEqual(now.castle.pending, { income: 0, defenders: 0, penalties: penalty });
  assert.equal(now.castle.stats.falseAlarms, 0);

  now = at(hitT);
  assert.equal(now.visitor.phase, "leave");
  assert.deepEqual(now.effects, []);
  near(now.castle.gold, CONFIG.startGold - 1 - COUNTERS.swarm.price - penalty);
  near(now.castle.penalties, penalty);
  assert.deepEqual(now.castle.pending, { income: 0, defenders: 0, penalties: 0 });
  assert.equal(now.castle.income, 0);
  assert.equal(now.castle.stats.falseAlarms, 1);
});

test("a slow lookout's mistake is counted when it answers, not when the visitor arrives", () => {
  // The crowd is at the gate at 14, the alarm comes at 15, the barricade at 15.5.
  const festival = one("festival", alarm("e1", "swarm", { latency_s: 5 }));
  assert.equal(festival.outcome.result, "turned_away_festival");
  const penalty = CONFIG.festivalPenaltyIncomes * CONFIG.incomePerBenign;
  let now = festival.at(14.5);
  assert.equal(now.castle.lamp, "looking");
  assert.equal(now.castle.stats.falseAlarms, 0);
  near(now.castle.pending.penalties, penalty);
  now = festival.at(15);
  assert.equal(now.castle.lamp, "alarm");
  assert.equal(now.castle.stats.falseAlarms, 1);
  near(now.castle.pending.penalties, 0);

  // Scouts called a ram, 3 s late: at the wall at 12, the answer at 13.
  const wrong = one("scouts", alarm("e1", "ram", { latency_s: 3 }));
  assert.equal(wrong.outcome.result, "wrong_kind");
  now = wrong.at(12);
  assert.deepEqual(now.effects, ["hit"]);
  assert.equal(now.castle.wallHp, CONFIG.wallHp - COUNTERS.scouts.damage, "the blow lands when the visitor does");
  assert.equal(now.castle.lamp, "looking");
  assert.equal(now.castle.stats.wrongKind, 0);
  assert.equal(wrong.at(13 - EPS).castle.stats.wrongKind, 0);
  assert.equal(wrong.at(13).castle.stats.wrongKind, 1);

  // Scouts waved through, 3 s late.
  const missed = one("scouts", answer("e1", { hostile: 0.1, latency_s: 3 }));
  assert.equal(missed.outcome.result, "missed");
  now = missed.at(12.5);
  assert.equal(now.castle.wallHp, CONFIG.wallHp - COUNTERS.scouts.damage);
  assert.equal(now.castle.lamp, "looking");
  assert.equal(now.castle.stats.missed, 0);
  assert.equal(missed.at(13).castle.stats.missed, 1);
  assert.equal(missed.at(13).castle.lamp, "idle");
  near(missed.show.duration, 13 + 2, "the show waits for the answer");
});

test("a penalty the purse cannot cover: the three parts still add up to the Outcome's goldDelta", () => {
  // 60 gold: 1 for the look, 40 for the barricade, 19 left for a penalty of 100.
  const config = { ...CONFIG, startGold: 60 };
  const { outcome, castle, at } = one("festival", alarm("e1", "swarm"), config);
  assert.equal(outcome.result, "turned_away_festival");
  assert.equal(outcome.goldDelta, -60);
  const now = at(14);
  assert.equal(now.castle.gold, 0);
  near(now.castle.goldOnLooks, 1);
  near(now.castle.goldOnDefenders, 40);
  near(now.castle.penalties, 19);
  assert.equal(castle.gold, 0);
});

test("a purse that lives on income never shows below 0: income is in the purse when the rules bank it", () => {
  // One gold, one gold a look. resolve() banks the first villager's 20 gold at
  // t = 0 and pays the second look from it. The first version showed those 20
  // only at the gate, at t = 4, and read -1 in between.
  const config = { ...CONFIG, startGold: 1 };
  const events = [event("e1", 0, "benign"), event("e2", 1, "benign")];
  const { loaded, show } = stage(events, { keep: [answer("e1"), answer("e2")] }, config);
  assert.deepEqual(
    loaded.round.timeline.map((outcome) => outcome.result),
    ["passed", "passed"],
  );
  const castle = (t) => frameAt(show, t).castles.keep;
  assert.equal(castle(0.5).gold, 20);
  assert.equal(castle(2).gold, 39);
  assert.deepEqual(castle(2).pending, { income: 40, defenders: 0, penalties: 0 });
  assert.equal(castle(4).gold, 39);
  assert.deepEqual(castle(4).pending, { income: 20, defenders: 0, penalties: 0 });
  assert.equal(castle(5).gold, 39);
  assert.deepEqual(castle(5).pending, { income: 0, defenders: 0, penalties: 0 });
  assert.equal(castle(show.duration).gold, loaded.round.castles.keep.gold);
  for (let t = 0; t <= show.duration; t += 0.05) assert.ok(castle(t).gold >= 0, `gold ${castle(t).gold} at ${t}`);
});

test("a skip is shown beside the purse that could not pay for the look", () => {
  // 30 gold, 25 gold a look. The first villager is looked at (5 left) and
  // banks 20: 25. The scouts are looked at: 0. The third visitor cannot be.
  const config = { ...CONFIG, startGold: 30 };
  const dear = { cost_usd: 25 * LOOK_USD, latency_s: 3 };
  const events = [event("e1", 0, "benign"), event("e2", 0.5, "scouts"), event("e3", 1, "ram")];
  const { loaded, show } = stage(
    events,
    { keep: [answer("e1", dear), answer("e2", dear), alarm("e3", "ram", dear)] },
    config,
  );
  assert.deepEqual(
    loaded.round.timeline.map((outcome) => outcome.result),
    ["passed", "missed", "skipped"],
  );
  // The first version had paid for neither look by t = 1 and read 30 here.
  const frame = frameAt(show, 1);
  assert.deepEqual(
    frame.effects.map((effect) => [effect.eventId, effect.type, effect.purse, effect.price]),
    [["e3", "dark", 0, 25]],
  );
  assert.equal(frame.castles.keep.gold, 0);
  assert.equal(frame.castles.keep.looks, 2);
  assert.equal(frame.castles.keep.stats.skipped, 1);
  assert.equal(frame.castles.keep.lamp, "looking", "the two looks it did pay for are still open");
});

test("walls first, in the order the blows land: a fast attacker does not reach the king past a slow one", () => {
  // resolve() gives the catapult (appeared first) the wall and 10 of the king,
  // and the scouts (appeared second) 10 of the king. The scouts land first.
  const config = { ...CONFIG, wallHp: 50 };
  const events = [event("slow", 0, "catapult"), event("fast", 1, "scouts")];
  const quiet = (id) => answer(id, { hostile: 0.1 });
  const { loaded, show } = stage(events, { keep: [quiet("slow"), quiet("fast")] }, config);
  assert.deepEqual(
    loaded.round.timeline.map((outcome) => [outcome.result, outcome.wallDelta, outcome.kingDelta]),
    [
      ["missed", -50, -10],
      ["missed", 0, -10],
    ],
  );
  const hp = (t) => {
    const castle = frameAt(show, t).castles.keep;
    return [castle.wallHp, castle.kingHp];
  };
  assert.deepEqual(hp(3 - EPS), [50, 100]);
  for (const t of [3, 5, 8 - EPS]) assert.deepEqual(hp(t), [40, 100], `at ${t}`);
  assert.deepEqual(hp(8), [0, 80]);
  assert.deepEqual(
    frameAt(show, 3).effects.map((effect) => [effect.eventId, effect.type]),
    [["fast", "hit"]],
    "the blow is still shown where it lands",
  );
  assert.deepEqual(hp(show.duration), [loaded.round.castles.keep.wallHp, loaded.round.castles.keep.kingHp]);
});

test("a castle is not out while its wall stands: the king dies when the last blow the rules counted lands", () => {
  // Five catapults at t = 0 take the wall in the rules, ten scouts at t = 1
  // the king. The scouts are at the wall at 3, the catapults at 8.
  const events = [];
  for (let i = 0; i < 5; i += 1) events.push(event(`c${i}`, 0, "catapult"));
  for (let i = 0; i < 10; i += 1) events.push(event(`s${i}`, 1, "scouts"));
  const failed = (id) => answer(id, { ok: false, error: "timeout", hostile: null, kind: null });
  const { loaded, show } = stage(events, { keep: events.map((entry) => failed(entry.id)) });
  assert.equal(loaded.round.castles.keep.alive, false);
  assert.equal(loaded.round.timeline.length, 15);

  // The first version showed wallHp 300, kingHp 0 and a dark castle here.
  let frame = frameAt(show, 3);
  let castle = frame.castles.keep;
  assert.deepEqual([castle.wallHp, castle.kingHp, castle.alive, castle.lamp], [200, 100, true, "idle"]);
  assert.equal(castle.stats.missed, 10);
  assert.deepEqual([castle.doomed, castle.doomedBy], [true, "s9"], "the rules counted it out when the last scouts appeared");
  assert.equal(frameAt(show, 1 - EPS).castles.keep.doomed, false);

  // The catapults are still on the road and stay there.
  frame = frameAt(show, 3.9);
  assert.equal(frame.actors.filter((actor) => actor.unit === "catapult").length, 5);
  assert.equal(frameAt(show, 8 - EPS).actors.filter((actor) => actor.unit === "catapult").length, 5);
  assert.equal(frameAt(show, 8 - EPS).castles.keep.alive, true);

  frame = frameAt(show, 8);
  castle = frame.castles.keep;
  assert.deepEqual([castle.wallHp, castle.kingHp, castle.alive, castle.lamp], [0, 0, false, "dark"]);
  assert.equal(castle.stats.missed, 15);
  assert.equal(frame.effects.filter((effect) => effect.type === "hit").length, 5);
  assert.deepEqual(frameAt(show, 8 + TAIL_S).actors, []);
  near(show.duration, 8 + TAIL_S + 2);
});

test("latencyScale moves the answer and the defenders, not the visitor", () => {
  const events = [event("e1", 10, "catapult")];
  const answers = { keep: [alarm("e1", "catapult", { latency_s: 0.4 })] };
  for (const latencyScale of [0.5, 1, 2, 4]) {
    const config = { ...CONFIG, latencyScale };
    const { loaded, show } = stage(events, answers, config);
    const outcome = loaded.round.timeline[0];
    const answerT = 10 + 0.4 * latencyScale;
    const spawnT = 10 + 0.4 * latencyScale + CONFIG.spawnS;
    near(outcome.spawnT, spawnT);

    const castle = (t) => frameAt(show, t).castles.keep;
    const defenders = (t) => frameAt(show, t).actors.filter((actor) => actor.role === "defender");
    assert.equal(castle(10).looks, 1, `scale ${latencyScale}: the look is paid for when it opens`);
    assert.equal(castle(answerT - 1e-3).lamp, "looking");
    assert.equal(castle(answerT + 1e-3).lamp, "alarm");
    assert.equal(defenders(spawnT - 1e-3).length, 0, `scale ${latencyScale}: defenders before spawnT`);
    assert.equal(defenders(spawnT + 1e-3).length, 1, `scale ${latencyScale}: no defenders at spawnT`);
    near(castle(10).goldOnDefenders, COUNTERS.catapult.price);
    near(castle(spawnT - 1e-3).pending.defenders, COUNTERS.catapult.price);
    near(castle(spawnT + 1e-3).pending.defenders, 0);

    // The catapult arrives when it arrives.
    const visitor = frameAt(show, 14).actors.find((actor) => actor.role === "visitor");
    near(visitor.along, (4 / CONFIG.travelS.catapult) * (1 - DEFENDER_REACH));
  }
});

test("a castle is out from the moment its shown king is dead: dark lamp, nobody new, the board clears", () => {
  const config = { ...CONFIG, wallHp: 0, kingHp: 10 };
  const events = [
    // At the gate at 4.4: just after the king is dead.
    event("early", 0.4, "benign"),
    // Called an attack 3 s late: the answer comes at 4.2, its barricade would appear at 4.7.
    event("slow", 1.2, "benign"),
    // Missed scouts: 10 damage, at the wall at 4. The king dies.
    event("killer", 2, "scouts"),
    // The king is already dead in the rules: no Outcome. It sets out before
    // he falls on the board, so it is on the road until then, judged by nobody.
    event("after", 3, "benign"),
  ];
  const answers = {
    keep: [
      answer("early"),
      alarm("slow", "swarm", { latency_s: 3 }),
      answer("killer", { hostile: 0.1 }),
      answer("after"),
    ],
    // A second castle that stops the scouts and plays on.
    other: [answer("early"), answer("slow"), alarm("killer", "scouts"), answer("after")],
  };
  const { loaded, show } = stage(events, answers, config);
  assert.deepEqual(show.castles, ["keep", "other"]);
  assert.equal(loaded.round.castles.keep.alive, false);
  assert.equal(
    loaded.round.timeline.some((outcome) => outcome.model === "keep" && outcome.eventId === "after"),
    false,
  );
  const of = (frame, name) => frame.actors.filter((actor) => actor.castle === name);
  const effectsAt = (frame, name) =>
    frame.effects.filter((effect) => effect.castle === name).map((effect) => [effect.eventId, effect.type]);
  const deathT = 4;

  // Rules and show differ on purpose until the scouts arrive: the board
  // shows the king alive while they are still on the road, and says that the
  // rules have counted the castle out: `doomed`, from the scouts' appearance.
  let frame = frameAt(show, 2 - EPS);
  assert.deepEqual([frame.castles.keep.doomed, frame.castles.keep.doomedBy], [false, null]);
  frame = frameAt(show, 2);
  assert.deepEqual([frame.castles.keep.doomed, frame.castles.keep.doomedBy], [true, "killer"]);
  assert.deepEqual([frame.castles.other.doomed, frame.castles.other.doomedBy], [false, null]);
  frame = frameAt(show, deathT - EPS);
  assert.equal(frame.castles.keep.alive, true);
  assert.equal(frame.castles.keep.doomed, true);
  assert.equal(frame.castles.keep.stats.falseAlarms, 0);
  assert.equal(frame.castles.keep.kingHp, 10);
  assert.equal(frame.castles.keep.lamp, "looking", "the slow look is still open");
  // "after" set out before the king fell: it is on the road like at the
  // other castle, but the rules judged nothing about it here: no look, nobody
  // sent out, never flagged.
  assert.deepEqual(
    of(frame, "keep").map((actor) => actor.eventId),
    ["early", "slow", "killer", "after"],
  );
  const unjudged = of(frame, "keep").find((actor) => actor.eventId === "after");
  assert.deepEqual([unjudged.role, unjudged.phase, unjudged.flagged], ["visitor", "approach", false]);
  near(unjudged.along, (deathT - EPS - 3) / HARMLESS_TRAVEL_S, "it walks at its own pace");
  assert.equal(frameAt(show, 3 - EPS).actors.some((actor) => actor.castle === "keep" && actor.eventId === "after"), false);
  assert.equal(frameAt(show, 3.5).castles.keep.looks, 3, "no look is paid for it");
  assert.equal(
    frameAt(show, 3.5).effects.some((effect) => effect.castle === "keep" && effect.eventId === "after"),
    false,
  );
  assert.equal(
    frame.actors.some((actor) => actor.castle === "other" && actor.eventId === "after"),
    true,
    "the other castle does get that visitor",
  );

  frame = frameAt(show, deathT);
  assert.equal(frame.castles.keep.kingHp, 0);
  assert.equal(frame.castles.keep.alive, false);
  assert.equal(frame.castles.keep.doomed, true);
  assert.equal(frame.castles.keep.lamp, "dark");
  // The books are closed as the castle goes out: the false alarm about
  // "slow", which will never play on this board, is entered now.
  assert.deepEqual(frame.castles.keep.stats, loaded.round.castles.keep.stats);
  assert.equal(frame.castles.keep.stats.falseAlarms, 1);
  assert.deepEqual(frame.castles.keep.pending, { income: 0, defenders: 0, penalties: 0 });
  const closed = frame.castles.keep;
  assert.deepEqual(effectsAt(frame, "keep"), [["killer", "hit"]], "the blow that kills is shown");
  assert.equal(frame.castles.other.alive, true);
  assert.deepEqual(effectsAt(frame, "other"), [["killer", "burst"]]);

  // The slow answer comes at 4.2: a dark lookout raises no alarm.
  frame = frameAt(show, 4.3);
  assert.equal(frame.castles.keep.lamp, "dark");
  assert.deepEqual(effectsAt(frame, "keep"), [["killer", "hit"]]);
  assert.equal(of(frame, "keep").find((actor) => actor.eventId === "slow").flagged, false);
  assert.equal(frame.castles.keep.looks, 3, "the look is still in the books");

  // "early" reaches the gate at 4.4: it is on the board already and walks on,
  // but nothing new starts at a castle that is out, not even its coin.
  frame = frameAt(show, 4.5);
  assert.equal(of(frame, "keep").find((actor) => actor.eventId === "early").phase, "enter");
  assert.deepEqual(effectsAt(frame, "keep"), [["killer", "hit"]]);
  assert.deepEqual(effectsAt(frame, "other"), [
    ["early", "coin"],
    ["killer", "burst"],
  ]);

  // The barricade for "slow" would appear at 4.7.
  frame = frameAt(show, 4.75);
  assert.deepEqual(
    of(frame, "keep").filter((actor) => actor.role !== "visitor"),
    [],
    "no new actors at a castle that is out",
  );
  assert.ok(of(frame, "keep").length > 0, "those already on the road stay for the tail");

  // After the tail the castle's board is empty for good.
  for (const t of [deathT + TAIL_S, 5, 6, show.duration]) {
    frame = frameAt(show, t);
    assert.deepEqual(of(frame, "keep"), [], `actors at the dead castle at ${t}`);
    assert.deepEqual(effectsAt(frame, "keep"), []);
    assert.equal(frame.castles.keep.lamp, "dark");
    assert.equal(frame.castles.keep.alive, false);
    assert.deepEqual(frame.castles.keep, closed, `nothing changes at a castle that is out (${t})`);
  }

  // The books still close on what resolve() decided.
  frame = frameAt(show, show.duration);
  for (const name of show.castles) {
    near(frame.castles[name].gold, loaded.round.castles[name].gold, `${name} gold`);
    assert.equal(frame.castles[name].kingHp, loaded.round.castles[name].kingHp);
    assert.equal(frame.castles[name].alive, loaded.round.castles[name].alive);
    assert.deepEqual(frame.castles[name].stats, loaded.round.castles[name].stats);
  }
});

test("the books of a castle that is out are closed as it goes out, not later on an empty board", () => {
  // The catapult would be stopped at 8. The scouts kill the king at 2.1 and
  // the board is empty from 2.9 on. The first version counted the stop at 8,
  // with nothing on screen, and ran until 10.
  const config = { ...CONFIG, wallHp: 0, kingHp: 10 };
  const events = [event("catapult", 0, "catapult"), event("killer", 0.1, "scouts")];
  const answers = { keep: [alarm("catapult", "catapult"), answer("killer", { hostile: 0.1 })] };
  const { loaded, show } = stage(events, answers, config);
  assert.deepEqual(
    loaded.round.timeline.map((outcome) => outcome.result),
    ["stopped", "missed"],
  );
  assert.equal(frameAt(show, 2.1 - EPS).castles.keep.stats.stopped, 0);
  assert.equal(frameAt(show, 2.1 - EPS).castles.keep.alive, true);
  const closed = frameAt(show, 2.1).castles.keep;
  assert.deepEqual(closed.stats, loaded.round.castles.keep.stats);
  assert.equal(closed.stats.stopped, 1);
  assert.equal(closed.alive, false);
  assert.deepEqual(frameAt(show, 3).actors, []);
  for (const t of [2.5, 3, 7.9, 8, show.duration]) assert.deepEqual(frameAt(show, t).castles.keep, closed, `at ${t}`);
  near(show.duration, 2.1 + TAIL_S + 2);
});

test("castles follow the lookouts' order, whatever order the recordings came in", () => {
  const events = [event("e1", 1, "benign")];
  const answers = { b: [answer("e1")], a: [answer("e1")], c: [answer("e1")] };
  const { show } = stage(events, answers, CONFIG, [{ name: "c" }, { name: "a" }, { name: "b" }]);
  assert.deepEqual(show.castles, ["c", "a", "b"]);
  const frame = frameAt(show, 2);
  assert.deepEqual(Object.keys(frame.castles), ["c", "a", "b"]);
  assert.deepEqual(
    frame.actors.map((actor) => actor.castle),
    ["c", "a", "b"],
  );
});

test("waves: frame.wave follows the events, waveStart is the wave's first event", () => {
  const events = [event("e1", 1, "benign", 1), event("e2", 3, "scouts", 1), event("e3", 20, "benign", 2)];
  const { show } = stage(events, { keep: events.map((entry) => answer(entry.id)) });
  assert.deepEqual(show.waves, [
    { wave: 1, t0: 1, t1: 5 },
    { wave: 2, t0: 20, t1: 24 },
  ]);
  assert.equal(frameAt(show, 0.5).wave, null);
  assert.equal(frameAt(show, 1).wave, 1);
  assert.equal(frameAt(show, 19.9).wave, 1);
  assert.equal(frameAt(show, 20).wave, 2);
  assert.equal(frameAt(show, 500).wave, 2);
  assert.equal(waveStart(show, 2), 20);
  assert.equal(eventStart(show, "e2"), 3);
});

test("a time that is no number is read as 0; a show with no events is empty and 2 s long", () => {
  assert.deepEqual(frameAt(fixtureShow, Number.NaN), frameAt(fixtureShow, 0));
  assert.deepEqual(frameAt(fixtureShow, undefined), frameAt(fixtureShow, 0));
  assert.deepEqual(frameAt(fixtureShow, -5).actors, []);

  const { show } = stage([], { keep: [] });
  assert.equal(show.duration, 2);
  assert.deepEqual(show.waves, []);
  assert.deepEqual(show.events, []);
  assert.equal(frameAt(show, 1).castles.keep.gold, CONFIG.startGold);
});

test("events given out of time order are shown in time order", () => {
  const events = [event("e2", 20, "benign", 2), event("e1", 1, "benign", 1)];
  const { show } = stage(events, { keep: events.map((entry) => answer(entry.id)) });
  assert.deepEqual(
    show.events.map((entry) => entry.eventId),
    ["e1", "e2"],
  );
  assert.deepEqual(
    show.waves.map((entry) => entry.wave),
    [1, 2],
  );
  assert.equal(frameAt(show, 5).wave, 1);
  assert.equal(frameAt(show, 21).wave, 2);
});

test("as in the rules, the first answer for an event is the one that is shown", () => {
  const events = [event("e1", 10, "knights")];
  const first = answer("e1", { hostile: 0.1 });
  const second = alarm("e1", "knights", { latency_s: 2, cost_usd: 5 * LOOK_USD });
  const { loaded, show } = stage(events, { keep: [first, second] });
  assert.equal(loaded.round.timeline[0].result, "missed");
  const castle = frameAt(show, 10 + 0.3).castles.keep;
  assert.equal(castle.looks, 1);
  near(castle.goldOnLooks, 1);
  assert.equal(castle.lamp, "idle");
});

test("a lookout the round has no castle for is refused by name", () => {
  const events = [event("e1", 1, "benign")];
  const answersByModel = { keep: [answer("e1")] };
  const round = resolve(events, answersByModel, CONFIG);
  assert.throws(
    () => buildShow({ events, answersByModel, round, lookouts: [{ name: "keep" }, { name: "ghost" }] }, CONFIG),
    /ghost/,
  );
  // Without lookouts the castles come in the round's own order.
  assert.deepEqual(buildShow({ events, answersByModel, round }, CONFIG).castles, ["keep"]);
});

test("an Outcome that does not fit the events is refused, not drawn", () => {
  const events = [event("e1", 1, "benign")];
  const round = resolve(events, { keep: [answer("e1")] }, CONFIG);
  assert.throws(
    () => buildShow({ events: [], answersByModel: { keep: [] }, round, lookouts: [{ name: "keep" }] }, CONFIG),
    /e1/,
  );
});

// ---------------------------------------------------------------------------
// Made-up rounds by the hundred, from a fixed seed: whatever resolve() decides,
// the show keeps the promises above.

const seeded = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

test("300 made-up rounds: purse, walls, counts, doom and the end state hold in every one", () => {
  const random = seeded(20261127);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const kinds = Object.keys(COUNTERS);
  const seen = { fallen: 0, skipped: 0, late: 0, slowAnswer: 0, outOfOrder: 0 };

  for (let round = 0; round < 300; round += 1) {
    const config = {
      ...CONFIG,
      startGold: pick([40, 200, 1000, 10000]),
      wallHp: pick([0, 50, 300]),
      kingHp: pick([10, 100]),
      latencyScale: pick([0.25, 1, 4]),
    };
    const events = [];
    let t = 0;
    const count = 15 + Math.floor(random() * 40);
    for (let i = 0; i < count; i += 1) {
      t += random() < 0.15 ? 0 : random() * 1.5;
      const truth = random() < 0.5 ? pick(kinds) : random() < 0.8 ? "benign" : "festival";
      events.push(event(`e${i}`, Math.round(t * 1000) / 1000, truth, 1 + Math.floor(i / 10)));
    }
    const answersByModel = {};
    for (const name of ["north", "south"]) {
      const priceInGold = pick([0, 1, 20, 60]);
      const slowness = pick([0.3, 1.5, 5]);
      answersByModel[name] = [];
      for (const entry of events) {
        if (random() < 0.03) continue;
        const right = isAttack(entry.truth) ? random() < 0.7 : random() < 0.15;
        answersByModel[name].push(
          answer(entry.id, {
            ok: random() >= 0.05,
            hostile: right ? 0.7 + random() * 0.3 : random() * 0.75,
            kind: isAttack(entry.truth) && random() < 0.8 ? entry.truth : pick(kinds),
            severity: Math.floor(random() * 5),
            any_attack: random() < 0.2 ? random() : null,
            latency_s: Math.round(random() * slowness * 1000) / 1000,
            cost_usd: random() < 0.05 ? null : priceInGold * LOOK_USD,
          }),
        );
      }
    }
    const { loaded, show } = stage(events, answersByModel, config);
    const beats = beatsOf(loaded, config);
    const label = `round ${round}`;

    for (const name of show.castles) {
      const own = beats.filter((beat) => beat.castle === name);
      const deathT = deathOf(own, name, config);
      const seal = sealOf(loaded, name);
      const moments = momentsOf(own);
      for (let at = 0; at <= show.duration; at += 0.37) moments.push(at);
      for (const moment of moments) {
        const frame = frameAt(show, moment);
        const shown = frame.castles[name];
        checkCastle(shown, expectedCastle(own, name, moment, config), config, `${label}, ${name}`, moment);
        assert.equal(shown.doomed, seal !== null && moment >= seal.t, `${label}, ${name} at ${moment}: doomed`);
        assert.equal(shown.doomedBy, shown.doomed ? seal.eventId : null);
        if (deathT !== null && moment >= deathT + TAIL_S) {
          assert.equal(frame.actors.some((actor) => actor.castle === name), false, `${label}: actors at a castle that is out`);
          assert.equal(frame.effects.some((effect) => effect.castle === name), false);
        }
      }
      // The frame that shows a look refused shows the purse that refused it.
      for (const beat of own) {
        if (beat.outcome.result !== "skipped") continue;
        seen.skipped += 1;
        const reply = answersByModel[name].find((candidate) => candidate.event_id === beat.eventId);
        const price = reply.cost_usd * config.goldPerDollar;
        const sameInstant = own.filter((other) => other.t0 === beat.t0).length;
        const dark = frameAt(show, beat.t0).effects.find(
          (effect) => effect.castle === name && effect.eventId === beat.eventId && effect.type === "dark",
        );
        // Shown unless the castle is out by then.
        if (deathT === null || beat.t0 <= deathT) {
          near(dark.price, price, `${label}, ${name}, ${beat.eventId}: price`);
          assert.ok(dark.purse < dark.price, `${label}, ${name}, ${beat.eventId}: ${dark.purse} pays for ${dark.price}`);
          assert.ok(dark.purse >= 0);
        }
        if (sameInstant > 1) continue;
        near(frameAt(show, beat.t0 - 1e-6).castles[name].gold, dark.purse, `${label}, ${name}, ${beat.eventId}: purse`);
        assert.ok(frameAt(show, beat.t0 - 1e-6).castles[name].gold < price, `${label}, ${name}, ${beat.eventId}`);
      }

      const end = frameAt(show, show.duration).castles[name];
      const ruled = loaded.round.castles[name];
      near(end.gold, ruled.gold, `${label}, ${name}: gold at the end`);
      assert.deepEqual(
        [end.wallHp, end.kingHp, end.alive, end.stats],
        [ruled.wallHp, ruled.kingHp, ruled.alive, ruled.stats],
        `${label}, ${name}: the end state`,
      );
      assert.equal(deathT !== null, !ruled.alive, `${label}, ${name}: the board and the rules agree on who falls`);
      assert.deepEqual(end.pending, { income: 0, defenders: 0, penalties: 0 });

      if (deathT !== null) seen.fallen += 1;
      seen.late += own.filter((beat) => beat.outcome.result === "late").length;
      seen.slowAnswer += own.filter((beat) => beat.answerT !== null && beat.answerT > beat.hitT).length;
      // Blows that land in another order than the rules decided them in.
      const blows = own.filter((beat) => beat.damage > 0);
      if (blows.some((beat, i) => i > 0 && beat.hitT < blows[i - 1].hitT)) seen.outOfOrder += 1;
    }
    assert.deepEqual(frameAt(show, show.duration).actors, [], `${label}: the board is empty at the end`);
    assert.deepEqual(frameAt(show, show.duration).effects, []);
  }

  // The rounds did exercise what the promises are about.
  assert.ok(seen.fallen > 50, `castles that fall: ${seen.fallen}`);
  assert.ok(seen.skipped > 200, `skipped visitors: ${seen.skipped}`);
  assert.ok(seen.late > 100, `late stops: ${seen.late}`);
  assert.ok(seen.slowAnswer > 500, `answers after the visitor: ${seen.slowAnswer}`);
  assert.ok(seen.outOfOrder > 200, `castles with blows landing out of order: ${seen.outOfOrder}`);
});

// ---------------------------------------------------------------------------
// Fix round: a castle that cannot pay to look is seen to be unable to.

test("cannotPay: from a skipped visitor until the next look the castle pays for, and the lamp says so", () => {
  for (const name of fixtureShow.castles) {
    const rows = fixture.round.timeline.filter((outcome) => outcome.model === name);
    const deathT = fixtureShow.plans[name].deathT;
    for (let t = 0; t < fixtureShow.duration; t += STEP) {
      const shown = frameAt(fixtureShow, t).castles[name];
      const before = rows.filter((outcome) => outcome.t <= t);
      const last = before.length > 0 ? before[before.length - 1] : null;
      const expected = shown.alive && last !== null && last.result === "skipped";
      assert.equal(shown.cannotPay, expected, `${name} at ${t}`);
      if (shown.lamp === "broke") assert.ok(shown.cannotPay, `${name} at ${t}: a broke lamp on a castle that can pay`);
      if (shown.cannotPay && shown.lamp !== "looking" && shown.lamp !== "alarm") assert.equal(shown.lamp, "broke", `${name} at ${t}`);
      if (deathT !== null && t >= deathT) assert.equal(shown.cannotPay, false);
    }
  }
  // fixture-pricey runs dry at 66.625 and pays for its next look at 73.072.
  const pricey = (t) => frameAt(fixtureShow, t).castles["fixture-pricey"];
  assert.equal(pricey(66.6).cannotPay, false);
  assert.equal(pricey(66.7).cannotPay, true);
  assert.equal(pricey(70).lamp, "broke");
  assert.equal(pricey(73.1).cannotPay, false);
  assert.equal(pricey(73.1).lamp, "looking");
  for (const other of ["fixture-steady", "fixture-slow", "fixture-sloppy"]) {
    for (let t = 0; t < fixtureShow.duration; t += 1) assert.equal(frameAt(fixtureShow, t).castles[other].cannotPay, false, `${other} at ${t}`);
  }
});

test("a visitor nobody looked at, because the castle could not pay, walks marked as skipped", () => {
  const skipped = new Set(
    fixture.round.timeline.filter((outcome) => outcome.result === "skipped").map((outcome) => `${outcome.model}|${outcome.eventId}`),
  );
  let marked = 0;
  for (let t = 0; t < fixtureShow.duration; t += STEP) {
    for (const actor of frameAt(fixtureShow, t).actors) {
      const was = actor.role === "visitor" && skipped.has(`${actor.castle}|${actor.eventId}`);
      assert.equal(actor.skipped, was, `${actor.key} at ${t}`);
      if (was) {
        marked += 1;
        assert.equal(actor.flagged, false);
      }
    }
  }
  assert.ok(marked > 20, "pricey's skipped visitors are on the board");
  const at70 = frameAt(fixtureShow, 75).actors.filter((actor) => actor.castle === "fixture-pricey" && actor.skipped);
  assert.ok(at70.length > 0, "at 75 pricey has skipped visitors on its road");
});
