// Loading a round: a scenario plus the recordings made from it.
//
//   parseJsonl(text)                               -> object[]
//   checkRound(meta, scenarioText, recordings, questions)
//                                                  -> Promise<{ok: true} | {ok: false, message}>
//   buildRound(meta, scenarioText, recordings, config, questions)
//   loadRound(baseUrl, roundName, {fetch, config}) -> Promise<{meta, events, answersByModel,
//                                                              round, lookouts, missing, questions}>
//
//   meta        recordings/<round>/meta.json, parsed:
//               {round, scenario_file, scenario_sha256, created,
//                models: [{name, model_id, file, fixture}], prices}
//   recordings  {[file]: text}: the JSONL text of each recording that exists,
//               keyed by the file name meta.models[].file gives it. Each line
//               is one answer: the Answer fields plus scenario_sha256, the
//               hash of the scenario file that answer was recorded from.
//   lookouts    one entry per castle on the board, in meta.json's order:
//               {name, modelId, file, fixture, badge, unpricedLooks}
//               unpricedLooks: answered looks with no recorded cost, which
//               the rules can only charge nothing for.
//   missing     lookouts meta.json lists whose recording file is not there:
//               {name, file}. They get no castle; the page should say so.
//   questions   recordings/<round>/questions.json, parsed: the wording every
//               lookout of the round was asked ({questions_sha256, jev_model,
//               questions, kind_options, severity_levels, state_constants,
//               llm_system}), or null when the round has no such file. Its
//               questions_sha256 has to be the one meta.json pins; a file
//               with another hash describes other questions than the ones
//               the answers on screen were given to, and the round is refused.
//
// Question sets. A round may hold lookouts asked different questions:
// "v1" (recorder/questions.py, the four questions shared with the language
// models) and "v2" (recorder/questions_v2.py, Jev's narrow questions and a
// truth table). A meta.models[] entry without `questions` was asked v1, so the
// rounds recorded before v2 load as they always did. A v2 lookout's answer
// line has the usual format (the recorder filled it from the truth table);
// beside it, meta.models[].v2_file holds one sidecar line per event with the
// raw v2 answers: {event_id, values, probabilities, action, kind, rule,
// entered_values, worded_counts, questions_sha256, scenario_sha256}. Each
// sidecar line must carry the round's meta.questions_v2_sha256 and the
// scenario's hash, and questions.json then needs a jev_v2 block with that
// hash. buildRound returns them as v2ByModel: {[lookout]: {[eventId]: line}}.
// Each lookouts[] entry also gets `questions` ("v1" | "v2"), `label` (the
// name the page shows: "jev (questions v2)" for "jev-v2") and `copiedFrom`.
//
// Everything except loadRound works on texts, so it runs the same in the
// browser and under node --test. Only loadRound fetches.
//
// A round is refused, with a message naming the file and the first event id
// that does not fit, rather than played with a recording that belongs to
// another scenario or another model, or has holes in it: every number on
// screen has to come from an answer of the model it is shown for, to the
// event it is shown for.
//
// meta.json alone cannot vouch for a recording file. Every scenario numbers
// its events e0001, e0002, ..., so a file recorded from another scenario, or
// left in the folder from before the scenario was rebuilt, has exactly the
// right ids. So each answer line says for itself which scenario it answers
// (scenario_sha256) and which model gave it (model), and both are checked
// against the scenario file and against meta.models[].model_id.

import { CONFIG } from "./config.js";
import { resolve } from "./sim.js";

const FIXTURE_BADGE = "fixture, not a model";

export function parseJsonl(text) {
  const rows = [];
  const lines = String(text).replace(/^﻿/, "").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === "") continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`line ${i + 1} is not valid JSON`);
    }
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      throw new Error(`line ${i + 1} is not a JSON object`);
    }
    rows.push(row);
  }
  return rows;
}

// SHA-256 of the text's UTF-8 bytes, as lower-case hex. This equals the hash
// of the file on disk, which is what the recorder writes into meta.json.
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// The nameplate badge. A lookout is shown as recorded only when meta.json
// plainly says it is not a fixture.
export function badgeFor(meta, lookout) {
  if (lookout?.fixture !== false) return FIXTURE_BADGE;
  // The day this lookout was last asked, when the recorder wrote it down;
  // otherwise the day the round was created.
  const own = typeof lookout?.last_recorded === "string" ? lookout.last_recorded.trim() : "";
  const created = own !== "" ? own : typeof meta?.created === "string" ? meta.created.trim() : "";
  if (created === "") return "recorded, date unknown";
  const day = /^\d{4}-\d{2}-\d{2}/.exec(created);
  return `recorded ${day ? day[0] : created}`;
}

