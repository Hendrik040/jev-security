// The report: what the side panel says about one visitor at one castle.
//
// "The model judges, code decides." The panel walks that sentence in five
// steps, always in this order:
//
//   seen      what the lookout was given: the request and the five counted facts
//   cards     the typed questions, each with the answer that was recorded
//   code      those answers plugged into the if-statement of rules.js decide()
//   table     the truth table, with the row that fired and the unsure middle
//   happened  what came of it at this castle
//
// A lookout asked the version 2 questions (load.js: lookout.questions "v2")
// was not asked the four questions and was not decided by the if-code above:
// Jev answered seven narrow questions and a truth table decided. Its report
// shows that instead: the v2 cards with the values from its sidecar line, the
// code facts the questions were asked over (the counts in words and the
// entered values, with the numbers and thresholds code compared), and the v2
// truth table with the row that fired. Its answer line was filled from that
// table, so decide() of rules.js on it takes the same branch; `action` is
// still decide()'s.
//
// Nothing here touches a DOM. buildReport() returns plain data; renderReport()
// and renderClosing() return HTML strings; summarise() measures a recording
// and, apart from it, what each castle met in the round played from it.
//
//   buildReport({event, answer, outcome, lookout, questions, config}) -> Report
//   reportFor(loaded, lookoutName, eventId, {round, config})          -> Report
//   renderReport(report)                                              -> string
//   summarise(loaded, {round})                                        -> Summary[]
//   renderClosing({paper, summary, meta})                             -> string
//   escapeHtml(value)                                                 -> string
//
// SECURITY. The scenario is made of real attack strings: script tags, onerror
// handlers, javascript: links, SQL, shell. A Report holds them as they are;
// its strings are DATA and must never be given to innerHTML. Use
// renderReport(), or put a string on the page with textContent.
//
// In the HTML this file writes, markup exists in one place only: el(). It
// takes a tag from a fixed list, attributes that are `class` or `data-*` with
// values this file sets itself, and children. A child is either the result of
// another el() call or it is text, and text goes through escapeHtml(). There
// is no other way for a string to reach the output, so a string from a
// scenario, a recording, meta.json or questions.json can only ever be text.

import { CONFIG } from "./config.js";
import { CAST, COUNTER_TEXT } from "./cast.js";
import { COUNTERS, SCOUT, decide, isAttack, squadFor } from "./rules.js";
import { formatGold, formatGoldHundredths, formatMoney, formatMs } from "./format.js";

export const SECTIONS = Object.freeze(["seen", "cards", "code", "table", "happened"]);

// The result types sim.js gives an outcome.
export const RESULTS = Object.freeze([
  "stopped",
  "late",
  "wrong_kind",
  "missed",
  "false_alarm",
  "turned_away_festival",
  "passed",
  "skipped",
]);

const FIXTURE_BADGE = "fixture, not a model";

// ------------------------------------------------------------------- escaping

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

// The one escape function. Everything that is not markup written by el()
// passes through it on the way into HTML.
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"'`]/g, (character) => ENTITIES[character]);
}

const TAGS = new Set([
  "section", "div", "h3", "h4", "p", "dl", "dt", "dd", "span", "ol", "li", "pre",
  "table", "thead", "tbody", "tr", "th", "td",
]);

// Markup that el() made. The class is private to this module, so nothing that
// comes out of JSON can be an instance of it.
class Markup {
  constructor(html) {
    this.html = html;
  }
}

// An attribute value is a word this file chose: a section name, "true", an
// index. Anything else becomes "other" rather than reaching the page.
const token = (value) => {
  const word = String(value);
  return /^[a-z0-9_ -]*$/.test(word) ? word : "other";
};

const inner = (kid) => {
  if (kid instanceof Markup) return kid.html;
  if (kid === null || kid === undefined || kid === false) return "";
  return escapeHtml(plain(kid));
};

function el(tag, attributes, ...kids) {
  if (!TAGS.has(tag)) throw new Error(`report.js: <${tag}> is not a tag of the template`);
  let open = `<${tag}`;
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === null || value === undefined) continue;
    if (name !== "class" && !/^data-[a-z][a-z-]*$/.test(name)) {
      throw new Error(`report.js: ${name} is not an attribute of the template`);
    }
    open += ` ${name}="${escapeHtml(token(value))}"`;
  }
  return new Markup(`${open}>${kids.flat(Infinity).map(inner).join("")}</${tag}>`);
}

// ------------------------------------------------------------------- reading

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const list = (value) => (Array.isArray(value) ? value : []);

// A field of an object that came out of JSON: its own, never an inherited one
// ("constructor", "toString"), whatever the key is called.
const own = (object, key) =>
  (isObject(object) || Array.isArray(object)) && typeof key === "string" && Object.hasOwn(object, key)
    ? object[key]
    : undefined;

const castOf = (label) => own(CAST, label) ?? null;
const counterTextOf = (unit) => own(COUNTER_TEXT, unit) ?? null;

// A number written out in full, without an exponent, digit for digit what
// JSON holds: 8.765e-05 is "0.00008765". Number(fmtNum(x)) === x.
function fmtNum(x) {
  if (!isNumber(x)) return String(x);
  const short = String(x);
  const parts = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(short);
  if (!parts) return short;
  const [, sign, lead, rest = "", exponent] = parts;
  const shift = Number(exponent);
  const digits = lead + rest;
  if (shift < 0) return `${sign}0.${"0".repeat(-shift - 1)}${digits}`;
  return `${sign}${digits}${"0".repeat(Math.max(0, shift - rest.length))}`;
}

