import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { CONFIG } from "../src/config.js";
import { CAST, COUNTER_TEXT } from "../src/cast.js";
import { PAPER } from "../src/paper.js";
import { COUNTERS, SCOUT, decide } from "../src/rules.js";
import { buildRound } from "../src/load.js";
import { resolve } from "../src/sim.js";
import { formatMoney, formatMs } from "../src/format.js";
import { frameAt, buildShow } from "../src/anim.js";
import { scoreModel, renderScoreboard } from "../src/panel.js";
import {
  RESULTS,
  SECTIONS,
  buildReport,
  escapeHtml,
  renderClosing,
  renderReport,
  reportFor,
  summarise,
} from "../src/report.js";

// The committed fixture round and the real scenario, read from disk. The
// scenario is made of real attack strings, which is the point of these tests.

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const META = JSON.parse(read("recordings/fixture/meta.json"));
const QUESTIONS = JSON.parse(read("recordings/fixture/questions.json"));
const SCENARIO_TEXT = read("scenarios/siege-v1.jsonl");
const RECORDINGS = Object.fromEntries(META.models.map((model) => [model.file, read(`recordings/fixture/${model.file}`)]));
const LOADED = await buildRound(META, SCENARIO_TEXT, RECORDINGS, CONFIG, QUESTIONS);

const eventOf = (id) => LOADED.events.find((event) => event.id === id);
const answerOf = (name, id) => LOADED.answersByModel[name].find((answer) => answer.event_id === id);
const outcomeOf = (name, id) => LOADED.round.timeline.find((o) => o.model === name && o.eventId === id);
const lookoutOf = (name) => LOADED.lookouts.find((lookout) => lookout.name === name);

// Every (lookout, event) pair of the round: 4 x 200.
const PAIRS = LOADED.lookouts.flatMap((lookout) =>
  LOADED.events.map((event) => ({
    event,
    lookout,
    answer: answerOf(lookout.name, event.id),
    outcome: outcomeOf(lookout.name, event.id) ?? null,
  })),
);
const reportOf = ({ event, lookout, answer, outcome }, questions = QUESTIONS, config = CONFIG) =>
  buildReport({ event, answer, outcome, lookout, questions, config });

const activeBranches = (model) => [...new Set(model.code.filter((line) => line.active).map((line) => line.branch))];
const activeRows = (model) => model.table.filter((row) => row.active);

// One answer of the steady fixture with fields replaced, decided by the real decide().
const handMade = (over, config = CONFIG) => {
  const event = eventOf("e0001");
  const answer = { ...answerOf("fixture-steady", "e0001"), ok: true, error: null, kind: "ram", severity: 2, ...over };
  const decision = decide(answer, config.thresholds);
  const outcome = { ...outcomeOf("fixture-steady", "e0001"), decision, result: "passed", spawnT: null };
  return buildReport({ event, answer, outcome, lookout: lookoutOf("fixture-steady"), questions: QUESTIONS, config });
};

// ------------------------------------------------------------ HTML checking
//
// Node has no DOM, so the tests read the HTML the way a browser's tokenizer
// would start: every "<" opens a tag. The allowlist is typed here, not
// imported from the code under test.

const ALLOWED_TAGS = new Set([
  "section", "div", "h3", "h4", "p", "dl", "dt", "dd", "span", "ol", "li", "pre",
  "table", "thead", "tbody", "tr", "th", "td",
]);
const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#96;": "`" };

