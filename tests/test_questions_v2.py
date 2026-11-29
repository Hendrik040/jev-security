"""Jev's questions, version 2: code counts, Jev reads, a truth table decides."""

from __future__ import annotations

import json

import pytest

from recorder.questions_v2 import (
    CODE_KINDS,
    FAILED_LOGINS_RUN,
    QUESTIONS,
    SOURCE_FLOOD,
    build_state,
    decide,
    entered_values,
    jev_request,
    worded_counts,
)
from recorder.scenario import Event, load_scenario

EVENTS = load_scenario("scenarios/siege-v1.jsonl")


def event_of(truth: str) -> Event:
    return next(event for event in EVENTS if event.truth == truth)


# --- the state ------------------------------------------------------------------


def test_the_state_holds_the_request_and_worded_counts_and_nothing_of_the_label():
    event = event_of("ram")
    state = build_state(event)
    assert set(state) == {"shop", "request", "entered_values", "counts"}
    assert state["request"] == event.record
    text = json.dumps(state)
    for leak in (event.id, event.truth, f'"wave": {event.wave}'):
        assert leak not in text


def test_counts_reach_jev_as_words_not_numbers():
    for event in EVENTS:
        for value in worded_counts(event.facts).values():
            assert isinstance(value, str) and not any(ch.isdigit() for ch in value), value


@pytest.mark.parametrize(
    "rate, words",
    [(1, "one person"), (5, "one person"), (6, "office"), (30, "office"), (31, "more than"), (SOURCE_FLOOD, "more than"), (SOURCE_FLOOD + 1, "far more")],
)
def test_source_rate_buckets(rate, words):
    facts = {"requests_from_source_10s": rate, "failed_logins_60s": 0, "session_origin_changed": False}
    assert words in worded_counts(facts)["requests_from_this_address"]


@pytest.mark.parametrize("failed, words", [(0, "none"), (3, "mistyped"), (4, "more than"), (FAILED_LOGINS_RUN + 1, "long run")])
def test_failed_login_buckets(failed, words):
    facts = {"requests_from_source_10s": 1, "failed_logins_60s": failed, "session_origin_changed": False}
    assert words in worded_counts(facts)["failed_logins_from_this_address"]


def test_entered_values_are_what_the_visitor_typed_or_sent():
    form = {"method": "POST", "path": "/cart/add", "query": "", "headers": {"content-type": "application/x-www-form-urlencoded"},
            "body": "product_id=1052&qty=3&coupon=TABLE15"}  # fmt: skip
    assert entered_values(form) == {"product_id": "1052", "qty": "3", "coupon": "TABLE15"}
    as_json = {"method": "POST", "path": "/api/quote", "query": "a=1", "headers": {"content-type": "application/json"},
               "body": json.dumps({"postcode": "1010", "items": [{"sku": "K-1", "qty": 2}], "express": True})}  # fmt: skip
    assert entered_values(as_json) == {"a": "1", "postcode": "1010", "items[0].sku": "K-1", "items[0].qty": "2", "express": "true"}
    assert entered_values({"method": "GET", "path": "/health", "query": "", "headers": {}, "body": ""}) == {}
    # A file upload is not typed in; the request keeps it for the other questions.
    upload = {"method": "POST", "path": "/account/avatar", "query": "", "headers": {"content-type": "multipart/form-data; boundary=x"}, "body": "--x\r\n..."}
    assert entered_values(upload) == {}


def test_site_wide_counts_are_left_out_because_a_sale_and_a_flood_share_them():
    assert "site_requests" not in json.dumps(build_state(event_of("swarm")))


# --- the questions --------------------------------------------------------------


def test_six_narrow_questions_and_severity_in_one_request():
    assert list(QUESTIONS) == ["non_public", "code_in_data", "code_kind", "junk_values", "access_change", "sends_value", "takes_data", "severity"]
    types = {qid: q["type"] for qid, q in QUESTIONS.items()}
    assert types == {
        "non_public": "noul", "code_in_data": "noul", "code_kind": "choice", "junk_values": "noul",
        "access_change": "noul", "sends_value": "noul", "takes_data": "noul", "severity": "score",
    }  # fmt: skip
    body = jev_request(event_of("benign"))
    assert body["model"] == "jev-1.14.0" and body["questions"] == QUESTIONS


def test_every_noul_names_its_false_case_as_a_situation_and_asks_one_thing():
    for qid, question in QUESTIONS.items():
        if question["type"] == "noul":
            assert set(question["criteria"]) == {"true", "false"}, qid
            assert not question["criteria"]["false"].lower().startswith(("not ", "no ")), qid
            assert question["instructions"].endswith("?"), qid