// Any value as text for a reader: strings as they are, the rest as JSON.
function plain(value) {
  if (typeof value === "string") return value;
  if (isNumber(value)) return fmtNum(value);
  if (value === undefined) return "";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

const tidy = (x, places) => {
  const scale = 10 ** places;
  return Math.round(x * scale) / scale;
};

// Gold to the hundredth, cut and never rounded up (format.js).
const fmtGold = formatGoldHundredths;
// A change, never a level: "+20", "-40", and a zero in words, so that "King 0"
// cannot be read as a dead king.
const fmtDelta = (x) => {
  if (!isNumber(x)) return "not known";
  if (x === 0) return "no change";
  const written = fmtGold(x);
  if (x < 0) return written;
  return written.startsWith("under") ? `${written} gained` : `+${written}`;
};
const fmtUsd = (x) => `$${fmtNum(x)}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// --------------------------------------------------------------------- seen

// One row per field the lookout was given. A field that is itself an object
// (the headers) gets one row per entry, labelled "headers.<name>".
function recordRows(record) {
  if (record === null || record === undefined) return [];
  if (!isObject(record)) return [{ label: "record", value: plain(record) }];
  const rows = [];
  for (const [name, value] of Object.entries(record)) {
    if (isObject(value)) {
      for (const [inside, deep] of Object.entries(value)) rows.push({ label: `${name}.${inside}`, value: plain(deep) });
    } else {
      rows.push({ label: name, value: plain(value) });
    }
  }
  return rows;
}

function buildSeen(event, questions) {
  const constants = own(questions, "state_constants");
  const guide = own(constants, "facts_guide");
  const shop = own(constants, "shop");
  const facts = own(event, "facts");
  return {
    record: recordRows(own(event, "record")),
    facts: isObject(facts)
      ? Object.entries(facts).map(([name, value]) => {
          const about = own(guide, name);
          const meaning = own(about, "meaning");
          const usual = own(about, "usual");
          return {
            label: name,
            value: plain(value),
            meaning: typeof meaning === "string" ? meaning : null,
            usual: typeof usual === "string" ? usual : null,
          };
        })
      : [],
    // The same for every visitor: what the lookout was told the shop is.
    shop: isObject(shop) ? Object.entries(shop).map(([name, value]) => ({ label: name, value: plain(value) })) : [],
  };
}

// -------------------------------------------------------------------- cards

// The four answer fields of a recording line, for a round without questions.json.
const ANSWER_FIELDS = ["any_attack", "hostile", "kind", "severity"];

// A recorded number on a card is the recorded number: its own digits, never a
// rounded one. Rounding 0.6951 to "0.70" would put it on the alarm line it is
// under, beside a truth table that sends one scout.
//
// A number with at most CARD_PLACES decimals is shown whole. A longer one is
// cut after CARD_PLACES decimals (after its second digit that is not a zero,
// for a tiny one) and marked "…": every digit shown is a recorded digit and
// the mark says there are more. Where the cut number would compare with one of
// `lines` otherwise than the recorded one does (below, on, above), more digits
// are kept until it does not. The code section shows every digit.
const CARD_PLACES = 4;
const CUT_MARK = "…";

const side = (x, line) => (x > line ? 1 : x < line ? -1 : 0);

function recordedDigits(value, lines = []) {
  if (!isNumber(value)) return null;
  const full = fmtNum(value);
  const dot = full.indexOf(".");
  if (dot === -1) return { text: full, cut: false };
  const decimals = full.length - dot - 1;
  const whole = full.slice(0, dot).replace("-", "");
  const leadingZeros = whole === "0" ? /^0*/.exec(full.slice(dot + 1))[0].length : 0;
  const cutAt = (places) => full.slice(0, dot + 1 + places);
  const sameSides = (places) =>
    lines.every((line) => !isNumber(line) || side(Number(cutAt(places)), line) === side(value, line));
  let places = Math.max(CARD_PLACES, leadingZeros + 2);
  while (places < decimals && !sameSides(places)) places += 1;
  return places < decimals ? { text: `${cutAt(places)}${CUT_MARK}`, cut: true } : { text: full, cut: false };
}

// The lines a card's number is read against: the two thresholds of the truth
// table and the half that picks a noul's side or a score's nearest level.
const linesFor = (value, thresholds) => [thresholds.unsure, thresholds.alarm, Math.floor(value) + 0.5];

// The whole percent a recorded probability has reached, for the bar of a noul
// card: cut, not rounded, and read off the digits so that 0.29 is 29 and
// 0.6951 is 69. A bar then never touches a whole-percent line the value is under.
function wholePercent(value) {
  if (!isNumber(value)) return null;
  if (value >= 1) return 100;
  if (value <= 0) return 0;
  return Number((fmtNum(value).split(".")[1] ?? "").padEnd(2, "0").slice(0, 2));
}

// The option name the model saw for a castle id, when questions.json gives it.
const optionOf = (questions, kind) => {
  const option = own(own(questions, "kind_options"), kind);
  return typeof option === "string" ? option : null;
};

// "query_or_path_injection (Ladder crew)": what the model saw, then the castle's name for it.
function kindShown(questions, kind) {
  if (kind === null || kind === undefined) return "no value";
  const name = castOf(kind)?.name ?? null;
  const first = optionOf(questions, kind) ?? plain(kind);
  return name === null ? first : `${first} (${name})`;
}

// {text, cut}: what a card shows for its answer, and whether digits were cut.
function shownFor(type, value, questions, id, thresholds) {
  if (value === null || value === undefined) return { text: "no value", cut: false };
  const isChoice = type === "choice" || (type === null && id === "kind");
  if (isChoice) return { text: kindShown(questions, value), cut: false };
  return recordedDigits(value, linesFor(value, thresholds)) ?? { text: plain(value), cut: false };
}

function criteriaRows(type, criteria, value, questions) {
  if (type === "noul" && isObject(criteria)) {
    const sides = [];
    if (Object.hasOwn(criteria, "true")) {
      sides.push({ label: "yes", text: plain(criteria.true), picked: isNumber(value) && value > 0.5 });
    }
    if (Object.hasOwn(criteria, "false")) {
      sides.push({ label: "no", text: plain(criteria.false), picked: isNumber(value) && value < 0.5 });
    }
    return sides;
  }
  if (type === "score" && Array.isArray(criteria)) {
    const level = isNumber(value) ? Math.round(value) : null;
    return criteria.map((text, index) => ({ label: String(index), text: plain(text), picked: index === level }));
  }
  if (type === "choice" && isObject(criteria)) {
    const picked = typeof value === "string" ? optionOf(questions, value) : null;
    const kindOfOption = new Map();
    const options = own(questions, "kind_options");
    if (isObject(options)) for (const [kind, option] of Object.entries(options)) kindOfOption.set(option, kind);
    return Object.entries(criteria).map(([option, text]) => {
      const kind = kindOfOption.get(option) ?? null;
      return {
        label: option,
        text: plain(text),
        picked: picked !== null && option === picked,
        kind,
        name: castOf(kind)?.name ?? null,
      };
    });
  }
  if (Array.isArray(criteria)) return criteria.map((text, index) => ({ label: String(index), text: plain(text), picked: false }));
  if (isObject(criteria)) return Object.entries(criteria).map(([label, text]) => ({ label, text: plain(text), picked: false }));
  return [];
}

// kind_probs, highest first; equal ones keep the order they were recorded in.
function topProbs(probs, questions) {
  return Object.entries(probs)
    .map(([kind, p], index) => ({ kind, p, index }))
    .sort((a, b) => (isNumber(b.p) ? b.p : -1) - (isNumber(a.p) ? a.p : -1) || a.index - b.index)
    .map(({ kind, p }) => ({
      kind,
      option: optionOf(questions, kind),
      name: castOf(kind)?.name ?? null,
      p,
      shown: recordedDigits(p)?.text ?? plain(p),
    }));
}

function buildCards(answer, asked, questions, failure, thresholds) {
  const ids = asked === null ? ANSWER_FIELDS : Object.keys(asked);
  return ids.map((id) => {
    const question = asked === null ? null : own(asked, id);
    const kind = own(question, "type");
    const type = typeof kind === "string" ? kind : null;
    const instructions = own(question, "instructions");
    const isChoice = type === "choice" || (type === null && id === "kind");
    const value = failure === null ? (own(answer, id) ?? null) : null;
    const probs = failure === null && isChoice && isObject(own(answer, "kind_probs")) ? answer.kind_probs : null;
    const shown = failure === null ? shownFor(type, value, questions, id, thresholds) : { text: failure, cut: false };
    return {
      id,
      type,
      instructions: typeof instructions === "string" ? instructions : null,
      criteria: criteriaRows(type, own(question, "criteria"), value, questions),
      answer: value,
      shown: shown.text,
      cut: shown.cut || (probs !== null && Object.values(probs).some((p) => recordedDigits(p)?.cut === true)),
      probs,
      top: probs === null ? null : topProbs(probs, questions),
      failed: failure !== null,
    };
  });
}

// --------------------------------------------------------------------- code

// decide() of rules.js, line for line, with the thresholds of this config.
// `branch` says which outcome a line belongs to; a line is active when that
// is the branch decide() took. `note` names the recorded values the line
// reads; `text` is the line with its note as a trailing comment.
function buildCode(answer, thresholds, decision) {
  const alarm = fmtNum(thresholds.alarm);
  const unsure = fmtNum(thresholds.unsure);
  const looked = decision !== null;
  const spoke = looked && decision.action !== "silent";

  const hostile = own(answer, "hostile");
  const anyAttack = own(answer, "any_attack");
  const kind = own(answer, "kind");
  const severity = own(answer, "severity");
  const forcedPick = isNumber(anyAttack) && anyAttack < thresholds.unsure;

  let first = null;
  if (looked) {
    const error = own(answer, "error");
    if (!isObject(answer)) first = "no answer recorded";
    else if (answer.ok !== true) first = isText(error) ? `ok = false, error = ${JSON.stringify(error)}` : "ok = false";
    else first = isNumber(hostile) ? "ok = true" : "ok = true, hostile is not a number";
  }

  let unit = null;
  if (spoke) {
    const counter = own(COUNTERS, kind);
    unit = counter ? counter.unit : "no counter";
  }
  const squads = spoke ? plural(squadFor(severity), "squad", "squads") : null;
  const named = (name, value) => (isNumber(value) ? `${name} = ${fmtNum(value)}` : `${name} is not a number`);

  const lines = [
    { code: "if (!answer.ok || !isNumber(hostile)) return nobody();", branch: "silent", uses: ["hostile"], note: first },
    {
      code: `const forcedPick = isNumber(any_attack) && any_attack < ${unsure};`,
      branch: null,
      uses: ["any_attack"],
      note: spoke ? `${named("any_attack", anyAttack)} → ${forcedPick}` : null,
    },
    {
      code: `if (hostile >= ${alarm} && !forcedPick) {`,
      branch: "alarm",
      uses: ["hostile", "any_attack"],
      note: spoke ? `${named("hostile", hostile)} → ${decision.action === "alarm"}` : null,
    },
    {
      code: "  send(COUNTERS[kind].unit, squadFor(severity));",
      branch: "alarm",
      uses: ["kind", "severity"],
      note: spoke ? `kind = ${plainQuoted(kind)} → ${unit}, ${named("severity", severity)} → ${squads}` : null,
    },
    {
      code: `} else if (hostile >= ${unsure}) {`,
      branch: "unsure",
      uses: ["hostile"],
      note: spoke && decision.action !== "alarm" ? `${named("hostile", hostile)} → ${decision.action === "unsure"}` : null,
    },
    { code: `  send("${SCOUT.unit}", 1);`, branch: "unsure", uses: [], note: null },
    { code: "} else {", branch: "pass", uses: [], note: null },
    { code: "  letThrough();", branch: "pass", uses: [], note: null },
    { code: "}", branch: null, uses: [], note: null },
  ];

  return lines.map(({ code, branch, uses, note }) => ({
    text: note === null ? code : `${code}  // ${note}`,
    code,
    note,
    branch,
    uses,
    active: looked && branch !== null && branch === decision.action,
  }));
}