function checkHtml(html, what = "html") {
  assert.equal(typeof html, "string", what);
  const tag = /<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z_:][-A-Za-z0-9_:.]*="[^"<>]*")*)>/y;
  const open = [];
  let at = 0;
  for (;;) {
    const lt = html.indexOf("<", at);
    if (lt === -1) break;
    tag.lastIndex = lt;
    const found = tag.exec(html);
    assert.ok(found, `${what}: a "<" that does not start one of the template's tags: ${html.slice(lt, lt + 80)}`);
    const [, closing, name, attributes] = found;
    assert.ok(ALLOWED_TAGS.has(name), `${what}: tag <${name}> is not in the allowlist`);
    if (closing) {
      assert.equal(attributes, "", `${what}: a closing tag with attributes`);
      assert.equal(open.pop(), name, `${what}: </${name}> closes the wrong element`);
    } else {
      open.push(name);
      for (const [, attribute, value] of attributes.matchAll(/\s+([^=\s]+)="([^"]*)"/g)) {
        assert.match(attribute, /^(class|data-[a-z][a-z-]*)$/, `${what}: attribute ${attribute} on <${name}>`);
        assert.match(value, /^[a-z0-9_ -]*$/, `${what}: attribute value "${value}" is not one the code sets`);
      }
    }
    at = tag.lastIndex;
  }
  assert.deepEqual(open, [], `${what}: unclosed elements`);
  // Between the tags there is only text: no stray bracket or quote, and every
  // ampersand starts one of the six entities the escape function writes.
  const text = html.replace(/<[^>]*>/g, "");
  assert.doesNotMatch(text, /[<>"'`]/, `${what}: raw markup characters in text`);
  assert.doesNotMatch(text, /&(?!(amp|lt|gt|quot|#39|#96);)/, `${what}: an ampersand that is not an entity`);
}

// What a reader sees: tags removed, entities turned back into characters.
const visibleText = (html) =>
  html.replace(/<[^>]*>/g, " ").replace(/&(amp|lt|gt|quot|#39|#96);/g, (entity) => ENTITIES[entity]);

const tagNames = (html) => new Set(Array.from(html.matchAll(/<([A-Za-z][A-Za-z0-9-]*)/g), (m) => m[1]));

const SCRIPT = "<script>alert(1)</script>";
const IMG = '"><img src=x onerror=alert(1)>';
const LINK = '<a href="javascript:alert(1)">x</a>';
const QUOTE = "' onmouseover='alert(1)";
const PAYLOADS = [SCRIPT, IMG, LINK, QUOTE];

// ------------------------------------------------------------------ escapeHtml

test("escapeHtml turns the five markup characters and the backtick into entities", () => {
  assert.equal(escapeHtml(`<a href="x" title='y'>&\`</a>`), "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&#96;&lt;/a&gt;");
  assert.equal(escapeHtml(SCRIPT), "&lt;script&gt;alert(1)&lt;/script&gt;");
  assert.equal(escapeHtml("&lt;"), "&amp;lt;", "text that already looks escaped is shown as it is, not decoded");
  assert.equal(escapeHtml(0.5), "0.5");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(false), "false");
});

// ----------------------------------------------------------------- the model

test("the model has the five sections in the order the panel shows them", () => {
  assert.deepEqual(SECTIONS, ["seen", "cards", "code", "table", "happened"]);
  const model = reportOf(PAIRS[0]);
  assert.deepEqual(Object.keys(model).filter((key) => SECTIONS.includes(key)), SECTIONS);
  assert.equal(model.eventId, PAIRS[0].event.id);
  assert.deepEqual(model.lookout, {
    name: "fixture-steady", label: "fixture-steady", questions: "v1", copiedFrom: null,
    modelId: "fake:steady", fixture: true, badge: "fixture, not a model",
  });
  assert.equal(model.questionsMissing, false);
  assert.equal(model.looked, true);
});

test("the model is plain data: it survives JSON unchanged", () => {
  for (const pair of [PAIRS[0], PAIRS[250], PAIRS[799]]) {
    const model = reportOf(pair);
    assert.deepEqual(JSON.parse(JSON.stringify(model)), model);
  }
});

test("seen: the record and the five facts as label/value rows, exactly what the lookout was given", () => {
  for (const pair of PAIRS.slice(0, 200)) {
    const { record, facts } = pair.event;
    const { seen } = reportOf(pair);
    const expected = [
      { label: "method", value: record.method },
      { label: "path", value: record.path },
      { label: "query", value: record.query },
      ...Object.entries(record.headers).map(([name, value]) => ({ label: `headers.${name}`, value })),
      { label: "source_ip", value: record.source_ip },
      { label: "body", value: record.body },
    ];
    assert.deepEqual(seen.record, expected, pair.event.id);
    assert.deepEqual(
      seen.facts.map(({ label, value }) => [label, value]),
      Object.entries(facts).map(([name, value]) => [name, String(value)]),
      pair.event.id,
    );
    assert.equal(seen.facts.length, 5);
  }
});

test("seen: each fact carries what it means and what is usual, from questions.json; the shop text too", () => {
  const { seen } = reportOf(PAIRS[0]);
  const guide = QUESTIONS.state_constants.facts_guide;
  for (const fact of seen.facts) {
    assert.equal(fact.meaning, guide[fact.label].meaning);
    assert.equal(fact.usual, guide[fact.label].usual);
  }
  assert.deepEqual(seen.shop, [
    { label: "about", value: QUESTIONS.state_constants.shop.about },
    { label: "edge", value: QUESTIONS.state_constants.shop.edge },
  ]);
  const bare = reportOf(PAIRS[0], null).seen;
  assert.deepEqual(bare.shop, []);
  assert.ok(bare.facts.every((fact) => fact.meaning === null && fact.usual === null));
});

test("seen: the truth label, the id, the wave and the time are not in it", () => {
  const event = {
    id: "e-secret-id",
    wave: 31337,
    t: 4242.4242,
    truth: "catapult",
    record: { method: "GET", path: "/", query: "", headers: { host: "shop.example.com" }, source_ip: "192.0.2.1", body: "" },
    facts: { requests_from_source_10s: 1, failed_logins_60s: 0, session_origin_changed: false, site_requests_10s: 80, distinct_sources_10s: 30 },
  };
  const answer = { ...answerOf("fixture-steady", "e0001"), event_id: event.id };
  const model = buildReport({ event, answer, outcome: null, lookout: lookoutOf("fixture-steady"), questions: QUESTIONS });
  const seen = JSON.stringify(model.seen);
  assert.doesNotMatch(seen, /catapult|Catapult|e-secret-id|31337|4242/);
  assert.ok(!model.seen.record.some((row) => ["truth", "id", "wave", "t"].includes(row.label)));
});

test("cards: one per question in questions.json's order, with the recorded answers", () => {
  const ids = Object.keys(QUESTIONS.questions);
  assert.deepEqual(ids, ["any_attack", "hostile", "kind", "severity"]);
  for (const pair of PAIRS) {
    if (pair.outcome === null || pair.outcome.decision === null || pair.answer.ok !== true) continue;
    const { cards } = reportOf(pair);
    assert.deepEqual(cards.map((card) => card.id), ids);
    assert.deepEqual(cards.map((card) => card.type), ["noul", "noul", "choice", "score"]);
    for (const card of cards) {
      assert.equal(card.instructions, QUESTIONS.questions[card.id].instructions);
      assert.equal(card.answer, pair.answer[card.id], `${pair.lookout.name} ${pair.event.id} ${card.id}`);
      assert.equal(card.failed, false);
    }
    const [anyAttack, hostile, kind, severity] = cards;
    // The fixture's numbers have at most three decimals: the card shows them whole.
    assert.equal(anyAttack.shown, String(pair.answer.any_attack));
    assert.equal(hostile.shown, String(pair.answer.hostile));
    assert.equal(severity.shown, String(pair.answer.severity));
    assert.equal(cards.some((card) => card.cut), false);
    assert.equal(kind.shown, `${QUESTIONS.kind_options[pair.answer.kind]} (${CAST[pair.answer.kind].name})`);
    assert.deepEqual(kind.probs, pair.answer.kind_probs);
    assert.equal(anyAttack.probs, null);
    assert.equal(hostile.probs, null);
    assert.equal(severity.probs, null);
  }
});

// The answer line of each card as the page has it: the text and, on a noul, data-pct.
const cardAnswers = (model) =>
  Array.from(renderReport(model).matchAll(/<p class="card-answer"(?: data-pct="(\d+)")?>([^<]*)<\/p>/g), (found) => ({
    pct: found[1] === undefined ? null : Number(found[1]),
    text: found[2],
  }));

test("cards: a noul or score is shown with its recorded digits, not rounded", () => {
  const pair = PAIRS.find((p) => p.outcome?.decision && p.answer.ok);
  const answer = { ...pair.answer, hostile: 0.699, any_attack: 0.005, severity: 3.456 };
  const { cards } = reportOf({ ...pair, answer });
  assert.deepEqual(cards.map((card) => card.shown).filter((_, i) => i !== 2), ["0.005", "0.699", "3.456"]);
  assert.deepEqual([cards[0].answer, cards[1].answer, cards[3].answer], [0.005, 0.699, 3.456]);
  assert.deepEqual(cards.map((card) => card.cut), [false, false, false, false]);
});

test("cards: a value just under a line is never shown as the line itself", () => {
  // hostile a hair under the alarm line: one scout, and the card says 0.6951.
  const unsure = handMade({ hostile: 0.6951, any_attack: 0.9 });
  assert.equal(unsure.cards[1].shown, "0.6951");
  assert.equal(activeRows(unsure)[0].id, "unsure");
  assert.deepEqual(cardAnswers(unsure)[1], { pct: 69, text: "0.6951" });

  // any_attack a hair under the forced-pick line.
  const forced = handMade({ hostile: 0.95, any_attack: 0.2962 });
  assert.equal(forced.cards[0].shown, "0.2962");
  assert.equal(activeRows(forced)[0].id, "forced_pick");
  assert.deepEqual(cardAnswers(forced)[0], { pct: 29, text: "0.2962" });

  // severity a hair under level 4: level 3 is picked, two squads go.
  const level = handMade({ hostile: 0.95, any_attack: 0.9, severity: 3.4961 });
  assert.equal(level.cards[3].shown, "3.4961");
  assert.deepEqual(level.cards[3].criteria.map((c) => c.picked), [false, false, false, true, false]);
  assert.match(level.code[3].note, /severity = 3\.4961 → 2 squads/);

  // It happens in the committed fixture: any_attack = 0.297 against "any_attack < 0.3".
  for (const [name, id, recorded] of [["fixture-steady", "e0109", 0.297], ["fixture-steady", "e0165", 0.297], ["fixture-slow", "e0200", 0.296]]) {
    const model = reportFor(LOADED, name, id);
    assert.equal(model.cards[0].answer, recorded);
    assert.equal(model.cards[0].shown, String(recorded), `${name} ${id}`);
    assert.equal(cardAnswers(model)[0].pct, 29, `${name} ${id}`);
    assert.match(model.code[1].note, new RegExp(`any_attack = ${recorded} → true`));
  }
});

test("cards: data-pct is the whole percent the recorded value has reached, cut and not rounded", () => {
  const pct = (hostile) => cardAnswers(handMade({ hostile, any_attack: 0.9 }))[1].pct;
  assert.deepEqual(
    [0, 0.004, 0.009, 0.29, 0.2999, 0.3, 0.57, 0.6999, 0.7, 0.995, 1].map(pct),
    [0, 0, 0, 29, 29, 30, 57, 69, 70, 99, 100],
  );
  assert.equal(pct(8.765e-5), 0);
  // The score and the choice have no bar.
  assert.deepEqual(cardAnswers(handMade({ hostile: 0.9, any_attack: 0.9 })).map((card) => card.pct === null), [false, false, true, true]);
});

test("cards: on every card of the fixture round the number is the recorded one and stands on its side of every line", () => {
  let checked = 0;
  for (const pair of PAIRS) {
    if (!pair.outcome?.decision || pair.answer.ok !== true) continue;
    const model = reportOf(pair);
    const shown = cardAnswers(model);
    for (const index of [0, 1, 3]) {
      const card = model.cards[index];
      const what = `${pair.lookout.name} ${pair.event.id} ${card.id}`;
      assert.equal(Number(card.shown), card.answer, what);
      assert.equal(shown[index].text, card.shown, what);
    }
    for (const index of [0, 1]) {
      const { answer } = model.cards[index];
      for (const line of [0.3, 0.5, 0.7]) {
        assert.equal(shown[index].pct >= line * 100, answer >= line, `${pair.lookout.name} ${pair.event.id}: data-pct against ${line}`);
      }
    }
    for (const entry of model.cards[2].top) assert.equal(Number(entry.shown), entry.p);
    checked += 1;
  }
  assert.ok(checked > 600, "most of the 800 pairs were looked at and answered");
});

test("cards: a number with more digits than fit is cut and marked, never rounded", () => {
  const shown = (over, config) => handMade(over, config).cards.map((card) => card.shown);
  assert.equal(shown({ hostile: 0.6999999, any_attack: 0.9 })[1], "0.6999…");
  assert.equal(shown({ hostile: 0.9312344789505005, any_attack: 0.9 })[1], "0.9312…");
  assert.equal(shown({ hostile: 0.95, any_attack: 0.29999999999 })[0], "0.2999…");
  assert.equal(shown({ hostile: 0.95, any_attack: 0.9, severity: 3.4999999 })[3], "3.4999…");
  assert.equal(shown({ hostile: 0.95, any_attack: 0.9, severity: 3.50000001 })[3], "3.50000001", "cut to 3.5000 it would sit on the line it is over");
  assert.equal(shown({ hostile: 8.765e-5, any_attack: 0.9 })[1], "0.000087…", "a tiny number keeps two digits that say something");
  assert.equal(shown({ hostile: 0.12345, any_attack: 0.9 })[1], "0.1234…");
  assert.equal(shown({ hostile: 0.1234, any_attack: 0.9 })[1], "0.1234", "four decimals fit");

  // A line with more decimals than fit: the card shows as many as it takes to stay on the right side of it.
  const fine = { ...CONFIG, thresholds: { alarm: 0.70003, unsure: 0.3 } };
  const over = handMade({ hostile: 0.7000351, any_attack: 0.9 }, fine);
  assert.equal(over.cards[1].shown, "0.700035…", "0.7000… would read as under the line, 0.70003… as on it");
  assert.equal(activeRows(over)[0].id, "alarm");
  const under = handMade({ hostile: 0.700025, any_attack: 0.9 }, fine);
  assert.equal(under.cards[1].shown, "0.7000…");
  assert.equal(activeRows(under)[0].id, "unsure");

  // The mark is explained on the page, and the code line beside it has every digit.
  const model = handMade({ hostile: 0.6999999, any_attack: 0.9 });
  assert.deepEqual(model.cards.map((card) => card.cut), [false, true, false, false]);
  const text = visibleText(renderReport(model));
  assert.match(text, /0\.6999…/);
  assert.match(text, /cut, not rounded/);
  assert.match(text, /hostile = 0\.6999999 → false/);
  assert.doesNotMatch(visibleText(renderReport(handMade({ hostile: 0.699, any_attack: 0.9 }))), /cut, not rounded/);

  // The list of probabilities under the choice follows the same rule.
  const probs = handMade({ hostile: 0.95, any_attack: 0.9, kind: "ram", kind_probs: { ram: 0.9000000001, swarm: 0.0999999999 } });
  assert.deepEqual(probs.cards[2].top.map((entry) => entry.shown), ["0.9000…", "0.0999…"]);
  assert.equal(probs.cards[2].cut, true);
  assert.match(visibleText(renderReport(probs)), /cut, not rounded/);
});

test("cards: whatever the digits, the number shown compares with every line as the recorded one does", () => {
  // A fixed sequence, no randomness: values crowded around the lines the code and the cards use.
  let seed = 20261127;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
  for (let i = 0; i < 4000; i += 1) {
    const line = [0.3, 0.5, 0.7][i % 3];
    const places = 1 + (i % 12);
    const value = Math.min(1, Math.max(0, Number((line + (next() - 0.5) * 10 ** -(i % 9)).toFixed(places))));
    const model = handMade({ hostile: value, any_attack: value, severity: value * 4 });
    const [anyAttack, hostile, , severity] = model.cards;
    assert.equal(anyAttack.shown, hostile.shown);
    const digits = hostile.shown.replace(/…$/, "");
    assert.ok(String(value).startsWith(digits) || Number(digits) === value, `${value} shown as ${hostile.shown}`);
    assert.equal(hostile.cut, hostile.shown.endsWith("…"));
    if (!hostile.cut) assert.equal(Number(digits), value);
    for (const at of [0.3, 0.5, 0.7]) {
      assert.equal(sign(Number(digits) - at), sign(value - at), `${value} shown as ${hostile.shown} against ${at}`);
    }
    const pct = cardAnswers(model)[1].pct;
    for (const at of [0.3, 0.5, 0.7]) assert.equal(pct >= at * 100, value >= at, `${value}: data-pct ${pct} against ${at}`);
    const level = Number(severity.shown.replace(/…$/, ""));
    assert.equal(Math.round(level), Math.round(value * 4), `severity ${value * 4} shown as ${severity.shown}`);
  }
});

test("cards: the criteria of each question, with the picked one marked", () => {
  const pair = PAIRS.find((p) => p.outcome?.decision && p.answer.ok && p.answer.kind === "ladder_crew");
  const answer = { ...pair.answer, hostile: 0.93, any_attack: 0.2, severity: 2.6 };
  const [anyAttack, hostile, kind, severity] = reportOf({ ...pair, answer }).cards;

  assert.deepEqual(hostile.criteria, [
    { label: "yes", text: QUESTIONS.questions.hostile.criteria.true, picked: true },
    { label: "no", text: QUESTIONS.questions.hostile.criteria.false, picked: false },
  ]);
  assert.deepEqual(anyAttack.criteria.map((c) => c.picked), [false, true]);

  assert.deepEqual(
    kind.criteria.map((c) => c.label),
    Object.keys(QUESTIONS.questions.kind.criteria),
  );
  assert.deepEqual(kind.criteria.filter((c) => c.picked).map((c) => c.label), ["query_or_path_injection"]);
  assert.equal(kind.criteria[4].text, QUESTIONS.questions.kind.criteria.query_or_path_injection);

  assert.deepEqual(severity.criteria.map((c) => c.label), ["0", "1", "2", "3", "4"]);
  assert.deepEqual(severity.criteria.map((c) => c.text), QUESTIONS.questions.severity.criteria);
  assert.deepEqual(severity.criteria.map((c) => c.picked), [false, false, false, true, false], "2.6 is nearest to level 3");
});

test("cards: the choice lists every recorded probability, highest first, with option and castle name", () => {
  const pair = PAIRS.find((p) => p.outcome?.decision && p.answer.ok);
  const kind = reportOf(pair).cards[2];
  const expected = Object.entries(pair.answer.kind_probs)
    .map(([id, p], index) => ({ id, p, index }))
    .sort((a, b) => b.p - a.p || a.index - b.index)
    .map(({ id, p }) => ({ kind: id, option: QUESTIONS.kind_options[id], name: CAST[id].name, p, shown: String(p) }));
  assert.deepEqual(kind.top, expected);
  assert.equal(kind.top.length, 8);

  const without = reportOf({ ...pair, answer: { ...pair.answer, kind_probs: null } }).cards[2];
  assert.equal(without.probs, null);
  assert.equal(without.top, null);
});

test("without questions.json the cards carry ids and answers only, and the model says so", () => {
  const pair = PAIRS.find((p) => p.outcome?.decision && p.answer.ok);
  const model = reportOf(pair, null);
  assert.equal(model.questionsMissing, true);
  assert.deepEqual(model.cards.map((card) => card.id), ["any_attack", "hostile", "kind", "severity"]);
  for (const card of model.cards) {
    assert.equal(card.answer, pair.answer[card.id]);
    assert.equal(card.type, null);
    assert.equal(card.instructions, null);
    assert.deepEqual(card.criteria, []);
  }
  assert.equal(model.cards[1].shown, String(pair.answer.hostile));
  assert.equal(model.cards[2].shown, `${pair.answer.kind} (${CAST[pair.answer.kind].name})`);
  // The decision does not need the wording: code, table and outcome are the same.
  const full = reportOf(pair);
  assert.deepEqual(model.code, full.code);
  assert.deepEqual(model.table, full.table);
  assert.deepEqual(model.happened, full.happened);
  checkHtml(renderReport(model));
  assert.match(visibleText(renderReport(model)), /questions\.json/);
});

// ------------------------------------------------------- code and truth table

test("the truth table has the five rows, and only the unsure middle is marked middle", () => {
  const { table } = reportOf(PAIRS[0]);
  assert.deepEqual(
    table.map((row) => [row.id, row.action, row.middle]),
    [
      ["alarm", "alarm", false],
      ["forced_pick", "unsure", false],
      ["unsure", "unsure", true],
      ["pass", "pass", false],
      ["silent", "silent", false],
    ],
  );
  const text = Object.fromEntries(table.map((row) => [row.id, `${row.when} -> ${row.then}`]));
  assert.match(text.alarm, /hostile ≥ 0\.7.*any_attack.*0\.3.*->.*counter.*kind.*severity/);
  assert.match(text.forced_pick, /hostile ≥ 0\.7.*any_attack < 0\.3.*->.*one scout/);
  assert.match(text.unsure, /0\.3 ≤ hostile < 0\.7.*->.*one scout/);
  assert.match(text.pass, /hostile < 0\.3.*->.*let through/);
  assert.match(text.silent, /failed.*->.*nobody is sent.*never read as a no/);
});

test("for every answer of the fixture round the active branch and the active row are the one decide() took", () => {
  const seen = { alarm: 0, unsure: 0, pass: 0, silent: 0, notLooked: 0 };
  for (const pair of PAIRS) {
    const model = reportOf(pair);
    const what = `${pair.lookout.name} ${pair.event.id}`;
    if (pair.outcome === null || pair.outcome.decision === null) {
      // The castle did not look: nothing was decided here.
      assert.deepEqual(activeBranches(model), [], what);
      assert.deepEqual(activeRows(model), [], what);
      assert.equal(model.action, null, what);
      assert.equal(model.row, null, what);
      seen.notLooked += 1;
      continue;
    }
    const { action } = decide(pair.answer, CONFIG.thresholds);
    assert.equal(action, pair.outcome.decision.action, what);
    assert.deepEqual(activeBranches(model), [action], what);
    assert.equal(activeRows(model).length, 1, what);
    assert.equal(activeRows(model)[0].action, action, what);
    assert.equal(activeRows(model)[0].id, model.row, what);
    assert.equal(model.action, action, what);
    seen[action] += 1;
  }
  // The fixture round has every case, so none of the branches above went untested.
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `the fixture round has a "${name}" case`);
});

test("hand-made answers land on the row the truth table gives them, forced pick included", () => {
  const rowOf = (over, config) => {
    const model = handMade(over, config);
    assert.equal(activeRows(model).length, 1);
    assert.deepEqual(activeBranches(model).length, 1);
    return [activeRows(model)[0].id, activeBranches(model)[0]];
  };
  assert.deepEqual(rowOf({ hostile: 0.93, any_attack: 0.95 }), ["alarm", "alarm"]);
  assert.deepEqual(rowOf({ hostile: 0.7, any_attack: 0.3 }), ["alarm", "alarm"], "both thresholds are inclusive");
  assert.deepEqual(rowOf({ hostile: 0.93, any_attack: null }), ["alarm", "alarm"], "a missing companion leaves the choice alone");
  assert.deepEqual(rowOf({ hostile: 0.93, any_attack: 0.1 }), ["forced_pick", "unsure"]);
  assert.deepEqual(rowOf({ hostile: 0.7, any_attack: 0.29 }), ["forced_pick", "unsure"]);
  assert.deepEqual(rowOf({ hostile: 0.69, any_attack: 0.95 }), ["unsure", "unsure"]);
  assert.deepEqual(rowOf({ hostile: 0.5, any_attack: 0.1 }), ["unsure", "unsure"], "the middle is the middle whatever the companion says");
  assert.deepEqual(rowOf({ hostile: 0.3, any_attack: 0.95 }), ["unsure", "unsure"]);
  assert.deepEqual(rowOf({ hostile: 0.29, any_attack: 0.95 }), ["pass", "pass"]);
  assert.deepEqual(rowOf({ hostile: 0.05, any_attack: 0.02 }), ["pass", "pass"]);
  assert.deepEqual(rowOf({ ok: false, error: "timeout", hostile: null }), ["silent", "silent"]);
  assert.deepEqual(rowOf({ hostile: null }), ["silent", "silent"], "an answer without a number is silent, not a no");
  assert.equal(handMade({ hostile: 0.5 }).table.find((row) => row.active).middle, true);
  assert.equal(handMade({ hostile: 0.93, any_attack: 0.1 }).table.find((row) => row.active).middle, false);
});

test("the thresholds in the code and the table are read from the config", () => {
  const strict = { ...CONFIG, thresholds: { alarm: 0.9, unsure: 0.5 } };
  const model = handMade({ hostile: 0.8, any_attack: 0.95 }, strict);
  assert.deepEqual(activeBranches(model), ["unsure"]);
  assert.equal(activeRows(model)[0].id, "unsure");
  const code = model.code.map((line) => line.code).join("\n");
  assert.match(code, /hostile >= 0\.9/);
  assert.match(code, /hostile >= 0\.5/);
  assert.match(code, /any_attack < 0\.5/);
  assert.doesNotMatch(code, /0\.7|0\.3/);
  const table = JSON.stringify(model.table);
  assert.match(table, /hostile ≥ 0\.9/);
  assert.match(table, /0\.5 ≤ hostile < 0\.9/);
  assert.doesNotMatch(table, /0\.7|0\.3/);
  // Same answer under the stock thresholds is an alarm.
  assert.deepEqual(activeBranches(handMade({ hostile: 0.8, any_attack: 0.95 })), ["alarm"]);
});

test("the code is decide() as written: silent first, then forced pick, alarm, unsure, pass", () => {
  const model = handMade({ hostile: 0.93, any_attack: 0.95, kind: "ladder_crew", severity: 3.8 });
  assert.deepEqual(
    model.code.map((line) => line.branch),
    ["silent", null, "alarm", "alarm", "unsure", "unsure", "pass", "pass", null],
  );
  const code = model.code.map((line) => line.code);
  assert.match(code[0], /^if \(!answer\.ok \|\| !isNumber\(hostile\)\)/);
  assert.match(code[1], /^const forcedPick = isNumber\(any_attack\) && any_attack < 0\.3;$/);
  assert.match(code[2], /^if \(hostile >= 0\.7 && !forcedPick\) \{$/);
  assert.match(code[3], /COUNTERS\[kind\].*squadFor\(severity\)/);
  assert.match(code[4], /^\} else if \(hostile >= 0\.3\) \{$/);
  assert.match(code[5], /scout/);
  assert.match(code[6], /^\} else \{$/);
  assert.equal(code[8], "}");
  for (const line of model.code) {
    assert.equal(typeof line.active, "boolean");
    assert.equal(line.text, line.note === null ? line.code : `${line.code}  // ${line.note}`);
  }
});

test("the code names the recorded values next to the condition each one feeds", () => {
  const model = handMade({ hostile: 0.931, any_attack: 0.952, kind: "ladder_crew", severity: 2.6 });
  const [silent, forced, alarm, send] = model.code;
  assert.match(silent.note, /ok = true/);
  assert.deepEqual(forced.uses, ["any_attack"]);
  assert.match(forced.note, /any_attack = 0\.952/);
  assert.match(forced.note, /false/);
  assert.deepEqual(alarm.uses, ["hostile", "any_attack"]);
  assert.match(alarm.note, /hostile = 0\.931/);
  assert.deepEqual(send.uses, ["kind", "severity"]);
  assert.match(send.note, /kind = "ladder_crew"/);
  assert.match(send.note, new RegExp(COUNTERS.ladder_crew.unit.replace("+", "\\+")));
  assert.match(send.note, /severity = 2\.6\b/);
  assert.match(send.note, /2 squads/);

  // A value just under the line is shown as recorded, not rounded onto it.
  const under = handMade({ hostile: 0.699, any_attack: 0.95 });
  assert.match(under.code[2].note, /hostile = 0\.699/);
  assert.deepEqual(activeBranches(under), ["unsure"]);

  const forcedPick = handMade({ hostile: 0.93, any_attack: 0.1 });
  assert.match(forcedPick.code[1].note, /any_attack = 0\.1 .*true/);

  const failed = handMade({ ok: false, error: "timeout", hostile: null, any_attack: null, kind: null, severity: null });
  assert.match(failed.code[0].note, /ok = false/);
  assert.match(failed.code[0].note, /timeout/);
});

test("in the code the recorded numbers are the recorded numbers", () => {
  for (const pair of PAIRS) {
    if (!pair.outcome?.decision || pair.answer.ok !== true) continue;
    const model = reportOf(pair);
    const notes = model.code.map((line) => line.note ?? "").join(" | ");
    const hostile = /hostile = ([0-9.e+-]+)/.exec(notes);
    const anyAttack = /any_attack = ([0-9.e+-]+)/.exec(notes);
    const severity = /severity = ([0-9.e+-]+)/.exec(notes);
    assert.equal(Number(hostile[1]), pair.answer.hostile);
    assert.equal(Number(anyAttack[1]), pair.answer.any_attack);
    assert.equal(Number(severity[1]), pair.answer.severity);
    assert.ok(notes.includes(`kind = "${pair.answer.kind}"`));
  }
});

// ------------------------------------------------------------------ happened

test("every result type has its own plain sentence", () => {
  assert.deepEqual(RESULTS, ["stopped", "late", "wrong_kind", "missed", "false_alarm", "turned_away_festival", "passed", "skipped"]);
  const sentences = new Map();
  for (const pair of PAIRS) {
    if (pair.outcome === null) continue;
    const { happened } = reportOf(pair);
    assert.equal(happened.result, pair.outcome.result);
    assert.ok(typeof happened.sentence === "string" && /\.$/.test(happened.sentence));
    if (sentences.has(happened.result)) assert.equal(happened.sentence, sentences.get(happened.result));
    sentences.set(happened.result, happened.sentence);
  }
  assert.deepEqual([...sentences.keys()].sort(), [...RESULTS].sort(), "the fixture round has every result type");
  assert.equal(new Set(sentences.values()).size, RESULTS.length, "eight different sentences");
  assert.match(sentences.get("stopped"), /stopped/i);
  assert.match(sentences.get("late"), /late/i);
  assert.match(sentences.get("wrong_kind"), /wrong/i);
  assert.match(sentences.get("missed"), /nobody|unopposed/i);
  assert.match(sentences.get("false_alarm"), /harmless/i);
  assert.match(sentences.get("turned_away_festival"), /festival|shoppers/i);
  assert.match(sentences.get("passed"), /harmless|paid/i);
  assert.match(sentences.get("skipped"), /could not afford to look/);
});

test("happened: latency, cost, gold and damage are the recorded and resolved numbers", () => {
  const tidy = (x) => Math.round(x * 1e6) / 1e6;
  for (const pair of PAIRS) {
    if (pair.outcome === null) continue;
    const { happened } = reportOf(pair);
    const what = `${pair.lookout.name} ${pair.event.id}`;
    assert.equal(happened.goldDelta, pair.outcome.goldDelta, what);
    assert.equal(happened.wallDelta, pair.outcome.wallDelta, what);
    assert.equal(happened.kingDelta, pair.outcome.kingDelta, what);
    assert.equal(happened.costUsd, pair.answer.cost_usd, what);
    assert.equal(happened.costGold, tidy(pair.answer.cost_usd * CONFIG.goldPerDollar), what);
    assert.equal(happened.lookPaid, pair.outcome.result !== "skipped", what);
    assert.equal(happened.latencyS, pair.outcome.result === "skipped" ? null : pair.answer.latency_s, what);
    assert.deepEqual(happened.truth, {
      label: pair.event.truth,
      name: CAST[pair.event.truth].name,
      real: CAST[pair.event.truth].real,
      family: CAST[pair.event.truth].family,
      attack: CAST[pair.event.truth].attack,
    });
  }
});

test("happened: what was sent is the unit that stood in the way, with its squad and price", () => {
  let alarms = 0;
  let scouts = 0;
  let nobody = 0;
  for (const pair of PAIRS) {
    if (pair.outcome === null) continue;
    const { happened } = reportOf(pair);
    const { decision, spawnT } = pair.outcome;
    const what = `${pair.lookout.name} ${pair.event.id}`;
    if (spawnT === null) {
      assert.equal(happened.sent, null, what);
      assert.equal(happened.squad, null, what);
      nobody += 1;
      continue;
    }
    assert.equal(happened.sent.unit, decision.counter, what);
    assert.equal(happened.sent.name, COUNTER_TEXT[decision.counter].name, what);
    assert.equal(happened.sent.real, COUNTER_TEXT[decision.counter].real, what);
    assert.equal(happened.sent.squad, decision.squad, what);
    assert.equal(happened.squad, decision.squad, what);
    if (decision.action === "alarm") {
      assert.equal(happened.sent.priceGold, COUNTERS[pair.answer.kind].price * decision.squad, what);
      alarms += 1;
    } else {
      assert.equal(decision.action, "unsure", what);
      assert.equal(happened.sent.priceGold, SCOUT.price, what);
      scouts += 1;
    }
    assert.equal(happened.unpaid, false, what);
  }
  assert.ok(alarms > 0 && scouts > 0 && nobody > 0);
});

test("happened: a counter the castle could not pay for is said to be unpaid, and nobody was sent", () => {
  const event = eventOf(PAIRS.find((p) => p.event.truth === "catapult").event.id);
  const answer = { ...answerOf("fixture-steady", event.id), ok: true, hostile: 0.95, any_attack: 0.95, kind: "catapult", severity: 4 };
  const decision = decide(answer, CONFIG.thresholds);
  const outcome = {
    t: event.t, model: "fixture-steady", eventId: event.id, truth: "catapult",
    decision, result: "missed", goldDelta: -1, wallDelta: -60, kingDelta: 0, spawnT: null,
  };
  const { happened } = buildReport({ event, answer, outcome, lookout: lookoutOf("fixture-steady"), questions: QUESTIONS });
  assert.equal(happened.sent, null);
  assert.equal(happened.unpaid, true);
  assert.match(happened.why, /could not pay/);
});

test("happened: a miss says why nobody stood in the way", () => {
  const why = (action) => {
    const pair = PAIRS.find((p) => p.outcome?.result === "missed" && p.outcome.decision.action === action && p.outcome.spawnT === (action === "unsure" ? p.outcome.spawnT : null));
    return pair ? reportOf(pair).happened.why : null;
  };
  assert.match(why("pass"), /let (it|the visitor) through/);
  assert.match(why("unsure"), /scout/);
  assert.match(why("silent"), /failed/);
  const stopped = PAIRS.find((p) => p.outcome?.result === "stopped");
  assert.equal(reportOf(stopped).happened.why, null);
});

test("happened: the display rows show the recorded numbers", () => {
  for (const pair of PAIRS) {
    if (pair.outcome === null || pair.outcome.result === "skipped") continue;
    const { happened } = reportOf(pair);
    const rows = Object.fromEntries(happened.rows.map((row) => [row.label, row.value]));
    const latency = /^([0-9.]+) s$/.exec(rows["Lookout took"]);
    assert.ok(latency, rows["Lookout took"]);
    assert.equal(Number(latency[1]), pair.answer.latency_s);
    const cost = /^\$([0-9.]+) = ([0-9.]+) gold$/.exec(rows["The look cost"]);
    assert.ok(cost, rows["The look cost"]);
    assert.equal(Number(cost[1]), pair.answer.cost_usd);
    assert.ok(rows.Truth.startsWith(CAST[pair.event.truth].name));
    assert.ok(rows.Truth.includes(CAST[pair.event.truth].real));
    for (const label of ["Result", "Truth", "Sent", "Lookout took", "The look cost", "Gold change", "Walls change", "King change"]) {
      assert.ok(typeof rows[label] === "string" && rows[label] !== "", `${label} row`);
    }
  }
});

test("a look without a recorded cost is shown as not recorded, never as a number", () => {
  const pair = PAIRS.find((p) => p.outcome?.result === "passed");
  const { happened } = reportOf({ ...pair, answer: { ...pair.answer, cost_usd: null } });
  assert.equal(happened.costUsd, null);
  assert.equal(happened.costGold, null);
  const row = happened.rows.find((r) => r.label === "The look cost").value;
  assert.match(row, /not recorded/);
  assert.doesNotMatch(row, /\$/);
});

test("skipped: no cards, no branch and no row active, and it says the castle could not afford to look", () => {
  const skipped = PAIRS.filter((p) => p.outcome?.result === "skipped");
  assert.ok(skipped.length > 0, "the fixture round has skipped visitors");
  for (const pair of skipped) {
    assert.equal(pair.outcome.decision, null);
    const model = reportOf(pair);
    assert.equal(model.looked, false);
    assert.deepEqual(model.cards, []);
    assert.deepEqual(activeBranches(model), []);
    assert.deepEqual(activeRows(model), []);
    assert.ok(model.code.every((line) => line.note === null), "no recorded value is plugged into code that did not run");
    assert.match(model.happened.sentence, /could not afford to look/);
    assert.equal(model.happened.sent, null);
    assert.equal(model.seen.record.length > 0, true, "what stood at the gate is still shown");
    const html = renderReport(model);
    checkHtml(html);
    assert.match(visibleText(html), /could not afford to look/);
  }
});

test("a visitor after the king fell: nothing was decided here, and it says so", () => {
  const fallen = PAIRS.filter((p) => p.outcome === null);
  assert.ok(fallen.length > 0, "the fixture round has a castle that falls");
  const model = reportOf(fallen[0]);
  assert.equal(model.looked, false);
  assert.deepEqual(model.cards, []);
  assert.deepEqual(activeBranches(model), []);
  assert.deepEqual(activeRows(model), []);
  assert.equal(model.happened.result, null);
  assert.match(model.happened.sentence, /fallen/);
  assert.equal(model.happened.goldDelta, 0);
  assert.equal(model.happened.truth.label, fallen[0].event.truth);
  checkHtml(renderReport(model));
});

test("a failed call: the cards show the error word, the silent branch is the active one", () => {
  const failed = PAIRS.filter((p) => p.outcome?.decision && p.answer.ok !== true);
  assert.ok(failed.length > 0, "the fixture round has failed calls");
  for (const pair of failed) {
    const model = reportOf(pair);
    assert.equal(model.failed, true);
    assert.equal(model.error, "timeout");
    assert.deepEqual(model.cards.map((card) => card.id), ["any_attack", "hostile", "kind", "severity"]);
    for (const card of model.cards) {
      assert.equal(card.shown, "timeout");
      assert.equal(card.answer, null);
      assert.equal(card.failed, true);
      assert.equal(card.probs, null);
      assert.ok(card.criteria.every((criterion) => criterion.picked === false));
    }
    assert.deepEqual(activeBranches(model), ["silent"]);
    assert.equal(activeRows(model)[0].id, "silent");
    assert.match(visibleText(renderReport(model)), /timeout/);
  }
  const noWord = reportOf({ ...failed[0], answer: { ...failed[0].answer, error: null } });
  assert.equal(noWord.cards[0].shown, "call failed");
});

test("an event with no answer in the recording reads as a failed call, not as a no", () => {
  const pair = PAIRS.find((p) => p.outcome?.result === "passed");
  const outcome = { ...pair.outcome, decision: decide(undefined), result: "missed" };
  const model = buildReport({ event: pair.event, answer: undefined, outcome, lookout: pair.lookout, questions: QUESTIONS });
  assert.equal(model.failed, true);
  assert.deepEqual(activeBranches(model), ["silent"]);
  assert.equal(model.cards[0].shown, "no answer recorded");
  checkHtml(renderReport(model));
});

test("reportFor finds the event, the answer, the outcome and the lookout in a loaded round", () => {
  for (const pair of [PAIRS[3], PAIRS[420], PAIRS[799]]) {
    assert.deepEqual(reportFor(LOADED, pair.lookout.name, pair.event.id), reportOf(pair));
  }
  assert.throws(() => reportFor(LOADED, "fixture-steady", "e9999"), /e9999/);
  assert.throws(() => reportFor(LOADED, "nobody", "e0001"), /nobody/);
  // A round resolved again for another stage speed is read instead of the loaded one.
  const slow = { ...CONFIG, latencyScale: 20 };
  const round = resolve(LOADED.events, LOADED.answersByModel, slow);
  const late = round.timeline.find((o) => o.result === "late" && o.model === "fixture-steady");
  assert.ok(late, "at twenty times its latency the steady fixture is late somewhere");
  assert.equal(reportFor(LOADED, "fixture-steady", late.eventId).happened.result, "stopped");
  assert.equal(reportFor(LOADED, "fixture-steady", late.eventId, { round, config: slow }).happened.result, "late");
});

// ---------------------------------------------------------------- renderReport

test("renderReport: every event of siege-v1 at every fixture lookout is tags from the allowlist with class and data-* only", () => {
  const used = new Set();
  for (const pair of PAIRS) {
    const html = renderReport(reportOf(pair));
    checkHtml(html, `${pair.lookout.name} ${pair.event.id}`);
    for (const name of tagNames(html)) used.add(name);
  }
  assert.equal(PAIRS.length, 800);
  for (const name of used) assert.ok(ALLOWED_TAGS.has(name));
});

test("renderReport: the attack strings of the scenario are on the page as text", () => {
  const shown = (pair) => visibleText(renderReport(reportOf(pair)));
  const withScript = PAIRS.find((p) => /<script/i.test(JSON.stringify(p.event.record)));
  const withQuote = PAIRS.find((p) => /'/.test(p.event.record.path + p.event.record.query + p.event.record.body));
  assert.ok(withScript && withQuote, "the scenario has script tags and quotes in it");
  for (const pair of PAIRS.slice(0, 200)) {
    const text = shown(pair);
    const { record } = pair.event;
    for (const value of [record.method, record.path, record.query, record.body, record.source_ip, ...Object.values(record.headers)]) {
      assert.ok(text.includes(value), `${pair.event.id}: ${value.slice(0, 40)}`);
    }
  }
});

test("renderReport: sections come in the panel's order, with the lookout's badge on top", () => {
  const pair = PAIRS.find((p) => p.outcome?.result === "stopped");
  const html = renderReport(reportOf(pair));
  const order = Array.from(html.matchAll(/data-section="([a-z]+)"/g), (m) => m[1]);
  assert.deepEqual(order, SECTIONS);
  const text = visibleText(html);
  assert.ok(text.indexOf("fixture, not a model") !== -1, "a fixture is always badged");
  assert.ok(text.indexOf("fixture, not a model") < text.indexOf(pair.event.record.path));
  assert.ok(text.includes("fixture-steady"));
  assert.ok(text.includes(pair.event.id));
  assert.match(html, /data-result="stopped"/);
  assert.equal((html.match(/data-active="true"/g) ?? []).length, 3, "two code lines and one table row");
  assert.match(html, /<tr class="[a-z -]*" data-row="alarm" data-active="true" data-middle="false">/);
  assert.match(html, /data-row="unsure" data-active="false" data-middle="true"/);
});

test("renderReport: the numbers on the page are the recorded ones", () => {
  for (const pair of PAIRS) {
    if (!pair.outcome?.decision || pair.answer.ok !== true) continue;
    const text = visibleText(renderReport(reportOf(pair)));
    const { answer } = pair;
    const cards = cardAnswers(reportOf(pair));
    assert.deepEqual([cards[0].text, cards[1].text, cards[3].text], [String(answer.any_attack), String(answer.hostile), String(answer.severity)]);
    assert.ok(text.includes(`hostile = ${answer.hostile}`));
    assert.ok(text.includes(QUESTIONS.kind_options[answer.kind]));
    assert.ok(text.includes(CAST[answer.kind].name));
    assert.ok(text.includes(`${answer.latency_s} s`));
    assert.ok(text.includes(QUESTIONS.questions.hostile.instructions));
    assert.ok(text.includes(QUESTIONS.questions.kind.criteria.stolen_session));
  }
});

test("renderReport: a lookout without a badge is badged as a fixture unless it is plainly a recording", () => {
  const pair = PAIRS[0];
  const unknown = renderReport(reportOf({ ...pair, lookout: { name: "x" } }));
  assert.ok(visibleText(unknown).includes("fixture, not a model"));
  const live = reportOf({ ...pair, lookout: { name: "jev", modelId: "jev-1.14.0", fixture: false, badge: "recorded 2026-11-28" } });
  assert.equal(live.lookout.badge, "recorded 2026-11-28");
  assert.ok(!visibleText(renderReport(live)).includes("fixture"));
  const lying = reportOf({ ...pair, lookout: { name: "x", fixture: true, badge: "recorded 2026-11-28" } });
  assert.equal(lying.lookout.badge, "fixture, not a model", "a fixture cannot carry a recording's badge");
});

// A visitor made of markup, asked with questions made of markup.
const poisoned = () => {
  const all = PAYLOADS.join(" ");
  const event = {
    id: "e0001",
    wave: 1,
    t: 0.5,
    truth: "archers",
    record: {
      method: "POST",
      path: `/reviews/${SCRIPT}${IMG}`,
      query: `q=${LINK}`,
      headers: { host: "shop.example.com", referer: LINK, "x-note": IMG, [`x-${IMG}`]: SCRIPT, cookie: QUOTE },
      source_ip: "192.0.2.7",
      body: `review=${SCRIPT}&more=${IMG}&link=${LINK}&q=${QUOTE}`,
    },
    facts: { requests_from_source_10s: 1, failed_logins_60s: 0, session_origin_changed: false, site_requests_10s: 80, distinct_sources_10s: 30 },
  };
  const questions = structuredClone(QUESTIONS);
  questions.questions.hostile.instructions += ` ${all}`;
  questions.questions.hostile.criteria.true += ` ${SCRIPT}`;
  questions.questions.any_attack.criteria.false += ` ${IMG}`;
  questions.questions.kind.criteria.cross_site_scripting += ` ${LINK} ${SCRIPT} ${IMG}`;
  questions.questions.severity.criteria[4] += ` ${all}`;
  questions.state_constants.shop.about += ` ${all}`;
  questions.state_constants.facts_guide.failed_logins_60s.usual += ` ${IMG}`;
  const answer = {
    event_id: "e0001", model: "fake:steady", ok: true, error: null,
    any_attack: 0.97, hostile: 0.96, kind: "archers",
    kind_probs: { archers: 0.9, ladder_crew: 0.06, catapult: 0.04 },
    severity: 3, latency_s: 0.3, input_tokens: 1, output_tokens: 1, cost_usd: 0.0001,
  };
  const decision = decide(answer, CONFIG.thresholds);
  const outcome = {
    t: 0.5, model: "fixture-steady", eventId: "e0001", truth: "archers",
    decision, result: "stopped", goldDelta: -101.25, wallDelta: 0, kingDelta: 0, spawnT: 1.3,
  };
  return { event, questions, answer, outcome, lookout: lookoutOf("fixture-steady") };
};

test("renderReport: script tags, onerror handlers and javascript: links in a request and in the questions are visible text only", () => {
  const html = renderReport(buildReport(poisoned()));
  checkHtml(html, "poisoned report");
  assert.doesNotMatch(html, /<script|<img|<a[\s>]/i);
  for (const [tag] of html.matchAll(/<[^>]*>/g)) {
    assert.doesNotMatch(tag, /\s(on[a-z]+|href|src|style)=/i, "no attribute a browser would act on, in any tag");
  }
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("&lt;a href=&quot;javascript:alert(1)&quot;&gt;x&lt;/a&gt;"));

  const text = visibleText(html);
  const { event, questions } = poisoned();
  for (const value of [
    event.record.path,
    event.record.query,
    event.record.body,
    ...Object.keys(event.record.headers),
    ...Object.values(event.record.headers),
    questions.questions.hostile.instructions,
    questions.questions.hostile.criteria.true,
    questions.questions.any_attack.criteria.false,
    questions.questions.kind.criteria.cross_site_scripting,
    questions.questions.severity.criteria[4],
    questions.state_constants.shop.about,
    questions.state_constants.facts_guide.failed_logins_60s.usual,
  ]) {
    assert.ok(text.includes(value), `shown as text: ${value.slice(0, 50)}`);
  }
});

test("renderReport: markup in the recording, the lookout and the question names is text too", () => {
  for (const payload of PAYLOADS) {
    const base = poisoned();
    const questions = structuredClone(QUESTIONS);
    // A question id, an option name and a type that are markup.
    questions.questions = { [payload]: { type: payload, instructions: payload, criteria: { [payload]: payload } }, ...questions.questions };
    questions.kind_options.archers = payload;
    questions.questions.kind.criteria = { [payload]: payload, ...questions.questions.kind.criteria };
    const answer = {
      ...base.answer,
      kind: payload,
      kind_probs: { [payload]: 0.9, archers: 0.1 },
      [payload]: payload,
    };
    const lookout = { name: payload, modelId: payload, fixture: false, badge: payload };
    const outcome = { ...base.outcome, decision: { action: "alarm", counter: payload, squad: 2 }, result: payload, truth: payload };
    const event = { ...base.event, id: payload, truth: payload };
    const html = renderReport(buildReport({ event, answer, outcome, lookout, questions }));
    checkHtml(html, `payload ${payload}`);
    assert.ok(visibleText(html).includes(payload));

    const failed = { ...base.answer, ok: false, error: payload, hostile: null, any_attack: null, kind: null, kind_probs: null, severity: null };
    const silent = { ...base.outcome, decision: decide(failed), result: "missed", spawnT: null };
    const failedHtml = renderReport(buildReport({ ...base, answer: failed, outcome: silent }));
    checkHtml(failedHtml, `failed call with ${payload}`);
    assert.ok(visibleText(failedHtml).includes(payload), "the error word is shown as it was recorded");
  }
});

// Replaces every string in a JSON value, keys included, by one that is markup.
const poisonEverything = (value, payload) => {
  if (typeof value === "string") return `${value}${payload}`;
  if (Array.isArray(value)) return value.map((item) => poisonEverything(item, payload));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [`${key}${payload}`, poisonEverything(item, payload)]));
  }
  return value;
};
// The same, but keys stay, so the code still finds its fields.
const poisonValues = (value, payload) => {
  if (typeof value === "string") return `${value}${payload}`;
  if (Array.isArray(value)) return value.map((item) => poisonValues(item, payload));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, poisonValues(item, payload)]));
  }
  return value;
};