// An answered look whose cost the recording does not know. The rules can only
// charge it nothing, so the board has to say how many there are.
const isUnpriced = (answer) =>
  answer?.ok === true && !(typeof answer.cost_usd === "number" && Number.isFinite(answer.cost_usd));

const baseName = (path) => String(path).split(/[\\/]/).pop();

const QUESTION_SETS = ["v1", "v2"];
const questionSetOf = (model) => (model?.questions === undefined ? "v1" : model.questions);

// The name the page shows for a lookout. A v2 lookout says so in plain words.
export function labelFor(model) {
  const name = String(model?.name ?? "");
  return questionSetOf(model) === "v2" ? `${name.replace(/-v2$/, "")} (questions v2)` : name;
}
const isText = (value) => typeof value === "string" && value.trim() !== "";

// What is wrong with meta.json itself, or null when it is usable.
function metaProblem(meta) {
  if (meta === null || typeof meta !== "object") return "meta.json is missing or not an object.";
  if (!Array.isArray(meta.models) || meta.models.length === 0) return "meta.json lists no lookouts (models).";
  const names = new Set();
  const lookoutOfFile = new Map();
  for (const model of meta.models) {
    if (!isText(model?.name) || !isText(model?.file)) return "meta.json has a lookout without a name or a file.";
    if (names.has(model.name)) return `meta.json lists the lookout "${model.name}" twice.`;
    names.add(model.name);
    // Recordings are read by file name only, so two paths to one name are one file.
    const file = baseName(model.file);
    if (lookoutOfFile.has(file)) {
      return (
        `meta.json gives the recording ${file} to two lookouts ` +
        `("${lookoutOfFile.get(file)}" and "${model.name}"). Every lookout needs its own recording.`
      );
    }
    lookoutOfFile.set(file, model.name);
    if (typeof model.fixture !== "boolean") {
      return `meta.json does not say whether the lookout "${model.name}" is a fixture ("fixture": true or false).`;
    }
    if (!QUESTION_SETS.includes(questionSetOf(model))) {
      return `meta.json says the lookout "${model.name}" was asked the questions "${model.questions}"; it knows only v1 and v2.`;
    }
    if (questionSetOf(model) === "v2") {
      if (!isText(model.v2_file)) {
        return `meta.json does not name the file with the version 2 answers of the lookout "${model.name}" (v2_file).`;
      }
      const sideFile = baseName(model.v2_file);
      if (lookoutOfFile.has(sideFile)) return `meta.json gives the file ${sideFile} to two purposes.`;
      lookoutOfFile.set(sideFile, model.name);
      if (!isText(meta.questions_v2_sha256)) {
        return `meta.json has a lookout asked version 2 ("${model.name}") but no questions_v2_sha256, so its answers cannot be checked.`;
      }
    }
    if (!isText(model.model_id)) {
      return (
        `meta.json does not give the model_id of the lookout "${model.name}", ` +
        `so its recording cannot be checked against the model that answered.`
      );
    }
  }
  if (!isText(meta.scenario_file)) return "meta.json does not name its scenario file.";
  if (!isText(meta.scenario_sha256)) return "meta.json has no scenario_sha256.";
  return null;
}

// What is wrong with the questions file, or null when it can be shown beside
// this round's answers. `questions` is questions.json, parsed.
function questionsProblem(meta, questions) {
  if (questions === null || typeof questions !== "object" || Array.isArray(questions)) {
    return "questions.json is not a JSON object.";
  }
  const theirs = hashOf(questions.questions_sha256);
  if (theirs === null) return "questions.json has no questions_sha256, so it cannot be checked against meta.json.";
  const pinned = hashOf(meta.questions_sha256);
  if (pinned === null) {
    return "meta.json has no questions_sha256, so questions.json cannot be checked against what the lookouts were asked.";
  }
  if (theirs !== pinned) {
    return (
      `questions.json does not hold the questions this round was recorded with: ` +
      `meta.json expects questions_sha256 ${pinned}, the file has ${theirs}.`
    );
  }
  const asked = questions.questions;
  if (asked === null || typeof asked !== "object" || Array.isArray(asked)) {
    return "questions.json lists no questions.";
  }
  if (meta.models.some((model) => questionSetOf(model) === "v2")) {
    const block = questions.jev_v2;
    const v2Pinned = hashOf(meta.questions_v2_sha256);
    if (block === null || typeof block !== "object" || hashOf(block.questions_sha256) !== v2Pinned) {
      return (
        `questions.json does not hold the version 2 questions this round's v2 lookouts were asked: ` +
        `meta.json expects questions_v2_sha256 ${v2Pinned}, the file has ${hashOf(block?.questions_sha256) ?? "none"}.`
      );
    }
  }
  return null;
}