const plainQuoted = (value) => (typeof value === "string" ? JSON.stringify(value) : plain(value ?? null));

// -------------------------------------------------------------------- table

// Which row of the truth table an answer lands on. decide() has four
// outcomes; the table shows the forced pick as a row of its own, because it
// is the one place where the two nouls disagree and code has to choose.
function rowOf(answer, thresholds, decision) {
  if (decision === null) return null;
  if (decision.action === "unsure") {
    const hostile = own(answer, "hostile");
    return isNumber(hostile) && hostile >= thresholds.alarm ? "forced_pick" : "unsure";
  }
  return decision.action;
}

function buildTable(thresholds, row) {
  const alarm = fmtNum(thresholds.alarm);
  const unsure = fmtNum(thresholds.unsure);
  const rows = [
    {
      id: "alarm",
      label: "alarm",
      when: `hostile ≥ ${alarm} and any_attack not below ${unsure}`,
      then: "send the counter for kind, squads by severity",
      action: "alarm",
      middle: false,
    },
    {
      id: "forced_pick",
      label: "forced pick",
      when: `hostile ≥ ${alarm} but any_attack < ${unsure}`,
      then: "one scout: the kind was a forced pick",
      action: "unsure",
      middle: false,
    },
    {
      id: "unsure",
      label: "unsure",
      when: `${unsure} ≤ hostile < ${alarm}`,
      then: "one scout goes to look",
      action: "unsure",
      middle: true,
    },
    { id: "pass", label: "pass", when: `hostile < ${unsure}`, then: "let through", action: "pass", middle: false },
    {
      id: "silent",
      label: "silent",
      when: "the call failed or gave no number",
      then: "nobody is sent; never read as a no",
      action: "silent",
      middle: false,
    },
  ];
  return rows.map((entry) => ({ ...entry, active: entry.id === row }));
}

// ----------------------------------------------------------------- happened

const SENTENCES = {
  stopped: "Stopped: the right counter stood in the way before the attacker reached the wall.",
  late: "Late: the right counter was sent, but the attacker reached the wall first and still did damage.",
  wrong_kind: "Wrong kind: the counter for another attack was sent, the gold is spent and the attacker went on.",
  missed: "Missed: the attacker reached the wall unopposed.",
  false_alarm: "False alarm: defenders were sent against a harmless visitor and the gold is gone.",
  turned_away_festival:
    "Festival turned away: the gate shut on real shoppers, so their income is lost on top of the wasted counter.",
  passed: "Let in: a harmless visitor came in and paid.",
  skipped: "Skipped: the castle could not afford to look, so this visitor walked in unjudged.",
};
const FALLEN = "The castle had already fallen, so nobody looked at this visitor.";

// Gold for a unit that was sent, from the price list in rules.js.
function priceOf(unit, squad) {
  if (unit === SCOUT.unit) return SCOUT.price;
  const counter = Object.values(COUNTERS).find((entry) => entry.unit === unit);
  return counter && isNumber(squad) ? counter.price * squad : null;
}

// Why nobody (or only a scout) stood in the way, when the result alone does
// not say it.
function whyOf(decision, spawned, result) {
  if (!isObject(decision)) return null;
  if (decision.action === "silent") return "The call failed, so nobody was sent.";
  if (decision.action === "unsure") {
    return spawned
      ? "Only a lone scout went to look, and a scout stops nobody."
      : "The lookout was unsure, and the castle could not pay even for a scout.";
  }
  if (decision.action === "alarm" && !spawned) {
    return decision.counter === null || decision.counter === undefined
      ? "The lookout named a kind the castle has no counter for."
      : "The lookout raised the alarm, but the castle could not pay for the counter.";
  }
  if (decision.action === "pass" && result === "missed") return "The lookout let the visitor through.";
  return null;
}

function buildHappened(event, answer, outcome, config) {
  const looked = isObject(outcome) && isObject(outcome.decision);
  const result = isObject(outcome) && typeof outcome.result === "string" ? outcome.result : null;
  const decision = looked ? outcome.decision : null;
  const spawned = looked && outcome.spawnT !== null && outcome.spawnT !== undefined;

  const sentence = !isObject(outcome)
    ? FALLEN
    : (own(SENTENCES, result) ?? `This outcome has a result the report does not know: ${plain(result)}.`);

  let sent = null;
  if (spawned && decision.counter !== null && decision.counter !== undefined) {
    const words = counterTextOf(decision.counter);
    const squad = isNumber(decision.squad) ? decision.squad : null;
    sent = {
      unit: decision.counter,
      name: words?.name ?? null,
      real: words?.real ?? null,
      squad,
      priceGold: priceOf(decision.counter, squad),
    };
  }
  const unpaid = looked && !spawned && decision.counter !== null && decision.counter !== undefined;

  // The price of the look is the recorded one. Where the recording has none,
  // none is shown: the rules could only charge nothing for it.
  const recordedCost = own(answer, "cost_usd");
  const costUsd = isNumber(recordedCost) ? recordedCost : null;
  const goldPerDollar = isNumber(config?.goldPerDollar) ? config.goldPerDollar : CONFIG.goldPerDollar;
  const costGold = costUsd === null ? null : tidy(Math.max(0, costUsd) * goldPerDollar, 6);
  const recordedLatency = own(answer, "latency_s");
  const latencyS = looked && isNumber(recordedLatency) ? recordedLatency : null;

  const label = own(event, "truth") ?? null;
  const cast = castOf(label);
  const truth = {
    label,
    name: cast?.name ?? null,
    real: cast?.real ?? null,
    family: cast?.family ?? null,
    attack: cast?.attack ?? null,
  };

  const delta = (name) => (isObject(outcome) && isNumber(outcome[name]) ? outcome[name] : 0);
  const why = whyOf(decision, spawned, result);

  const sentText =
    sent === null
      ? unpaid
        ? "nobody: the castle could not pay"
        : "nobody"
      : `${sent.name ?? plain(sent.unit)}${sent.squad === null ? "" : ` × ${sent.squad}`}` +
        (sent.real === null ? "" : `: ${sent.real}`) +
        (sent.priceGold === null ? "" : `, ${fmtGold(sent.priceGold)} gold`);
  const costText =
    costUsd === null
      ? "not recorded, so the castle was charged nothing"
      : `${fmtUsd(costUsd)} = ${fmtGold(costGold)} gold${looked ? "" : ", not paid"}`;

  const rows = [
    { label: "Result", value: why === null ? sentence : `${sentence} ${why}` },
    { label: "Truth", value: truth.name === null ? plain(label) : `${truth.name}: ${truth.real}` },
    { label: "Sent", value: sentText },
    { label: "Lookout took", value: latencyS === null ? (looked ? "not recorded" : "nobody looked") : `${fmtNum(latencyS)} s` },
    { label: "The look cost", value: costText },
    { label: "Gold change", value: fmtDelta(delta("goldDelta")) },
    { label: "Walls change", value: fmtDelta(delta("wallDelta")) },
    { label: "King change", value: fmtDelta(delta("kingDelta")) },
  ];

  return {
    result,
    sentence,
    why,
    sent,
    unpaid,
    squad: sent === null ? null : sent.squad,
    latencyS,
    costUsd,
    costGold,
    lookPaid: looked,
    goldDelta: delta("goldDelta"),
    wallDelta: delta("wallDelta"),
    kingDelta: delta("kingDelta"),
    truth,
    rows,
  };
}