test("renderReport: with every string of every input turned into markup the page is still text in the template's tags", () => {
  const picks = [PAIRS[0], PAIRS.find((p) => p.outcome?.result === "stopped"), PAIRS.find((p) => p.outcome?.result === "skipped"),
    PAIRS.find((p) => p.outcome?.decision && p.answer.ok !== true), PAIRS.find((p) => p.outcome === null)];
  for (const payload of PAYLOADS) {
    for (const poison of [poisonValues, poisonEverything]) {
      for (const pair of picks) {
        const args = {
          event: poison(pair.event, payload),
          answer: poison(pair.answer, payload),
          outcome: pair.outcome === null ? null : poison(pair.outcome, payload),
          lookout: poison(pair.lookout, payload),
          questions: poison(QUESTIONS, payload),
        };
        checkHtml(renderReport(buildReport(args)), `${poison.name} ${payload}`);
        checkHtml(renderReport(buildReport({ ...args, questions: null })), `${poison.name} ${payload}, no questions`);
      }
    }
  }
});

test("buildReport and renderReport take broken input without throwing and without markup", () => {
  const pair = PAIRS[0];
  const oddities = [
    { event: { id: "e1", truth: "benign" } },
    { event: { id: "e1", truth: "nonsense", record: null, facts: null } },
    { event: { id: "e1", truth: "constructor", record: "text", facts: [1, 2] } },
    { event: { ...pair.event, record: { ...pair.event.record, headers: null, body: { a: [1, SCRIPT] }, extra: 7 } } },
    { answer: { ok: true, hostile: 0.9, any_attack: 0.9, kind: "constructor", severity: "high", kind_probs: "x" } },
    { answer: { ok: true, hostile: 0.9, any_attack: 0.9, kind: "__proto__", severity: null, kind_probs: { toString: 1, a: "b" } } },
    { answer: { ok: true, hostile: 0.9, kind: 7, latency_s: "fast", cost_usd: "free" } },
    { questions: { questions: { kind: { type: "choice", criteria: "x" }, severity: { type: "score", criteria: { a: 1 } }, odd: null } } },
    { questions: { questions: { hostile: { type: "noul", criteria: null } }, kind_options: null, state_constants: { shop: "x", facts_guide: [] } } },
    { questions: {} },
    { lookout: null },
    { outcome: { decision: { action: "alarm", counter: null, squad: 9 }, result: "stopped", spawnT: 1 } },
    { outcome: { decision: { action: "nonsense" }, result: "nonsense" } },
    { config: undefined },
  ];
  for (const odd of oddities) {
    const args = { event: pair.event, answer: pair.answer, outcome: pair.outcome, lookout: pair.lookout, questions: QUESTIONS, ...odd };
    const model = buildReport(args);
    checkHtml(renderReport(model), JSON.stringify(odd).slice(0, 80));
  }
  const strange = buildReport({ event: { id: "e1", truth: "constructor" }, answer: { ok: true, hostile: 0.9, any_attack: 0.9, kind: "constructor" }, outcome: null, lookout: null, questions: null });
  assert.equal(strange.happened.truth.name, null, "a label the cast does not have gets no borrowed name");
});

