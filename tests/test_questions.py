import copy
import json
import re
from dataclasses import replace
from pathlib import Path

import pytest

from recorder.kinds import ALL_LABELS, KINDS, NON_ATTACKS
from recorder.questions import (
    JEV_MODEL,
    KIND_OPTIONS,
    OPTION_KINDS,
    QUESTIONS,
    SEVERITY_LEVELS,
    build_state,
    jev_request,
    llm_prompt,
)
from recorder.scenario import FACT_KEYS, load_scenario

ROOT = Path(__file__).resolve().parent.parent
QUESTION_IDS = ("any_attack", "hostile", "kind", "severity")


@pytest.fixture(scope="module")
def events():
    return load_scenario(ROOT / "scenarios" / "siege-v1.jsonl")


@pytest.fixture(scope="module")
def one_of_each(events):
    """The first event of every label."""
    first = {}
    for e in events:
        first.setdefault(e.truth, e)
    assert set(first) == set(ALL_LABELS)
    return list(first.values())


def texts(value):
    """Every string in a nested question or criteria value."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from texts(item)
    elif isinstance(value, list):
        for item in value:
            yield from texts(item)


def words(text: str) -> set[str]:
    return set(re.findall(r"[a-z_]+", text.lower()))


def resolve(state, path: str):
    node = state
    for key in path.split("."):
        node = node[key]
    return node


# --- the Jev request ----------------------------------------------------------


def test_jev_request_is_a_systemone_body_with_record_and_facts_and_no_truth(events):
    e = events[0]
    body = jev_request(e)
    assert set(body) == {"model", "state", "questions"}
    assert body["model"] == JEV_MODEL == "jev-1.14.0"
    assert body["state"] == build_state(e)
    assert body["state"]["event"] == {"record": e.record, "facts": e.facts}
    assert "truth" not in body["state"] and "truth" not in body["state"]["event"]


def test_question_ids_and_types():
    body_questions = QUESTIONS
    assert tuple(body_questions) == QUESTION_IDS
    assert [q["type"] for q in body_questions.values()] == ["noul", "noul", "choice", "score"]
    for q in body_questions.values():
        assert set(q) == {"type", "instructions", "criteria"}
        assert isinstance(q["instructions"], str) and q["instructions"].endswith("?")


def test_jev_request_sends_exactly_the_shared_questions(events):
    assert jev_request(events[0])["questions"] == QUESTIONS


def test_choice_options_stand_for_the_kinds_in_order():
    options = list(QUESTIONS["kind"]["criteria"])
    assert [OPTION_KINDS[name] for name in options] == list(KINDS)
    assert options == [KIND_OPTIONS[kind] for kind in KINDS]
    assert len(set(options)) == len(KINDS)
    assert all(isinstance(text, str) and text for text in QUESTIONS["kind"]["criteria"].values())


def test_option_names_describe_content_not_castle_units():
    for name in QUESTIONS["kind"]["criteria"]:
        assert re.fullmatch(r"[a-z]+(_[a-z]+)+", name), name
        assert name not in ALL_LABELS


def test_no_match_is_a_companion_noul_not_an_option():
    assert QUESTIONS["any_attack"]["type"] == "noul"
    for name in QUESTIONS["kind"]["criteria"]:
        assert not words(name) & {"none", "other", "nothing", "no", "unknown", "normal"}


def test_nouls_say_what_yes_and_no_mean():
    for qid in ("any_attack", "hostile"):
        criteria = QUESTIONS[qid]["criteria"]
        assert set(criteria) == {"true", "false"}
        assert all(isinstance(text, str) and len(text) > 20 for text in criteria.values())


def test_severity_levels_are_five_situations_that_stand_alone():
    assert QUESTIONS["severity"]["criteria"] == SEVERITY_LEVELS
    assert len(SEVERITY_LEVELS) == len(set(SEVERITY_LEVELS)) == 5
    for level in SEVERITY_LEVELS:
        assert len(level.split()) >= 5
        # a level must not lean on its neighbours
        assert not words(level) & {"previous", "above", "below", "level", "worse", "less", "more"}


def test_every_backticked_path_exists_in_the_state(events):
    paths = {p for q in QUESTIONS.values() for text in texts(q) for p in re.findall(r"`([^`]+)`", text)}
    assert "event.record" in paths
    assert any(p.startswith("event.facts.") for p in paths)
    for e in events[:20]:
        state = build_state(e)
        for path in paths:
            resolve(state, path)  # KeyError names a path the state does not have


def test_state_explains_every_fact_and_nothing_else(events):
    state = build_state(events[0])
    assert set(state) == {"shop", "facts_guide", "event"}
    assert tuple(state["facts_guide"]) == FACT_KEYS
    for guide in state["facts_guide"].values():
        assert set(guide) == {"meaning", "usual"}


def test_the_state_differs_between_events_only_in_the_event(events):
    a, b = build_state(events[0]), build_state(events[1])
    assert a["shop"] == b["shop"] and a["facts_guide"] == b["facts_guide"]
    assert a["event"] != b["event"]


def test_jev_request_does_not_share_objects_with_the_event(events):
    e = copy.deepcopy(events[0])
    body = jev_request(e)
    body["state"]["event"]["record"]["headers"]["x-test"] = "1"
    body["state"]["event"]["facts"]["failed_logins_60s"] = 99
    body["questions"]["kind"]["criteria"].clear()
    assert e == events[0]
    assert jev_request(e) == jev_request(events[0])
    assert list(QUESTIONS["kind"]["criteria"]) == list(OPTION_KINDS)


# --- the prompt for the language models ---------------------------------------


def test_llm_prompt_has_system_user_and_schema(events):
    prompt = llm_prompt(events[0])
    system, user, schema = prompt
    assert (prompt.system, prompt.user, prompt.schema) == (system, user, schema)
    assert isinstance(system, str) and isinstance(user, str) and isinstance(schema, dict)


def test_llm_gets_the_same_state(events):
    for e in events[:20]:
        assert json.loads(llm_prompt(e).user) == jev_request(e)["state"]


def test_llm_gets_the_same_wording_as_numbered_questions(events):
    system = llm_prompt(events[0]).system
    for number, (qid, question) in enumerate(QUESTIONS.items(), start=1):
        assert f"{number}. {qid}" in system
        for text in texts(question["instructions"]):
            assert text in system
        for text in texts(question["criteria"]):
            assert text in system
    for option in OPTION_KINDS:
        assert option in system
    # in the order asked
    positions = [system.index(f"{n}. {qid}") for n, qid in enumerate(QUESTIONS, start=1)]
    assert positions == sorted(positions)


def test_llm_system_text_is_the_same_for_every_event(events):
    assert len({llm_prompt(e).system for e in events}) == 1
    assert len({json.dumps(llm_prompt(e).schema, sort_keys=True) for e in events}) == 1


def test_llm_schema_fields_and_kind_enum():
    schema = llm_prompt(load_scenario(ROOT / "scenarios" / "siege-v1.jsonl")[0]).schema
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False
    assert list(schema["properties"]) == list(QUESTION_IDS)
    assert schema["required"] == list(QUESTION_IDS)
    assert schema["properties"]["any_attack"]["type"] == "number"
    assert schema["properties"]["hostile"]["type"] == "number"
    assert schema["properties"]["kind"]["type"] == "string"
    assert schema["properties"]["severity"]["type"] == "integer"
    enum = schema["properties"]["kind"]["enum"]
    assert enum == list(QUESTIONS["kind"]["criteria"])
    assert [OPTION_KINDS[name] for name in enum] == list(KINDS)


# --- what must never reach a model --------------------------------------------


def payloads(e):
    """Everything that is sent for one event, as text: the Jev body and the LLM prompt."""
    prompt = llm_prompt(e)
    return json.dumps(jev_request(e)), json.dumps([prompt.system, prompt.user, prompt.schema])


def test_payloads_depend_on_record_and_facts_only(one_of_each):
    for e in one_of_each:
        for other_truth in ALL_LABELS:
            twin = replace(e, id="e9999", wave=e.wave % 5 + 1, t=e.t + 1000.0, truth=other_truth)
            assert jev_request(twin) == jev_request(e)
            assert llm_prompt(twin) == llm_prompt(e)


def test_no_label_word_reaches_any_model(events):
    # Options carry content names, so no castle name is needed anywhere: neither the
    # event's own label nor any other appears as a word in what is sent.
    for e in events:
        for text in payloads(e):
            assert not words(text) & set(ALL_LABELS), e.id
            for label in NON_ATTACKS:
                assert label not in text.lower(), e.id


def keys_outside_the_record(node, inside_record=False):
    """Every field name in the state that this module chose (the record's own are the visitor's)."""
    if isinstance(node, dict):
        for key, value in node.items():
            if not inside_record:
                yield key
            yield from keys_outside_the_record(value, inside_record or key == "record")
    elif isinstance(node, list):
        for item in node:
            yield from keys_outside_the_record(item, inside_record)


def test_no_event_id_or_wave_or_time_field_reaches_any_model(events):
    for e in events:
        state = jev_request(e)["state"]
        assert set(state["event"]) == {"record", "facts"}
        assert set(state["event"]["record"]) == set(e.record)
        assert not set(keys_outside_the_record(state)) & {"id", "wave", "t", "truth", "label", "event_id"}
        for text in payloads(e):
            assert e.id not in text
            assert not re.search(r"\be\d{4}\b", text)


def test_payloads_are_plain_json_and_repeatable(events):
    e = events[0]
    assert payloads(e) == payloads(e)
    assert json.loads(json.dumps(jev_request(e))) == jev_request(e)
