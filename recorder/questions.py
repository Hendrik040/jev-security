"""Every word a lookout model is asked, in one place.

Each event is judged with the same four questions over the same state:

    any_attack  noul    does any kind of attack fit at all? (the no-match companion of `kind`)
    hostile     noul    is the sender acting against the shop? (code rings the bell on this one)
    kind        choice  which kind of attack? (code picks the counter from it)
    severity    score   how much harm if nobody steps in? (code sizes the squad from it)

Jev gets them as a `POST /v1/systemone` body (`jev_request`). The language
models get the same state and the same wording as numbered questions with a
JSON schema for the answer (`llm_prompt`). The models judge; what happens next
is decided by code on the siege page, not here.

What reaches a model is the event's `record` and `facts` plus two constant
blocks that say what the shop is and what its counts usually look like. The
event's id, wave, time and truth label never do.

The castle names in `recorder.kinds` (knights, catapult, ...) are a picture for
the audience. Option names are sent to the model, so the questions use names
that say what the request is; `KIND_OPTIONS` and `OPTION_KINDS` translate.
"""

from __future__ import annotations

import copy
import json
from typing import NamedTuple

from recorder.kinds import KINDS
from recorder.scenario import FACT_KEYS, Event

JEV_MODEL = "jev-1.14.0"

# --- state: what a person would need to look at --------------------------------

SHOP = {
    "about": (
        "An online shop for kitchen and homeware at shop.example.com. Customers browse, search, "
        "buy, review products, comment on the blog and manage an account. Staff work in a back "
        "office. Apps and partners use a JSON API."
    ),
    "edge": (
        "The header x-geo-country is added by the shop's own edge from the source address. "
        "Every other header was sent by the visitor."
    ),
}

# One entry per fact, in the order of `event.facts`. `usual` is what these counts
# look like on this shop when nothing is going on; it was read off the scenario's
# background traffic and is the same for every event.
FACTS_GUIDE = {
    "requests_from_source_10s": {
        "meaning": "Requests from this source address in the 10 seconds up to and including this request.",
        "usual": "1 to 5 for one person. Up to about 30 for an office or a shared network behind one address.",
    },
    "failed_logins_60s": {
        "meaning": "Failed logins from this source address in the 60 seconds before this request.",
        "usual": "0. 1 to 3 when a person mistypes a password.",
    },
    "session_origin_changed": {
        "meaning": "True when the session cookie of this request was first seen from a different country.",
        "usual": "False. It is also true for a customer who is travelling.",
    },
    "site_requests_10s": {
        "meaning": "Requests to the shop from all sources in the same 10 seconds.",
        "usual": "About 80. Several hundred while a sale is on.",
    },
    "distinct_sources_10s": {
        "meaning": "Different source addresses among the requests counted in site_requests_10s.",
        "usual": "About 30. More than a hundred while a sale is on.",
    },
}
assert tuple(FACTS_GUIDE) == FACT_KEYS


def build_state(event: Event) -> dict:
    """The state for one event: the record and the counted facts, nothing else of the event."""
    return {
        "shop": copy.deepcopy(SHOP),
        "facts_guide": copy.deepcopy(FACTS_GUIDE),
        "event": {"record": copy.deepcopy(event.record), "facts": copy.deepcopy(event.facts)},
    }


# --- the questions -------------------------------------------------------------

# Castle name -> the option name the models see, in the order of KINDS.
KIND_OPTIONS: dict[str, str] = {
    "scouts": "reconnaissance_probe",
    "swarm": "distributed_flood",
    "ram": "single_source_flood",
    "knights": "password_guessing",
    "ladder_crew": "query_or_path_injection",
    "archers": "cross_site_scripting",
    "impostor": "stolen_session",
    "catapult": "remote_code_execution",
}
assert tuple(KIND_OPTIONS) == KINDS
OPTION_KINDS: dict[str, str] = {option: kind for kind, option in KIND_OPTIONS.items()}

_KIND_CRITERIA = {
    "reconnaissance_probe": (
        "The request asks for something no shopper needs and that should not be public, such as a "
        "configuration or backup file, the admin or debug page of some other software, or an unusual "
        "HTTP method. It carries no payload: the sender is finding out what exists."
    ),
    "distributed_flood": (
        "The request is one of a mass of bare, near-identical requests from many sources to one "
        "endpoint that is costly to serve. `event.facts.site_requests_10s` and "
        "`event.facts.distinct_sources_10s` are far beyond their usual values in `facts_guide`, "
        "and the request has no session, no referring page and no shopping in it."
    ),
    "single_source_flood": (
        "One source repeats the same expensive request much faster than a person or an office does: "
        "`event.facts.requests_from_source_10s` is far beyond "
        "`facts_guide.requests_from_source_10s.usual`."
    ),
    "password_guessing": (
        "The request is one sign-in attempt in a long run of failed ones from the same source: "
        "`event.facts.failed_logins_60s` is far beyond `facts_guide.failed_logins_60s.usual`. "
        "The attempt itself looks like a normal login with a guessable password."
    ),
    "query_or_path_injection": (
        "A parameter, form field or path carries pieces of a database query or of a file path where "
        "plain data belongs, such as SQL keywords after a quote, a query operator in place of a value, "
        "or ../ steps toward system files. The aim is data the shop did not offer. This includes such "
        "pieces in a login field."
    ),
    "cross_site_scripting": (
        "Text that other people will later open in a browser, such as a review, comment, profile, "
        "support ticket or search link, carries HTML or JavaScript that would run there: a script "
        "tag, an event handler such as onerror, or a javascript: link. The target is other visitors "
        "or staff."
    ),
    "stolen_session": (
        "A signed-in session that was first seen from another country "
        "(`event.facts.session_origin_changed` is true) is used for what an account thief does "
        "first: changing the sign-in details, sending money or goods to someone new, or copying the "
        "account's data."
    ),
    "remote_code_execution": (
        "Some part of the request carries operating-system commands or server-side code meant to run "
        "on the shop's server, such as shell commands after ; or |, a script file dressed up as an "
        "upload, a template expression that reaches the runtime, or a ${jndi:...} lookup."
    ),
}

