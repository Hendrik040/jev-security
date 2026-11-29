// The scoreboard: one row per castle, the small plate over each castle, and
// the head of the drawer the report opens in.
//
// The frame is the truth for "so far". Whatever anim.js frameAt() already
// carries for a castle is taken from the frame as it is; this file adds only
// the three things a frame does not have (dollars spent on looking, the median
// answer time, festival crowds turned away), worked out from the recording
// and the resolved round for the visitors the frame has shown. It decides
// nothing and simulates nothing.
//
//   scoreModel(frame, loaded, {latencyScale, config, round}) -> {wave, latencyScale, rows}
//   renderScoreboard(model, {selected, round})               -> string (one <table>)
//   renderNameplate(row)                                     -> string (one <div>)
//   mountScoreboard(element)                                 -> {update(model, options)}
//   renderDrawerHead(report)                                 -> string (one <div>)
//   mountDrawer(element, {onClose, config})                  -> {open(report), close(), isOpen(), destroy()}
//   formatMoney(dollars), formatMs(ms), formatGold(gold)     -> string
//
//   frame    what frameAt(show, t) returned
//   loaded   what load.js loadRound()/buildRound() returned
//   latencyScale, config, round
//            the dial, the config and the resolved round the show was built
//            with. They default to config.latencyScale, CONFIG and
//            loaded.round; pass them when the page has resolved the round
//            again (the speed dial), as with report.js reportFor().
//
//   row = {
//     name, modelId, fixture, badge   the lookout, from loaded.lookouts. A
//                        lookout that is not plainly a recording
//                        (fixture: false) is badged "fixture, not a model".
//     alive              frame.castles[name].alive
//     fell               null while the king lives. After: {eventId, truth,
//                        wave, t} of the visitor the frame names as doomedBy,
//                        the one that took his last hit point; truth, wave and
//                        t (when it appeared) are that event's in the scenario.
//     kingHp, wallHp, gold            frame.castles[name]
//     kingMax, wallMax, goldStart     config.kingHp, config.wallHp, config.startGold
//     stopped, wrongKind, missed, falseAlarms, skipped
//                        frame.castles[name].stats, same names
//     late               frame.castles[name].stats.lateStops
//     looks              frame.castles[name].looks: looks paid for so far
//     lamp               frame.castles[name].lamp
//     festivalTurnedAway computed here: outcomes of the round with the result
//                        "turned_away_festival" that the board has counted by
//                        frame.t. They are part of falseAlarms, and counted at
//                        the same moment anim.js counts those (see below).
//     unpricedLooks      computed here: of the looks so far, the answered ones
//                        whose recording has no cost_usd. At the end of a
//                        castle that looked at everyone this is the lookout's
//                        unpricedLooks of load.js.
//     spendDollars       computed here: the recorded cost_usd of the looks so
//                        far, added up, failed calls with a recorded cost
//                        included (what report.js calls game.paidUsd). 0 while
//                        no look has been made; null when looks were made and
//                        none of them has a recorded cost.
//     medianLatencyMs    computed here: the median recorded latency_s of the
//                        answered looks so far, times 1000. The recorded
//                        number, not multiplied by the speed dial. null while
//                        there is no answered look.
//   }
//
// "So far" for the three computed numbers: a look is made when its visitor
// appears (event.t <= frame.t), which is when the frame counts it in `looks`.
// A castle that is out has its books closed (anim.js): all its numbers are
// final, and they do not change at any later frame.
//
// The columns: who, how the castle stands (king, walls, gold), what the
// lookout is like (median answer time, spent on looking), then what happened.
// A window too narrow for the table cuts it off on the right, so the two
// numbers the talk is about stand before the counts.
//
// Nothing here touches a DOM except mountScoreboard().update(), which only
// sets innerHTML on the element it was given, and mountDrawer(), which works
// in the element it was given. Every string from a scenario or a recording
// goes through report.js escapeHtml() on its way into HTML.

import { CONFIG } from "./config.js";
import { HARMLESS_TRAVEL_S } from "./anim.js";
import { RESULTS, SECTIONS, escapeHtml, renderReport } from "./report.js";

