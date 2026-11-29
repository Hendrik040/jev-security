// The show: a resolved round as a pure function of time.
//
// resolve() has already decided everything (see sim.js). This file decides
// nothing; it only says when each decided thing is seen. buildShow() lays the
// round out once, frameAt() answers "what is on the board at second t", so
// play, pause, speed and jumping are all the same question. No clock, no
// randomness, no DOM: the same module runs under node --test and in the page.
//
//   buildShow({events, answersByModel, round, lookouts}, config) -> show
//       the argument is what load.js buildRound()/loadRound() return. `config`
//       must be the config the round was resolved with. `lookouts` gives the
//       order of the castles; without it they come in round.castles' order.
//   frameAt(show, t)            -> frame
//   eventStart(show, eventId)   -> seconds, or null when the show has no such event
//   waveStart(show, wave)       -> seconds, or null when the show has no such wave
//
//   show = {duration, castles: [name], waves: [{wave, t0, t1}],
//           events: [{eventId, t, wave, truth}], start, plans}
//     duration  the moment the last thing on screen has finished, plus 2 s
//     waves     t0 = the wave's first event, t1 = its last arrival at a gate
//     events    in time order
//     start, plans   what frameAt reads; plain data like the rest
//
//   frame = {t, wave, castles, actors, effects}
//     wave     the wave of the latest event that has started; null before the first
//     castles  {[name]: {gold, wallHp, kingHp, alive, doomed, doomedBy, lamp, stats,
//                        looks, goldOnLooks, goldOnDefenders, income, penalties,
//                        pending: {income, defenders, penalties}}}
//       gold   the purse resolve() decided with at this moment: start gold
//              plus the goldDelta of every visitor that has appeared. The
//              rules book a visitor's look, its defenders, its income and its
//              penalty the moment it appears, and decide the next visitor's
//              look from what is left. The board shows that purse and no
//              other, so a castle that cannot afford a look is seen beside
//              the purse that could not pay for it, and gold is never below 0.
//              gold = startGold - goldOnLooks - goldOnDefenders + income - penalties
//              at every t. income: what harmless visitors paid; penalties:
//              what turning the festival away cost on top of the counter.
//       pending   the parts of `gold` the rules have booked and the board has
//              not shown yet: income of visitors still walking to the gate,
//              defenders (or a scout) paid for and not out yet, a festival
//              penalty whose crowd has not been turned away yet. All >= 0.
//       wallHp, kingHp   the damage that has landed so far, taken off the
//              walls first and then the king, in the order the blows land.
//              resolve() splits each blow in the order the visitors appear;
//              a slow attacker lands after a fast one that appeared later, so
//              the board splits again as they land. The totals are the same:
//              the king is never hurt behind a standing wall.
//       alive  kingHp > 0
//       doomed, doomedBy   resolve() counts the king dead the moment the
//              visitor that takes his last hit point appears, and judges no
//              visitor of that castle after it; the board shows him alive
//              until the blows have landed. From that visitor's appearance
//              on, doomed is true and doomedBy is its event id (false and null
//              before, and for a castle that survives). doomed && alive is
//              the stretch in which visitors still set out for this castle,
//              as for every other, and nobody judges them: see "unjudged".
//       lamp   "dark" (the castle is out) | "alarm" | "looking" | "broke"
//              (cannotPay and no look open) | "idle"
//       cannotPay  the castle stands and the latest visitor the rules judged
//              there was skipped: it could not pay to look. True from that
//              visitor's appearance until the next one it pays a look for.
//       stats  {stopped, missed, falseAlarms, wrongKind, skipped, lateStops}
//              each result counted when what it names has happened on the
//              board and the lookout has answered (see statT below)
//       looks  looks paid for so far, failed ones included; a look is paid
//              for when it opens
//     actors   [{key, castle, eventId, role, unit, phase, along, p, dur, due, flagged, count, slot}]
//       role     "visitor" | "defender" | "scout"
//       unit     a sprite id of units.js
//       phase    visitors: "approach" | "wait" | "leave" | "enter" | "strike"
//                defenders and the scout: "out" | "hold" | "back"
//       along    where on the road, as a fraction of its length. Visitors:
//                0 = where the road starts, 1 = at the gate. Defenders: 0 = at
//                the gate, rising as they walk out. Both measure the same
//                road, so a defender at d stands where a visitor at 1 - d is.
//       p        0..1 through the current phase
//       dur      how many seconds the current phase lasts (> 0): p * dur seconds
//                of it are over, (1 - p) * dur are left. For bodies that keep a
//                pace of their own in seconds (moves.js); along and p alone say
//                where they are.
//       due      seconds until the visitor of this event is at the gate (its
//                hitT - t; below 0 once it is), for the visitor and for those
//                sent out against it alike: defenders can set out in time.
//       flagged  the lookout raised the alarm about this visitor
//       skipped  a visitor nobody looked at because the castle could not pay
//                (result "skipped"); false for everyone else
//       keepClearOf  festival visitors only: the event ids of the ladder
//                crews that can be on the board with it (from the scenario's
//                times, the same at every castle). moves.js keeps the
//                festival off the sites they come from.
//       count    the squad size (1 for visitors and the scout)
//       slot     0, 1, 2, ...: defenders on the board at the same moment as
//                others who stand in the same part of this castle (on the
//                wall, in the court, in the field, at the bridge) get
//                different slots, so that they can be given places of their
//                own. The lowest slot free when they appear; 0 whenever nobody
//                else is out there. Visitors have 0, but for the rams: two
//                rams on the board at once have slots of their own as well.
//       key      castle|eventId|unit, the same for the actor's whole life
//     effects  [{castle, eventId, type, p, along}], "dark" also {purse, price}
//       type     "beam" | "ring" | "burst" | "coin" | "hit" | "dark"
//       p        0..1 through the effect's EFFECT_S seconds
//       along    where on the road, in the visitor's measure: beam and ring
//                follow the visitor, burst is where it was met, coin and hit
//                are at the gate (1); null for "dark", which is at the lamp
//       purse, price   on "dark" only: the gold the castle had when the
//                visitor appeared and the gold the look would have cost;
//                purse < price is why there was no look. (`gold` in the same
//                frame can be higher: an unjudged harmless visitor pays as it
//                appears.)
//
// When things are seen, for event e at a castle with Outcome o and recorded
// answer a (a castle with no Outcome for e shows nothing for e, but see
// "unjudged" below):
//
//   t0      = e.t                      the visitor appears; the look opens
//             and all of o.goldDelta is booked (see gold). A skipped visitor
//             has no look: a "dark" effect instead, and the skip is counted.
//   answerT = t0 + a.latency_s * config.latencyScale
//             the look closes. An alarm flags the visitor and gives beam,
//             ring and an "alarm" lamp for EFFECT_S.
//   spawnT  = o.spawnT                 defenders or the scout appear at the gate
//   hitT    = t0 + travel              the visitor arrives; its damage,
//             -(o.wallDelta + o.kingDelta), lands and its coin drops.
//             travel = config.travelS[truth], HARMLESS_TRAVEL_S for benign
//             and festival.
//   statT   the result is counted:
//             skipped                                   t0
//             stopped                                   hitT (the burst)
//             late                                      spawnT (the burst)
//             missed, wrong_kind, false_alarm,
//             turned_away_festival                      max(hitT, answerT)
//
//   stopped                the defenders are in the way: burst at hitT where
//                          the two meet, the visitor is gone
//   late                   hit at hitT, the visitor strikes until spawnT, then
//                          burst
//   wrong_kind             the wrong defenders stand there, the visitor walks
//                          past them: hit at hitT
//   missed, skipped        hit at hitT (a skipped harmless visitor: as passed)
//   passed                 enter and a coin at hitT
//   false_alarm,           the visitor turns round at the defenders ("leave")
//   turned_away_festival   and walks the road back; if they are not there yet
//                          it waits at the gate ("wait") until spawnT
//
// unjudged   a visitor that sets out at a doomed castle (doomedT <= e.t, no
//            Outcome there) before the castle is out: it walks up the road
//            like at the other castles ("approach" from e.t to e.t + travel,
//            then "wait" at the gate), never flagged, with no look, no
//            defenders and no effect, and it goes with the others a tail
//            after the fall. One that would set out later is not shown. So
//            the road of a castle about to fall stays as busy as any other.
//
// A castle is out from the moment its shown kingHp reaches 0, which is when
// the last blow resolve() counted has landed: alive false, lamp "dark", and
// from then on no alarm, no new actor and no new effect (the blows landing at
// that moment are still shown). Its books are closed at that moment: whatever
// resolve() decided about visitors still on its road is counted there, and
// nothing about the castle changes afterwards. Whoever is on its road walks
// on for TAIL_S, then its board is empty.

