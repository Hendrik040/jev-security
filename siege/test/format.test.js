import { test } from "node:test";
import assert from "node:assert/strict";

import { formatGold, formatGoldHundredths, formatMoney } from "../src/format.js";
import { formatGold as panelGold } from "../src/panel.js";

test("gold has one whole-gold writer, and the scoreboard uses it", () => {
  assert.equal(panelGold, formatGold);
  assert.equal(formatGold(1863.975), "1863");
  assert.equal(formatGold(6019.69625), "6019");
  assert.equal(formatGold(6.325), "6");
  assert.equal(formatGold(35.5375), "35");
  assert.equal(formatGold(0.325), "under 1");
  assert.equal(formatGold(0), "0");
});

test("gold to the hundredth is cut, never rounded up", () => {
  assert.equal(formatGoldHundredths(21.7875), "21.78");
  assert.equal(formatGoldHundredths(0.001743 * 12500), "21.78");
  assert.equal(formatGoldHundredths(6.325), "6.32");
  assert.equal(formatGoldHundredths(1863.975), "1863.97");
  assert.equal(formatGoldHundredths(6019.69625), "6019.69");
  // A cut that the binary fraction would push one hundredth too low.
  assert.equal(formatGoldHundredths(1.15), "1.15");
  assert.equal(formatGoldHundredths(21.7), "21.70");
  assert.equal(formatGoldHundredths(40), "40");
  assert.equal(formatGoldHundredths(0), "0");
});

test("a gold change is cut toward zero, and a small one is never written as zero", () => {
  assert.equal(formatGoldHundredths(-21.7875), "-21.78");
  assert.equal(formatGoldHundredths(-101.25), "-101.25");
  assert.equal(formatGoldHundredths(0.004), "under 0.01");
  assert.equal(formatGoldHundredths(-0.004), "under 0.01 lost");
  assert.equal(formatGoldHundredths(null), "not known");
});

test("money to the cent for large sums is cut, never rounded up", () => {
  assert.equal(formatMoney(1743.009, { places: 2 }), "$1743.00");
  assert.equal(formatMoney(17.999, { places: 2 }), "$17.99");
  assert.equal(formatMoney(0.00008765, { places: 2 }), "$0.000087");
  assert.equal(formatMoney(0.0042), "$0.0042");
});
