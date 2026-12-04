import { test } from "node:test";
import assert from "node:assert/strict";
import { attackNow, nowWords, HOLD_S } from "../src/now.js";

const events = [
  { eventId: "a", t: 1, truth: "benign", wave: 1 },
  { eventId: "b", t: 2, truth: "ladder_crew", wave: 1 },
  { eventId: "c", t: 3, truth: "festival", wave: 1 },
  { eventId: "d", t: 20, truth: "swarm", wave: 2 },
];

test("nothing before the first attacker", () => {
  assert.equal(attackNow(events, 1.5), null);
});

test("the last attacker that started, fresh for a while, then kept but no longer fresh", () => {
  assert.deepEqual(attackNow(events, 2), { event: events[1], fresh: true });
  assert.equal(attackNow(events, 3).event.eventId, "b"); // a harmless visitor does not replace it
  assert.equal(attackNow(events, 2 + HOLD_S).fresh, true);
  assert.equal(attackNow(events, 2 + HOLD_S + 0.1).fresh, false);
  assert.equal(attackNow(events, 21).event.eventId, "d");
});

test("the words come from the cast", () => {
  assert.deepEqual(nowWords(events[1]), { name: "Ladder crew", real: "SQL injection, web exploit", family: "R2L", wave: 1 });
});