import { CONFIG } from "./config.js";
import { COUNTERS, SCOUT, isAttack, isHarmless } from "./rules.js";

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

// Seconds a harmless visitor (benign or festival) takes to the gate.
export const HARMLESS_TRAVEL_S = 4;
// How long an actor stays after its last moment, so the eye can follow.
export const TAIL_S = 0.8;
// How long an effect lasts, and how long the lamp shows "alarm".
export const EFFECT_S = 0.8;
// How far out from the gate defenders stand, as a fraction of the road, and
// how long they take to walk there.
export const DEFENDER_REACH = 0.12;
export const DEFENDER_OUT_S = 0.6;

// The counters of rules.js as sprite ids of units.js. One actor per sprite.
export const COUNTER_UNITS = deepFreeze({
  patrol: ["patrol"],
  barricade: ["barricade"],
  brace: ["brace"],
  portcullis: ["portcullis"],
  "archers+mason": ["def_archers", "mason"],
  "shields+mason": ["shields", "mason"],
  gatekeeper: ["gatekeeper"],
  knights_sortie: ["sortie"],
  scout: ["lone_scout"],
});

// Where the defenders of each sprite stand, for `slot`: those who share a place share the numbers.
const PLACE_OF = {
  def_archers: "wall",
  mason: "wall",
  shields: "court",
  brace: "court",
  patrol: "field",
  sortie: "field",
  lone_scout: "field",
  gatekeeper: "bridge",
  barricade: "bridge",
};

