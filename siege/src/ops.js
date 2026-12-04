// The ops view: index.html?view=ops. The talk view with the board at the left
// edge and a column of three panels in the black space to its right: what is
// attacking now (now.js), the requests as they come in, and what every lookout
// is doing about them. Everything shown is the scenario's own requests and the
// recorded answers; nothing is made up. Pure, no DOM.
//
//   isOps(query)                 -> true for view=ops
//   opsFit(width, height, W, H)  -> { scale, column }: the stage's scale with
//                                   room kept for the column, and the column's
//                                   width (0: no room, the column is not shown)
//   logLine(event)               -> { id, t, ip, method, path, attack, name }
//                                   one request as a log line; `attack` and
//                                   `name` come from the scenario's own label,
//                                   which no lookout ever saw
//   logAt(events, t, n)          -> the last n requests that had come in at t,
//                                   oldest first (events sorted by t)
//   lookoutFeed(round, answersByModel, latencyScale)
//                                -> { [lookout]: Look[] } sorted by answerT
//       Look = { eventId, t, answerT, latencyS, truth, action, result }
//       answerT is when the recorded answer was back: t + latency_s * scale,
//       as anim.js and sim.js count it. A visitor the castle could not afford
//       to look at (result "skipped") is not a look.
//   lookoutAt(looks, t)          -> { waiting, answered, last }
//       waiting   requests that have come in and are not answered yet
//       answered  requests answered so far
//       last      the last answered look that was not an ordinary visitor let
//                 in, or null
//   verdictWords(look)           -> { mark, text }: what came of that look
//   renderLog(lines)             -> HTML
//   renderLookouts(rows)         -> HTML; rows: [{ label, fallen, at }]

import { CAST } from "./cast.js";
import { isAttack } from "./rules.js";
import { escapeHtml } from "./report.js";
import { formatMs } from "./format.js";
import { talkFit } from "./talk.js";

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

export const COLUMN_MIN = 340;
export const COLUMN_MAX = 620;
export const GAP = 16;

export function isOps(query) {
  return query?.get?.("view") === "ops";
}

export function opsFit(width, height, W = 960, H = 540) {
  const withColumn = talkFit(width - COLUMN_MIN - 2 * GAP, height, W, H);
  if (width - COLUMN_MIN - 2 * GAP <= 0 || withColumn * W < width * 0.4) {
    return { scale: talkFit(width, height, W, H), column: 0 };
  }
  const room = width - withColumn * W - 2 * GAP;
  return { scale: withColumn, column: Math.min(COLUMN_MAX, Math.floor(room)) };
}

// ------------------------------------------------------------------- the log

export function logLine(event) {
  const record = event?.record ?? {};
  const query = typeof record.query === "string" && record.query !== "" ? `?${record.query}` : "";
  const attack = isAttack(event?.truth);
  return {
    id: event?.id ?? event?.eventId ?? "",
    t: isNumber(event?.t) ? event.t : 0,
    ip: typeof record.source_ip === "string" ? record.source_ip : "",
    method: typeof record.method === "string" ? record.method : "",
    path: `${typeof record.path === "string" ? record.path : ""}${query}`,
    attack,
    name: attack ? CAST[event.truth].name : "",
  };
}

export function logAt(events, t, n = 12) {
  const list = events ?? [];
  let end = 0;
  while (end < list.length && list[end].t <= t) end += 1;
  return list.slice(Math.max(0, end - n), end).map(logLine);
}

// -------------------------------------------------------------- the lookouts

export function lookoutFeed(round, answersByModel, latencyScale = 1) {
  const feed = {};
  for (const name of Object.keys(answersByModel ?? {})) {
    const answers = new Map();
    for (const answer of answersByModel[name] ?? []) {
      if (answer && !answers.has(answer.event_id)) answers.set(answer.event_id, answer);
    }
    feed[name] = (round?.timeline ?? [])
      .filter((outcome) => outcome.model === name && outcome.decision !== null)
      .map((outcome) => {
        const latency = answers.get(outcome.eventId)?.latency_s;
        const latencyS = (isNumber(latency) ? latency : 0) * latencyScale;
        return {
          eventId: outcome.eventId,
          t: outcome.t,
          answerT: outcome.t + latencyS,
          latencyS,
          truth: outcome.truth,
          action: outcome.decision.action,
          result: outcome.result,
        };
      })
      .sort((a, b) => a.answerT - b.answerT);
  }
  return feed;
}

export function lookoutAt(looks, t) {
  let waiting = 0, answered = 0, last = null;
  for (const look of looks ?? []) {
    if (look.t > t) continue;
    if (look.answerT > t) { waiting += 1; continue; }
    answered += 1;
    if (look.result !== "passed") last = look; // sorted by answerT: the latest one stays
  }
  return { waiting, answered, last };
}

const RESULT_WORDS = {
  stopped: ["ok", "stopped"],
  late: ["bad", "stopped too late"],
  wrong_kind: ["bad", "wrong defence sent"],
  missed: ["bad", "let through"],
  false_alarm: ["bad", "false alarm"],
  turned_away_festival: ["bad", "turned away the sale crowd"],
};

export function verdictWords(look) {
  if (!look) return { mark: "none", text: "nothing to report yet" };
  const [mark, words] = RESULT_WORDS[look.result] ?? ["none", String(look.result)];
  const who = CAST[look.truth]?.name ?? look.truth;
  const unsure = look.action === "unsure" && look.result === "missed" ? " (unsure, one scout)" : "";
  return { mark, text: `${who}: ${words}${unsure} · ${formatMs(look.latencyS * 1000)}` };
}

// ------------------------------------------------------------------ the HTML

const clock = (t) => {
  const whole = Math.max(0, Math.floor(t));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export function renderLog(lines) {
  return (lines ?? [])
    .map((line) => {
      const tag = line.attack ? `<span class="ops-tag">${escapeHtml(line.name)}</span>` : "";
      return `<p class="ops-line${line.attack ? " attack" : ""}"><span class="ops-t">${clock(line.t)}</span>`
        + `<span class="ops-ip">${escapeHtml(line.ip)}</span>`
        + `<span class="ops-req">${escapeHtml(line.method)} ${escapeHtml(line.path)}</span>${tag}</p>`;
    })
    .join("");
}

export function renderLookouts(rows) {
  return (rows ?? [])
    .map((row) => {
      const at = row.at ?? { waiting: 0, answered: 0, last: null };
      const verdict = verdictWords(at.last);
      const state = row.fallen
        ? '<span class="ops-state fallen">castle fallen</span>'
        : at.waiting > 0
          ? `<span class="ops-state busy">judging ${at.waiting}</span>`
          : '<span class="ops-state">up to date</span>';
      return `<div class="ops-look"><p class="ops-look-head"><b>${escapeHtml(row.label)}</b>${state}</p>`
        + `<p class="ops-verdict ${verdict.mark}">${escapeHtml(verdict.text)}</p></div>`;
    })
    .join("");
}
