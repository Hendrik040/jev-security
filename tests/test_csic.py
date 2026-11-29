"""Turning HTTP DATASET CSIC 2010 requests into lookout events."""

from __future__ import annotations

from recorder.csic import NEUTRAL_FACTS, parse_requests, sample_events

RAW = (
    "GET http://localhost:8080/tienda1/publico/anadir.jsp?id=1&nombre=Jam%F3n&cantidad=41 HTTP/1.1\r\n"
    "User-Agent: Mozilla/5.0 (compatible; Konqueror/3.5; Linux)\r\n"
    "Host: localhost:8080\r\n"
    "Cookie: JSESSIONID=54E25FF4B7F0E4E855B112F882E9EEA5\r\n"
    "Connection: close\r\n"
    "\r\n"
    "\r\n"
    "POST http://localhost:8080/tienda1/publico/registro.jsp HTTP/1.1\r\n"
    "User-Agent: Mozilla/5.0 (compatible; Konqueror/3.5; Linux)\r\n"
    "Content-Type: application/x-www-form-urlencoded\r\n"
    "Content-Length: 23\r\n"
    "\r\n"
    "modo=registro&login=ana\r\n"
    "\r\n"
)


def test_a_get_and_a_post_become_records_with_path_query_headers_and_body():
    get, post = parse_requests(RAW)
    assert (get["method"], get["path"], get["query"]) == ("GET", "/tienda1/publico/anadir.jsp", "id=1&nombre=Jam%F3n&cantidad=41")
    assert get["headers"]["Cookie"].startswith("JSESSIONID=") and get["body"] == ""
    assert (post["method"], post["path"], post["query"], post["body"]) == ("POST", "/tienda1/publico/registro.jsp", "", "modo=registro&login=ana")
    assert post["headers"]["Content-Type"] == "application/x-www-form-urlencoded"
    assert set(get) == {"method", "path", "query", "headers", "source_ip", "body"}


def test_the_real_files_have_the_counts_their_readme_states():
    from pathlib import Path

    folder = Path("data/csic2010")
    if not folder.exists():
        import pytest

        pytest.skip("the CSIC files are not downloaded here")
    counts = {name: len(parse_requests((folder / name).read_text(encoding="latin-1"))) for name in
              ("normalTrafficTraining.txt", "normalTrafficTest.txt", "anomalousTrafficTest.txt")}  # fmt: skip
    assert counts == {"normalTrafficTraining.txt": 36000, "normalTrafficTest.txt": 36000, "anomalousTrafficTest.txt": 25065}


def test_a_sample_is_fixed_by_its_seed_and_carries_neutral_counts():
    records = parse_requests(RAW) * 10
    one = sample_events(records, records, per_class=3, seed=7)
    two = sample_events(records, records, per_class=3, seed=7)
    assert [e.to_json() for e in one] == [e.to_json() for e in two]
    assert [e.truth for e in one].count("normal") == 3 and [e.truth for e in one].count("anomalous") == 3
    assert all(e.facts == NEUTRAL_FACTS for e in one)


def test_random_forest_features_are_numbers_of_one_fixed_length():
    from recorder.rf_csic import features

    get, post = parse_requests(RAW)
    assert len(features(get)) == len(features(post)) > 20
    assert all(isinstance(x, float) for x in features(post))