// -------------------------------------------------------------- buildReport

// A lookout is shown as a recording only when it plainly is not a fixture.
function lookoutOf(lookout) {
  const fixture = own(lookout, "fixture") !== false;
  const name = own(lookout, "name");
  const modelId = own(lookout, "modelId");
  const badge = own(lookout, "badge");
  const label = own(lookout, "label");
  const copiedFrom = own(lookout, "copiedFrom");
  return {
    name: typeof name === "string" ? name : "",
    label: isText(label) ? label : typeof name === "string" ? name : "",
    questions: own(lookout, "questions") === "v2" ? "v2" : "v1",
    copiedFrom: isText(copiedFrom) ? copiedFrom : null,
    modelId: typeof modelId === "string" ? modelId : null,
    fixture,
    badge: fixture ? FIXTURE_BADGE : isText(badge) ? badge : "recorded, date unknown",
  };
}

// ------------------------------------------------------------ version 2

// The castle id the v2 choice option stands for, from questions.json.
const v2KindOf = (block, option) => {
  const kind = own(own(block, "code_kinds"), option);
  return typeof kind === "string" ? kind : null;
};

function v2Shown(type, value, block, thresholds) {
  if (value === null || value === undefined) return { text: "no value", cut: false };
  if (type === "choice") {
    const name = castOf(v2KindOf(block, value))?.name ?? null;
    return { text: name === null ? plain(value) : `${plain(value)} (${name})`, cut: false };
  }
  return recordedDigits(value, linesFor(value, thresholds)) ?? { text: plain(value), cut: false };
}

function v2Cards(side, block, failure, thresholds) {
  const asked = own(block, "questions");
  if (!isObject(asked)) return [];
  const values = own(side, "values");
  const probabilities = own(side, "probabilities");
  return Object.keys(asked).map((id) => {
    const question = own(asked, id);
    const type = typeof own(question, "type") === "string" ? question.type : null;
    const instructions = own(question, "instructions");
    const value = failure === null ? (own(values, id) ?? null) : null;
    const criteria = own(question, "criteria");
    let rows;
    if (type === "choice" && isObject(criteria)) {
      rows = Object.entries(criteria).map(([option, text]) => {
        const kind = v2KindOf(block, option);
        return { label: option, text: plain(text), picked: value === option, kind, name: castOf(kind)?.name ?? null };
      });
    } else {
      rows = criteriaRows(type, criteria, value, null);
    }
    const probs = failure === null && type === "choice" && isObject(own(probabilities, id)) ? probabilities[id] : null;
    const top =
      probs === null
        ? null
        : Object.entries(probs)
            .map(([option, p], index) => ({ option, p, index }))
            .sort((a, b) => (isNumber(b.p) ? b.p : -1) - (isNumber(a.p) ? a.p : -1) || a.index - b.index)
            .map(({ option, p }) => {
              const kind = v2KindOf(block, option);
              return { kind, option, name: castOf(kind)?.name ?? null, p, shown: recordedDigits(p)?.text ?? plain(p) };
            });
    const shown = failure === null ? v2Shown(type, value, block, thresholds) : { text: failure, cut: false };
    return {
      id,
      type,
      instructions: typeof instructions === "string" ? instructions : null,
      criteria: rows,
      answer: value,
      shown: shown.text,
      cut: shown.cut || (top !== null && top.some((entry) => recordedDigits(entry.p)?.cut === true)),
      probs,
      top,
      failed: failure !== null,
    };
  });
}

const hasCookie = (record) =>
  Object.entries(isObject(own(record, "headers")) ? record.headers : {}).some(
    ([name, value]) => name.toLowerCase() === "cookie" && isText(value),
  );

function v2CodeFacts(event, side, block) {
  const limits = own(block, "thresholds");
  const facts = own(event, "facts");
  const fact = (name) => plain(own(facts, name));
  const above = (name) => (isNumber(own(limits, name)) ? fmtNum(limits[name]) : "its threshold");
  const entered = own(side, "entered_values");
  return {
    counts: Object.entries(isObject(own(side, "worded_counts")) ? side.worded_counts : {}).map(([label, value]) => ({
      label,
      value: plain(value),
    })),
    entered: Object.entries(isObject(entered) ? entered : {}).map(([label, value]) => ({ label, value: plain(value) })),
    numbers: [
      {
        label: "requests_from_source_10s",
        value: fact("requests_from_source_10s"),
        note: `Code rings the bell for a ram above ${above("source_flood_requests_10s")}.`,
      },
      {
        label: "failed_logins_60s",
        value: fact("failed_logins_60s"),
        note: `Code rings the bell for knights above ${above("failed_logins_run_60s")}.`,
      },
      {
        label: "session_origin_changed",
        value: fact("session_origin_changed"),
        note: "Only when true may the impostor row ring the bell.",
      },
      {
        label: "cookie sent",
        value: hasCookie(own(event, "record")) ? "yes" : "no",
        note: "Only a request with no cookie and with entered values may ring the bell for a swarm.",
      },
    ],
  };
}

const V2_THEN = {
  alarm: "send the counter, squads by severity",
  unsure: "one scout goes to look",
  pass: "let through",
  silent: "nobody is sent; never read as a no",
};

// Which row of the v2 truth table the sidecar's rule is. An unsure rule names
// the row in the band ("non_public between 0.3 and 0.7"); the table has one row for all four.
function v2RowRule(rule, action) {
  if (action === "unsure") return "between 0.3 and 0.7";
  return rule;
}

function v2Table(block, side, looked) {
  const fired = looked && isObject(side) ? v2RowRule(own(side, "rule"), own(side, "action")) : null;
  return list(own(block, "truth_table"))
    .filter(isObject)
    .map((row) => {
      const action = own(row, "action");
      const kind = own(row, "kind");
      const castle = castOf(kind)?.name ?? null;
      const label =
        action === "alarm" ? (castle !== null ? `alarm: ${castle}` : kind === "code_kind" ? "alarm: by code_kind" : "alarm") : plain(action);
      return {
        id: typeof action === "string" ? action : "other",
        rule: plain(own(row, "rule")),
        label,
        when: plain(own(row, "words")),
        then: own(V2_THEN, action) ?? "",
        action,
        middle: action === "unsure",
        codeOnly: own(row, "asks_model") === false,
        active: fired !== null && own(row, "rule") === fired,
      };
    });
}