const roundPrefix = (meta) => (isText(meta?.round) ? `Round "${meta.round}": ` : "");

// A sha256 as written in meta.json or in a recording line, or null.
const hashOf = (value) => (isText(value) ? value.trim().toLowerCase() : null);

// The first answer that fails a check: in the scenario's order, so that the
// same recording always names the same event however its lines are ordered,
// then any line for an event the scenario does not have.
function firstAnswer(events, answers, fails) {
  const failing = answers.filter(fails);
  if (failing.length === 0) return null;
  const ids = new Set(failing.map((answer) => answer.event_id));
  const event = events.find((candidate) => ids.has(candidate.id));
  return event ? failing.find((answer) => answer.event_id === event.id) : failing[0];
}

// Reads everything and either returns the parsed round or the reason it is
// refused. checkRound and buildRound are two views of this one pass.
async function inspect(meta, scenarioText, recordings, questions = null) {
  const refuse = (message) => ({ ok: false, message: roundPrefix(meta) + message });

  const problem = metaProblem(meta);
  if (problem) return refuse(problem);

  // The scenario must be the one the recordings were made from.
  const scenarioFile = baseName(meta.scenario_file);
  const expected = hashOf(meta.scenario_sha256);
  const actual = await sha256Hex(scenarioText);
  if (actual !== expected) {
    return refuse(
      `${scenarioFile} is not the scenario this round was recorded from: ` +
        `meta.json expects sha256 ${expected}, the file has ${actual}.`,
    );
  }

  let events;
  try {
    events = parseJsonl(scenarioText);
  } catch (error) {
    return refuse(`${scenarioFile}: ${error.message}.`);
  }
  const eventIds = new Set();
  for (let i = 0; i < events.length; i += 1) {
    const id = events[i].id;
    if (!isText(id)) return refuse(`${scenarioFile}: event ${i + 1} has no id.`);
    if (eventIds.has(id)) return refuse(`${scenarioFile} lists event ${id} more than once.`);
    eventIds.add(id);
  }
  if (events.length === 0) return refuse(`${scenarioFile} has no events.`);

  // Every recording must answer exactly the scenario's events, once each.
  // Order is not checked: a resumed recorder run appends what was missing.
  const answersByModel = {};
  const v2ByModel = {};
  const lookouts = [];
  const missing = [];
  for (const model of meta.models) {
    const file = baseName(model.file);
    const text = recordings?.[model.file];
    if (typeof text !== "string") {
      missing.push({ name: model.name, file });
      continue;
    }

    let answers;
    try {
      answers = parseJsonl(text);
    } catch (error) {
      return refuse(`${file}: ${error.message}.`);
    }

    const answered = new Set();
    let extra = null;
    let twice = null;
    for (let i = 0; i < answers.length; i += 1) {
      const id = answers[i].event_id;
      if (!isText(id)) return refuse(`${file}: answer ${i + 1} has no event_id.`);
      if (!eventIds.has(id)) extra ??= id;
      else if (answered.has(id)) twice ??= id;
      answered.add(id);
    }

    // Each line has to say that it answers this scenario, and that the model
    // meta.json names for this lookout gave it. This comes before the ids are
    // compared: another scenario's file is not this recording with holes in it.
    const fromElsewhere = firstAnswer(events, answers, (answer) => hashOf(answer.scenario_sha256) !== actual);
    if (fromElsewhere) {
      const theirs = hashOf(fromElsewhere.scenario_sha256);
      return refuse(
        `${file} was not recorded from ${scenarioFile}: its answer for event ${fromElsewhere.event_id} ` +
          (theirs === null
            ? `does not say which scenario it answers (no scenario_sha256), `
            : `was recorded from a scenario with sha256 ${theirs}, `) +
          `the file has ${actual}.`,
      );
    }
    const modelId = model.model_id.trim();
    const byAnother = firstAnswer(events, answers, (answer) => answer.model !== modelId);
    if (byAnother) {
      return refuse(
        `${file} is not a recording of the lookout "${model.name}": its answer for event ${byAnother.event_id} ` +
          (isText(byAnother.model) ? `names the model "${byAnother.model}", ` : `names no model, `) +
          `meta.json says ${modelId}.`,
      );
    }

    const absent = events.find((event) => !answered.has(event.id));
    if (absent) return refuse(`${file} has no answer for event ${absent.id}, which is in ${scenarioFile}.`);
    if (extra) return refuse(`${file} has an answer for event ${extra}, which is not in ${scenarioFile}.`);
    if (twice) return refuse(`${file} answers event ${twice} more than once.`);

    // A v2 lookout's raw answers: one sidecar line per event, each pinned to
    // this scenario and to the v2 questions the round names.
    if (questionSetOf(model) === "v2") {
      const sideFile = baseName(model.v2_file);
      const sideText = recordings?.[model.v2_file];
      if (typeof sideText !== "string") {
        return refuse(`${sideFile} is not there: it holds the version 2 answers of the lookout "${model.name}".`);
      }
      let sides;
      try {
        sides = parseJsonl(sideText);
      } catch (error) {
        return refuse(`${sideFile}: ${error.message}.`);
      }
      const v2Pinned = hashOf(meta.questions_v2_sha256);
      const notHere = firstAnswer(events, sides, (row) => hashOf(row.scenario_sha256) !== actual);
      if (notHere) return refuse(`${sideFile} was not recorded from ${scenarioFile}: see its line for event ${notHere.event_id}.`);
      const otherSet = firstAnswer(events, sides, (row) => hashOf(row.questions_sha256) !== v2Pinned);
      if (otherSet) {
        return refuse(
          `${sideFile}: the answer for event ${otherSet.event_id} was given to other version 2 questions ` +
            `(${hashOf(otherSet.questions_sha256) ?? "none named"}), meta.json says ${v2Pinned}.`,
        );
      }
      const byEvent = {};
      for (const row of sides) {
        if (!isText(row.event_id) || !eventIds.has(row.event_id)) {
          return refuse(`${sideFile} has a line for event ${row.event_id}, which is not in ${scenarioFile}.`);
        }
        if (Object.hasOwn(byEvent, row.event_id)) return refuse(`${sideFile} answers event ${row.event_id} more than once.`);
        byEvent[row.event_id] = row;
      }
      const gap = events.find((event) => !Object.hasOwn(byEvent, event.id));
      if (gap) return refuse(`${sideFile} has no line for event ${gap.id}, which is in ${scenarioFile}.`);
      v2ByModel[model.name] = byEvent;
    }

    answersByModel[model.name] = answers;
    lookouts.push({
      name: model.name,
      label: labelFor(model),
      questions: questionSetOf(model),
      copiedFrom: isText(model.copied_from) ? model.copied_from : null,
      modelId: model.model_id ?? null,
      file,
      fixture: model.fixture,
      badge: badgeFor(meta, model),
      unpricedLooks: answers.filter(isUnpriced).length,
    });
  }

  if (lookouts.length === 0) {
    const files = missing.map((entry) => entry.file).join(", ");
    return refuse(`none of the recordings meta.json lists is there (${files}).`);
  }

  // Last, the wording: the scenario and the recordings are the bigger
  // mismatch and are named first. No questions file is not a mismatch.
  const wording = questions ?? null;
  if (wording !== null) {
    const unfit = questionsProblem(meta, wording);
    if (unfit) return refuse(unfit);
  }

  return { ok: true, events, answersByModel, v2ByModel, lookouts, missing, questions: wording };
}