test("a record with fields the template does not know is still shown whole", () => {
  const pair = PAIRS[0];
  const event = { ...pair.event, record: { ...pair.event.record, protocol: "HTTP/2", trailers: { a: "1", b: "2" }, port: 443, tls: true } };
  const { seen } = reportOf({ ...pair, event });
  const rows = Object.fromEntries(seen.record.map((row) => [row.label, row.value]));
  assert.equal(rows.protocol, "HTTP/2");
  assert.equal(rows["trailers.a"], "1");
  assert.equal(rows["trailers.b"], "2");
  assert.equal(rows.port, "443");
  assert.equal(rows.tls, "true");
});

// -------------------------------------------------------------------- summarise

const median = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2 === 1 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} against ${expected}`);

test("summarise: one entry per lookout, in the board's order, measured from the recording", () => {
  const summary = summarise(LOADED);
  assert.deepEqual(summary.map((entry) => entry.name), LOADED.lookouts.map((lookout) => lookout.name));
  for (const entry of summary) {
    const answers = LOADED.answersByModel[entry.name];
    const answered = answers.filter((answer) => answer.ok === true);
    const lookout = lookoutOf(entry.name);
    assert.deepEqual(
      [entry.modelId, entry.fixture, entry.badge, entry.unpricedLooks],
      [lookout.modelId, true, "fixture, not a model", 0],
    );
    assert.equal(entry.looks, 200);
    assert.equal(entry.answered, answered.length);
    assert.equal(entry.failedCalls, 200 - answered.length);
    near(entry.medianLatencyS, median(answered.map((answer) => answer.latency_s)), "median latency");
    near(entry.totalCostUsd, answers.reduce((sum, answer) => sum + answer.cost_usd, 0), "total cost");
    near(entry.costPerLookUsd, answered.reduce((sum, answer) => sum + answer.cost_usd, 0) / answered.length, "cost per look");
    near(entry.costPerMillionUsd, entry.costPerLookUsd * 1e6, "per million");
    const castle = LOADED.round.castles[entry.name];
    assert.deepEqual(entry.final, { gold: castle.gold, kingHp: castle.kingHp, wallHp: castle.wallHp, alive: castle.alive });
    assert.deepEqual(entry.stats, castle.stats);
  }
  // Counted with grep in the recording files: 5 lines with "ok": false, all in fixture-slow.
  assert.deepEqual(summary.map((entry) => entry.failedCalls), [0, 5, 0, 0]);
  assert.deepEqual(Object.keys(summary[0]), [
    "name", "label", "questions", "copiedFrom", "modelId", "fixture", "badge", "looks", "answered", "failedCalls", "medianLatencyS",
    "totalCostUsd", "costPerLookUsd", "costPerMillionUsd", "unpricedLooks", "final", "stats", "game",
  ]);
});

// What the resolved round says a castle met, counted here from the timeline.
const metBy = (name, round = LOADED.round) => {
  const rows = round.timeline.filter((outcome) => outcome.model === name);
  const cost = new Map(LOADED.answersByModel[name].map((answer) => [answer.event_id, answer.cost_usd]));
  const looked = rows.filter((outcome) => outcome.decision !== null);
  return {
    rows,
    looked,
    attackers: rows.filter((outcome) => Object.hasOwn(COUNTERS, outcome.truth)),
    paid: looked.reduce((sum, outcome) => sum + cost.get(outcome.eventId), 0),
  };
};

test("summarise: game says what the castle met in the game, apart from what the recording holds", () => {
  const summary = summarise(LOADED);
  const attackers = LOADED.events.filter((event) => Object.hasOwn(COUNTERS, event.truth)).length;
  assert.equal(attackers, 72);
  for (const entry of summary) {
    const { game, stats } = entry;
    const met = metBy(entry.name);
    assert.deepEqual(Object.keys(game), [
      "visitors", "faced", "looked", "skipped", "notReached", "paidUsd", "medianLatencyS",
      "attackers", "attackersFaced", "attackersUnjudged", "harmlessFaced", "fell", "fellAt",
    ]);
    assert.equal(game.visitors, 200);
    assert.equal(game.attackers, 72);
    assert.equal(game.faced, met.rows.length, entry.name);
    assert.equal(game.looked, met.looked.length, entry.name);
    assert.equal(game.skipped, stats.skipped, entry.name);
    assert.equal(game.looked + game.skipped + game.notReached, game.visitors, `${entry.name}: every visitor is in one of the three`);
    assert.equal(game.attackersFaced, met.attackers.length, entry.name);
    assert.equal(game.harmlessFaced, game.faced - game.attackersFaced, entry.name);
    assert.equal(
      stats.stopped + stats.lateStops + stats.wrongKind + stats.missed + game.attackersUnjudged,
      game.attackersFaced,
      `${entry.name}: the attacker counts add up to the attackers faced`,
    );
    near(game.paidUsd, met.paid, `${entry.name} paid for looks`);
    assert.ok(game.paidUsd <= entry.totalCostUsd + 1e-12);
    assert.equal(game.fell, entry.final.alive === false);
  }
  const by = Object.fromEntries(summary.map((entry) => [entry.name, entry]));

  // A castle that stood to the end met everything, and paid for the whole recording.
  for (const name of ["fixture-steady", "fixture-slow"]) {
    const { game } = by[name];
    assert.deepEqual([game.faced, game.looked, game.skipped, game.notReached, game.attackersFaced], [200, 200, 0, 0, 72], name);
    assert.equal(game.paidUsd, by[name].totalCostUsd);
    assert.deepEqual([game.fell, game.fellAt], [false, null]);
  }

  // The sloppy castle fell at its 100th visitor: half the test set never reached it.
  const sloppy = by["fixture-sloppy"].game;
  assert.deepEqual([sloppy.faced, sloppy.looked, sloppy.skipped, sloppy.notReached], [100, 100, 0, 100]);
  assert.deepEqual([sloppy.attackersFaced, sloppy.attackersUnjudged, sloppy.harmlessFaced], [36, 0, 64]);
  assert.equal(by["fixture-sloppy"].looks, 200, "the recording still holds an answer to every visitor");
  near(sloppy.paidUsd, 0.0088243, "sloppy paid");
  assert.equal(sloppy.fell, true);
  const lastSloppy = metBy("fixture-sloppy").rows.at(-1);
  assert.deepEqual(sloppy.fellAt, { eventId: lastSloppy.eventId, wave: eventOf(lastSloppy.eventId).wave, t: lastSloppy.t });
  assert.equal(lastSloppy.kingDelta < 0, true, "that is the visitor that killed the king");

  // The pricey castle went broke, skipped, then fell.
  const pricey = by["fixture-pricey"].game;
  assert.deepEqual([pricey.faced, pricey.looked, pricey.skipped, pricey.notReached], [139, 123, 16, 61]);
  assert.equal(pricey.attackersFaced, 51);
  near(pricey.paidUsd, 0.650694, "pricey paid");
  near(by["fixture-pricey"].totalCostUsd, 1.05843, "pricey, whole recording");
  assert.equal(pricey.fell, true);
});

test("summarise: the game side follows the round it is given", () => {
  const slow = { ...CONFIG, latencyScale: 20 };
  const round = resolve(LOADED.events, LOADED.answersByModel, slow);
  const [steady] = summarise(LOADED, { round });
  assert.deepEqual(steady.stats, round.castles["fixture-steady"].stats);
  assert.ok(steady.stats.lateStops > 0);
  assert.equal(steady.game.faced, metBy("fixture-steady", round).rows.length);
  assert.equal(steady.looks, 200, "the recording is the same whatever the stage speed");
  assert.deepEqual(summarise(LOADED)[0].stats, LOADED.round.castles["fixture-steady"].stats);
});

// A tiny round that was really played: harmless visitors, one live lookout "a"
// that lets them through, resolved by the real rules.
const playedLoaded = (answers, truth = "benign") => {
  const events = answers.map((answer, index) => ({ id: answer.event_id, wave: 1, t: index + 1, truth, record: {}, facts: {} }));
  const answersByModel = { a: answers };
  return {
    meta: { round: "tiny" },
    events,
    answersByModel,
    lookouts: [{ name: "a", modelId: "model-a", file: "a.jsonl", fixture: false, badge: "recorded 2026-11-28" }],
    round: resolve(events, answersByModel, CONFIG),
  };
};
const pass = (n, over = {}) => look(n, { hostile: 0.1, any_attack: 0.1, kind: "ram", severity: 0, ...over });

test("summarise: what a castle paid has no hole in it either", () => {
  const loadedWith = playedLoaded;
  assert.equal(summarise(loadedWith([pass(1), pass(2), pass(3)]))[0].game.paidUsd, 0.003);
  assert.equal(summarise(loadedWith([pass(1), pass(2, { cost_usd: null }), pass(3)]))[0].game.paidUsd, null);
  // A failed call is paid for like any other look; one without a recorded cost adds nothing.
  assert.equal(summarise(loadedWith([pass(1), pass(2, { ok: false, cost_usd: 0.004 }), pass(3)]))[0].game.paidUsd, 0.006);
  assert.equal(summarise(loadedWith([pass(1), pass(2, { ok: false, cost_usd: null }), pass(3)]))[0].game.paidUsd, 0.002);
});

const tinyLoaded = (answers, over = {}) => ({
  meta: { round: "tiny" },
  events: answers.map((answer) => ({ id: answer.event_id })),
  answersByModel: { a: answers },
  lookouts: [{ name: "a", modelId: "model-a", file: "a.jsonl", fixture: false, badge: "recorded 2026-11-28", unpricedLooks: 0, ...over }],
  round: { castles: { a: { gold: 1, kingHp: 2, wallHp: 3, alive: true, stats: { stopped: 4, missed: 5, falseAlarms: 6, wrongKind: 7, skipped: 8, lateStops: 9 } } }, timeline: [] },
});
const look = (n, over = {}) => ({ event_id: `e${n}`, ok: true, latency_s: n, cost_usd: 0.001, ...over });

test("summarise: the median is the middle of the answered looks, and the mean of the two middle ones", () => {
  assert.equal(summarise(tinyLoaded([look(5), look(1), look(3)]))[0].medianLatencyS, 3);
  assert.equal(summarise(tinyLoaded([look(4), look(1), look(3), look(2)]))[0].medianLatencyS, 2.5);
  // A timeout is a failed call; its ten seconds are not an answer's latency.
  const withTimeout = summarise(tinyLoaded([look(1), look(2), look(3), look(10, { ok: false, cost_usd: 0 })]))[0];
  assert.equal(withTimeout.medianLatencyS, 2);
  assert.equal(withTimeout.failedCalls, 1);
  assert.equal(withTimeout.answered, 3);
  assert.equal(withTimeout.looks, 4);
  const none = summarise(tinyLoaded([look(1, { ok: false }), look(2, { ok: false })]))[0];
  assert.equal(none.medianLatencyS, null);
  assert.equal(none.costPerLookUsd, null);
});

test("summarise: a cost is null when any answered look has none, never a guess", () => {
  const unpriced = summarise(tinyLoaded([look(1), look(2, { cost_usd: null }), look(3)], { unpricedLooks: 1 }))[0];
  assert.equal(unpriced.totalCostUsd, null);
  assert.equal(unpriced.costPerLookUsd, null);
  assert.equal(unpriced.costPerMillionUsd, null);
  assert.equal(unpriced.unpricedLooks, 1);
  // Counted from the recording even when the lookout entry does not say.
  const counted = tinyLoaded([look(1), look(2, { cost_usd: null }), look(3, { cost_usd: "0.001" })]);
  delete counted.lookouts[0].unpricedLooks;
  assert.equal(summarise(counted)[0].unpricedLooks, 2);
  assert.equal(summarise(counted)[0].totalCostUsd, null);
  // A failed call without a cost is not an unpriced look: the rest still adds up.
  const failed = summarise(tinyLoaded([look(1), look(2, { ok: false, cost_usd: null }), look(3)]))[0];
  assert.equal(failed.totalCostUsd, 0.002);
  assert.equal(failed.costPerLookUsd, 0.001);
  assert.equal(failed.unpricedLooks, 0);
  // What a failed call did cost is part of the total, not of the price of a look.
  const paidFailure = summarise(tinyLoaded([look(1), look(2, { ok: false, cost_usd: 0.004 }), look(3)]))[0];
  assert.equal(paidFailure.totalCostUsd, 0.006);
  assert.equal(paidFailure.costPerLookUsd, 0.001);
});

test("summarise: a lookout with no castle in the round has no final state, not an invented one", () => {
  const loaded = tinyLoaded([look(1)]);
  loaded.round = { castles: {}, timeline: [] };
  const [entry] = summarise(loaded);
  assert.equal(entry.final, null);
  assert.equal(entry.stats, null);
  assert.equal(entry.game, null);
  const html = renderClosing({ paper: PAPER, summary: [entry], meta: loaded.meta });
  checkHtml(html);
  const { visitors, attackers } = ownTables(html);
  assert.ok(visitors.rows[0].slice(1).every((cell) => cell === "no castle"));
  assert.ok(attackers.rows[0].slice(1).every((cell) => cell === "no castle"));
});

// ---------------------------------------------------------------- renderClosing

test("renderClosing: the paper's numbers with their source line, each with where it stands", () => {
  const html = renderClosing({ paper: PAPER, summary: summarise(LOADED), meta: META });
  checkHtml(html, "closing card");
  const text = visibleText(html);
  assert.ok(text.includes("Jev-IDS, arXiv:2610.01079v1, Tables 2-4"));
  assert.ok(text.includes("NSL-KDD, 2,000 flows"));
  for (const number of ["0.856", "0.953", "0.778", "0.880", "0.942", "0.826", "315 ms", "2.42 s", "$74", "$1,651"]) {
    assert.ok(text.includes(number), number);
  }
  assert.ok(text.includes("Table 2, k = 1") && text.includes("Table 4, k = 1"));
  assert.ok(text.includes("Gemini 3.6 Flash"));
  for (const note of PAPER.notes) assert.ok(text.includes(note));
  assert.match(text, /not the more accurate/);
});

test("renderClosing: beside them this round's own numbers per lookout, under 'our own test set', each with its badge", () => {
  const summary = summarise(LOADED);
  const html = renderClosing({ paper: PAPER, summary, meta: META });
  const text = visibleText(html);
  assert.ok(text.includes("our own test set"));
  assert.ok(text.indexOf("Jev-IDS, arXiv") < text.indexOf("our own test set"), "the paper first, our round beside it");
  const own = text.slice(text.indexOf("our own test set"));
  assert.doesNotMatch(own, /0\.856|0\.880|\$1,651/, "the paper's numbers are not repeated among ours");
  for (const entry of summary) {
    assert.ok(own.includes(entry.name), entry.name);
    assert.ok(own.includes(entry.modelId), entry.modelId);
    assert.ok(own.includes(formatMs(entry.medianLatencyS * 1000)), `${entry.name} median latency`);
    assert.ok(own.includes(String(entry.failedCalls)));
    assert.ok(own.includes(String(entry.stats.stopped)));
  }
  assert.equal((own.match(/fixture, not a model/g) ?? []).length >= summary.length, true, "every fixture row is badged");
  assert.equal((html.match(/data-lookout-row="true"/g) ?? []).length, 3 * summary.length, "one row per lookout in each of the three tables");
  assert.ok(own.includes("fixture") && /say nothing about any model/.test(own), "a round of fixtures says so in words");
  assert.ok(own.includes("siege-v1.jsonl"));
});

// The three tables of "our own test set": header texts, and per lookout row the cell texts.
const ownTables = (html) =>
  Object.fromEntries(
    Array.from(html.matchAll(/<table class="own-table" data-base="([a-z-]+)">(.*?)<\/table>/gs), ([, base, inside]) => [
      base,
      {
        headers: Array.from(inside.matchAll(/<th>(.*?)<\/th>/gs), (found) => visibleText(found[1]).trim()),
        rows: Array.from(inside.matchAll(/<tr class="own-row"[^>]*>(.*?)<\/tr>/gs), (row) =>
          Array.from(row[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs), (cell) => visibleText(cell[1]).replace(/\s+/g, " ").trim()),
        ),
        fell: Array.from(inside.matchAll(/<tr class="own-row"[^>]*data-fell="(true|false)"/g), (found) => found[1] === "true"),
      },
    ]),
  );
// One lookout's row of one table, keyed by column header.
const ownRow = (table, name) => {
  const row = table.rows.find((cells) => cells[0].startsWith(name));
  assert.ok(row, `a row for ${name}`);
  assert.equal(row.length, table.headers.length);
  return Object.fromEntries(table.headers.map((header, index) => [header, row[index]]));
};

test("renderClosing: what the recording holds and what the castle met stand in separate, named tables", () => {
  const summary = summarise(LOADED);
  const html = renderClosing({ paper: PAPER, summary, meta: META });
  checkHtml(html, "closing card");
  const tables = ownTables(html);
  assert.deepEqual(Object.keys(tables), ["recording", "visitors", "attackers"]);
  assert.deepEqual(tables.recording.headers, [
    "lookout", "visitors asked about", "failed calls", "median latency", "cost per look", "per million looks", "cost of the whole recording",
  ]);
  assert.deepEqual(tables.visitors.headers, [
    "lookout", "visitors faced", "looked at", "skipped, could not pay", "never reached", "paid for looks", "median answer time", "king", "walls", "gold",
  ]);
  assert.deepEqual(tables.attackers.headers, [
    "lookout", "attackers faced", "stopped", "late", "wrong kind", "missed", "walked in unjudged", "harmless faced", "false alarms",
  ]);
  for (const table of Object.values(tables)) {
    assert.equal(table.rows.length, summary.length);
    for (const row of table.rows) assert.match(row[0], /fixture, not a model/, "the badge is on every row of every table");
    // The two headers that hid the base are gone.
    assert.ok(!table.headers.includes("looks") && !table.headers.includes("total cost") && !table.headers.includes("skipped"));
  }

  // Each table is headed by the base its numbers are counted on.
  const own = visibleText(html).slice(visibleText(html).indexOf("our own test set")).replace(/\s+/g, " ");
  const at = (words) => {
    assert.ok(own.includes(words), words);
    return own.indexOf(words);
  };
  assert.ok(at("In the recording: all 200 visitors, put to every lookout") < at("visitors asked about"));
  assert.ok(at("In the game: what each castle looked at and paid for") > at("cost of the whole recording"));
  assert.ok(at("In the game: the attackers each castle faced") > at("paid for looks"));
  assert.match(own, /also (about )?the ones its castle never looked at/);
  assert.match(own, /Looked at \+ skipped \+ never reached = the 200 visitors/);
  assert.match(own, /add up to the attackers faced, not to the 72/);

  for (const entry of summary) {
    const recording = ownRow(tables.recording, entry.name);
    const visitors = ownRow(tables.visitors, entry.name);
    const attackers = ownRow(tables.attackers, entry.name);
    assert.equal(recording["visitors asked about"], "200");
    assert.equal(recording["failed calls"], String(entry.failedCalls));
    assert.equal(visitors["visitors faced"], `${entry.game.faced} of 200`);
    assert.equal(
      Number(visitors["looked at"]) + Number(visitors["skipped, could not pay"]) + Number(visitors["never reached"]),
      200,
      `${entry.name}: the row accounts for every visitor`,
    );
    assert.equal(attackers["attackers faced"], `${entry.game.attackersFaced} of 72`);
    assert.equal(
      ["stopped", "late", "wrong kind", "missed", "walked in unjudged"].reduce((sum, header) => sum + Number(attackers[header]), 0),
      entry.game.attackersFaced,
      `${entry.name}: the row accounts for every attacker faced`,
    );
    assert.equal(attackers["harmless faced"], `${entry.game.harmlessFaced} of 128`);
    assert.equal(attackers["false alarms"], String(entry.stats.falseAlarms));
    assert.equal(visitors.king, `${entry.final.kingHp} of ${CONFIG.kingHp}`);
  }
  assert.deepEqual(tables.recording.fell, [], "the recording has no fallen castles in it");
  assert.deepEqual(tables.visitors.fell, [false, false, true, true]);
  assert.deepEqual(tables.attackers.fell, [false, false, true, true]);
});

test("renderClosing: a castle that fell or skipped is not shown as if it had met the whole test set", () => {
  const html = renderClosing({ paper: PAPER, summary: summarise(LOADED), meta: META });
  const tables = ownTables(html);

  // The reviewer's reading "sloppy missed 5, steady missed 7" now comes with what each faced.
  const sloppy = ownRow(tables.attackers, "fixture-sloppy");
  const steady = ownRow(tables.attackers, "fixture-steady");
  assert.deepEqual([sloppy["attackers faced"], sloppy.missed], ["36 of 72", "5"]);
  assert.deepEqual([steady["attackers faced"], steady.missed], ["72 of 72", "7"]);
  assert.deepEqual(
    ["visitors faced", "looked at", "skipped, could not pay", "never reached"].map((header) => ownRow(tables.visitors, "fixture-sloppy")[header]),
    ["100 of 200", "100", "0", "100"],
  );

  // The pricey castle: 200 answers recorded for $1.058, 123 visitors looked at for $0.6507.
  const priceyRecorded = ownRow(tables.recording, "fixture-pricey");
  const pricey = ownRow(tables.visitors, "fixture-pricey");
  assert.equal(priceyRecorded["cost of the whole recording"], formatMoney(summarise(LOADED).find((e) => e.name === "fixture-pricey").totalCostUsd));
  assert.deepEqual(
    ["visitors faced", "looked at", "skipped, could not pay", "never reached", "paid for looks"].map((header) => pricey[header]),
    ["139 of 200", "123", "16", "61", "$0.6506"],
  );
  assert.equal(ownRow(tables.attackers, "fixture-pricey")["attackers faced"], "51 of 72");
  // A castle that stood paid for all of it, and the card says the same number twice.
  assert.equal(ownRow(tables.visitors, "fixture-slow")["paid for looks"], ownRow(tables.recording, "fixture-slow")["cost of the whole recording"]);

  // And in words, once per fallen castle.
  const text = visibleText(html).replace(/\s+/g, " ");
  assert.match(text, /fixture-sloppy fell at visitor e0100 ?, number 100 of 200\. 100 visitors came after it \(36 attackers\): not in any of its counts from the game\./);
  assert.match(text, /fixture-pricey fell at visitor e0139 ?, number 139 of 200\. 61 visitors came after it \(21 attackers\): not in any of its counts from the game\./);
  assert.doesNotMatch(text, /fixture-steady fell|fixture-slow fell/);
  assert.equal((html.match(/class="own-fall"/g) ?? []).length, 2);
});

test("renderClosing: a fall in a hand-made round, counted by the real rules", () => {
  // Catapults only, every call failed: nobody is sent, and the one that uses up
  // walls and king is the last visitor the castle meets. One more comes after it.
  const fatal = Math.ceil((CONFIG.wallHp + CONFIG.kingHp) / COUNTERS.catapult.damage);
  const all = fatal + 1;
  const calls = Array.from({ length: all }, (_, index) => look(index + 1, { ok: false, error: "timeout" }));
  const loaded = playedLoaded(calls, "catapult");
  const [entry] = summarise(loaded);
  assert.equal(entry.final.alive, false);
  assert.deepEqual(entry.game, {
    visitors: all, faced: fatal, looked: fatal, skipped: 0, notReached: 1, paidUsd: fatal / 1000,
    // every call failed: no answer, so no answer time
    medianLatencyS: null,
    attackers: all, attackersFaced: fatal, attackersUnjudged: 0, harmlessFaced: 0,
    fell: true, fellAt: { eventId: "e" + fatal, wave: 1, t: fatal },
  });
  assert.equal(entry.totalCostUsd, all / 1000, "the last call is in the recording, and nobody paid for it in the game");
  const html = renderClosing({ paper: PAPER, summary: [entry], meta: loaded.meta });
  checkHtml(html);
  const tables = ownTables(html);
  assert.equal(ownRow(tables.recording, "a")["visitors asked about"], String(all));
  assert.equal(ownRow(tables.recording, "a")["failed calls"], String(all));
  assert.equal(ownRow(tables.recording, "a")["cost of the whole recording"], formatMoney(all / 1000));
  assert.deepEqual(
    ["visitors faced", "looked at", "never reached", "paid for looks"].map((header) => ownRow(tables.visitors, "a")[header]),
    [fatal + " of " + all, String(fatal), "1", formatMoney(fatal / 1000)],
  );
  assert.deepEqual(
    [ownRow(tables.attackers, "a")["attackers faced"], ownRow(tables.attackers, "a").missed],
    [fatal + " of " + all, String(fatal)],
  );
  const sentence =
    "a fell at visitor e" + fatal + ", number " + fatal + " of " + all +
    ". 1 visitor came after it (1 attacker): not in any of its counts from the game.";
  const said = (page) => visibleText(page).replace(/\s+/g, " ").replace(" ,", ",");
  assert.ok(said(html).includes(sentence), sentence);

  // A castle that falls at the very last visitor has nobody after it.
  const last = playedLoaded(calls.slice(0, fatal), "catapult");
  const [atTheEnd] = summarise(last);
  assert.deepEqual([atTheEnd.game.fell, atTheEnd.game.notReached, atTheEnd.game.faced], [true, 0, fatal]);
  assert.ok(said(renderClosing({ paper: PAPER, summary: [atTheEnd], meta: last.meta })).includes("of " + fatal + ". No visitor came after it."));
});

test("renderClosing: a cost that was not recorded is said to be not recorded", () => {
  const loaded = playedLoaded([pass(1), pass(2, { cost_usd: null })]);
  const html = renderClosing({ paper: PAPER, summary: summarise(loaded), meta: loaded.meta });
  checkHtml(html);
  const own = visibleText(html).slice(visibleText(html).indexOf("our own test set"));
  assert.match(own, /not recorded/);
  const tables = ownTables(html);
  assert.equal(ownRow(tables.recording, "a")["cost of the whole recording"], "not recorded");
  assert.equal(ownRow(tables.visitors, "a")["paid for looks"], "not recorded", "what the castle paid has the same hole");
  assert.equal(ownRow(tables.visitors, "a")["looked at"], "2");
  assert.match(own, /1 look without a recorded price/);
  assert.doesNotMatch(own, /\$/);
  assert.ok(own.includes("recorded 2026-11-28"));
  assert.doesNotMatch(own, /say nothing about any model/);
});

test("renderClosing: markup in meta.json, the lookout names and the paper text is text", () => {
  for (const payload of PAYLOADS) {
    const summary = poisonValues(summarise(LOADED), payload);
    const html = renderClosing({ paper: poisonValues(PAPER, payload), summary, meta: poisonEverything(META, payload) });
    checkHtml(html, `closing with ${payload}`);
    assert.ok(visibleText(html).includes(payload));
    checkHtml(renderClosing({ paper: poisonEverything(PAPER, payload), summary: poisonEverything(summary, payload), meta: { round: payload, scenario_file: payload } }));
  }
  checkHtml(renderClosing({ paper: null, summary: null, meta: null }));
  checkHtml(renderClosing({}));
});

// ---------------------------------------------------- one way to write a number

test("step 5 names its three numbers as changes, and writes no change in words", () => {
  const stopped = PAIRS.find((p) => p.outcome?.result === "stopped" && p.outcome.wallDelta === 0 && p.outcome.kingDelta === 0);
  const rows = Object.fromEntries(reportOf(stopped).happened.rows.map((row) => [row.label, row.value]));
  assert.equal(rows["Walls change"], "no change");
  assert.equal(rows["King change"], "no change");
  assert.match(rows["Gold change"], /^-[0-9.]+$/, "a stop costs gold: the look and the unit");
  assert.equal(rows.King, undefined, "no row reads like the king's level");
  const hit = PAIRS.find((p) => p.outcome?.result === "missed" && p.outcome.wallDelta < 0);
  const hitRows = Object.fromEntries(reportOf(hit).happened.rows.map((row) => [row.label, row.value]));
  assert.match(hitRows["Walls change"], /^-[0-9.]+$/);
});

test("the closing card and the scoreboard write the same money and the same time the same way", () => {
  const summary = summarise(LOADED);
  const tables = ownTables(renderClosing({ paper: PAPER, summary, meta: META }));
  const show = buildShow(LOADED, CONFIG);
  const end = scoreModel(frameAt(show, show.duration), LOADED);
  for (const entry of summary) {
    const recorded = ownRow(tables.recording, entry.name);
    assert.equal(recorded["cost of the whole recording"], formatMoney(entry.totalCostUsd), entry.name);
    assert.ok(recorded["cost per look"].startsWith(formatMoney(entry.costPerLookUsd)), entry.name);
    assert.equal(recorded["median latency"], formatMs(entry.medianLatencyS * 1000), entry.name);
    assert.equal(ownRow(tables.visitors, entry.name)["paid for looks"], formatMoney(entry.game.paidUsd), entry.name);
    // What the castle paid in the game is the scoreboard's "spent on looking" at the end.
    const row = end.rows.find((r) => r.name === entry.name);
    assert.equal(formatMoney(row.spendDollars), formatMoney(entry.game.paidUsd), `${entry.name} scoreboard`);
  }
  // Cut, never rounded up: 0.344082 is $0.3440 on both.
  assert.equal(formatMoney(0.344082), "$0.3440");
  assert.equal(formatMoney(0.650694), "$0.6506");
  assert.ok(renderScoreboard(end).includes("$0.6506"));
});

// ------------------------------------------------------- fix round: the card

test("the report cuts gold: a look of $0.001743 is 21.78 gold, not 21.79", () => {
  const report = reportFor(LOADED, "fixture-slow", "e0138");
  const rows = Object.fromEntries(report.happened.rows.map((row) => [row.label, row.value]));
  assert.equal(rows["The look cost"], "$0.001743 = 21.78 gold");
  assert.equal(rows["Gold change"], "-21.78");
});

test("renderClosing writes gold the way the scoreboard does: whole gold, cut", async () => {
  const { formatGold } = await import("../src/format.js");
  const summary = summarise(LOADED);
  const tables = ownTables(renderClosing({ paper: PAPER, summary, meta: META }));
  const gold = (name) => ownRow(tables.visitors, name).gold;
  assert.equal(gold("fixture-slow"), "1863");
  assert.equal(gold("fixture-sloppy"), "6019");
  assert.equal(gold("fixture-pricey"), "6");
  for (const entry of summary) assert.equal(gold(entry.name), formatGold(entry.final.gold));
});

test("renderClosing gives king and walls with what they are out of", () => {
  const summary = summarise(LOADED);
  const tables = ownTables(renderClosing({ paper: PAPER, summary, meta: META }));
  const steady = ownRow(tables.visitors, "fixture-steady");
  assert.equal(steady.king, `100 of ${CONFIG.kingHp}`);
  assert.equal(steady.walls, `100 of ${CONFIG.wallHp}`);
  assert.equal(ownRow(tables.visitors, "fixture-slow").walls, `90 of ${CONFIG.wallHp}`);
});

test("summarise and the closing card give the game's median answer time, the scoreboard's number at the end", async () => {
  const { reresolve } = await import("../src/controls.js");
  for (const step of [1, 4]) {
    const { round, show, summary } = reresolve(LOADED, step, CONFIG);
    const end = frameAt(show, show.duration);
    const model = scoreModel(end, LOADED, { latencyScale: step, round, config: { ...CONFIG, latencyScale: step } });
    const tables = ownTables(renderClosing({ paper: PAPER, summary, meta: META, latencyScale: step }));
    assert.ok(tables.visitors.headers.includes("median answer time"));
    for (const entry of summary) {
      const row = model.rows.find((r) => r.name === entry.name);
      assert.equal(entry.game.medianLatencyS * 1000, row.medianLatencyMs, `${entry.name} at ${step}`);
      assert.equal(ownRow(tables.visitors, entry.name)["median answer time"], formatMs(row.medianLatencyMs), `${entry.name} at ${step}`);
    }
  }
});

test("renderClosing says when the game was played with the dial turned, and not otherwise", () => {
  const plain = visibleText(renderClosing({ paper: PAPER, summary: summarise(LOADED), meta: META }));
  assert.doesNotMatch(plain, /slower|faster|dial/);
  const slow = visibleText(renderClosing({ paper: PAPER, summary: summarise(LOADED), meta: META, latencyScale: 4 })).replace(/\s+/g, " ");
  assert.match(slow, /In the game the lookouts answered 4x slower than recorded/);
  const fast = visibleText(renderClosing({ paper: PAPER, summary: summarise(LOADED), meta: META, latencyScale: 0.25 })).replace(/\s+/g, " ");
  assert.match(fast, /In the game the lookouts answered 4x faster than recorded/);
  // It stands before the game's tables, after the recording's.
  assert.ok(slow.indexOf("4x slower") > slow.indexOf("cost of the whole recording"));
  assert.ok(slow.indexOf("4x slower") < slow.indexOf("In the game: what each castle looked at"));
});
