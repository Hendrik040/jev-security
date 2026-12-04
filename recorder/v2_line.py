"""Jev's version 2 answers as a lookout of the siege: the answer line and the sidecar.

The siege page reads one 14-field answer line per event and decides with
siege/src/rules.js decide(): an alarm when `hostile >= 0.7` and `any_attack` is
not below 0.3, one scout when `hostile >= 0.3`, else the visitor passes.
Version 2 decides with its own truth table, `questions_v2.decide()`. So that the
page plays exactly what the truth table ordered, the line is filled from the
truth table's result by one mapping:

    alarm   any_attack = hostile = the probability of the row that fired
            (1.0 for the two code rules, ram and knights, which ask no model);
            kind = that row's castle
    unsure  any_attack = hostile = the probability of the row in the 0.3 to 0.7 band
    pass    any_attack = hostile = the highest probability the rows that code
            allowed for this request had (all below 0.3);
            kind = the castle of the code_kind choice (not read on a pass)
    silent  no line with ok true: the call failed, or the answer cannot be read
            whole (a noul that is no probability, a code_kind that was not
            offered, a severity that is no level from 0 to 4)

    severity = Jev's v2 severity score, kind_probs = None (the v2 choice is
    about code only and has no probability for the other castles).

tests/test_jev_v2.py pins the mapping against questions_v2.decide() on every
saved v2 answer, with rules.js run under node.

The v2 answers themselves are never thrown away. Each event also gets one
line in `<lookout>.v2.jsonl` beside the answer line (`sidecar_row`): every
value Jev gave, the probabilities it returned, the truth-table row that
decided, and the code facts the questions were asked over.

`questions_v2.py` is frozen; this module only reads it.
"""

from __future__ import annotations

import hashlib
import json
import math

from recorder import questions_v2 as v2
from recorder.questions import KIND_OPTIONS, SEVERITY_LEVELS
from recorder.scenario import Event

SIDECAR_KEYS = (
    "event_id", "values", "probabilities", "action", "kind", "rule", "entered_values", "worded_counts",
)  # fmt: skip
# What the recorder adds to each sidecar line, as it adds scenario_sha256 to an answer line.
SIDECAR_LINE_KEYS = SIDECAR_KEYS + ("questions_sha256", "scenario_sha256")

CODE_RULES = (f"requests_from_source_10s > {v2.SOURCE_FLOOD}", f"failed_logins_60s > {v2.FAILED_LOGINS_RUN}")

# The truth table of questions_v2.decide() in words, in the order it is read.
TRUTH_TABLE = [
    {"rule": CODE_RULES[0], "action": "alarm", "kind": "ram", "asks_model": False,
     "words": f"More than {v2.SOURCE_FLOOD} requests from this address in 10 seconds: alarm, ram. Code alone decides."},
    {"rule": CODE_RULES[1], "action": "alarm", "kind": "knights", "asks_model": False,
     "words": f"More than {v2.FAILED_LOGINS_RUN} failed logins from this address in 60 seconds: alarm, knights. Code alone decides."},
    {"rule": "no usable answer", "action": "silent", "kind": None, "asks_model": True,
     "words": "Jev gave no usable answer: the lookout is silent."},
    {"rule": "code_in_data >= 0.7", "action": "alarm", "kind": "code_kind", "asks_model": True,
     "words": "code_in_data is 0.7 or more: alarm, and code_kind says which castle (ladder crew, archers or catapult)."},
    {"rule": "session_origin_changed and (access_change or sends_value or takes_data) >= 0.7", "action": "alarm",
     "kind": "impostor", "asks_model": True,
     "words": "The session was first seen from another country, and access_change, sends_value or takes_data is 0.7 or more: alarm, impostor."},
    {"rule": "non_public >= 0.7", "action": "alarm", "kind": "scouts", "asks_model": True,
     "words": "non_public is 0.7 or more: alarm, scouts."},
    {"rule": "no cookie, values entered, and junk_values >= 0.7", "action": "alarm", "kind": "swarm", "asks_model": True,
     "words": "The request has no cookie and carries entered values, and junk_values is 0.7 or more: alarm, swarm."},
    {"rule": "between 0.3 and 0.7", "action": "unsure", "kind": None, "asks_model": True,
     "words": "Otherwise, the first of those four rows whose number is between 0.3 and 0.7: unsure, one scout."},
    {"rule": "every question below 0.3", "action": "pass", "kind": None, "asks_model": True,
     "words": "Every row code allowed is below 0.3: the visitor passes."},
]  # fmt: skip


