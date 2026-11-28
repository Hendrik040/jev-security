// The whole siege, resolved up front. resolve() is a pure function of its
// inputs: no clock, no randomness, nothing mutated. The board only animates
// the timeline this returns; it never runs a second simulation.
//
//   resolve(events, answersByModel, config) -> { castles, timeline }
//
//   events          scenario lines: {id, wave, t, truth, record, facts}
//   answersByModel  {[lookoutName]: Answer[]}, one recorded answer per event
//   castles         {[lookoutName]: {gold, kingHp, wallHp, alive, stats}}
//   timeline        Outcome[] for every castle, sorted by t, then lookout name
//
//   Outcome = {t, model, eventId, truth, decision, result,
//              goldDelta, wallDelta, kingDelta, spawnT}
//     model     the lookout's name (the key in answersByModel)
//     decision  what decide() made of the answer; null when the castle could
//               not afford to look (result "skipped")
//     spawnT    when the defenders (or the unsure scout) stand in the way;
//               null when nobody was sent
//     *Delta    change to this castle from this event; costs are negative

import { CONFIG } from "./config.js";
import { COUNTERS, SCOUT, decide, isAttack, isHarmless } from "./rules.js";

const STAT_FOR = {
  stopped: "stopped",
  late: "lateStops",
  wrong_kind: "wrongKind",
  missed: "missed",
  false_alarm: "falseAlarms",
  turned_away_festival: "falseAlarms",
  skipped: "skipped",
  // "passed" is the ordinary case and is not counted.
};

// Gold is kept to a millionth so that thousands of 0.1-gold looks do not
// drift into 499.90000000000003.
const tidy = (x) => Math.round(x * 1e6) / 1e6;
const finite = (x) => (typeof x === "number" && Number.isFinite(x) ? x : 0);

const newCastle = (config) => ({
  gold: config.startGold,
  kingHp: config.kingHp,
  wallHp: config.wallHp,
  alive: true,
  stats: { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 },
});

// One event at one castle. Updates `castle` (state local to resolve) and
// returns the Outcome.
function resolveEvent(castle, name, event, answer, config) {
  const truth = event.truth;
  const attacker = isAttack(truth);
  const income = config.incomePerBenign;
  const fullDamage = attacker ? COUNTERS[truth].damage : 0;

  let result;
  let decision = null;
  let spawnT = null;
  let goldChange = 0;
  let damage = 0;

  const lookCost = tidy(Math.max(0, finite(answer?.cost_usd)) * config.goldPerDollar);

  if (castle.gold < lookCost) {
    // 1. Can't afford to look: the visitor walks in unjudged.
    result = "skipped";
    if (attacker) damage = fullDamage;
    else goldChange += income;
  } else {
    // 2. Pay for the look, even one that failed, then decide.
    goldChange -= lookCost;
    decision = decide(answer, config.thresholds);

    // A castle can't field what it can't pay for.
    const purse = castle.gold - lookCost;
    const price =
      decision.action === "alarm" && isAttack(answer.kind)
        ? COUNTERS[answer.kind].price * decision.squad
        : decision.action === "unsure"
          ? SCOUT.price
          : null;
    const fielded = price !== null && price <= purse;
    const reactionS = finite(answer?.latency_s) * config.latencyScale + config.spawnS;
    if (fielded) {
      goldChange -= price;
      spawnT = event.t + reactionS;
    }
    const defended = fielded && decision.action === "alarm";

    if (attacker) {
      if (!defended) {
        // 4. Pass, unsure, silent, or a counter nobody could pay for.
        result = "missed";
        damage = fullDamage;
      } else if (answer.kind !== truth) {
        // 4. The wrong counter: gold spent, the real attacker keeps going.
        result = "wrong_kind";
        damage = fullDamage;
      } else if (reactionS <= config.travelS[truth]) {
        // 3. The right counter, in the way before the attacker arrives.
        result = "stopped";
      } else {
        // 3. The right counter, too late.
        result = "late";
        damage = fullDamage * config.lateDamageFactor;
      }
    } else if (!defended) {
      // 5. A harmless visitor gets in and pays.
      result = "passed";
      goldChange += income;
    } else if (truth === "festival") {
      // 5. The gate shut on the festival crowd.
      result = "turned_away_festival";
      goldChange -= config.festivalPenaltyIncomes * income;
    } else {
      // 5. Defenders sent against a harmless visitor.
      result = "false_alarm";
    }
  }

  // Gold never goes below 0.
  const gold = Math.max(0, tidy(castle.gold + goldChange));
  const goldDelta = tidy(gold - castle.gold);
  castle.gold = gold;

  // 6. Damage hits the walls first, then the king.
  const toWall = Math.min(castle.wallHp, damage);
  const toKing = Math.min(castle.kingHp, damage - toWall);
  castle.wallHp -= toWall;
  castle.kingHp -= toKing;
  if (castle.kingHp <= 0) castle.alive = false;

  const stat = STAT_FOR[result];
  if (stat) castle.stats[stat] += 1;

  return {
    t: event.t,
    model: name,
    eventId: event.id,
    truth,
    decision,
    result,
    goldDelta,
    wallDelta: 0 - toWall,
    kingDelta: 0 - toKing,
    spawnT,
  };
}

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function resolve(events, answersByModel, config = CONFIG) {
  for (const event of events) {
    if (!isAttack(event.truth) && !isHarmless(event.truth)) {
      throw new Error(`event ${event.id}: unknown truth label "${event.truth}"`);
    }
  }

  // Time order; events at the same instant keep the order they came in.
  const ordered = events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.t - b.event.t || a.index - b.index)
    .map(({ event }) => event);

  const castles = {};
  const rows = [];

  for (const name of Object.keys(answersByModel)) {
    const answerFor = new Map();
    for (const answer of answersByModel[name] ?? []) {
      if (answer && !answerFor.has(answer.event_id)) answerFor.set(answer.event_id, answer);
    }

    const castle = newCastle(config);
    castles[name] = castle;

    for (let order = 0; order < ordered.length; order += 1) {
      // The king is dead: later events for this castle are ignored.
      if (!castle.alive) break;
      const event = ordered[order];
      const outcome = resolveEvent(castle, name, event, answerFor.get(event.id), config);
      rows.push({ outcome, order });
    }
  }

  const timeline = rows
    .sort(
      (a, b) =>
        a.outcome.t - b.outcome.t || byCodeUnit(a.outcome.model, b.outcome.model) || a.order - b.order,
    )
    .map(({ outcome }) => outcome);

  return { castles, timeline };
}