// Visitors who get a slot as well: the rams, which are as wide as the gate.
const SLOTTED_VISITORS = new Set(["ram"]);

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

const finite = (x) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
// Gold is counted in whole millionths, the grain sim.js keeps it to, so the
// parts of a goldDelta add up to it exactly.
const MICRO = 1e6;
const micro = (gold) => Math.round(gold * MICRO);

const visitorUnit = (truth) => (isAttack(truth) ? truth : truth === "festival" ? "festival" : "villager");

function travelOf(event, config) {
  if (isHarmless(event.truth)) return HARMLESS_TRAVEL_S;
  const travel = isAttack(event.truth) ? config.travelS?.[event.truth] : undefined;
  if (typeof travel !== "number" || !Number.isFinite(travel)) {
    throw new Error(`event ${event.id}: no travel time for the truth label "${event.truth}"`);
  }
  return travel;
}

// How long a ladder crew may be at the wall once it is there, as far as a
// festival keeping out of its way is concerned.
const LADDER_STAY_S = 3;

// Per festival event: the ladder crews that can be on the board with it, at
// any castle, from the scenario's times alone: a festival is on the road for
// up to two walks (there and, turned away, back), a ladder crew from its
// setting out until LADDER_STAY_S after it reaches the wall. moves.js keeps
// the festival's second half off the sites those crews come from.
function laddersNearFestivals(ordered, config) {
  const ladders = ordered.filter((event) => event.truth === "ladder_crew");
  const near = new Map();
  for (const event of ordered) {
    if (event.truth !== "festival") continue;
    const end = event.t + 2 * HARMLESS_TRAVEL_S + TAIL_S;
    near.set(
      event.id,
      Object.freeze(ladders.filter((l) => l.t < end && l.t + travelOf(l, config) + LADDER_STAY_S > event.t).map((l) => l.id)),
    );
  }
  return near;
}

// A stretch of one actor's life: from..to in seconds, along going a0 -> a1.
const stretch = (phase, from, to, a0, a1) => ({ phase, from, to, a0, a1 });
const lasting = (stretches) => stretches.filter((part) => part.to > part.from);

// How far out defenders who appeared at spawnT have walked by `time`.
const reachAt = (spawnT, time) =>
  Math.min(1, Math.max(0, (time - spawnT) / DEFENDER_OUT_S)) * DEFENDER_REACH;

