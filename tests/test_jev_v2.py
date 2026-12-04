"""Jev asked the version 2 questions, as a lookout of the siege: `jev-v2`.

The siege page reads a 14-field answer line and runs siege/src/rules.js
decide() on it. Version 2 decides with its own truth table
(`recorder.questions_v2.decide`). `recorder.v2_line.line_judgment` maps the v2
answers onto the line so that rules.js gives the same action and kind as the
truth table. The equivalence is pinned here on every saved v2 answer, with
rules.js itself run under node.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import httpx2
import pytest

from recorder import questions_v2
from recorder.clients import CLIENT_NAMES, make_client
from recorder.clients.base import check_judgment
from recorder.questions import JEV_MODEL
from recorder.scenario import load_scenario
from recorder.v2_line import SIDECAR_KEYS, line_judgment, sidecar_row

ROOT = Path(__file__).resolve().parent.parent
KEY = "sk-test-not-a-real-key-0123456789abcdef"
SAVED = {
    "experiments/jev-questions/v2-siege-v1.jsonl": "scenarios/siege-v1.jsonl",
    "experiments/jev-questions/v2-siege-check-s2.jsonl": "scenarios/siege-check-s2.jsonl",
}
COUNTERS = {
    "scouts": "patrol", "swarm": "barricade", "ram": "brace", "knights": "portcullis",
    "ladder_crew": "archers+mason", "archers": "shields+mason", "impostor": "gatekeeper", "catapult": "knights_sortie",
}  # fmt: skip


def saved_answers():
    """(file, event, values) for every saved v2 answer, values None when the call failed."""
    out = []
    for answers_file, scenario in SAVED.items():
        events = {event.id: event for event in load_scenario(ROOT / scenario)}
        for line in (ROOT / answers_file).read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            event = events[row["event_id"]]
            assert row["request"]["state"]["request"] == event.record  # the saved answer is about this event
            out.append((answers_file, event, row["values"]))
    return out


def rules_decide(lines: list[dict]) -> list[dict]:
    """siege/src/rules.js decide() on each line, run by node."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    script = (
        f"import {{ decide }} from {json.dumps((ROOT / 'siege/src/rules.js').as_uri())};"
        "let text = ''; process.stdin.on('data', (c) => (text += c));"
        "process.stdin.on('end', () => console.log(JSON.stringify(JSON.parse(text).map((a) => decide(a)))));"
    )
    done = subprocess.run([node, "--input-type=module", "-e", script], input=json.dumps(lines), capture_output=True, text=True, check=True)
    return json.loads(done.stdout)


def as_line(values, event) -> dict:
    """The answer line the recorder would write: the mapped judgment, checked as every lookout's is."""
    judgment = check_judgment(line_judgment(values, event.facts, event.record), whole_severity=False)
    if judgment is None:
        return {"ok": False, "error": "invalid answer", "any_attack": None, "hostile": None, "kind": None, "severity": None}
    return {"ok": True, "error": None, **judgment}


def test_rules_js_on_the_line_decides_as_the_v2_truth_table_on_every_saved_answer():
    saved = saved_answers()
    assert len(saved) == 400
    lines = [as_line(values, event) for _, event, values in saved]
    decided = rules_decide(lines)
    actions = set()
    for (answers_file, event, values), line, js in zip(saved, lines, decided):
        table = questions_v2.decide(values, event.facts, event.record)
        where = f"{answers_file} {event.id} ({table['rule']})"
        actions.add(table["action"])
        assert js["action"] == table["action"], where
        if table["action"] == "alarm":
            assert line["kind"] == table["kind"], where
            assert js["counter"] == COUNTERS[table["kind"]], where
    assert actions == {"alarm", "unsure", "pass"}  # every branch was exercised


def test_the_line_carries_the_probability_of_the_row_that_decided():
    for _, event, values in saved_answers():
        table = questions_v2.decide(values, event.facts, event.record)
        line = as_line(values, event)
        assert line["any_attack"] == line["hostile"]
        assert line["severity"] == values["severity"]
        assert line["kind_probs"] is None
        rule = table["rule"]
        if rule.startswith(("requests_from_source_10s", "failed_logins_60s")):
            assert line["hostile"] == 1.0
        elif rule.startswith("code_in_data"):
            assert line["hostile"] == values["code_in_data"]
        elif rule.startswith("non_public"):
            assert line["hostile"] == values["non_public"]
        elif rule.startswith("no cookie"):
            assert line["hostile"] == values["junk_values"]
        elif rule.startswith("session_origin_changed"):
            assert line["hostile"] == max(values["access_change"], values["sends_value"], values["takes_data"])
        else:
            assert table["action"] == "pass"
            assert line["hostile"] < 0.3
            assert line["kind"] == questions_v2.CODE_KINDS[values["code_kind"]]


EVENTS = load_scenario(ROOT / "scenarios/siege-v1.jsonl")
QUIET = next(e for e in EVENTS if e.facts["requests_from_source_10s"] <= 5 and e.facts["failed_logins_60s"] == 0)
FLOOD = next(e for e in EVENTS if e.facts["requests_from_source_10s"] > questions_v2.SOURCE_FLOOD)
CALM = {
    "non_public": 0.02, "code_in_data": 0.1, "code_kind": "database_query_or_file_path", "junk_values": 0.05,
    "access_change": 0.01, "sends_value": 0.01, "takes_data": 0.01, "severity": 0.2,
}  # fmt: skip