// Report =
//   { eventId, wave, t,
//     lookout: {name, modelId, fixture, badge},
//     looked            false when the castle did not look at this visitor: it
//                       could not pay (result "skipped") or had already fallen
//     failed, error     the call failed; the error word as recorded
//     questionsMissing  the round has no questions.json: cards have no wording
//     action            decide()'s action, or null when the castle did not look
//     row               id of the active truth-table row, or null
//     seen:     {record: [{label, value}], facts: [{label, value, meaning, usual}], shop: [{label, value}]}
//     cards:    [{id, type, instructions, criteria: [{label, text, picked}], answer, shown, cut, probs, top, failed}]
//               shown  the recorded number in its own digits, never rounded;
//               cut    true when the card shows only the first digits of a
//                      number (its own or one of top[].shown), marked "…"
//     code:     [{text, code, note, branch, uses, active}]
//     table:    [{id, label, when, then, action, middle, active}]
//     happened: {result, sentence, why, sent, unpaid, squad, latencyS, costUsd, costGold, lookPaid,
//                goldDelta, wallDelta, kingDelta, truth: {label, name, real, family, attack}, rows} }
export function buildReport({ event, answer, outcome, lookout, questions, config = CONFIG, v2 = null } = {}) {
  const thresholds = {
    alarm: isNumber(config?.thresholds?.alarm) ? config.thresholds.alarm : CONFIG.thresholds.alarm,
    unsure: isNumber(config?.thresholds?.unsure) ? config.thresholds.unsure : CONFIG.thresholds.unsure,
  };
  const asked = isObject(own(questions, "questions")) ? questions.questions : null;
  const wording = asked === null ? null : questions;

  // The castle looked when the round has a decision for this visitor. What
  // the code and the table show is decide() on the recorded answer.
  const looked = isObject(outcome) && isObject(outcome.decision);
  const decision = looked ? decide(answer, thresholds) : null;
  const callFailed = looked && !(isObject(answer) && answer.ok === true);
  const recordedError = own(answer, "error");
  const error = !callFailed ? null : !isObject(answer) ? "no answer recorded" : isText(recordedError) ? recordedError : "call failed";
  const row = rowOf(answer, thresholds, decision);

  const id = own(event, "id");
  const shownLookout = lookoutOf(lookout);
  const block = own(questions, "jev_v2");
  if (shownLookout.questions === "v2" && isObject(v2) && isObject(block)) {
    const seen = buildSeen(event, wording);
    return {
      eventId: typeof id === "string" ? id : "",
      wave: own(event, "wave") ?? null,
      t: own(event, "t") ?? null,
      lookout: shownLookout,
      questionSet: "v2",
      looked,
      failed: callFailed,
      error,
      questionsMissing: false,
      action: looked ? decision.action : null,
      row: looked ? decision.action : null,
      fired: looked ? plain(own(v2, "rule")) : null,
      seen: { ...seen, facts: [], v2: true },
      cards: looked ? v2Cards(v2, block, error, thresholds) : [],
      code: [],
      codeFacts: v2CodeFacts(event, v2, block),
      table: v2Table(block, v2, looked),
      happened: buildHappened(event, answer, outcome, config),
    };
  }
  return {
    eventId: typeof id === "string" ? id : "",
    wave: own(event, "wave") ?? null,
    t: own(event, "t") ?? null,
    lookout: shownLookout,
    questionSet: "v1",
    looked,
    failed: callFailed,
    error,
    questionsMissing: asked === null,
    action: looked ? decision.action : null,
    row,
    seen: buildSeen(event, wording),
    cards: looked ? buildCards(answer, asked, wording, error, thresholds) : [],
    code: buildCode(answer, thresholds, decision),
    codeFacts: null,
    table: buildTable(thresholds, row),
    happened: buildHappened(event, answer, outcome, config),
  };
}

// The report for one visitor at one castle of a loaded round. Pass `round`
// (and the `config` it was resolved with) when the page has resolved the
// round again, for example after the latency dial moved.
export function reportFor(loaded, lookoutName, eventId, { round = loaded.round, config = CONFIG } = {}) {
  const event = list(loaded.events).find((candidate) => candidate.id === eventId);
  if (!event) throw new Error(`There is no event ${eventId} in this round.`);
  const lookout = list(loaded.lookouts).find((candidate) => candidate.name === lookoutName);
  const answers = own(loaded.answersByModel, lookoutName);
  if (!lookout || !Array.isArray(answers)) throw new Error(`There is no lookout "${lookoutName}" in this round.`);
  const answer = answers.find((candidate) => candidate?.event_id === eventId);
  const outcome =
    list(round?.timeline).find((candidate) => candidate.model === lookoutName && candidate.eventId === eventId) ?? null;
  const v2 = own(own(loaded.v2ByModel, lookoutName), eventId) ?? null;
  return buildReport({ event, answer, outcome, lookout, questions: loaded.questions ?? null, config, v2 });
}

// ------------------------------------------------------------- renderReport

const flag = (value) => (value ? "true" : "false");

const rowsBlock = (className, rows) =>
  el(
    "dl",
    { class: `rows ${className}` },
    rows.map((row) =>
      el(
        "div",
        { class: "row" },
        el("dt", { class: "row-label" }, row.label),
        row.value === ""
          ? el("dd", { class: "row-value empty", "data-empty": "true" }, "empty")
          : el("dd", { class: "row-value" }, row.value),
      ),
    ),
  );

function renderSeen(model) {
  const { seen } = model;
  return el(
    "section",
    { class: "report-seen", "data-section": "seen" },
    el("h4", { class: "section-title" }, model.looked ? "What the lookout saw" : "What stood at the gate"),
    rowsBlock("record", list(seen.record)),
    el(
      "dl",
      { class: "rows facts" },
      list(seen.facts).map((fact) =>
        el(
          "div",
          { class: "row" },
          el("dt", { class: "row-label" }, fact.label),
          el("dd", { class: "row-value" }, fact.value),
          fact.meaning === null ? null : el("dd", { class: "fact-meaning" }, fact.meaning),
          fact.usual === null ? null : el("dd", { class: "fact-usual" }, "Usual: ", fact.usual),
        ),
      ),
    ),
    list(seen.shop).length === 0
      ? null
      : el(
          "div",
          { class: "seen-shop" },
          el("p", { class: "hint" }, "Told to the lookout with every visitor:"),
          rowsBlock("shop", seen.shop),
        ),
    el(
      "p",
      { class: "hint" },
      seen.v2
        ? "Jev was given the request, the values entered in it and the counts in words, never the numbers (see what code counted). The truth label is not part of what it gets."
        : "Facts are counted by code. The truth label is not part of what the lookout gets.",
    ),
  );
}

function renderCodeFacts(model) {
  const facts = model.codeFacts;
  return el(
    "section",
    { class: "report-code-facts", "data-section": "code-facts" },
    el("h4", { class: "section-title" }, "What code counted"),
    el("p", { class: "hint" }, "The counts, as code worded them for Jev:"),
    rowsBlock("v2-counts", list(facts.counts)),
    el("p", { class: "hint" }, "The values entered in the request, as code pulled them out:"),
    list(facts.entered).length === 0
      ? el("p", { class: "hint v2-none" }, "None: the request carries no query, form or JSON values.")
      : rowsBlock("v2-entered", facts.entered),
    el("p", { class: "hint" }, "The numbers code compared itself, which Jev never saw:"),
    el(
      "dl",
      { class: "rows facts v2-numbers" },
      list(facts.numbers).map((fact) =>
        el(
          "div",
          { class: "row" },
          el("dt", { class: "row-label" }, fact.label),
          el("dd", { class: "row-value" }, fact.value),
          el("dd", { class: "fact-meaning" }, fact.note),
        ),
      ),
    ),
  );
}

function renderV2Table(model) {
  return el(
    "section",
    { class: "report-table", "data-section": "table" },
    el("h4", { class: "section-title" }, "The version 2 truth table"),
    el(
      "p",
      { class: "hint" },
      "Read from the top: the first row that holds decides. The first two rows are code alone and ask Jev nothing.",
    ),
    el(
      "table",
      { class: "truth-table v2-table" },
      el("thead", null, el("tr", null, el("th", null, "row"), el("th", null, "when"), el("th", null, "then"))),
      el(
        "tbody",
        null,
        list(model.table).map((row) =>
          el(
            "tr",
            {
              class: "truth-row",
              "data-row": ROWS.has(row.id) ? row.id : "other",
              "data-active": flag(row.active),
              "data-middle": flag(row.middle),
              "data-code-only": flag(row.codeOnly),
            },
            el("td", { class: "truth-label" }, row.label),
            el("td", { class: "truth-when" }, row.when),
            el("td", { class: "truth-then" }, row.then),
          ),
        ),
      ),
    ),
    model.fired === null ? null : el("p", { class: "v2-fired" }, "The row that fired: ", el("span", { class: "v2-rule" }, model.fired)),
  );
}

const CARD_TYPES = new Set(["noul", "choice", "score"]);

function renderCard(card, index) {
  const percent = card.type === "noul" ? wholePercent(card.answer) : null;
  return el(
    "div",
    {
      class: "card",
      "data-type": CARD_TYPES.has(card.type) ? card.type : "other",
      "data-index": index,
      "data-failed": flag(card.failed),
    },
    el("p", { class: "card-id" }, card.id),
    card.type === null ? null : el("p", { class: "card-type" }, card.type),
    card.instructions === null ? null : el("p", { class: "card-instructions" }, card.instructions),
    list(card.criteria).length === 0
      ? null
      : el(
          "dl",
          { class: "criteria" },
          card.criteria.map((criterion) =>
            el(
              "div",
              { class: "criterion", "data-picked": flag(criterion.picked) },
              el(
                "dt",
                { class: "criterion-label" },
                criterion.label,
                isText(criterion.name) ? el("span", { class: "criterion-castle" }, " ", criterion.name) : null,
              ),
              el("dd", { class: "criterion-text" }, criterion.text),
            ),
          ),
        ),
    el("p", { class: "card-answer", "data-pct": percent }, card.shown),
    card.top === null || card.top === undefined
      ? null
      : el(
          "ol",
          { class: "probs" },
          list(card.top).map((entry, place) =>
            el(
              "li",
              { class: "prob", "data-top": flag(place < 3) },
              el("span", { class: "prob-name" }, entry.option ?? entry.kind, entry.name === null ? "" : ` (${entry.name})`),
              " ",
              el("span", { class: "prob-value" }, entry.shown),
            ),
          ),
        ),
  );
}

