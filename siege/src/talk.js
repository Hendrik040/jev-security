// The talk view: index.html?view=talk, the page as it is shown in a talk,
// embedded in a slide. The bar has play and the speeds only (controls.js
// controlSet("talk")); there is no scoreboard, closing card or report. When
// the clock reaches the end, the end card below comes up over the stage.
//
//   viewOf(query)              -> "talk" | "full"
//   talkFit(width, height, W, H) -> the stage's scale: a whole multiple when
//                                 one is within a tenth of what fits, else
//                                 what fits (contain)
//   endCardRows(summary)       -> one row per castle, the winner first
//   endCardVerdict(rows)       -> one plain sentence: who held out and why
//   renderEndCard({summary})   -> HTML string
//
// Every number comes from report.js summarise(); money and time are written by
// format.js (cut, never rounded up). Every string reaches the HTML through
// report.js escapeHtml. Pure, no DOM.

import { escapeHtml } from "./report.js";
import { formatMoney, formatMs } from "./format.js";

export const TUNED_LINE = "Jev's questions were tuned on this scenario.";

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const num = (value) => (isNumber(value) ? value : 0);

export function viewOf(query) {
  return query?.get?.("view") === "talk" ? "talk" : "full";
}

export function talkFit(width, height, W = 960, H = 540) {
  const fits = Math.min(width / W, height / H);
  if (!isNumber(fits) || fits <= 0) return 1;
  const whole = Math.floor(fits);
  if (whole >= 1 && whole / fits >= 0.9) return whole;
  return fits;
}

// ------------------------------------------------------------- the end card

export function endCardRows(summary) {
  const rows = (Array.isArray(summary) ? summary : [])
    .filter((entry) => isObject(entry) && isObject(entry.game) && isObject(entry.stats) && isObject(entry.final))
    .map((entry) => {
      const { game, stats, final } = entry;
      return {
        name: entry.name,
        label: entry.label || entry.name,
        stands: final.alive === true,
        outOfGold: num(game.skipped) > 0,
        stopped: num(stats.stopped),
        attackers: num(game.attackers),
        late: num(stats.lateStops),
        letThrough: num(stats.missed) + num(stats.wrongKind) + num(game.attackersUnjudged),
        falseAlarms: num(stats.falseAlarms),
        medianS: isNumber(game.medianLatencyS) ? game.medianLatencyS : null,
        perMillionUsd: isNumber(entry.costPerMillionUsd) ? entry.costPerMillionUsd : null,
        tuned: entry.questions === "v2",
        kingHp: num(final.kingHp),
        wallHp: num(final.wallHp),
        faced: num(game.faced),
        visitors: num(game.visitors),
        skipped: num(game.skipped),
        notReached: num(game.notReached),
      };
    });
  // Standing before fallen; then the king's health, the walls, the attackers
  // stopped in time; a fallen castle that lasted longer before one that did not.
  return rows.sort(
    (a, b) =>
      Number(b.stands) - Number(a.stands) ||
      b.kingHp - a.kingHp ||
      b.wallHp - a.wallHp ||
      b.faced - a.faced ||
      b.stopped - a.stopped,
  );
}

const lowest = (rows, read) => {
  const values = rows.map(read).filter(isNumber);
  return values.length === 0 ? null : Math.min(...values);
};

export function endCardVerdict(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return "";
  const [first] = rows;
  if (!first.stands) return `No castle held out; ${first.label} lasted longest, to visitor ${first.faced} of ${first.visitors}.`;
  const fastest = first.medianS !== null && first.medianS === lowest(rows, (row) => row.medianS);
  const cheapest = first.perMillionUsd !== null && first.perMillionUsd === lowest(rows, (row) => row.perMillionUsd);
  const what = fastest && cheapest ? "the fastest and cheapest lookout" : fastest ? "the fastest lookout" : cheapest ? "the cheapest lookout" : null;
  const clauses = [];
  if (first.skipped === 0 && first.notReached === 0) clauses.push(`it could pay to look at all ${first.visitors} visitors`);
  if (first.late === 0) clauses.push("it never answered too late");
  const held = rows.filter((row) => row.stands).length > 1 ? "held out best" : "held out";
  const head = `${first.label} ${held}${what ? `, ${what}` : ""}`;
  if (clauses.length === 0) return `${head}, stopping ${first.stopped} of ${first.attackers} attackers in time.`;
  return `${head}: ${clauses.join(" and ")}.`;
}

const HEADERS = ["lookout", "castle", "stopped in time", "too late", "let through", "false alarms", "median answer", "per million looks"];

export function renderEndCard({ summary } = {}) {
  const rows = endCardRows(summary);
  const cell = (text, kind) => `<td${kind ? ` class="${kind}"` : ""}>${escapeHtml(text)}</td>`;
  const status = (row) =>
    `${row.stands ? "stands" : "fell"}${row.outOfGold ? `<span class="end-gold"> ran out of gold</span>` : ""}`;
  const body = rows
    .map((row, i) =>
      [
        `<tr class="end-row" data-stands="${row.stands ? "true" : "false"}" data-first="${i === 0 ? "true" : "false"}">`,
        cell(row.label, "end-name"),
        `<td class="end-status">${status(row)}</td>`,
        cell(`${row.stopped} of ${row.attackers}`),
        cell(row.late),
        cell(row.letThrough),
        cell(row.falseAlarms),
        cell(row.medianS === null ? "no answer" : formatMs(row.medianS * 1000)),
        cell(row.perMillionUsd === null ? "not recorded" : formatMoney(row.perMillionUsd, { places: 2 })),
        "</tr>",
      ].join(""),
    )
    .join("");
  const tuned = rows.some((row) => row.tuned) ? `<p class="end-tuned">${escapeHtml(TUNED_LINE)}</p>` : "";
  return [
    `<div class="end-card">`,
    `<h2 class="end-title">Who kept the king</h2>`,
    `<table class="end-table"><thead><tr>${HEADERS.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`,
    `<p class="end-verdict">${escapeHtml(endCardVerdict(rows))}</p>`,
    tuned,
    `</div>`,
  ].join("");
}