// What the visitor of one Outcome does, and the effects that go with it.
function visitorScript(outcome, attacker, t0, hitT, travel) {
  const spawnT = outcome.spawnT;
  const atGate = stretch("approach", t0, hitT, 0, 1);
  const hit = { type: "hit", t: hitT, along: 1 };

  switch (outcome.result) {
    case "stopped": {
      const meet = 1 - (spawnT === null ? 0 : reachAt(spawnT, hitT));
      return {
        visitor: [stretch("approach", t0, hitT, 0, meet)],
        effects: [{ type: "burst", t: hitT, along: meet }],
      };
    }
    case "late": {
      const burstT = Math.max(hitT, spawnT ?? hitT);
      return {
        visitor: [atGate, stretch("strike", hitT, burstT, 1, 1)],
        effects: [hit, { type: "burst", t: burstT, along: 1 }],
      };
    }
    case "wrong_kind":
    case "missed":
      return { visitor: [atGate, stretch("strike", hitT, hitT + TAIL_S, 1, 1)], effects: [hit] };
    case "passed":
      return {
        visitor: [atGate, stretch("enter", hitT, hitT + TAIL_S, 1, 1)],
        effects: [{ type: "coin", t: hitT, along: 1 }],
      };
    case "skipped": {
      const dark = { type: "dark", t: t0, along: null };
      return attacker
        ? { visitor: [atGate, stretch("strike", hitT, hitT + TAIL_S, 1, 1)], effects: [dark, hit] }
        : {
            visitor: [atGate, stretch("enter", hitT, hitT + TAIL_S, 1, 1)],
            effects: [dark, { type: "coin", t: hitT, along: 1 }],
          };
    }
    case "false_alarm":
    case "turned_away_festival": {
      if (spawnT === null || spawnT <= hitT) {
        const meet = 1 - (spawnT === null ? 0 : reachAt(spawnT, hitT));
        return {
          visitor: [stretch("approach", t0, hitT, 0, meet), stretch("leave", hitT, hitT + travel * meet, meet, 0)],
          effects: [],
        };
      }
      // The defenders are not there yet: held up at the gate until they are.
      return {
        visitor: [atGate, stretch("wait", hitT, spawnT, 1, 1), stretch("leave", spawnT, spawnT + travel, 1, 0)],
        effects: [],
      };
    }
    default:
      throw new Error(`event ${outcome.eventId}: unknown result "${outcome.result}"`);
  }
}

// What the defenders (or the scout) of one Outcome do.
function defenderScript(outcome, hitT) {
  const spawnT = outcome.spawnT;
  if (spawnT === null) return [];
  const result = outcome.result;
  const meets = result === "stopped" || result === "false_alarm" || result === "turned_away_festival";

  if (result === "late" || (meets && spawnT > hitT)) {
    // The visitor is already at the gate: they are in its way where they appear.
    return [stretch("hold", spawnT, spawnT + TAIL_S, 0, 0)];
  }
  if (meets) {
    const outEnd = Math.min(spawnT + DEFENDER_OUT_S, hitT);
    const reach = reachAt(spawnT, hitT);
    return [
      stretch("out", spawnT, outEnd, 0, reach),
      stretch("hold", outEnd, hitT, reach, reach),
      stretch("back", hitT, hitT + TAIL_S, reach, 0),
    ];
  }
  // Wrong counter, or a scout: out, stand there until the visitor has come
  // by, back. Nothing they do changes what the visitor does.
  const outEnd = spawnT + DEFENDER_OUT_S;
  const backT = Math.max(hitT, outEnd);
  return [
    stretch("out", spawnT, outEnd, 0, DEFENDER_REACH),
    stretch("hold", outEnd, backT, DEFENDER_REACH, DEFENDER_REACH),
    stretch("back", backT, backT + TAIL_S, DEFENDER_REACH, 0),
  ];
}

