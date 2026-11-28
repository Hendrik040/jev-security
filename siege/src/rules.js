// The model judges, code decides. This file is the code: which labels exist,
// what each attacker does, what is sent against it, and the truth table that
// turns one recorded answer into orders. Everything here is a pure function.

import { CONFIG } from "./config.js";

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

// Same IDs and order as recorder/kinds.py.
export const KINDS = Object.freeze([
  "scouts",
  "swarm",
  "ram",
  "knights",
  "ladder_crew",
  "archers",
  "impostor",
  "catapult",
]);

export const NON_ATTACKS = Object.freeze(["benign", "festival"]);

// One entry per attack kind. `unit` is what the code sends, `price` its gold
// per squad, `damage` what the attacker does to the walls, then the king, if
// nothing stops it.
export const COUNTERS = deepFreeze({
  scouts: { unit: "patrol", price: 20, damage: 10 },
  swarm: { unit: "barricade", price: 40, damage: 30 },
  ram: { unit: "brace", price: 30, damage: 40 },
  knights: { unit: "portcullis", price: 30, damage: 30 },
  ladder_crew: { unit: "archers+mason", price: 50, damage: 40 },
  archers: { unit: "shields+mason", price: 50, damage: 20 },
  impostor: { unit: "gatekeeper", price: 20, damage: 20 },
  catapult: { unit: "knights_sortie", price: 80, damage: 60 },
});

// What an unsure lookout sends: one scout to look. It changes no outcome.
export const SCOUT = Object.freeze({ unit: "scout", price: 5 });

export const isAttack = (label) => Object.hasOwn(COUNTERS, label);
export const isHarmless = (label) => NON_ATTACKS.includes(label);

// Severity is a level 0-4. A language model returns a whole number; Jev's score
// is probability-weighted and so a fraction, which counts as its nearest level.
// Levels 0-1 send one squad, 2-3 two, 4 three.
export function squadFor(severity) {
  if (typeof severity !== "number" || !Number.isFinite(severity)) return 1;
  const level = Math.round(severity);
  if (level >= 4) return 3;
  if (level >= 2) return 2;
  return 1;
}

// decide(answer) -> {action: "alarm"|"unsure"|"pass"|"silent", counter, squad}
//
// "silent" means the lookout said nothing usable: the call failed, there is no
// answer, or the answer has no number. It is never read as a "no".
// `counter` is the unit to send: the counter for the kind the lookout named on
// an alarm (null if that kind has none), the scout when unsure, else null.
export function decide(answer, thresholds = CONFIG.thresholds) {
  const silent = { action: "silent", counter: null, squad: 1 };
  if (!answer || answer.ok !== true) return silent;
  const hostile = answer.hostile;
  if (typeof hostile !== "number" || !Number.isFinite(hostile)) return silent;

  // The choice has no "none" option, so it always names a kind. The companion
  // noul any_attack says whether the request shows an attack at all; when it
  // plainly says no, the named kind is a forced pick and nobody acts on it:
  // the alarm becomes one scout. A missing companion leaves the choice alone.
  const anyAttack = answer.any_attack;
  const forcedPick = typeof anyAttack === "number" && Number.isFinite(anyAttack) && anyAttack < thresholds.unsure;

  if (hostile >= thresholds.alarm && !forcedPick) {
    const counter = isAttack(answer.kind) ? COUNTERS[answer.kind].unit : null;
    return { action: "alarm", counter, squad: squadFor(answer.severity) };
  }
  if (hostile >= thresholds.unsure) {
    return { action: "unsure", counter: SCOUT.unit, squad: 1 };
  }
  return { action: "pass", counter: null, squad: 1 };
}
