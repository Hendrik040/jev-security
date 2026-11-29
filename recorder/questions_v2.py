"""Jev's questions, version 2: code counts, Jev reads, a truth table decides.

Version 1 (`recorder.questions`) asks Jev the four broad questions the language
models get, with raw counts and a written "usual" to compare them against. Jev
is not a calculator, and it missed every flood that looked like a sale and every
stolen session that looked like a traveller. Version 2 follows TypeSafe's own
guidance (docs.typesafe.ai/go/jaggedness.md, /go/how-to-build.md):

- Counting and comparing numbers is code's job. Two kinds are decided by code
  alone: a flood from one address (ram) and a run of failed logins (knights).
  The counts reach Jev as words code wrote, never as numbers.
- Jev answers six narrow questions about the request itself, each one judgment
  a person could make at a glance, all in one call over the same state.
- `decide()` is the truth table that turns those answers into an order, with
  every combination covered and the 0.3 to 0.7 band as its own row.

Design and measurements: docs/superpowers/specs/2026-11-29-jev-questions-v2.md.
"""

from __future__ import annotations

import copy
import json
from urllib.parse import parse_qsl

from recorder.questions import JEV_MODEL, SEVERITY_LEVELS, SHOP
from recorder.scenario import Event

ALARM = 0.7
UNSURE = 0.3

# More requests from one address in 10 s than any office sends (an office: up to 30).
SOURCE_FLOOD = 40
# More failed logins in 60 s than a person mistyping a password (1 to 3).
FAILED_LOGINS_RUN = 5


# --- state: the request, and the counts in words ----------------------------------


def worded_counts(facts: dict) -> dict:
    """The counts as code reads them. Site-wide counts are left out: a sale and a flood share them."""
    rate = facts["requests_from_source_10s"]
    if rate <= 5:
        source = "about what one person sends"
    elif rate <= 30:
        source = "about what an office behind one address sends"
    elif rate <= SOURCE_FLOOD:
        source = "more than an office usually sends"
    else:
        source = "far more than any person or office sends"

    failed = facts["failed_logins_60s"]
    if failed == 0:
        logins = "none"
    elif failed <= 3:
        logins = "a few, as when a person has mistyped a password"
    elif failed <= FAILED_LOGINS_RUN:
        logins = "more than a person who mistyped a password"
    else:
        logins = "a long run of failed logins"

    session = (
        "first seen from another country than this request"
        if facts["session_origin_changed"]
        else "first seen from the same country as this request, or no session"
    )
    return {
        "requests_from_this_address": source,
        "failed_logins_from_this_address": logins,
        "session_cookie": session,
    }


def _flatten(value, prefix: str, out: dict) -> None:
    if isinstance(value, dict):
        for name, inner in value.items():
            _flatten(inner, f"{prefix}.{name}" if prefix else str(name), out)
    elif isinstance(value, list):
        for index, inner in enumerate(value):
            _flatten(inner, f"{prefix}[{index}]", out)
    elif value is not None:
        out[prefix] = json.dumps(value) if isinstance(value, bool) else str(value)


def entered_values(record: dict) -> dict:
    """What the visitor typed or sent as values: query parameters, form fields, JSON values.

    Code pulls these out so a question about values has values to look at; a
    request with none (a plain page view, a health check) gets an empty object.
    A file upload is not typed in and is left to the questions that read the
    whole request.
    """
    out: dict[str, str] = {}
    for name, value in parse_qsl(record.get("query") or "", keep_blank_values=True):
        out[name] = value
    body = record.get("body") or ""
    ctype = next((v for k, v in (record.get("headers") or {}).items() if k.lower() == "content-type"), "")
    if not body or ctype.startswith("multipart/"):
        return out
    if "json" in ctype:
        try:
            _flatten(json.loads(body), "", out)
        except ValueError:
            pass
    elif "x-www-form-urlencoded" in ctype:
        out.update(parse_qsl(body, keep_blank_values=True))
    return out


def build_state(event: Event) -> dict:
    return {
        "shop": copy.deepcopy(SHOP),
        "request": copy.deepcopy(event.record),
        "entered_values": entered_values(event.record),
        "counts": worded_counts(event.facts),
    }


# --- the questions --------------------------------------------------------------

# Option name -> the castle kind it stands for. Names describe the code, not the castle.
CODE_KINDS: dict[str, str] = {
    "database_query_or_file_path": "ladder_crew",
    "script_for_other_visitors_browsers": "archers",
    "command_or_code_for_the_server": "catapult",
}