// One castle's part of the show.
function planCastle(name, outcomes, answers, eventOf, ordered, config, ladderNear = new Map()) {
  // As in sim.js: the first answer per event counts.
  const answerFor = new Map();
  for (const answer of answers ?? []) {
    if (answer && !answerFor.has(answer.event_id)) answerFor.set(answer.event_id, answer);
  }

  // The ledger: every change to the castle's numbers, at the moment it shows.
  const entries = [];
  const drafts = [];
  // The purse and the king in the order the rules decided: the purse a look
  // was refused from, and the visitor that seals the castle.
  let ruledGold = micro(config.startGold);
  let ruledKing = config.kingHp;
  let doomedT = null;
  let doomedBy = null;
  for (const outcome of outcomes) {
    const event = eventOf.get(outcome.eventId);
    if (!event) {
      throw new Error(`the round has an outcome for event ${outcome.eventId} at "${name}", which is not in the events`);
    }
    const answer = answerFor.get(event.id);
    const decision = outcome.decision;
    const looked = decision !== null && decision !== undefined;
    const t0 = event.t;
    const travel = travelOf(event, config);
    const hitT = t0 + travel;
    const spawnT = outcome.spawnT;
    // The same expressions sim.js uses for the reaction and for the look cost.
    const answerT = looked ? t0 + finite(answer?.latency_s) * config.latencyScale : null;
    const price = micro(Math.max(0, finite(answer?.cost_usd)) * config.goldPerDollar);
    const lookCost = looked ? price : 0;

    let fieldedCost = 0;
    if (spawnT !== null && looked) {
      if (decision.action === "alarm" && isAttack(answer?.kind)) {
        fieldedCost = micro(COUNTERS[answer.kind].price * decision.squad);
      } else if (decision.action === "unsure") {
        fieldedCost = micro(SCOUT.price);
      }
    }
    // Income, the festival penalty, and whatever the floor at 0 gold took off.
    const goldDelta = micro(outcome.goldDelta);
    const rest = goldDelta + lookCost + fieldedCost;
    const incomePart = Math.max(0, rest);
    const penaltyPart = Math.max(0, 0 - rest);

    const result = outcome.result;
    const stat = STAT_FOR[result] ?? null;
    // Counted when it has happened on the board and the lookout has answered.
    const statT =
      result === "skipped"
        ? t0
        : result === "stopped"
          ? hitT
          : result === "late"
            ? Math.max(hitT, spawnT ?? hitT)
            : Math.max(hitT, answerT ?? hitT);

    // t0: the rules book the whole goldDelta, and the board with them.
    entries.push({
      t: t0,
      gold: goldDelta,
      look: lookCost,
      looks: looked ? 1 : 0,
      fielded: fieldedCost,
      income: incomePart,
      penalty: penaltyPart,
      pendingIncome: incomePart,
      pendingDefenders: fieldedCost,
      pendingPenalties: statT === t0 ? 0 : penaltyPart,
      stat: statT === t0 ? stat : null,
    });
    // What is seen later takes the amount out of `pending` again.
    if (fieldedCost !== 0) entries.push({ t: Math.max(t0, spawnT), pendingDefenders: 0 - fieldedCost });
    if (incomePart !== 0) entries.push({ t: hitT, pendingIncome: 0 - incomePart });
    const damage = 0 - outcome.wallDelta - outcome.kingDelta;
    if (damage > 0) entries.push({ t: hitT, damage });
    if (statT !== t0 && (stat !== null || penaltyPart !== 0)) {
      entries.push({ t: statT, stat, pendingPenalties: 0 - penaltyPart });
    }

    // Why a skipped visitor was not looked at: the purse then, and the price.
    const refused = looked ? null : { purse: ruledGold / MICRO, price: price / MICRO };
    ruledGold += goldDelta;
    ruledKing += outcome.kingDelta;
    if (doomedT === null && ruledKing <= 0) {
      doomedT = t0;
      doomedBy = event.id;
    }

    drafts.push({ outcome, event, t0, travel, hitT, answerT, refused, alarm: looked && decision.action === "alarm" });
  }

  // By time; entries of the same moment stay in the rules' order.
  entries.sort((a, b) => a.t - b.t);

  const steps = [];
  const now = {
    gold: micro(config.startGold),
    wallHp: config.wallHp,
    kingHp: config.kingHp,
    looks: 0,
    onLooks: 0,
    onDefenders: 0,
    income: 0,
    penalties: 0,
    pendingIncome: 0,
    pendingDefenders: 0,
    pendingPenalties: 0,
    stats: { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 },
  };
  const apply = (entry) => {
    now.gold += entry.gold ?? 0;
    now.looks += entry.looks ?? 0;
    now.onLooks += entry.look ?? 0;
    now.onDefenders += entry.fielded ?? 0;
    now.income += entry.income ?? 0;
    now.penalties += entry.penalty ?? 0;
    now.pendingIncome += entry.pendingIncome ?? 0;
    now.pendingDefenders += entry.pendingDefenders ?? 0;
    now.pendingPenalties += entry.pendingPenalties ?? 0;
    if (entry.stat) now.stats[entry.stat] += 1;
    if (entry.damage !== undefined) {
      // Walls first, then the king, as in sim.js, in the order blows land.
      const toWall = Math.min(now.wallHp, entry.damage);
      const toKing = Math.min(now.kingHp, entry.damage - toWall);
      now.wallHp -= toWall;
      now.kingHp -= toKing;
    }
  };
  // One step per moment: the castle's numbers from then on.
  const record = (t) => {
    const step = { t, ...now, stats: { ...now.stats } };
    if (steps.length > 0 && steps[steps.length - 1].t === t) steps[steps.length - 1] = step;
    else steps.push(step);
  };
  let deathT = null;
  for (let i = 0; i < entries.length; i += 1) {
    apply(entries[i]);
    if (now.kingHp <= 0) {
      // The castle is out. Its books are closed here: what the rules decided
      // about visitors still on its road will not play on this board.
      deathT = entries[i].t;
      for (let rest = i + 1; rest < entries.length; rest += 1) apply(entries[rest]);
      record(deathT);
      break;
    }
    record(entries[i].t);
  }

  // What walks and flashes. From the moment the castle is out its lookout
  // raises no alarm and nobody new appears; a tail later its board is empty.
  const stillUp = (t) => deathT === null || t < deathT;
  const beats = [];
  for (const draft of drafts) {
    const { outcome, event, t0, travel, hitT, answerT } = draft;
    if (!stillUp(t0)) continue;
    const script = visitorScript(outcome, isAttack(event.truth), t0, hitT, travel);

    const alarmT = draft.alarm && (deathT === null || answerT <= deathT) ? answerT : null;
    const effects = [...script.effects];
    if (alarmT !== null) {
      effects.push({ type: "beam", t: alarmT, along: null, follow: true });
      effects.push({ type: "ring", t: alarmT, along: null, follow: true });
    }

    const counter = outcome.decision?.counter ?? null;
    const sent = counter !== null && outcome.spawnT !== null && stillUp(outcome.spawnT);
    const sprites = sent ? (COUNTER_UNITS[counter] ?? []) : [];
    const defender = sprites.length > 0 ? lasting(defenderScript(outcome, hitT)) : [];

    const beat = {
      eventId: event.id,
      unit: visitorUnit(event.truth),
      skipped: outcome.result === "skipped",
      keepClearOf: ladderNear.get(event.id) ?? null,
      t0,
      hitT,
      lookEnd: answerT,
      alarmT,
      alarmEnd: alarmT === null ? null : alarmT + EFFECT_S,
      visitor: lasting(script.visitor),
      role: counter === SCOUT.unit ? "scout" : "defender",
      count: outcome.decision?.squad ?? 1,
      sprites: defender.length > 0 ? [...sprites] : [],
      defender,
      effects: effects
        .filter((effect) => deathT === null || effect.t <= deathT)
        .map((effect) => ({
          type: effect.type,
          t: effect.t,
          to: effect.t + EFFECT_S,
          along: effect.along,
          follow: effect.follow === true,
          ...(effect.type === "dark" ? draft.refused : null),
        })),
    };

    let start = t0;
    let end = t0;
    for (const part of [...beat.visitor, ...beat.defender]) {
      start = Math.min(start, part.from);
      end = Math.max(end, part.to);
    }
    for (const effect of beat.effects) {
      start = Math.min(start, effect.t);
      end = Math.max(end, effect.to);
    }
    if (answerT !== null) {
      start = Math.min(start, answerT);
      end = Math.max(end, answerT);
    }
    if (deathT !== null) end = Math.min(end, deathT + TAIL_S);
    beat.start = start;
    beat.end = end;
    beats.push(beat);
  }

  // The visitors who set out after the one that sealed the castle and before
  // the king falls on the board. resolve() sends the castle no visitor after
  // the seal, so they have no Outcome here: nobody looks at them, nobody is
  // sent out, they cost and pay nothing. But they set out like everywhere
  // else, so they are on the road: up it, held at the gate if they get there
  // first, gone a tail after the fall like everyone on it.
  if (doomedT !== null && deathT !== null) {
    const ruled = new Set(outcomes.map((outcome) => outcome.eventId));
    for (const event of ordered) {
      if (event.t < doomedT || event.t >= deathT || ruled.has(event.id)) continue;
      const t0 = event.t;
      const hitT = t0 + travelOf(event, config);
      const end = deathT + TAIL_S;
      const visitor = lasting([stretch("approach", t0, hitT, 0, 1), stretch("wait", hitT, end, 1, 1)]);
      beats.push({
        eventId: event.id,
        unit: visitorUnit(event.truth),
        skipped: false,
        keepClearOf: ladderNear.get(event.id) ?? null,
        t0,
        hitT,
        lookEnd: null,
        alarmT: null,
        alarmEnd: null,
        visitor,
        role: "defender",
        count: 1,
        sprites: [],
        defender: [],
        effects: [],
        start: t0,
        end,
      });
    }
  }

  beats.sort((a, b) => a.start - b.start);
  // slot: the defenders of beats that are on the board at the same time and stand in the same part
  // of the castle (PLACE_OF) stand apart. Each beat takes the lowest number no beat it overlaps with
  // and shares a place with has taken yet, in the order they start: deterministic, and 0 for all but
  // the crowded moments.
  for (let b = 0; b < beats.length; b += 1) {
    const beat = beats[b];
    beat.slot = 0;
    if (beat.sprites.length === 0) continue;
    const taken = new Set();
    for (let o = 0; o < b; o += 1) {
      const other = beats[o];
      if (other.sprites.length === 0 || other.end <= beat.start) continue;
      if (other.sprites.some((sprite) => beat.sprites.some((mine) => (PLACE_OF[mine] ?? mine) === (PLACE_OF[sprite] ?? sprite)))) {
        taken.add(other.slot);
      }
    }
    while (taken.has(beat.slot)) beat.slot += 1;
  }
  // The same for the visitors who are too big to share the gate: two rams on the board at once.
  for (let b = 0; b < beats.length; b += 1) {
    const beat = beats[b];
    beat.visitorSlot = 0;
    if (!SLOTTED_VISITORS.has(beat.unit)) continue;
    const taken = new Set();
    for (let o = 0; o < b; o += 1) {
      const other = beats[o];
      if (other.unit === beat.unit && other.end > beat.start) taken.add(other.visitorSlot);
    }
    while (taken.has(beat.visitorSlot)) beat.visitorSlot += 1;
  }
  // openUntil: the latest end among this beat and all before it. frameAt walks
  // back from the last beat that has started and stops where this is passed.
  let openUntil = Number.NEGATIVE_INFINITY;
  for (const beat of beats) {
    openUntil = Math.max(openUntil, beat.end);
    beat.openUntil = openUntil;
  }

  const lastStep = steps.length > 0 ? steps[steps.length - 1].t : 0;
  const lastEnd = beats.length > 0 ? beats[beats.length - 1].openUntil : 0;
  // purse: per visitor the rules judged, while the castle stands, whether it
  // was skipped because the castle could not pay. frameAt reads the latest.
  const purse = drafts
    .filter((draft) => stillUp(draft.t0))
    .map((draft) => ({ t: draft.t0, broke: draft.outcome.result === "skipped" }));
  return { plan: { deathT, doomedT, doomedBy, steps, beats, purse }, finished: Math.max(lastStep, lastEnd) };
}