function renderCards(model) {
  const title = el(
    "h4",
    { class: "section-title" },
    model.questionSet === "v2" ? "The version 2 questions, with Jev's answers" : "The typed questions, with the recorded answers",
  );
  let body;
  if (!model.looked) {
    body = el("p", { class: "hint" }, "No questions were asked: the castle did not look at this visitor.");
  } else {
    body = [
      model.failed ? el("p", { class: "hint failed" }, "The call failed: ", model.error, ". There are no answers.") : null,
      model.questionsMissing
        ? el("p", { class: "hint" }, "This round has no questions.json, so the wording of the questions is not shown.")
        : null,
      list(model.cards).some((card) => card?.cut === true)
        ? el(
            "p",
            { class: "hint cut" },
            `A number ending in ${CUT_MARK} is cut, not rounded: the recording has more digits than fit here. The code below shows the numbers it reads whole.`,
          )
        : null,
      el(
        "div",
        { class: "cards" },
        list(model.cards).map((card, index) => renderCard(card, index)),
      ),
    ];
  }
  return el("section", { class: "report-cards", "data-section": "cards" }, title, body);
}

const BRANCHES = new Set(["alarm", "unsure", "pass", "silent"]);

function renderCode(model) {
  return el(
    "section",
    { class: "report-code", "data-section": "code" },
    el("h4", { class: "section-title" }, "Code decides"),
    el(
      "pre",
      { class: "code" },
      list(model.code).map((line, index) => [
        index === 0 ? "" : "\n",
        el(
          "span",
          { class: "line", "data-branch": BRANCHES.has(line.branch) ? line.branch : "none", "data-active": flag(line.active) },
          el("span", { class: "code-text" }, line.code),
          line.note === null ? null : el("span", { class: "code-note" }, "  // ", line.note),
        ),
      ]),
    ),
  );
}

const ROWS = new Set(["alarm", "forced_pick", "unsure", "pass", "silent"]);

function renderTable(model) {
  return el(
    "section",
    { class: "report-table", "data-section": "table" },
    el("h4", { class: "section-title" }, "The truth table"),
    el(
      "table",
      { class: "truth-table" },
      el("thead", null, el("tr", null, el("th", null, "row"), el("th", null, "when"), el("th", null, "then"))),
      el(
        "tbody",
        null,
        list(model.table).map((row) =>
          el(
            "tr",
            {
              class: "truth-row",
              "data-row": ROWS.has(row.id) ? row.id : "other",
              "data-active": flag(row.active),
              "data-middle": flag(row.middle),
            },
            el("td", { class: "truth-label" }, row.label),
            el("td", { class: "truth-when" }, row.when),
            el("td", { class: "truth-then" }, row.then),
          ),
        ),
      ),
    ),
  );
}

const resultToken = (result) => (RESULTS.includes(result) ? result : result === null ? "none" : "other");

function renderHappened(model) {
  const { happened } = model;
  return el(
    "section",
    { class: "report-happened", "data-section": "happened" },
    el("h4", { class: "section-title" }, "What happened"),
    el("p", { class: "result", "data-result": resultToken(happened.result) }, happened.sentence),
    happened.why === null ? null : el("p", { class: "why" }, happened.why),
    rowsBlock(
      "happened",
      list(happened.rows).filter((row) => row.label !== "Result"),
    ),
  );
}

// One HTML string for the panel. Every string of the report is escaped on the
// way in; the only attributes are class and data-* with values set here.
export function renderReport(model) {
  const { lookout } = model;
  return el(
    "section",
    {
      class: "report",
      "data-result": resultToken(model.happened.result),
      "data-row": model.row === null ? "none" : ROWS.has(model.row) ? model.row : "other",
      "data-looked": flag(model.looked),
    },
    el(
      "div",
      { class: "report-head" },
      el(
        "h3",
        { class: "report-title" },
        "Visitor ",
        el("span", { class: "event-id" }, model.eventId),
        " at ",
        el("span", { class: "lookout-name" }, lookout.label ?? lookout.name),
      ),
      el("p", { class: "badge", "data-fixture": flag(lookout.fixture) }, lookout.badge),
      lookout.modelId === null ? null : el("p", { class: "model-id" }, lookout.modelId),
    ),
    renderSeen(model),
    renderCards(model),
    model.questionSet === "v2" ? renderCodeFacts(model) : renderCode(model),
    model.questionSet === "v2" ? renderV2Table(model) : renderTable(model),
    renderHappened(model),
  ).html;
}

// ---------------------------------------------------------------- summarise