const FIXTURE_BADGE = "fixture, not a model";

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const finite = (x) => (isNumber(x) ? x : 0);
const tidy = (x, places) => {
  const scale = 10 ** places;
  return Math.round(x * scale) / scale;
};

function medianOf(numbers) {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

// ------------------------------------------------------------------ the round

// Per castle, the visitors it faced in the order the rules took them, each
// with what the recording says about the look. Built once per resolved round.
const prepared = new WeakMap();

function prepare(loaded, round) {
  const known = isObject(round) ? prepared.get(round) : undefined;
  if (known && known.loaded === loaded) return known;

  const eventOf = new Map();
  for (const event of Array.isArray(loaded?.events) ? loaded.events : []) {
    if (isObject(event) && !eventOf.has(event.id)) eventOf.set(event.id, event);
  }

  const facedOf = new Map();
  for (const lookout of Array.isArray(loaded?.lookouts) ? loaded.lookouts : []) {
    // As in sim.js and anim.js: the first answer to an event is the one read.
    const answerFor = new Map();
    const answers = loaded?.answersByModel?.[lookout.name];
    for (const answer of Array.isArray(answers) ? answers : []) {
      if (isObject(answer) && !answerFor.has(answer.event_id)) answerFor.set(answer.event_id, answer);
    }
    facedOf.set(lookout.name, { answerFor, faced: [], memo: null });
  }

  // The timeline is in time order, so each castle's list is too.
  for (const outcome of Array.isArray(round?.timeline) ? round.timeline : []) {
    const castle = isObject(outcome) ? facedOf.get(outcome.model) : undefined;
    if (!castle) continue;
    const answer = castle.answerFor.get(outcome.eventId);
    const looked = isObject(outcome.decision);
    castle.faced.push({
      t0: outcome.t,
      looked,
      answered: looked && answer?.ok === true,
      costUsd: looked && isNumber(answer?.cost_usd) ? answer.cost_usd : null,
      latencyS: looked && isNumber(answer?.latency_s) ? answer.latency_s : null,
      festivalTurnedAway: outcome.result === "turned_away_festival",
    });
  }

  const made = { loaded, eventOf, facedOf };
  if (isObject(round)) prepared.set(round, made);
  return made;
}

// The numbers that depend only on how many visitors have appeared.
function looksSoFar(castle, shown) {
  if (castle.memo !== null && castle.memo.shown === shown) return castle.memo;
  let made = 0;
  let priced = 0;
  let unpriced = 0;
  let dollars = 0;
  const latencies = [];
  for (let i = 0; i < shown; i += 1) {
    const entry = castle.faced[i];
    if (!entry.looked) continue;
    made += 1;
    if (entry.costUsd !== null) {
      priced += 1;
      dollars += entry.costUsd;
    } else if (entry.answered) {
      // As load.js counts them: answered, and the recording has no cost.
      unpriced += 1;
    }
    if (entry.answered && entry.latencyS !== null) latencies.push(entry.latencyS);
  }
  const median = medianOf(latencies);
  castle.memo = {
    shown,
    unpricedLooks: unpriced,
    // Nothing looked at, nothing spent: an exact zero. Looks without a single
    // recorded cost have no sum to show.
    spendDollars: made === 0 ? 0 : priced === 0 ? null : tidy(dollars, 12),
    medianLatencyMs: median === null ? null : tidy(median * 1000, 6),
  };
  return castle.memo;
}

export function scoreModel(frame, loaded, { latencyScale, config = CONFIG, round = loaded?.round } = {}) {
  const scale = isNumber(latencyScale) ? latencyScale : isNumber(config?.latencyScale) ? config.latencyScale : 1;
  const time = finite(frame?.t);
  const { eventOf, facedOf } = prepare(loaded, round);

  const rows = (Array.isArray(loaded?.lookouts) ? loaded.lookouts : []).map((lookout) => {
    const shownCastle = frame?.castles?.[lookout.name];
    if (!isObject(shownCastle)) throw new Error(`the frame has no castle for the lookout "${lookout.name}"`);
    const castle = facedOf.get(lookout.name);

    // Visitors that have appeared by this frame.
    let shown = 0;
    while (shown < castle.faced.length && castle.faced[shown].t0 <= time) shown += 1;
    const sofar = looksSoFar(castle, shown);

    // anim.js counts a false alarm when the visitor is at the gate and the
    // lookout has answered: statT = max(t0 + travel, t0 + latency * dial).
    // A castle that is out has had everything counted.
    let festivalTurnedAway = 0;
    for (let i = 0; i < shown; i += 1) {
      const entry = castle.faced[i];
      if (!entry.festivalTurnedAway) continue;
      const countedAt = Math.max(entry.t0 + HARMLESS_TRAVEL_S, entry.t0 + finite(entry.latencyS) * scale);
      if (shownCastle.alive === false || countedAt <= time) festivalTurnedAway += 1;
    }

    const alive = shownCastle.alive !== false;
    let fell = null;
    if (!alive) {
      const last = eventOf.get(shownCastle.doomedBy);
      fell = {
        eventId: shownCastle.doomedBy ?? null,
        truth: last?.truth ?? null,
        wave: last?.wave ?? null,
        t: last?.t ?? null,
      };
    }

    // Shown as a recording only when it plainly is not a fixture.
    const fixture = lookout.fixture !== false;
    const stats = isObject(shownCastle.stats) ? shownCastle.stats : {};
    return {
      name: typeof lookout.name === "string" ? lookout.name : "",
      modelId: typeof lookout.modelId === "string" ? lookout.modelId : null,
      badge: fixture ? FIXTURE_BADGE : isText(lookout.badge) ? lookout.badge : "recorded, date unknown",
      fixture,
      alive,
      fell,
      kingHp: shownCastle.kingHp,
      kingMax: config.kingHp,
      wallHp: shownCastle.wallHp,
      wallMax: config.wallHp,
      gold: shownCastle.gold,
      goldStart: config.startGold,
      stopped: finite(stats.stopped),
      late: finite(stats.lateStops),
      wrongKind: finite(stats.wrongKind),
      missed: finite(stats.missed),
      falseAlarms: finite(stats.falseAlarms),
      festivalTurnedAway,
      skipped: finite(stats.skipped),
      looks: finite(shownCastle.looks),
      unpricedLooks: sofar.unpricedLooks,
      spendDollars: sofar.spendDollars,
      medianLatencyMs: sofar.medianLatencyMs,
      lamp: shownCastle.lamp,
    };
  });

  return { wave: frame?.wave ?? null, latencyScale: scale, rows };
}

// ----------------------------------------------------------------- formatting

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

// Whole gold, cut. A purse with less than one gold in it is not shown as empty.
export function formatGold(gold) {
  if (!isNumber(gold)) return "not known";
  if (gold <= 0) return "0";
  if (gold < 1) return "under 1";
  return String(Math.floor(tidy(gold, 6)));
}

// A meter's width in whole percent, cut. Never empty while something is left,
// never past the end (gold can grow above the purse the castle started with).
function percentOf(value, full) {
  if (!isNumber(value) || !isNumber(full) || value <= 0 || full <= 0) return 0;
  return Math.min(100, Math.max(1, Math.floor(tidy((value * 100) / full, 9))));
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const shownNumber = (value) => (isNumber(value) ? String(value) : "not known");

// -------------------------------------------------------------------- markup

// The lamp's four states, in the order of the key, each with its word.
const LAMP_WORDS = [
  ["idle", "quiet"],
  ["looking", "looking"],
  ["alarm", "alarm"],
  ["dark", "king fell"],
];
const LAMPS = new Map(LAMP_WORDS);
const lampOf = (row) => (LAMPS.has(row?.lamp) ? row.lamp : "idle");

// Attributes are written here with values this file chose or escaped.
const attr = (name, value) => (value === null || value === undefined || value === false ? "" : ` ${name}="${escapeHtml(value)}"`);
const span = (className, text) => `<span class="${className}">${escapeHtml(text)}</span>`;

// "king fell", and when the frame names the visitor that took the last hit
// point: in which wave and to what, in words a room reads at once. The words
// are the cast's names (cast.js) in lower case, with their article.
const OUT_REASON = "king fell";
const FELL_TO = Object.freeze({
  scouts: "to scouts",
  swarm: "to a swarm",
  ram: "to a battering ram",
  knights: "to knights",
  ladder_crew: "to a ladder crew",
  archers: "to archers",
  impostor: "to an impostor",
  catapult: "to a catapult",
});

// The line under a fallen castle's name: the sentence, then the visitor's id
// in a span of its own. Without a visitor it is "king fell" and no more.
function fellLine(fell) {
  const known = isObject(fell) && isText(fell.eventId);
  const wave = known && fell.wave !== null && fell.wave !== undefined ? ` in wave ${fell.wave}` : "";
  const to = known && typeof fell.truth === "string" && Object.hasOwn(FELL_TO, fell.truth) ? ` ${FELL_TO[fell.truth]}` : "";
  return (
    `<span class="sb-out">${escapeHtml(`${OUT_REASON}${wave}${to}`)}` +
    `${known ? ` ${span("sb-out-at", `visitor ${fell.eventId}`)}` : ""}</span>`
  );
}

const COLUMNS = [
  ["lookout", "sb-h-lookout"],
  ["king", "sb-h-num"],
  ["walls", "sb-h-num"],
  ["gold", "sb-h-num"],
  ["median answer time", "sb-h-num"],
  ["spent on looking", "sb-h-num"],
  ["stopped", "sb-h-num"],
  ["too late", "sb-h-num"],
  ["wrong unit sent", "sb-h-num"],
  ["got through", "sb-h-num"],
  ["false alarms", "sb-h-num"],
  ["could not afford a look", "sb-h-num"],
];

const meter = (prefix, what, value, full, label) =>
  `<span class="${prefix}-meter" data-meter="${what}" role="img"${attr("aria-label", label)}>` +
  `<span class="${prefix}-fill" style="width:${percentOf(value, full)}%"></span></span>`;

// A cell with a level: "220 of 300" and its meter.
const levelCell = (what, value, full) =>
  `<td class="sb-num sb-level">${span("sb-val", shownNumber(value))} ${span("sb-of", `of ${shownNumber(full)}`)}` +
  `${meter("sb", what, value, full, `${what} ${shownNumber(value)} of ${shownNumber(full)}`)}</td>`;

// A cell with a count. A zero is marked so the eye can skip it.
const countCell = (value, note = null) =>
  `<td class="sb-num sb-count"${attr("data-zero", value === 0 ? "1" : null)}>${span("sb-val", shownNumber(value))}` +
  `${note === null ? "" : ` ${span("sb-note", note)}`}</td>`;

function scoreRow(row, selected) {
  const out = row.alive === false;
  const festival = isNumber(row.festivalTurnedAway) && row.festivalTurnedAway > 0
    ? `${row.festivalTurnedAway} ${row.festivalTurnedAway === 1 ? "was" : "were"} the festival crowd`
    : null;
  const unpriced = isNumber(row.unpricedLooks) && row.unpricedLooks > 0
    ? `${plural(row.unpricedLooks, "look", "looks")} without a recorded price`
    : null;

  return (
    `<tr class="sb-row"${attr("data-lookout", row.name)}${attr("data-fixture", row.fixture !== false ? "true" : "false")}` +
    `${attr("data-lamp", lampOf(row))}${attr("data-out", out ? "1" : null)}${attr("data-selected", selected ? "1" : null)}>` +
    `<th scope="row" class="sb-lookout">` +
    `<span class="sb-lamp"${attr("data-lamp", lampOf(row))} role="img"${attr("aria-label", LAMPS.get(lampOf(row)))}></span>` +
    `${span("sb-name", row.name)} ` +
    `${row.modelId === null || row.modelId === undefined ? "" : `${span("sb-model", row.modelId)} `}` +
    `<span class="sb-badge"${attr("data-fixture", row.fixture !== false ? "true" : "false")}>${escapeHtml(row.badge)}</span>` +
    `${out ? ` ${fellLine(row.fell)}` : ""}` +
    `</th>` +
    levelCell("king", row.kingHp, row.kingMax) +
    levelCell("walls", row.wallHp, row.wallMax) +
    `<td class="sb-num sb-gold">${span("sb-val", formatGold(row.gold))}` +
    `${meter("sb", "gold", row.gold, row.goldStart, `gold ${formatGold(row.gold)}`)}</td>` +
    `<td class="sb-num sb-time"${attr("data-words", isNumber(row.medianLatencyMs) && row.medianLatencyMs >= 0 ? null : "1")}>` +
    `${span("sb-val", formatMs(row.medianLatencyMs))}</td>` +
    `<td class="sb-num sb-money"${attr("data-words", isNumber(row.spendDollars) ? null : "1")}>` +
    `${span("sb-val", formatMoney(row.spendDollars))} ` +
    `${span("sb-note", plural(finite(row.looks), "look", "looks"))}` +
    `${unpriced === null ? "" : ` ${span("sb-note sb-unpriced", unpriced)}`}</td>` +
    countCell(row.stopped) +
    countCell(row.late) +
    countCell(row.wrongKind) +
    countCell(row.missed) +
    countCell(row.falseAlarms, festival) +
    countCell(row.skipped) +
    `</tr>`
  );
}

// What the square beside a name shows, one word per state.
const lampKey = () =>
  `<span class="sb-key">` +
  LAMP_WORDS.map(([lamp, word]) => `<span class="sb-key-item"><span class="sb-key-lamp" data-lamp="${lamp}"></span>${word}</span>`).join(" ") +
  `</span>`;

// One <table>. `selected` is the name of the lookout whose row is picked.
// `round` is the page's note on what is playing, such as "round fixture,
// 2026-11-27, our own test set"; it stands at the end of the caption.
export function renderScoreboard(model, { selected = null, round = null } = {}) {
  const rows = Array.isArray(model?.rows) ? model.rows : [];
  const wave = model?.wave ?? null;
  const dial = isNumber(model?.latencyScale) && model.latencyScale !== 1 ? model.latencyScale : null;
  return (
    `<table class="sb"${attr("data-wave", wave)}>` +
    `<caption class="sb-caption">` +
    `${span("sb-wave", wave === null ? "before the first wave" : `wave ${wave}`)} ` +
    `${span("sb-sofar", "counted from what the board has shown so far")}` +
    `${dial === null ? "" : ` ${span("sb-dial", `answer times are as recorded; the stage plays them ${dial} times as long`)}`}` +
    ` ${lampKey()}` +
    `${isText(round) ? ` ${span("sb-round", round)}` : ""}` +
    `</caption>` +
    `<thead><tr>${COLUMNS.map(([label, className]) => `<th scope="col" class="sb-h ${className}">${label}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.map((row) => scoreRow(row, selected !== null && row.name === selected)).join("")}</tbody>` +
    `</table>`
  );
}

// The plate over a castle on the stage: who the lookout is and three meters.
export function renderNameplate(row) {
  const out = row?.alive === false;
  const level = (what, value, full, said) =>
    `<span class="np-level">${span("np-label", what)}${meter("np", what, value, full, `${what} ${said}`)}</span>`;
  return (
    `<div class="np"${attr("data-lookout", row.name)}${attr("data-fixture", row.fixture !== false ? "true" : "false")}` +
    `${attr("data-lamp", lampOf(row))}${attr("data-out", out ? "1" : null)}>` +
    `<div class="np-who">${span("np-name", row.name)} ` +
    `<span class="np-badge"${attr("data-fixture", row.fixture !== false ? "true" : "false")}>${escapeHtml(row.badge)}</span>` +
    `${out ? ` ${span("np-out", OUT_REASON)}` : ""}</div>` +
    `<div class="np-meters">` +
    level("king", row.kingHp, row.kingMax, `${shownNumber(row.kingHp)} of ${shownNumber(row.kingMax)}`) +
    level("walls", row.wallHp, row.wallMax, `${shownNumber(row.wallHp)} of ${shownNumber(row.wallMax)}`) +
    level("gold", row.gold, row.goldStart, formatGold(row.gold)) +
    `</div></div>`
  );
}

// ------------------------------------------------------------------- the DOM

// Keeps one element showing the scoreboard. update() writes the element only
// when the table it would write differs from the one it wrote last, so calling
// it every frame costs a string compare. Returns whether it wrote.
export function mountScoreboard(element) {
  let shown = null;
  return {
    update(model, options) {
      const html = renderScoreboard(model, options);
      if (html === shown) return false;
      element.innerHTML = html;
      shown = html;
      return true;
    },
  };
}

// ---------------------------------------------------------------- the drawer

// The five steps of the report (report.js SECTIONS), each with the word its
// jump button carries.
const JUMP_WORDS = Object.freeze({ seen: "seen", cards: "questions", code: "code", table: "table", happened: "result" });

// The drawer's head, which stays in view while the report scrolls under it:
// a button for each step of the report, the button that closes the drawer, and
// under them what came of it, so that the result is read before the reasons.
// The sentence is the report's own (report.happened.sentence).
export function renderDrawerHead(report) {
  const happened = isObject(report?.happened) ? report.happened : null;
  const sentence = isText(happened?.sentence) ? happened.sentence : null;
  const result = happened === null || happened.result === null || happened.result === undefined
    ? "none"
    : RESULTS.includes(happened.result) ? happened.result : "other";
  return (
    `<div class="board-drawer-head">` +
    `<div class="drawer-jumps" role="group" aria-label="steps of the report">` +
    SECTIONS.map(
      (section, index) =>
        `<button type="button" class="drawer-jump"${attr("data-jump", section)}>` +
        `<span class="drawer-step">${index + 1}</span>${escapeHtml(JUMP_WORDS[section] ?? section)}</button>`,
    ).join("") +
    `</div>` +
    `<button type="button" class="drawer-close">close</button>` +
    `${sentence === null ? "" : `<p class="drawer-result"${attr("data-result", result)}>${escapeHtml(sentence)}</p>`}` +
    `</div>`
  );
}

// The report drawer in `element` (the page's .board-drawer).
//
//   onClose()   the close button or the escape key closed the drawer
//   config      the config the round is played by: its two thresholds become
//               the marks on the noul bar (--line-unsure, --line-alarm)
//
//   open(report)   show this report (report.js reportFor) from its top
//   close()        close the drawer; onClose is not called
//   isOpen()
//   destroy()      take the listeners away
export function mountDrawer(element, { onClose, config = CONFIG } = {}) {
  const line = (value) => (isNumber(value) ? String(tidy(value * 100, 6)) : null);
  for (const [name, value] of [["--line-unsure", line(config?.thresholds?.unsure)], ["--line-alarm", line(config?.thresholds?.alarm)]]) {
    if (value !== null) element.style.setProperty(name, value);
  }

  let open = false;
  const close = () => {
    element.removeAttribute("data-open");
    open = false;
  };
  const closedByHand = () => {
    close();
    onClose?.();
  };

  const onClick = (event) => {
    const button = event?.target?.closest?.("[data-jump], .drawer-close");
    if (!button || !element.contains(button)) return;
    if (button.classList.contains("drawer-close")) {
      closedByHand();
      return;
    }
    const section = button.dataset.jump;
    if (!SECTIONS.includes(section)) return;
    // board.css keeps the step clear of the head (scroll-margin-top).
    element.querySelector(`[data-section="${section}"]`)?.scrollIntoView({ block: "start" });
  };
  const onKey = (event) => {
    if (!open || event?.key !== "Escape" || event.defaultPrevented) return;
    closedByHand();
  };
  element.addEventListener("click", onClick);
  element.ownerDocument.addEventListener("keydown", onKey);

  return {
    open(report) {
      element.innerHTML = renderDrawerHead(report) + renderReport(report);
      element.setAttribute("data-open", "1");
      element.scrollTop = 0;
      open = true;
      // How tall the head came out, so a jump stops just under it.
      const head = element.querySelector(".board-drawer-head");
      if (isNumber(head?.offsetHeight) && head.offsetHeight > 0) element.style.setProperty("--drawer-head", `${head.offsetHeight}px`);
    },
    close,
    isOpen: () => open,
    destroy() {
      element.removeEventListener("click", onClick);
      element.ownerDocument.removeEventListener("keydown", onKey);
    },
  };
}