export function buildShow({ events, answersByModel, round, lookouts }, config = CONFIG) {
  // Time order; events at the same instant keep the order they came in.
  const ordered = events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.t - b.event.t || a.index - b.index)
    .map(({ event }) => event);
  const eventOf = new Map(events.map((event) => [event.id, event]));

  const waveOf = new Map();
  for (const event of ordered) {
    const arrival = event.t + travelOf(event, config);
    const entry = waveOf.get(event.wave);
    if (entry) entry.t1 = Math.max(entry.t1, arrival);
    else waveOf.set(event.wave, { wave: event.wave, t0: event.t, t1: arrival });
  }

  const castles = lookouts ? lookouts.map((lookout) => lookout.name) : Object.keys(round.castles);
  const outcomesOf = new Map(castles.map((name) => [name, []]));
  for (const outcome of round.timeline) outcomesOf.get(outcome.model)?.push(outcome);

  const plans = {};
  const ladderNear = laddersNearFestivals(ordered, config);
  let finished = 0;
  for (const name of castles) {
    if (!Object.hasOwn(round.castles, name)) throw new Error(`the lookout "${name}" has no castle in the round`);
    const planned = planCastle(name, outcomesOf.get(name), answersByModel?.[name], eventOf, ordered, config, ladderNear);
    plans[name] = planned.plan;
    finished = Math.max(finished, planned.finished);
  }

  return {
    duration: finished + 2,
    castles,
    waves: [...waveOf.values()],
    events: ordered.map((event) => ({ eventId: event.id, t: event.t, wave: event.wave, truth: event.truth })),
    start: { gold: micro(config.startGold), wallHp: config.wallHp, kingHp: config.kingHp },
    plans,
  };
}