function medianOf(numbers) {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

// Per lookout, in the board's order. Two things are measured, and they are
// counted on different bases, so they are kept apart:
//
// THE RECORDING. Every lookout was asked about every visitor of the test set
// when the round was recorded, whether or not its castle lives to look at that
// visitor in the game. These cover every line of the recording:
//
//   looks             answer lines in the recording, one per visitor asked
//                     about. NOT what the castle looked at: that is game.looked
//   answered          those that came back with an answer (ok: true)
//   failedCalls       the rest
//   medianLatencyS    median latency_s of the answered looks (the mean of the
//                     two middle ones when their number is even); null if none
//   totalCostUsd      every recorded cost_usd added up, failed calls included.
//                     NOT what the castle paid: that is game.paidUsd
//   costPerLookUsd    the cost of the answered looks divided by their number
//   costPerMillionUsd costPerLookUsd x 1,000,000, to stand beside the paper's
//                     "per million decisions"
//   unpricedLooks     answered looks with no recorded cost
//
// THE GAME. What the castle met in the resolved round. A castle that cannot pay
// skips the visitor; once its king is dead no later visitor reaches it. So
// these stop at the castle's fall and are counts out of game.faced, not out of
// the whole test set:
//
//   final, stats      the castle at the end of the resolved round
//   game              null when the round has no castle for this lookout, else
//     visitors          events in the scenario
//     faced             visitors that came while the king lived
//     looked            of those, the ones the castle paid to look at
//     skipped           of those, the ones it could not pay to look at
//     notReached        visitors that came after the fall: visitors - faced
//                       (looked + skipped + notReached = visitors)
//     paidUsd           recorded cost of the looks the castle paid for, failed
//                       calls included
//     medianLatencyS    median recorded latency_s of the answered looks the
//                       castle paid for (the scoreboard's "median answer
//                       time" at the end); null if none. Not moved by the dial
//     attackers         attackers in the scenario
//     attackersFaced    attackers among the visitors faced (stats.stopped +
//                       lateStops + wrongKind + missed + attackersUnjudged)
//     attackersUnjudged attackers among the skipped
//     harmlessFaced     faced - attackersFaced; stats.falseAlarms is out of these
//     fell              the king is dead
//     fellAt            {eventId, wave, t} of the visitor that killed him, or null
//
// A cost is null when a look it would have to count was answered but has no
// recorded cost: a total with a hole in it would be a guess.
//
// Pass `round` when the page has resolved the round again (the latency dial):
// the game side is read from it, the recording side does not change.
function gameOf(loaded, round, name, answers) {
  const castle = own(round?.castles, name);
  if (!isObject(castle)) return null;
  const events = list(loaded.events);
  const rows = list(round?.timeline).filter((outcome) => isObject(outcome) && outcome.model === name);
  // The first answer to an event is the one the rules read.
  const answerFor = new Map();
  for (const answer of answers) {
    if (isObject(answer) && !answerFor.has(answer.event_id)) answerFor.set(answer.event_id, answer);
  }
  const lookedRows = rows.filter((outcome) => isObject(outcome.decision));
  const paidAnswers = lookedRows.map((outcome) => answerFor.get(outcome.eventId));
  const hole = paidAnswers.some((answer) => answer?.ok === true && !isNumber(answer.cost_usd));
  const paid = paidAnswers.reduce((total, answer) => total + (isNumber(answer?.cost_usd) ? answer.cost_usd : 0), 0);
  // As the scoreboard takes it: the answered looks the castle paid for, recorded latency.
  const median = medianOf(
    paidAnswers.filter((answer) => answer?.ok === true && isNumber(answer.latency_s)).map((answer) => answer.latency_s),
  );
  const attackersFaced = rows.filter((outcome) => isAttack(outcome.truth)).length;
  const fell = castle.alive === false;
  const last = rows.length > 0 ? rows[rows.length - 1] : null;
  return {
    visitors: events.length,
    faced: rows.length,
    looked: lookedRows.length,
    skipped: rows.length - lookedRows.length,
    notReached: events.length - rows.length,
    paidUsd: hole ? null : tidy(paid, 12),
    medianLatencyS: median === null ? null : tidy(median, 9),
    attackers: events.filter((event) => isAttack(own(event, "truth"))).length,
    attackersFaced,
    attackersUnjudged: rows.filter((outcome) => !isObject(outcome.decision) && isAttack(outcome.truth)).length,
    harmlessFaced: rows.length - attackersFaced,
    fell,
    fellAt:
      fell && last !== null
        ? { eventId: last.eventId, wave: own(events.find((event) => own(event, "id") === last.eventId), "wave") ?? null, t: last.t }
        : null,
  };
}

export function summarise(loaded, { round = loaded?.round } = {}) {
  return list(loaded?.lookouts).map((lookout) => {
    const answers = list(own(loaded.answersByModel, lookout.name));
    const answered = answers.filter((answer) => answer?.ok === true);
    const unpricedLooks = answered.filter((answer) => !isNumber(answer.cost_usd)).length;
    const priced = unpricedLooks === 0;
    const sum = (rows) => rows.reduce((total, answer) => total + (isNumber(answer?.cost_usd) ? answer.cost_usd : 0), 0);
    const median = medianOf(answered.map((answer) => answer.latency_s).filter(isNumber));
    const costPerLookUsd = priced && answered.length > 0 ? tidy(sum(answered) / answered.length, 12) : null;
    const castle = own(round?.castles, lookout.name);
    const shown = lookoutOf(lookout);
    return {
      name: shown.name,
      label: shown.label,
      questions: shown.questions,
      copiedFrom: shown.copiedFrom,
      modelId: shown.modelId,
      fixture: shown.fixture,
      badge: shown.badge,
      looks: answers.length,
      answered: answered.length,
      failedCalls: answers.length - answered.length,
      medianLatencyS: median === null ? null : tidy(median, 9),
      totalCostUsd: priced ? tidy(sum(answers), 12) : null,
      costPerLookUsd,
      costPerMillionUsd: costPerLookUsd === null ? null : tidy(costPerLookUsd * 1e6, 6),
      unpricedLooks,
      final: isObject(castle)
        ? { gold: castle.gold, kingHp: castle.kingHp, wallHp: castle.wallHp, alive: castle.alive }
        : null,
      stats: isObject(castle) && isObject(castle.stats) ? { ...castle.stats } : null,
      game: gameOf(loaded, round, lookout.name, answers),
    };
  });
}

// ------------------------------------------------------------ renderClosing

const count = (value) => (isNumber(value) ? fmtNum(value) : "not known");

function renderPaper(paper) {
  const jev = own(own(paper, "detectors"), "jev");
  const gemini = own(own(paper, "detectors"), "gemini");
  const cell = (row, side) => {
    const value = own(own(row, side), "text");
    return el("td", { class: "paper-value", "data-ahead": flag(own(row, "ahead") === side) }, plain(value));
  };
  return el(
    "div",
    { class: "closing-paper" },
    el("h3", { class: "closing-title" }, "From the paper"),
    el("p", { class: "paper-source" }, plain(own(paper, "source"))),
    el("p", { class: "paper-dataset" }, plain(own(own(paper, "dataset"), "text"))),
    el(
      "table",
      { class: "paper-table" },
      el(
        "thead",
        null,
        el("tr", null, el("th", null, ""), el("th", null, plain(jev)), el("th", null, plain(gemini)), el("th", null, "where")),
      ),
      el(
        "tbody",
        null,
        list(own(paper, "rows")).map((row) =>
          el(
            "tr",
            { class: "paper-row" },
            el("td", { class: "paper-label" }, plain(own(row, "label"))),
            cell(row, "jev"),
            cell(row, "gemini"),
            el("td", { class: "paper-where" }, plain(own(row, "where"))),
          ),
        ),
      ),
    ),
    el(
      "ol",
      { class: "paper-notes" },
      list(own(paper, "notes")).map((note) => el("li", { class: "paper-note" }, plain(note))),
    ),
  );
}

// The number every entry agrees on, or null: "all 200 visitors" is only said
// when it is the same 200 for every castle on the card.
function shared(entries, read) {
  const values = new Set(entries.map(read));
  const [only] = values;
  return values.size === 1 && isNumber(only) ? only : null;
}

// "This round: our own test set". Three tables, because the numbers stand on
// two bases and a row that mixed them made a fallen castle look good:
//
//   recording  every line of the recording: all visitors, whether or not the
//              castle lived to look at them
//   visitors   the game: how many visitors the castle faced, looked at,
//              skipped and was never reached by, and what it paid
//   attackers  the game: what became of the attackers it faced
//
// Each table is headed by its base, and every count from the game stands next
// to the number it is out of.
function renderOwn(summary, meta, latencyScale, config) {
  const entries = list(summary).filter(isObject);
  const dial = isNumber(latencyScale) && latencyScale > 0 && latencyScale !== 1 ? latencyScale : null;
  const levelOf = (entry, name, full) =>
    isObject(entry.final) && isNumber(entry.final[name]) ? `${count(entry.final[name])} of ${count(full)}` : state(entry, name);
  const scenario = own(meta, "scenario_file");
  const round = own(meta, "round");
  const allFixtures = entries.length > 0 && entries.every((entry) => entry.fixture !== false);
  const usd = (value, write) => (isNumber(value) ? write(value) : "not recorded");
  // Money and time are written by format.js, the way the scoreboard writes
  // them: cut, never rounded up.
  const total = (value) => usd(value, formatMoney);
  const gameOfEntry = (entry) => (isObject(entry.game) ? entry.game : null);
  const state = (entry, name) => (isObject(entry.final) ? count(entry.final[name]) : "no castle");
  const stat = (entry, name) => (isObject(entry.stats) ? count(entry.stats[name]) : "no castle");
  const met = (entry, name) => (gameOfEntry(entry) === null ? "no castle" : count(gameOfEntry(entry)[name]));
  const outOf = (entry, part, whole) =>
    gameOfEntry(entry) === null ? "no castle" : `${count(gameOfEntry(entry)[part])} of ${count(gameOfEntry(entry)[whole])}`;
  const harmlessOutOf = (entry) => {
    const game = gameOfEntry(entry);
    if (game === null) return "no castle";
    const all = isNumber(game.visitors) && isNumber(game.attackers) ? game.visitors - game.attackers : null;
    return `${count(game.harmlessFaced)} of ${count(all)}`;
  };

  const played = entries.filter((entry) => gameOfEntry(entry) !== null);
  const asked = shared(entries, (entry) => entry.looks);
  const visitors = shared(played, (entry) => entry.game.visitors);
  const attackers = shared(played, (entry) => entry.game.attackers);
  const allVisitors = visitors === null ? "the visitors" : `the ${fmtNum(visitors)} visitors`;

  const lookoutCell = (entry) =>
    el(
      "td",
      { class: "own-lookout" },
      el("span", { class: "lookout-name" }, lookoutOf(entry).label),
      " ",
      el("span", { class: "badge", "data-fixture": flag(entry.fixture !== false) }, lookoutOf(entry).badge),
      isText(entry.modelId) ? [" ", el("span", { class: "model-id" }, entry.modelId)] : null,
    );
  // One table: `base` names what its numbers are counted on; a row of a table
  // from the game says whether that castle fell.
  const table = (base, headers, cells) =>
    el(
      "table",
      { class: "own-table", "data-base": base },
      el("thead", null, el("tr", null, headers.map((header) => el("th", null, header)))),
      el(
        "tbody",
        null,
        entries.map((entry) =>
          el(
            "tr",
            {
              class: "own-row",
              "data-lookout-row": "true",
              "data-fixture": flag(entry.fixture !== false),
              "data-fell": base === "recording" || gameOfEntry(entry) === null ? null : flag(gameOfEntry(entry).fell === true),
            },
            lookoutCell(entry),
            cells(entry),
          ),
        ),
      ),
    );

  const fallen = played.filter((entry) => entry.game.fell === true && isObject(entry.game.fellAt));

  return el(
    "div",
    { class: "closing-own" },
    el("h3", { class: "closing-title" }, "This round: our own test set"),
    el(
      "p",
      { class: "own-source" },
      "Hand-written web requests",
      isText(scenario) ? [" (", scenario, ")"] : "",
      isText(round) ? [", round ", round] : "",
      ". Measured from the recording; not the paper's test.",
    ),
    allFixtures
      ? el("p", { class: "own-fixtures" }, "Every lookout of this round is a fixture, not a model: these numbers say nothing about any model.")
      : null,
    // From docs/siege-data-audit.md: version 2 was tuned on this scenario, the other lookouts' questions never were.
    entries
      .filter((entry) => lookoutOf(entry).questions === "v2")
      .map((entry) =>
        el(
          "p",
          { class: "own-tuned" },
          `${lookoutOf(entry).label} was asked questions that were tuned on this scenario, while the other lookouts' questions never were, so its numbers here are not a fair comparison.`,
        ),
      ),
    copiedNote(entries),

    el(
      "h4",
      { class: "own-base", "data-base": "recording" },
      asked === null ? "In the recording: every visitor, put to every lookout" : `In the recording: all ${fmtNum(asked)} visitors, put to every lookout`,
    ),
    table(
      "recording",
      ["lookout", "visitors asked about", "failed calls", "median latency", "cost per look", "per million looks", "cost of the whole recording"],
      (entry) => [
        el("td", null, count(entry.looks)),
        el("td", null, count(entry.failedCalls)),
        el("td", null, isNumber(entry.medianLatencyS) ? formatMs(entry.medianLatencyS * 1000) : "no answered look"),
        el(
          "td",
          null,
          usd(entry.costPerLookUsd, formatMoney),
          isNumber(entry.unpricedLooks) && entry.unpricedLooks > 0
            ? el("span", { class: "unpriced" }, ` (${plural(entry.unpricedLooks, "look", "looks")} without a recorded price)`)
            : null,
        ),
        el("td", null, usd(entry.costPerMillionUsd, (value) => formatMoney(value, { places: 2 }))),
        el("td", null, total(entry.totalCostUsd)),
      ],
    ),
    el(
      "p",
      { class: "hint" },
      "When the round was recorded every lookout was asked about every visitor, also about the ones its castle never looked at in the game: this table covers the whole recording, not what a castle looked at or paid. ",
      "Latency is the median of the answered looks. Cost per look is the recorded cost of the answered looks divided by their number; per million looks is that times 1,000,000.",
    ),

    dial === null
      ? null
      : el(
          "p",
          { class: "own-dial" },
          `In the game the lookouts answered ${dial > 1 ? `${fmtNum(dial)}x slower` : `${fmtNum(1 / dial)}x faster`} than recorded: `,
          "the two tables below are the round played again at that speed. The table above is the recording as it is.",
        ),
    el("h4", { class: "own-base", "data-base": "visitors" }, "In the game: what each castle looked at and paid for"),
    table(
      "visitors",
      ["lookout", "visitors faced", "looked at", "skipped, could not pay", "never reached", "paid for looks", "median answer time", "king", "walls", "gold"],
      (entry) => [
        el("td", null, outOf(entry, "faced", "visitors")),
        el("td", null, met(entry, "looked")),
        el("td", null, met(entry, "skipped")),
        el("td", null, met(entry, "notReached")),
        el("td", null, gameOfEntry(entry) === null ? "no castle" : total(entry.game.paidUsd)),
        el(
          "td",
          null,
          gameOfEntry(entry) === null
            ? "no castle"
            : isNumber(entry.game.medianLatencyS)
              ? formatMs(entry.game.medianLatencyS * 1000)
              : "no answered look",
        ),
        el("td", { "data-alive": isObject(entry.final) ? flag(entry.final.alive === true) : null }, levelOf(entry, "kingHp", config.kingHp)),
        el("td", null, levelOf(entry, "wallHp", config.wallHp)),
        el("td", null, isObject(entry.final) && isNumber(entry.final.gold) ? formatGold(entry.final.gold) : state(entry, "gold")),
      ],
    ),
    el(
      "p",
      { class: "hint" },
      `A castle that cannot pay for a look skips the visitor, and once its king has fallen no later visitor reaches it. Looked at + skipped + never reached = ${allVisitors} of the test set. `,
      "Paid for looks is the recorded cost of the visitors the castle looked at, failed calls included. ",
      "Median answer time is taken over the looks the castle paid for, as recorded, the same as on the scoreboard; the median latency above is over every answer in the recording.",
    ),

    el("h4", { class: "own-base", "data-base": "attackers" }, "In the game: the attackers each castle faced"),
    table(
      "attackers",
      ["lookout", "attackers faced", "stopped", "late", "wrong kind", "missed", "walked in unjudged", "harmless faced", "false alarms"],
      (entry) => [
        el("td", null, outOf(entry, "attackersFaced", "attackers")),
        el("td", null, stat(entry, "stopped")),
        el("td", null, stat(entry, "lateStops")),
        el("td", null, stat(entry, "wrongKind")),
        el("td", null, stat(entry, "missed")),
        el("td", null, met(entry, "attackersUnjudged")),
        el("td", null, harmlessOutOf(entry)),
        el("td", null, stat(entry, "falseAlarms")),
      ],
    ),
    el(
      "p",
      { class: "hint" },
      "Stopped, late, wrong kind, missed and walked in unjudged add up to the attackers faced, not to ",
      attackers === null ? "all the attackers" : `the ${fmtNum(attackers)}`,
      " of the test set: a castle that fell early has fewer of everything. Walked in unjudged are the attackers among the skipped. False alarms are out of the harmless visitors faced.",
    ),

    fallen.length === 0
      ? null
      : el(
          "ol",
          { class: "own-falls" },
          fallen.map((entry) => {
            const { game } = entry;
            const after = isNumber(game.attackers) && isNumber(game.attackersFaced) ? game.attackers - game.attackersFaced : null;
            const some = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;
            return el(
              "li",
              { class: "own-fall" },
              el("span", { class: "lookout-name" }, lookoutOf(entry).label),
              " fell at visitor ",
              el("span", { class: "event-id" }, plain(game.fellAt.eventId)),
              `, number ${count(game.faced)} of ${count(game.visitors)}. `,
              game.notReached === 0
                ? "No visitor came after it."
                : `${some(game.notReached, "visitor", "visitors")} came after it (${some(after, "attacker", "attackers")}): not in any of its counts from the game.`,
            );
          }),
        ),
  );
}

// "haiku-5.5, sonnet-5.5 and sol-6.2 were copied from round ...": one sentence per source round.
function copiedNote(entries) {
  const bySource = new Map();
  for (const entry of entries) {
    const shown = lookoutOf(entry);
    if (shown.copiedFrom === null) continue;
    if (!bySource.has(shown.copiedFrom)) bySource.set(shown.copiedFrom, []);
    bySource.get(shown.copiedFrom).push(shown.label);
  }
  const names = (all) => (all.length === 1 ? all[0] : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);
  return [...bySource].map(([source, all]) =>
    el(
      "p",
      { class: "own-copied" },
      `The answers of ${names(all)} were copied from round ${source}: the same scenario and the same questions, recorded on the day their badge names.`,
    ),
  );
}

// The closing card: the paper's numbers with their source line, and beside
// them this round's own measured numbers per lookout, each with its badge.
//   paper    PAPER of paper.js
//   summary  what summarise(loaded) returned. Its recording-side numbers (looks,
//            totalCostUsd, ...) and its game-side numbers (stats, game) are
//            shown in separate tables; do not put them in one row elsewhere.
//   meta     the round's meta.json (for the round's and the scenario's name)
//   latencyScale  the latency dial's step the summary's round was played at;
//            when it is not 1 the card says so above the game's tables
//   config   for the king's and the walls' full hit points (default CONFIG)
export function renderClosing({ paper, summary, meta, latencyScale = 1, config = CONFIG } = {}) {
  return el("section", { class: "closing" }, renderPaper(paper), renderOwn(summary, meta, latencyScale, config)).html;
}
