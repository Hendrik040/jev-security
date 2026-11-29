// One way to write money and time, shared by the scoreboard (panel.js) and
// the closing card (report.js), so the same recorded number never appears with
// two different last digits. Cut, never rounded up. Pure, no DOM.

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const tidy = (x, places) => {
  const scale = 10 ** places;
  return Math.round(x * scale) / scale;
};

// A number's digits as JSON writes them, without an exponent: 8.765e-05 is
// "0.00008765". These are the recorded digits; (0.0042).toFixed(20) would be
// the binary fraction behind them, 0.00419999..., and cutting that shows 41.
function digitsOf(x) {
  const short = String(x);
  const parts = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(short);
  if (!parts) return short;
  const [, lead, rest = "", exponent] = parts;
  const shift = Number(exponent);
  if (shift < 0) return `0.${"0".repeat(-shift - 1)}${lead}${rest}`;
  return `${lead}${rest}${"0".repeat(Math.max(0, shift - rest.length))}`;
}

// "$0.0042": four decimals, cut and never rounded up. A cost smaller than that
// keeps its first two digits that are not zero, so a recorded cost that is not
// zero never reads as zero. "$0" is an exact zero and nothing else. A large
// sum (per million looks) can ask for fewer places: {places: 2} is "$1743.00".
export function formatMoney(dollars, { places: least = 4 } = {}) {
  if (!isNumber(dollars)) return "no price recorded";
  if (dollars === 0) return "$0";
  const sign = dollars < 0 ? "-" : "";
  const [whole, fraction = ""] = digitsOf(Math.abs(dollars)).split(".");
  const leadingZeros = whole === "0" ? /^0*/.exec(fraction)[0].length : 0;
  const places = Math.max(least, leadingZeros + 2);
  return `${sign}$${whole}.${fraction.slice(0, places).padEnd(least, "0")}`;
}

// Whole gold, cut: the scoreboard, the plates and the closing card. A purse
// with less than one gold in it is not shown as empty.
export function formatGold(gold) {
  if (!isNumber(gold)) return "not known";
  if (gold <= 0) return "0";
  if (gold < 1) return "under 1";
  return String(Math.floor(tidy(gold, 6)));
}

// Gold to the hundredth, cut toward zero: what one look or one visitor cost
// in the report. "21.78" for 21.7875, "40" for a whole price, "21.70" with its
// zero kept. A change that is not zero is never written as zero.
export function formatGoldHundredths(gold) {
  if (!isNumber(gold)) return "not known";
  if (gold === 0) return "0";
  const sign = gold < 0 ? "-" : "";
  // The millionth takes off what the binary fraction adds (1.15 * 100 is 114.99999999999999).
  const hundredths = Math.floor(tidy(Math.abs(gold) * 100, 6));
  if (hundredths === 0) return gold > 0 ? "under 0.01" : "under 0.01 lost";
  const whole = Math.floor(hundredths / 100);
  const part = hundredths % 100;
  return part === 0 ? `${sign}${whole}` : `${sign}${whole}.${String(part).padStart(2, "0")}`;
}

// "315 ms" below a second, "2.42 s" from there: cut, never rounded up.
// Recorded latencies are whole milliseconds; the millionth takes off what
// turning seconds into ms adds (1.001 * 1000 is 1000.9999999999999).
export function formatMs(ms) {
  if (!isNumber(ms) || ms < 0) return "no answer";
  const exact = tidy(ms, 6);
  if (exact === 0) return "0 ms";
  if (exact < 1) return "under 1 ms";
  if (exact < 1000) return `${Math.floor(exact)} ms`;
  const hundredths = Math.floor(exact / 10);
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")} s`;
}
