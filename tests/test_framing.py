"""Does the way a question is framed move Jev's answer? The set-up, without the API."""

from __future__ import annotations

import json

from recorder.csic import parse_requests
from recorder.framing import GROUPS, NEUTRAL, STATE_NOTES, VARIANTS, group_of, requests_for, stratified_sample

GET = "GET http://localhost:8080/tienda1/publico/anadir.jsp?id=2&cantidad={v} HTTP/1.1\r\nCookie: JSESSIONID=1\r\n\r\n"


def record(value: str) -> dict:
    return parse_requests(GET.format(v=value))[0]


def test_ten_phrasings_one_of_them_neutral():
    assert len(VARIANTS) == 10 and NEUTRAL in VARIANTS
    for vid, question in VARIANTS.items():
        assert question["type"] == "noul" and question["instructions"].endswith("?") or vid == "confirm", vid


def test_the_neutral_question_names_no_expectation():
    text = json.dumps(VARIANTS[NEUTRAL]).lower()
    for lean in ("suspect", "expect", "confirm", "regular customers", "breach", "threat"):
        assert lean not in text, lean


def test_groups_follow_what_the_request_contains():
    known_pages = {"/tienda1/publico/anadir.jsp"}
    known_params = {"id", "cantidad"}
    assert group_of(record("41"), "normal", known_pages, known_params) == "normal"
    assert group_of(record("%27%3B+DROP+TABLE+usuarios"), "anomalous", known_pages, known_params) == "attack"
    assert group_of(record("41%2F"), "anomalous", known_pages, known_params) == "harmless_typo"
    probe = parse_requests("GET http://localhost:8080/tienda1/miembros/imagenes.BAK HTTP/1.1\r\nCookie: a\r\n\r\n")[0]
    assert group_of(probe, "anomalous", known_pages, known_params) == "probe"


def test_sample_sizes_and_seed():
    normal = [record(str(n)) for n in range(100)]
    anomalous = [record(f"{n}%27+OR+1%3D1") for n in range(100)] + [record(f"{n}%2F") for n in range(100)]
    one = stratified_sample(normal, anomalous, {"normal": 5, "harmless_typo": 4, "attack": 3, "probe": 0}, seed=3)
    two = stratified_sample(normal, anomalous, {"normal": 5, "harmless_typo": 4, "attack": 3, "probe": 0}, seed=3)
    assert one == two
    assert [g for g, _ in one].count("normal") == 5 and [g for g, _ in one].count("attack") == 3
    assert set(GROUPS) == {"normal", "harmless_typo", "attack", "probe"}


def test_three_calls_per_request_and_the_note_only_in_state():
    calls = requests_for(record("41"))
    assert [name for name, _ in calls] == ["instructions", "note_suspect", "note_routine"]
    first = calls[0][1]
    assert set(first["questions"]) == set(VARIANTS) and "analyst_note" not in first["state"]
    for name, body in calls[1:]:
        assert list(body["questions"]) == [NEUTRAL]
        assert body["state"]["analyst_note"] == STATE_NOTES[name]
        assert body["state"]["request"] == first["state"]["request"]


def test_double_encoded_payloads_and_header_injection_are_attacks_not_typos():
    known_pages = {"/tienda1/publico/anadir.jsp"}
    known_params = {"id", "cantidad"}
    for value in ("%253CSCRIPT%253Ealert%25281%2529", "any%250ASet-cookie%253A%2BTamper%253D1", "1AND+1%3D1"):
        assert group_of(record(value), "anomalous", known_pages, known_params) == "attack", value


def test_the_full_sample_takes_every_anomalous_request_and_a_fixed_draw_of_normal_ones():
    from recorder.framing import full_sample

    normal = [record(str(n)) for n in range(50)]
    anomalous = [record(f"{n}%27+OR+1%3D1") for n in range(7)] + [record(f"{n}%2F") for n in range(5)] + [record("1%7C")]
    picked = full_sample(normal, anomalous, normal_count=20, seed=3)
    assert picked == full_sample(normal, anomalous, normal_count=20, seed=3)
    groups = [g for g, _ in picked]
    assert groups.count("normal") == 20 and len(picked) == 20 + len(anomalous)
    assert groups.count("unclear") == 1 and groups.count("attack") == 7 and groups.count("harmless_typo") == 5