@pytest.mark.parametrize(
    "change",
    [
        {"code_kind": "dragon"},
        {"code_kind": None},
        {"severity": None},
        {"severity": 4.5},
        {"non_public": None},
        {"non_public": 1.3},
    ],
)
def test_an_answer_the_table_cannot_read_whole_is_no_line(change):
    assert as_line({**CALM, **change}, QUIET)["ok"] is False
    assert as_line(None, QUIET)["ok"] is False


def test_a_code_rule_alarms_with_certainty_and_its_castle():
    line = as_line(CALM, FLOOD)
    assert (line["ok"], line["hostile"], line["any_attack"], line["kind"]) == (True, 1.0, 1.0, "ram")


def test_the_sidecar_keeps_every_value_and_the_row_that_decided():
    probabilities = {"code_kind": {"database_query_or_file_path": 0.9, "script_for_other_visitors_browsers": 0.05, "command_or_code_for_the_server": 0.05}}
    row = sidecar_row(QUIET, CALM, probabilities, ok=True)
    assert tuple(row) == SIDECAR_KEYS
    assert row["event_id"] == QUIET.id
    assert row["values"] == CALM and row["probabilities"] == probabilities
    assert (row["action"], row["kind"], row["rule"]) == ("pass", None, "every question below 0.3")
    assert row["entered_values"] == questions_v2.entered_values(QUIET.record)
    assert row["worded_counts"] == questions_v2.worded_counts(QUIET.facts)
    # a line that is not ok is silent, whatever values came back
    failed = sidecar_row(QUIET, None, None, ok=False)
    assert (failed["values"], failed["action"], failed["rule"]) == (None, "silent", "no usable answer")


# --- the client ------------------------------------------------------------------


def v2_reply(values: dict, input_tokens=1500) -> httpx2.Response:
    answers = {}
    for qid, question in questions_v2.QUESTIONS.items():
        value = values[qid]
        if question["type"] == "noul":
            answers[qid] = {"type": "noul", "noul": value}
        elif question["type"] == "choice":
            probs = {option: (0.9 if option == value else 0.05) for option in question["criteria"]}
            answers[qid] = {"type": "choice", "choice": value, "confidence": 0.85, "probabilities": probs}
        else:
            levels = {str(level): 0.2 for level in range(5)}
            answers[qid] = {"type": "score", "score": value, "confidence": 0.5, "legend": {k: f"level {k}" for k in levels}, "probabilities": levels}
    return httpx2.Response(200, json={"model": JEV_MODEL, "usage": {"input_tokens": input_tokens, "output_tokens": 0}, "answers": answers})


def build(script):
    from recorder.clients.jev_v2 import JevV2Client

    sent = []

    def handle(request):
        sent.append(json.loads(request.content))
        step = script[min(len(sent), len(script)) - 1]
        if isinstance(step, Exception):
            raise step
        return step

    return JevV2Client(KEY, transport=httpx2.MockTransport(handle), sleep=lambda s: None), sent


def test_jev_v2_is_a_lookout_with_jevs_model_and_price(monkeypatch):
    assert "jev-v2" in CLIENT_NAMES
    monkeypatch.setenv("TYPESAFE_API_KEY", KEY)
    client = make_client("jev-v2")
    assert (client.name, client.model_id, client.questions, client.settings) == ("jev-v2", JEV_MODEL, "v2", {})
    assert client.price == make_client("jev").price
    assert make_client("jev").questions == "v1"


def test_jev_v2_sends_the_v2_body_and_answers_with_the_mapped_line():
    client, sent = build([v2_reply({**CALM, "code_in_data": 0.95, "code_kind": "script_for_other_visitors_browsers", "severity": 2.6})])
    answer = client.ask(QUIET)
    body = questions_v2.jev_request(QUIET)
    assert sent[0]["state"] == body["state"] and sent[0]["questions"] == body["questions"] and sent[0]["model"] == body["model"]
    assert (answer.ok, answer.model, answer.hostile, answer.any_attack, answer.kind, answer.severity) == (True, "jev-v2", 0.95, 0.95, "archers", 2.6)
    assert answer.kind_probs is None and answer.input_tokens == 1500
    side = client.sidecar_row(QUIET, answer)
    assert side["values"]["code_kind"] == "script_for_other_visitors_browsers"
    assert set(side["probabilities"]) == {"code_kind", "severity"}
    assert (side["action"], side["kind"], side["rule"]) == ("alarm", "archers", "code_in_data >= 0.7")
    assert client.sidecar_row(QUIET, answer)["values"] is None  # taken once


def test_jev_v2_failed_call_is_silent_in_the_line_and_in_the_sidecar():
    client, _ = build([httpx2.Response(400, json={"error": {"message": "no"}})])
    answer = client.ask(FLOOD)
    assert (answer.ok, answer.error) == (False, "http 400")
    side = client.sidecar_row(FLOOD, answer)
    assert (side["values"], side["action"]) == (None, "silent")


def test_jev_v2_unreadable_answer_is_an_invalid_answer_but_its_values_are_kept():
    client, _ = build([v2_reply({**CALM, "severity": 7.0})])
    answer = client.ask(QUIET)
    assert (answer.ok, answer.error) == (False, "invalid answer")
    side = client.sidecar_row(QUIET, answer)
    assert side["values"]["severity"] == 7.0 and side["action"] == "silent"