export function eventStart(show, eventId) {
  const entry = show.events.find((candidate) => candidate.eventId === eventId);
  return entry ? entry.t : null;
}

export function waveStart(show, wave) {
  const entry = show.waves.find((candidate) => candidate.wave === wave);
  return entry ? entry.t0 : null;
}

// Index of the last item whose `key` is <= time, or -1.
function lastAtOrBefore(items, key, time) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (items[mid][key] <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

// The stretch an actor is in at `time`, or null when it is not on the board.
function stretchAt(stretches, time) {
  for (let i = 0; i < stretches.length; i += 1) {
    const part = stretches[i];
    if (time >= part.from && time < part.to) return part;
  }
  return null;
}

const progress = (part, time) => (time - part.from) / (part.to - part.from);
const alongAt = (part, p) => Math.min(1, Math.max(0, part.a0 + (part.a1 - part.a0) * p));

// Where the visitor is, or was last, or will first be.
function visitorAlong(beat, time) {
  const parts = beat.visitor;
  if (parts.length === 0) return 0;
  if (time < parts[0].from) return parts[0].a0;
  const part = stretchAt(parts, time);
  return part ? alongAt(part, progress(part, time)) : parts[parts.length - 1].a1;
}

export function frameAt(show, t) {
  const time = typeof t === "number" && Number.isFinite(t) ? t : 0;
  const started = lastAtOrBefore(show.events, "t", time);
  const frame = { t: time, wave: started < 0 ? null : show.events[started].wave, castles: {}, actors: [], effects: [] };

  for (let c = 0; c < show.castles.length; c += 1) {
    const name = show.castles[c];
    const plan = show.plans[name];
    const step = lastAtOrBefore(plan.steps, "t", time);
    const state = step < 0 ? null : plan.steps[step];
    const alive = plan.deathT === null || time < plan.deathT;
    const doomed = plan.doomedT !== null && time >= plan.doomedT;
    const judged = lastAtOrBefore(plan.purse, "t", time);
    const cannotPay = alive && judged >= 0 && plan.purse[judged].broke;

    let looking = false;
    let ringing = false;
    const beats = plan.beats;
    const last = lastAtOrBefore(beats, "start", time);
    let first = last + 1;
    while (first > 0 && beats[first - 1].openUntil > time) first -= 1;

    for (let b = first; b <= last; b += 1) {
      const beat = beats[b];
      // Over already, or cut off because the castle is out.
      if (time >= beat.end) continue;

      if (beat.lookEnd !== null && time >= beat.t0 && time < beat.lookEnd) looking = true;
      const flagged = beat.alarmT !== null && time >= beat.alarmT;
      if (flagged && time < beat.alarmEnd) ringing = true;

      const walking = stretchAt(beat.visitor, time);
      if (walking) {
        const p = progress(walking, time);
        const shown = {
          key: `${name}|${beat.eventId}|${beat.unit}`,
          castle: name,
          eventId: beat.eventId,
          role: "visitor",
          unit: beat.unit,
          phase: walking.phase,
          along: alongAt(walking, p),
          p,
          dur: walking.to - walking.from,
          due: beat.hitT - time,
          flagged,
          skipped: beat.skipped,
          count: 1,
          slot: beat.visitorSlot,
        };
        if (beat.keepClearOf !== null) shown.keepClearOf = beat.keepClearOf;
        frame.actors.push(shown);
      }

      const standing = beat.sprites.length > 0 ? stretchAt(beat.defender, time) : null;
      if (standing) {
        const p = progress(standing, time);
        const along = alongAt(standing, p);
        for (let s = 0; s < beat.sprites.length; s += 1) {
          frame.actors.push({
            key: `${name}|${beat.eventId}|${beat.sprites[s]}`,
            castle: name,
            eventId: beat.eventId,
            role: beat.role,
            unit: beat.sprites[s],
            phase: standing.phase,
            along,
            p,
            dur: standing.to - standing.from,
            due: beat.hitT - time,
            flagged: false,
            skipped: false,
            count: beat.count,
            slot: beat.slot,
          });
        }
      }

      for (let e = 0; e < beat.effects.length; e += 1) {
        const effect = beat.effects[e];
        if (time < effect.t || time >= effect.to) continue;
        const shown = {
          castle: name,
          eventId: beat.eventId,
          type: effect.type,
          p: Math.min(1, (time - effect.t) / EFFECT_S),
          along: effect.follow ? visitorAlong(beat, time) : effect.along,
        };
        if (effect.type === "dark") {
          shown.purse = effect.purse;
          shown.price = effect.price;
        }
        frame.effects.push(shown);
      }
    }

    frame.castles[name] = {
      gold: (state ? state.gold : show.start.gold) / MICRO,
      wallHp: state ? state.wallHp : show.start.wallHp,
      kingHp: state ? state.kingHp : show.start.kingHp,
      alive,
      doomed,
      doomedBy: doomed ? plan.doomedBy : null,
      lamp: !alive ? "dark" : ringing ? "alarm" : looking ? "looking" : cannotPay ? "broke" : "idle",
      cannotPay,
      stats: state
        ? { ...state.stats }
        : { stopped: 0, missed: 0, falseAlarms: 0, wrongKind: 0, skipped: 0, lateStops: 0 },
      looks: state ? state.looks : 0,
      goldOnLooks: (state ? state.onLooks : 0) / MICRO,
      goldOnDefenders: (state ? state.onDefenders : 0) / MICRO,
      income: (state ? state.income : 0) / MICRO,
      penalties: (state ? state.penalties : 0) / MICRO,
      pending: {
        income: (state ? state.pendingIncome : 0) / MICRO,
        defenders: (state ? state.pendingDefenders : 0) / MICRO,
        penalties: (state ? state.pendingPenalties : 0) / MICRO,
      },
    };
  }

  return frame;
}
