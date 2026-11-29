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
// zero never reads as zero. "$0" is an exact zero and nothing else.
export function formatMoney(dollars) {
  if (!isNumber(dollars)) return "no price recorded";
  if (dollars === 0) return "$0";
  const sign = dollars < 0 ? "-" : "";
  const [whole, fraction = ""] = digitsOf(Math.abs(dollars)).split(".");
  const leadingZeros = whole === "0" ? /^0*/.exec(fraction)[0].length : 0;
  const places = Math.max(4, leadingZeros + 2);
  return `${sign}$${whole}.${fraction.slice(0, places).padEnd(4, "0")}`;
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