def test_code_kind_options_say_what_the_code_is():
    assert set(QUESTIONS["code_kind"]["criteria"]) == set(CODE_KINDS)
    assert CODE_KINDS == {
        "database_query_or_file_path": "ladder_crew",
        "script_for_other_visitors_browsers": "archers",
        "command_or_code_for_the_server": "catapult",
    }


def test_no_criteria_names_an_item_of_the_scenario():
    # Wording fitted to test items is prompt gymnastics. These strings appear in siege-v1.
    text = json.dumps(QUESTIONS).lower()
    for fitted in ("00000", "999", "adminer", "webmail", "parcel locker", "dalton", "probe.txt", "okhttp"):
        assert fitted not in text, fitted


# --- the truth table -------------------------------------------------------------

QUIET = {"non_public": 0.05, "code_in_data": 0.05, "code_kind": "database_query_or_file_path", "junk_values": 0.05,
         "access_change": 0.05, "sends_value": 0.05, "takes_data": 0.05, "severity": 0.0}  # fmt: skip
FACTS = {"requests_from_source_10s": 2, "failed_logins_60s": 0, "session_origin_changed": False}


def answers(**changes):
    return {**QUIET, **changes}


def facts(**changes):
    return {**FACTS, **changes}


RECORD = {"method": "GET", "path": "/", "query": "", "headers": {"cookie": "sid=1"}, "body": ""}
NO_COOKIE = {"method": "POST", "path": "/api/quote", "query": "", "headers": {"content-type": "application/json"}, "body": '{"postcode": "x"}'}
NO_COOKIE_NO_VALUES = {"method": "GET", "path": "/health", "query": "", "headers": {}, "body": ""}


@pytest.mark.parametrize(
    "ans, fct, record, action, kind",
    [
        (answers(), facts(), RECORD, "pass", None),
        (answers(), facts(requests_from_source_10s=SOURCE_FLOOD + 1), RECORD, "alarm", "ram"),
        (answers(), facts(failed_logins_60s=FAILED_LOGINS_RUN + 1), RECORD, "alarm", "knights"),
        (answers(code_in_data=0.9, code_kind="script_for_other_visitors_browsers"), facts(), RECORD, "alarm", "archers"),
        (answers(code_in_data=0.9, code_kind="command_or_code_for_the_server"), facts(), RECORD, "alarm", "catapult"),
        (answers(access_change=0.9), facts(session_origin_changed=True), RECORD, "alarm", "impostor"),
        (answers(sends_value=0.9), facts(session_origin_changed=True), RECORD, "alarm", "impostor"),
        (answers(takes_data=0.9), facts(session_origin_changed=True), RECORD, "alarm", "impostor"),
        # Nothing was entered, so "junk values" has nothing to be about and code does not read it.
        (answers(junk_values=0.9), facts(), NO_COOKIE_NO_VALUES, "pass", None),
        (answers(junk_values=0.5), facts(), NO_COOKIE_NO_VALUES, "pass", None),
        # Asking for something non-public outranks junk: a scanner is a scout, not a flood.
        (answers(non_public=0.9, junk_values=0.9), facts(), NO_COOKIE, "alarm", "scouts"),
        # A customer at home changing their own e-mail is not an impostor.
        (answers(access_change=0.9), facts(), RECORD, "pass", None),
        (answers(junk_values=0.9), facts(), NO_COOKIE, "alarm", "swarm"),
        # Junk from a signed-in shopper is a typo, not a flood.
        (answers(junk_values=0.9), facts(), RECORD, "pass", None),
        (answers(non_public=0.9), facts(), RECORD, "alarm", "scouts"),
        (answers(non_public=0.5), facts(), RECORD, "unsure", None),
        (answers(code_in_data=0.4), facts(), RECORD, "unsure", None),
        (answers(sends_value=0.5), facts(session_origin_changed=True), RECORD, "unsure", None),
        (answers(sends_value=0.5), facts(), RECORD, "pass", None),
    ],
)
def test_truth_table(ans, fct, record, action, kind):
    decision = decide(ans, fct, record)
    assert (decision["action"], decision["kind"]) == (action, kind)


def test_a_missing_answer_is_silent_never_a_no():
    assert decide(None, facts(), RECORD)["action"] == "silent"
    assert decide(answers(code_in_data=None), facts(), RECORD)["action"] == "silent"
    # Code's own rules still stand without Jev.
    assert decide(None, facts(failed_logins_60s=FAILED_LOGINS_RUN + 1), RECORD)["kind"] == "knights"


def test_every_decision_carries_the_rule_that_fired_for_the_report():
    decision = decide(answers(non_public=0.9), facts(), RECORD)
    assert "non_public" in decision["rule"]
