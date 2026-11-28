// The cast, as words. rules.js knows the labels and what is sent against
// each; this file says what the audience reads for them: the castle name, the
// real attack it stands for, the paper's family, and the real-world measure
// behind each counter. The texts are the "The cast" table of the design doc
// (docs/superpowers/specs/2026-11-27-siege-design.md). Pure data, no drawing.
//
//   CAST[label]        = { label, name, real, family, attack, counter }
//                        counter: { name, real } for the eight attack kinds,
//                        null for the two harmless labels
//   COUNTER_TEXT[unit] = { name, real }, keyed by the unit names rules.js
//                        sends: COUNTERS[kind].unit and SCOUT.unit

import { COUNTERS, KINDS, NON_ATTACKS, SCOUT } from "./rules.js";

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

// `name` is what stands in the way on the board, `real` what the shop's code
// would do. Names differ from every attacker's name: the archers on the wall
// are not the archers shooting over it, the lone scout is not the scouts.
export const COUNTER_TEXT = deepFreeze({
  patrol: { name: "Patrol", real: "block the source" },
  barricade: { name: "Barricade", real: "filter upstream" },
  brace: { name: "Gate brace", real: "rate-limit the source" },
  portcullis: { name: "Portcullis", real: "lock the account" },
  "archers+mason": { name: "Wall archers and mason", real: "block and patch" },
  "shields+mason": { name: "Shield-bearers and mason", real: "sanitise output" },
  gatekeeper: { name: "Gatekeeper", real: "end the session" },
  knights_sortie: { name: "Sortie and mason", real: "isolate and patch" },
  // What an unsure lookout sends. It stops nobody.
  [SCOUT.unit]: { name: "Lone scout", real: "look again, block nothing" },
});

// `family` is the paper's class for the attack (NSL-KDD: Probe, DoS, R2L,
// U2R); the paper calls harmless flows Normal.
const WORDS = {
  scouts: { name: "Scouts", real: "port scan, reconnaissance", family: "Probe" },
  swarm: { name: "Swarm", real: "flood from many sources (DDoS)", family: "DoS" },
  ram: { name: "Battering ram", real: "flood from one source (DoS)", family: "DoS" },
  knights: { name: "Knights", real: "password guessing (brute force)", family: "R2L" },
  ladder_crew: { name: "Ladder crew", real: "SQL injection, web exploit", family: "R2L" },
  archers: { name: "Archers", real: "cross-site scripting (attacks your users)", family: "R2L" },
  impostor: { name: "Impostor", real: "stolen login or session", family: "R2L" },
  catapult: { name: "Catapult", real: "remote code execution", family: "U2R" },
  benign: { name: "Villager", real: "ordinary visitor", family: "Normal" },
  festival: { name: "Festival crowd", real: "a sale: many real shoppers at once", family: "Normal" },
};

const entry = (label, attack) => ({
  label,
  name: WORDS[label].name,
  real: WORDS[label].real,
  family: WORDS[label].family,
  attack,
  counter: attack ? { ...COUNTER_TEXT[COUNTERS[label].unit] } : null,
});

export const CAST = deepFreeze(
  Object.fromEntries([
    ...KINDS.map((kind) => [kind, entry(kind, true)]),
    ...NON_ATTACKS.map((label) => [label, entry(label, false)]),
  ]),
);