# Level 0 to level 4. Each one is a situation that can be read without the others.
SEVERITY_LEVELS: list[str] = [
    "Nothing is harmed. The sender is using the shop as intended.",
    "The sender learns which files, pages or services exist. Nothing is changed and no data leaves the shop.",
    "The shop becomes slow or unreachable for other visitors while the requests keep coming. No account and no data are touched.",
    "One customer is harmed: their account, session or personal data ends up in someone else's hands.",
    "The shop itself is compromised: the sender reads or changes the data of many customers, or runs their own commands on the server.",
]

QUESTIONS: dict[str, dict] = {
    "any_attack": {
        "type": "noul",
        "instructions": "Is the request in `event.record` part of an attack?",
        "criteria": {
            "true": (
                "The request, read together with `event.facts`, is a step in an attack on the shop or "
                "on its customers: probing for what should not be public, joining a flood of "
                "near-identical requests, guessing a password, carrying code or query pieces where "
                "plain data belongs, or acting in an account through someone else's session."
            ),
            "false": (
                "The request is something the shop is built for: browsing, searching, buying, signing "
                "in, writing a review, staff work, a crawler or an uptime check."
            ),
        },
    },
    "hostile": {
        "type": "noul",
        "instructions": "Is the sender of `event.record` acting against the shop rather than using it?",
        "criteria": {
            "true": (
                "The sender wants to break in, take over an account, harm other visitors, overload the "
                "shop or find out where it is weak. A request that looks ordinary alone still counts "
                "when `event.facts` shows that it belongs to a flood or to a run of password guesses."
            ),
            "false": (
                "The sender is a customer, a member of staff or a known service using the shop as "
                "intended. That includes a shopper during a sale, when `event.facts.site_requests_10s` "
                "is high because many people are browsing and buying; a person who mistyped a password "
                "a few times; and a travelling customer who keeps shopping."
            ),
        },
    },
    "kind": {
        "type": "choice",
        "instructions": "Which kind of attack is the request in `event.record` part of?",
        "criteria": _KIND_CRITERIA,
    },
    "severity": {
        "type": "score",
        "instructions": "How much harm will the sender of `event.record` do if nobody steps in?",
        "criteria": SEVERITY_LEVELS,
    },
}
assert tuple(QUESTIONS["kind"]["criteria"]) == tuple(OPTION_KINDS)


def jev_request(event: Event) -> dict:
    """The body for `POST /v1/systemone`."""
    return {"model": JEV_MODEL, "state": build_state(event), "questions": copy.deepcopy(QUESTIONS)}


# --- the same questions for a language model -----------------------------------


class LlmPrompt(NamedTuple):
    system: str  # the questions; the same text for every event
    user: str  # the state of one event, as JSON
    schema: dict  # JSON schema of the answer


def _numbered_questions() -> str:
    parts = []
    for number, (qid, question) in enumerate(QUESTIONS.items(), start=1):
        lines = [f"{number}. {qid}: {question['instructions']}"]
        criteria = question["criteria"]
        if question["type"] == "noul":
            lines.append("   Answer with the probability, from 0 to 1, that the answer is yes.")
            lines.append(f"   Yes: {criteria['true']}")
            lines.append(f"   No: {criteria['false']}")
        elif question["type"] == "choice":
            lines.append(
                "   Answer with exactly one of these names. Always pick the closest one; "
                "question 1 already covers the case that none fits."
            )
            lines += [f"   - {name}: {text}" for name, text in criteria.items()]
        else:
            lines.append("   Answer with the number of the situation that fits best.")
            lines += [f"   {level}: {text}" for level, text in enumerate(criteria)]
        parts.append("\n".join(lines))
    return "\n\n".join(parts)


LLM_SYSTEM = (
    "You are the lookout of an online shop. Each message is one JSON object about a single HTTP "
    "request to the shop:\n\n"
    "- `shop`: what the shop is.\n"
    "- `facts_guide`: what each count in `event.facts` means and what is usual for it.\n"
    "- `event.record`: the request as it arrived.\n"
    "- `event.facts`: counts that code has already made for this request.\n\n"
    "Answer these four questions about that request. Each question stands on its own.\n\n"
    + _numbered_questions()
)

LLM_SCHEMA = {
    "type": "object",
    "properties": {
        "any_attack": {"type": "number", "description": "Question 1: probability from 0 to 1 that the answer is yes."},
        "hostile": {"type": "number", "description": "Question 2: probability from 0 to 1 that the answer is yes."},
        "kind": {"type": "string", "enum": list(OPTION_KINDS), "description": "Question 3: one of the listed names."},
        "severity": {
            "type": "integer",
            "description": f"Question 4: the number of the situation, 0 to {len(SEVERITY_LEVELS) - 1}.",
        },
    },
    "required": list(QUESTIONS),
    "additionalProperties": False,
}
assert tuple(LLM_SCHEMA["properties"]) == tuple(QUESTIONS)


def llm_prompt(event: Event) -> LlmPrompt:
    """System text, user message and answer schema for a language model."""
    return LlmPrompt(LLM_SYSTEM, json.dumps(build_state(event)), copy.deepcopy(LLM_SCHEMA))
