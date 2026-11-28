import { test } from "node:test";
import assert from "node:assert/strict";

import { CAST, COUNTER_TEXT } from "../src/cast.js";
import { COUNTERS, KINDS, NON_ATTACKS, SCOUT, isAttack } from "../src/rules.js";

const isText = (value) => typeof value === "string" && value.trim() !== "";

test("CAST covers the eight kinds and the two harmless labels exactly, in that order", () => {
  assert.deepEqual(Object.keys(CAST), [...KINDS, ...NON_ATTACKS]);
});

test("every cast entry has the same fields and says of itself which label it is", () => {
  for (const [label, entry] of Object.entries(CAST)) {
    assert.deepEqual(Object.keys(entry), ["label", "name", "real", "family", "attack", "counter"], label);
    assert.equal(entry.label, label);
    assert.ok(isText(entry.name), `${label} has a name`);
    assert.ok(isText(entry.real), `${label} says what it really is`);
    assert.ok(isText(entry.family), `${label} has a family`);
    assert.equal(entry.attack, isAttack(label), `${label}: attack agrees with rules.js`);
  }
});

test("attackers have a counter with a name and the real measure; harmless visitors have none", () => {
  for (const kind of KINDS) {
    assert.deepEqual(Object.keys(CAST[kind].counter), ["name", "real"], kind);
    assert.ok(isText(CAST[kind].counter.name) && isText(CAST[kind].counter.real), kind);
  }
  for (const label of NON_ATTACKS) assert.equal(CAST[label].counter, null, label);
});

test("COUNTER_TEXT covers every unit rules.js can send, and the scout, and nothing else", () => {
  const units = [...KINDS.map((kind) => COUNTERS[kind].unit), SCOUT.unit];
  assert.equal(SCOUT.unit, "scout");
  assert.deepEqual(Object.keys(COUNTER_TEXT).sort(), [...units].sort());
  for (const unit of units) {
    assert.deepEqual(Object.keys(COUNTER_TEXT[unit]), ["name", "real"], unit);
    assert.ok(isText(COUNTER_TEXT[unit].name) && isText(COUNTER_TEXT[unit].real), unit);
  }
});

test("the counter the cast names for a kind is the text of the unit rules.js sends against it", () => {
  for (const kind of KINDS) assert.deepEqual(CAST[kind].counter, COUNTER_TEXT[COUNTERS[kind].unit], kind);
});

test("the texts are the design doc's cast table", () => {
  const row = (label) => [CAST[label].name, CAST[label].real, CAST[label].family, CAST[label].counter?.real ?? null];
  assert.deepEqual(row("scouts"), ["Scouts", "port scan, reconnaissance", "Probe", "block the source"]);
  assert.deepEqual(row("swarm"), ["Swarm", "flood from many sources (DDoS)", "DoS", "filter upstream"]);
  assert.deepEqual(row("ram"), ["Battering ram", "flood from one source (DoS)", "DoS", "rate-limit the source"]);
  assert.deepEqual(row("knights"), ["Knights", "password guessing (brute force)", "R2L", "lock the account"]);
  assert.deepEqual(row("ladder_crew"), ["Ladder crew", "SQL injection, web exploit", "R2L", "block and patch"]);
  assert.deepEqual(row("archers"), ["Archers", "cross-site scripting (attacks your users)", "R2L", "sanitise output"]);
  assert.deepEqual(row("impostor"), ["Impostor", "stolen login or session", "R2L", "end the session"]);
  assert.deepEqual(row("catapult"), ["Catapult", "remote code execution", "U2R", "isolate and patch"]);
  assert.deepEqual(row("benign"), ["Villager", "ordinary visitor", "Normal", null]);
  assert.deepEqual(row("festival"), ["Festival crowd", "a sale: many real shoppers at once", "Normal", null]);
});

test("names are all different, so two labels never read the same on screen", () => {
  const names = Object.values(CAST).map((entry) => entry.name);
  assert.equal(new Set(names).size, names.length);
  const counters = Object.values(COUNTER_TEXT).map((entry) => entry.name);
  assert.equal(new Set(counters).size, counters.length);
});

test("the cast cannot be edited by the page", () => {
  assert.ok(Object.isFrozen(CAST) && Object.isFrozen(CAST.scouts) && Object.isFrozen(CAST.scouts.counter));
  assert.ok(Object.isFrozen(COUNTER_TEXT) && Object.isFrozen(COUNTER_TEXT.scout));
});