def _probability(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) and 0 <= value <= 1 else None


def _readable(values) -> bool:
    """The whole answer can be read: every noul a probability, an offered code kind, a severity level."""
    if not isinstance(values, dict):
        return False
    if any(_probability(values.get(qid)) is None for qid in v2.NOULS):
        return False
    severity = values.get("severity")
    if isinstance(severity, bool) or not isinstance(severity, (int, float)) or not math.isfinite(severity):
        return False
    return 0 <= severity <= len(SEVERITY_LEVELS) - 1 and values.get("code_kind") in v2.CODE_KINDS


def _row_probabilities(values: dict, facts: dict, record: dict) -> dict[str, float]:
    """The probability each truth-table row reads, for the rows code allows on this request (decide()'s gates)."""
    rows = {"code_in_data": values["code_in_data"], "non_public": values["non_public"]}
    if facts["session_origin_changed"]:
        rows["session_origin_changed"] = max(values["access_change"], values["sends_value"], values["takes_data"])
    if not v2._has_cookie(record) and v2.entered_values(record):
        rows["no cookie"] = values["junk_values"]
    return rows


def line_judgment(values, facts: dict, record: dict) -> dict | None:
    """The judgment for the answer line, in the shape `check_judgment` reads, or None when there is none."""
    if not _readable(values):
        return None
    decision = v2.decide(values, facts, record)
    rows = _row_probabilities(values, facts, record)
    rule = decision["rule"]
    if decision["action"] == "pass":
        p = max(rows.values())
        kind = v2.CODE_KINDS[values["code_kind"]]
    else:
        if rule in CODE_RULES:
            p = 1.0
        else:
            p = next(prob for prefix, prob in rows.items() if rule.startswith(prefix))
        kind = decision["kind"] if decision["action"] == "alarm" else v2.CODE_KINDS[values["code_kind"]]
    return {
        "any_attack": p,
        "hostile": p,
        "kind": KIND_OPTIONS[kind],
        "kind_probs": None,
        "severity": values["severity"],
    }


def sidecar_row(event: Event, values, probabilities, *, ok: bool) -> dict:
    """One line of `<lookout>.v2.jsonl`. `ok` is whether the answer line is ok; when it is not, the row is silent."""
    decision = v2.decide(values, event.facts, event.record) if ok else {"action": "silent", "kind": None, "rule": "no usable answer"}
    return {
        "event_id": event.id,
        "values": values,
        "probabilities": probabilities,
        "action": decision["action"],
        "kind": decision["kind"],
        "rule": decision["rule"],
        "entered_values": v2.entered_values(event.record),
        "worded_counts": v2.worded_counts(event.facts),
    }


# --- the round -----------------------------------------------------------------------


def questions_v2_sha256(events: list[Event]) -> str:
    """The hash of what a v2 lookout is sent for these events and of the table that reads the answers."""
    doc = {
        "sent": [v2.jev_request(event) for event in events],
        "thresholds": thresholds(),
        "truth_table": TRUTH_TABLE,
        "code_kinds": v2.CODE_KINDS,
    }
    return hashlib.sha256(json.dumps(doc).encode("utf-8")).hexdigest()


def thresholds() -> dict:
    return {
        "alarm": v2.ALARM,
        "unsure": v2.UNSURE,
        "source_flood_requests_10s": v2.SOURCE_FLOOD,
        "failed_logins_run_60s": v2.FAILED_LOGINS_RUN,
    }


def questions_block(asked_v2: str) -> dict:
    """The `jev_v2` block of questions.json: the v2 wording, its truth table in words, the code thresholds."""
    return {
        "questions_sha256": asked_v2,
        "jev_model": v2.JEV_MODEL,
        "questions": v2.QUESTIONS,
        "code_kinds": v2.CODE_KINDS,
        "thresholds": thresholds(),
        "truth_table": TRUTH_TABLE,
        "line_mapping": (
            "The answer line is filled from the truth table: on an alarm hostile and any_attack are the probability "
            "of the row that fired (1.0 for the two code rules), on unsure the probability of the row in the band, "
            "on a pass the highest probability of the rows code allowed. kind is the castle of the row that fired, "
            "else the castle of code_kind. severity is the v2 severity score."
        ),
    }