export async function checkRound(meta, scenarioText, recordings, questions = null) {
  const found = await inspect(meta, scenarioText, recordings, questions);
  return found.ok ? { ok: true } : { ok: false, message: found.message };
}

// The whole round from texts already in hand. Throws an Error carrying
// checkRound's message when the round is refused. `questions` is the parsed
// questions.json of the round, or null/undefined when there is none.
export async function buildRound(meta, scenarioText, recordings, config = CONFIG, questions = null) {
  const found = await inspect(meta, scenarioText, recordings, questions);
  if (!found.ok) throw new Error(found.message);
  const { events, answersByModel, v2ByModel, lookouts, missing } = found;
  return {
    meta,
    events,
    answersByModel,
    v2ByModel,
    round: resolve(events, answersByModel, config ?? CONFIG),
    lookouts,
    missing,
    questions: found.questions,
  };
}

// One path segment the loader is willing to put into a URL: no dot files, no
// "..", no separators. serve.py applies the same rule on its side.
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Text of a file, or null when it is not there (404).
async function fetchText(fetchFn, url) {
  let response;
  try {
    response = await fetchFn(url, { cache: "no-store" });
  } catch (error) {
    throw new Error(`${url} could not be fetched (${error?.message ?? error}). Is serve.py running?`);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} could not be fetched: HTTP ${response.status}.`);
  return response.text();
}

// baseUrl is the server's origin ("" for the page's own). roundName is the
// folder under recordings/, e.g. "fixture" or "live/2026-11-27".
export async function loadRound(baseUrl, roundName, options = {}) {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const config = options.config ?? CONFIG;

  const segments = typeof roundName === "string" ? roundName.split("/") : [];
  if (segments.length === 0 || !segments.every((segment) => SAFE_SEGMENT.test(segment))) {
    throw new Error(`"${roundName}" is not a round name. A round is a folder under recordings/, like "fixture".`);
  }
  const base = String(baseUrl ?? "").replace(/\/+$/, "");
  const roundUrl = `${base}/recordings/${segments.join("/")}`;
  const safeFile = (path, what) => {
    const file = isText(path) ? baseName(path) : "";
    if (!SAFE_SEGMENT.test(file)) {
      throw new Error(`Round "${roundName}": meta.json names ${what} "${path}", which is not a file name.`);
    }
    return file;
  };

  const metaUrl = `${roundUrl}/meta.json`;
  const metaText = await fetchText(fetchFn, metaUrl);
  if (metaText === null) throw new Error(`There is no round "${roundName}": ${metaUrl} was not found.`);
  let meta;
  try {
    meta = JSON.parse(metaText);
  } catch {
    throw new Error(`${metaUrl} is not valid JSON.`);
  }

  const problem = metaProblem(meta);
  if (problem) throw new Error(`Round "${roundName}": ${problem}`);

  // Whatever path meta.json gives, the scenario is read from scenarios/ and
  // the recordings from this round's folder, by file name only.
  const scenarioUrl = `${base}/scenarios/${safeFile(meta.scenario_file, "the scenario")}`;
  const lookoutFiles = meta.models.flatMap((model) => [
    { key: model.file, url: `${roundUrl}/${safeFile(model.file, "the recording")}` },
    ...(questionSetOf(model) === "v2"
      ? [{ key: model.v2_file, url: `${roundUrl}/${safeFile(model.v2_file, "the version 2 answers")}` }]
      : []),
  ]);

  // The wording is only asked for when meta.json pins its hash: without the
  // pin nothing says the file belongs to these answers, so it is not shown.
  const questionsUrl = `${roundUrl}/questions.json`;
  const pinsQuestions = isText(meta.questions_sha256);

  const [scenarioText, questionsText, ...texts] = await Promise.all([
    fetchText(fetchFn, scenarioUrl),
    pinsQuestions ? fetchText(fetchFn, questionsUrl) : null,
    ...lookoutFiles.map(({ url }) => fetchText(fetchFn, url)),
  ]);
  if (scenarioText === null) {
    throw new Error(`Round "${roundName}": its scenario ${scenarioUrl} was not found.`);
  }

  // A round without the file (404) still loads; the report then shows the
  // answers without the wording.
  let questions = null;
  if (questionsText !== null) {
    try {
      questions = JSON.parse(questionsText);
    } catch {
      throw new Error(`${questionsUrl}: questions.json is not valid JSON.`);
    }
    // JSON null would read as "no file"; it is a file with nothing usable in it.
    if (questions === null) throw new Error(`${questionsUrl}: questions.json is not a JSON object.`);
  }

  const recordings = {};
  lookoutFiles.forEach(({ key }, i) => {
    if (texts[i] !== null) recordings[key] = texts[i];
  });

  return buildRound(meta, scenarioText, recordings, config, questions);
}