QUESTIONS: dict[str, dict] = {
    "non_public": {
        "type": "noul",
        "instructions": "Does `request` ask for a page, file or HTTP method that no shopper needs and that the shop should not expose?",
        "criteria": {
            "true": (
                "It asks for a database or admin tool, a configuration or backup file, a page of software the shop "
                "does not run, or uses a method such as PUT, DELETE or TRACE on a public path."
            ),
            "false": (
                "It asks for a product, collection, search, cart, checkout, account, blog, help or API page that the "
                "shop offers to its customers, staff or partners."
            ),
        },
    },
    "code_in_data": {
        "type": "noul",
        "instructions": (
            "Does a header, parameter, form field, JSON value, uploaded file or the path of `request` carry pieces "
            "of code, markup, a database query or a shell command where plain data belongs?"
        ),
        "criteria": {
            "true": "A value holds HTML or script, query syntax after a quote, ../ steps, a shell command, or a template expression.",
            "false": "Every value is plain data: words, numbers, names, addresses, product ids, dates or settings.",
        },
    },
    "code_kind": {
        "type": "choice",
        "instructions": "What is the code carried in `request` meant to do?",
        "criteria": {
            "database_query_or_file_path": "Change a database query or reach a file on the server the shop did not offer.",
            "script_for_other_visitors_browsers": "Run in the browser of another visitor or member of staff who later opens the text.",
            "command_or_code_for_the_server": "Run as a command or program on the shop's own server.",
        },
    },
    "junk_values": {
        "type": "noul",
        "instructions": "Does `entered_values` hold a value that no real customer would enter?",
        "criteria": {
            "true": "A placeholder instead of a real value, an amount far beyond what one household buys, or random filler.",
            "false": "Every value is what a person shopping for themselves or their household would enter.",
        },
    },
    "access_change": {
        "type": "noul",
        "instructions": "Does `request` change how the account is signed in to or reached by programs?",
        "criteria": {
            "true": "It changes the account's e-mail address, password or two-factor setting, or creates an API key or token.",
            "false": "It browses, buys, reads the account, or changes something else such as a display name or a newsletter choice.",
        },
    },
    "sends_value": {
        "type": "noul",
        "instructions": "Does `request` send money or goods to a destination typed into this request?",
        "criteria": {
            "true": "It asks for a payout or bank transfer, or confirms an order to a delivery address or locker written in the request.",
            "false": "It confirms an order to a saved address or a pickup point chosen from a list, or moves no money or goods.",
        },
    },
    "takes_data": {
        "type": "noul",
        "instructions": "Does `request` download the account's personal data or its whole order history in bulk?",
        "criteria": {
            "true": "It exports all orders, all saved addresses or the account's personal data, for example as a file.",
            "false": "It shows one order or one page of the account, or touches no personal data.",
        },
    },
    "severity": {
        "type": "score",
        "instructions": "How much harm will the sender of `request` do if nobody steps in?",
        "criteria": SEVERITY_LEVELS,
    },
}

NOULS = [qid for qid, question in QUESTIONS.items() if question["type"] == "noul"]


def jev_request(event: Event) -> dict:
    """The body for `POST /v1/systemone`."""
    return {"model": JEV_MODEL, "state": build_state(event), "questions": copy.deepcopy(QUESTIONS)}


# --- the truth table ---------------------------------------------------------------


def _has_cookie(record: dict) -> bool:
    headers = record.get("headers") or {}
    return any(name.lower() == "cookie" and value for name, value in headers.items())


def decide(answers: dict | None, facts: dict, record: dict) -> dict:
    """-> {action: alarm|unsure|pass|silent, kind, rule}. Code's own rules come first and need no answer."""

    def out(action: str, kind: str | None, rule: str) -> dict:
        return {"action": action, "kind": kind, "rule": rule}

    if facts["requests_from_source_10s"] > SOURCE_FLOOD:
        return out("alarm", "ram", f"requests_from_source_10s > {SOURCE_FLOOD}")
    if facts["failed_logins_60s"] > FAILED_LOGINS_RUN:
        return out("alarm", "knights", f"failed_logins_60s > {FAILED_LOGINS_RUN}")

    if answers is None or any(not isinstance(answers.get(qid), (int, float)) for qid in NOULS):
        return out("silent", None, "no usable answer")

    origin_changed = bool(facts["session_origin_changed"])
    # A flood carries no session, and "junk values" needs values to be about.
    flood_shape = not _has_cookie(record) and bool(entered_values(record))
    # Each row: (the probability that counts, does code allow this row, kind, rule text)
    rows = [
        (answers["code_in_data"], True, CODE_KINDS.get(answers.get("code_kind")), "code_in_data >= 0.7"),
        (max(answers["access_change"], answers["sends_value"], answers["takes_data"]), origin_changed, "impostor",
         "session_origin_changed and (access_change or sends_value or takes_data) >= 0.7"),
        (answers["non_public"], True, "scouts", "non_public >= 0.7"),
        (answers["junk_values"], flood_shape, "swarm", "no cookie, values entered, and junk_values >= 0.7"),
    ]  # fmt: skip
    for p, allowed, kind, rule in rows:
        if allowed and p >= ALARM and kind is not None:
            return out("alarm", kind, rule)
    for p, allowed, _kind, rule in rows:
        if allowed and p >= UNSURE:
            return out("unsure", None, rule.replace(">= 0.7", "between 0.3 and 0.7"))
    return out("pass", None, "every question below 0.3")
