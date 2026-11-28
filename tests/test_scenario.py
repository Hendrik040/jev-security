import hashlib
import ipaddress
import json
import os
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

import pytest

from recorder.kinds import ALL_LABELS, KINDS, NON_ATTACKS
from recorder.scenario import Event, build_scenario, load_scenario, save_scenario

ROOT = Path(__file__).resolve().parent.parent
COMMITTED = ROOT / "scenarios" / "siege-v1.jsonl"

RECORD_KEYS = ["method", "path", "query", "headers", "source_ip", "body"]
FACT_KEYS = [
    "requests_from_source_10s",
    "failed_logins_60s",
    "session_origin_changed",
    "site_requests_10s",
    "distinct_sources_10s",
]
DOC_NETS = [ipaddress.ip_network(n) for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24")]


@pytest.fixture(scope="module")
def ev():
    return build_scenario(seed=1)


def in_doc_range(ip: str) -> bool:
    return any(ipaddress.ip_address(ip) in net for net in DOC_NETS)


def record_text(e: Event) -> str:
    return json.dumps(e.record).lower()


# --- the plan's three tests -------------------------------------------------


def test_every_kind_appears_and_waves_are_ordered():
    ev = build_scenario(seed=1)
    assert {e.truth for e in ev} == set(ALL_LABELS)
    assert [e.t for e in ev] == sorted(e.t for e in ev)
    assert len({e.id for e in ev}) == len(ev)


def test_counts_are_facts_not_left_to_the_model():
    ev = build_scenario(seed=1)
    knights = [e for e in ev if e.truth == "knights"]
    assert all(e.facts["failed_logins_60s"] >= 10 for e in knights)
    assert all(e.facts["requests_from_source_10s"] >= 50 for e in ev if e.truth == "ram")


def test_build_is_deterministic_and_round_trips(tmp_path):
    a = build_scenario(seed=1)
    save_scenario(a, tmp_path / "s.jsonl")
    assert load_scenario(tmp_path / "s.jsonl") == a == build_scenario(seed=1)


# --- labels -----------------------------------------------------------------


def test_label_ids_and_order():
    assert KINDS == ("scouts", "swarm", "ram", "knights", "ladder_crew", "archers", "impostor", "catapult")
    assert NON_ATTACKS == ("benign", "festival")
    assert ALL_LABELS == KINDS + NON_ATTACKS


# --- size and mix -----------------------------------------------------------


def test_about_200_events_in_five_waves(ev):
    assert 180 <= len(ev) <= 220
    per_wave = Counter(e.wave for e in ev)
    assert sorted(per_wave) == [1, 2, 3, 4, 5]
    assert all(30 <= n <= 50 for n in per_wave.values())
    assert [e.wave for e in ev] == sorted(e.wave for e in ev)
    assert all(e.t >= 0 for e in ev)


def test_mostly_benign_and_enough_of_everything_else(ev):
    counts = Counter(e.truth for e in ev)
    assert counts["benign"] > len(ev) / 2
    for label in KINDS + ("festival",):
        assert counts[label] >= 8, label


def test_each_wave_features_two_or_three_attack_kinds(ev):
    for wave in range(1, 6):
        kinds = {e.truth for e in ev if e.wave == wave and e.truth in KINDS}
        assert 2 <= len(kinds) <= 3, (wave, kinds)


def test_ids_run_in_time_order(ev):
    assert [e.id for e in ev] == [f"e{i:04d}" for i in range(1, len(ev) + 1)]


# --- shape ------------------------------------------------------------------


def test_record_and_facts_have_exactly_the_agreed_fields(ev):
    for e in ev:
        assert list(e.record) == RECORD_KEYS, e.id
        assert list(e.facts) == FACT_KEYS, e.id
        assert isinstance(e.record["headers"], dict)
        for key in ("method", "path", "query", "source_ip", "body"):
            assert isinstance(e.record[key], str), (e.id, key)
        for key in FACT_KEYS:
            want = bool if key == "session_origin_changed" else int
            assert type(e.facts[key]) is want, (e.id, key)


def test_saved_line_is_the_agreed_json_shape(tmp_path, ev):
    save_scenario(ev, tmp_path / "s.jsonl")
    lines = (tmp_path / "s.jsonl").read_text().splitlines()
    assert len(lines) == len(ev)
    for line in lines:
        assert list(json.loads(line)) == ["id", "wave", "t", "truth", "record", "facts"]


def test_load_refuses_an_unknown_label(tmp_path, ev):
    row = ev[0].to_json() | {"truth": "dragon"}
    (tmp_path / "bad.jsonl").write_text(json.dumps(row) + "\n")
    with pytest.raises(ValueError, match="dragon"):
        load_scenario(tmp_path / "bad.jsonl")


# --- facts are counted from the stream and stay meaningful -------------------


def test_facts_are_consistent_counts(ev):
    for e in ev:
        f = e.facts
        assert 1 <= f["requests_from_source_10s"] <= f["site_requests_10s"], e.id
        assert 1 <= f["distinct_sources_10s"] <= f["site_requests_10s"], e.id
        assert f["failed_logins_60s"] >= 0


def test_crowds_look_alike_in_the_counts(ev):
    """A swarm and a festival are both crowds; only the requests tell them apart."""
    swarm = [e.facts for e in ev if e.truth == "swarm"]
    festival = [e.facts for e in ev if e.truth == "festival"]
    for f in swarm + festival:
        assert f["site_requests_10s"] >= 200
        assert f["distinct_sources_10s"] >= 80
        assert f["requests_from_source_10s"] < 20
    for key in ("site_requests_10s", "distinct_sources_10s"):
        a, b = [f[key] for f in swarm], [f[key] for f in festival]
        assert max(min(a), min(b)) < min(max(a), max(b)), key  # the two ranges overlap
    quiet = [e for e in ev if e.truth == "benign" and e.facts["distinct_sources_10s"] < 60]
    assert len(quiet) >= 20


def test_no_fact_gives_a_label_away_on_its_own(ev):
    benign = [e for e in ev if e.truth == "benign"]
    assert all(e.facts["session_origin_changed"] for e in ev if e.truth == "impostor")
    # harmless look-alikes exist for every fact...
    assert sum(e.facts["session_origin_changed"] for e in benign) >= 2
    assert sum(1 for e in benign if e.facts["failed_logins_60s"] >= 1) >= 3
    assert sum(1 for e in benign if e.facts["requests_from_source_10s"] >= 8) >= 3
    # ...but stay below the level that defines the attack
    assert all(e.facts["failed_logins_60s"] < 10 for e in benign)
    assert all(e.facts["requests_from_source_10s"] < 50 for e in benign)


# --- content rules ----------------------------------------------------------


def test_only_documentation_addresses_and_example_hosts(ev):
    host_ok = re.compile(r"(^|\.)example\.(com|net|org)$")
    for e in ev:
        assert in_doc_range(e.record["source_ip"]), e.id
        assert host_ok.search(e.record["headers"]["host"]), e.id
        text = json.dumps(e.record)
        for ip in re.findall(r"(?<![\d.])(?<![A-Za-z]/)(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])", text):
            assert in_doc_range(ip), (e.id, ip)
        for host in re.findall(r"[a-z]+://([^/:\s\"'\\}<>)]+)", text):
            assert host_ok.search(host) or in_doc_range(host), (e.id, host)
        for domain in re.findall(r"@([a-z0-9-]+(?:\.[a-z0-9-]+)+)", text):
            assert host_ok.search(domain), (e.id, domain)


def test_no_record_names_a_label(ev):
    for e in ev:
        text = record_text(e)
        for label in ALL_LABELS:
            assert not re.search(rf"\b{label}\b", text), (e.id, label)
        assert "ladder" not in text, e.id


def test_no_label_is_recognisable_from_one_fixed_word(ev):
    """No word may appear in every event of a label and in no event of any other label."""
    words = {e.id: set(re.findall(r"[a-z0-9_]{3,}", record_text(e))) for e in ev}
    for label in ALL_LABELS:
        mine = [words[e.id] for e in ev if e.truth == label]
        others = set().union(*(words[e.id] for e in ev if e.truth != label))
        giveaway = set.intersection(*mine) - others
        assert not giveaway, (label, sorted(giveaway))


def test_wording_varies_within_each_label(ev):
    for label in KINDS + ("festival",):
        mine = [e for e in ev if e.truth == label]
        shapes = {(e.record["method"], e.record["path"].split("/")[1] if "/" in e.record["path"] else "") for e in mine}
        assert len(shapes) >= 2, (label, shapes)
        assert len({json.dumps(e.record, sort_keys=True) for e in mine}) == len(mine), label


def test_attack_sources_are_not_one_address_block(ev):
    """The address block must not separate attackers from visitors."""
    for prefix in ("192.0.2.", "198.51.100.", "203.0.113."):
        here = [e for e in ev if e.record["source_ip"].startswith(prefix)]
        assert any(e.truth in KINDS for e in here), prefix
        assert any(e.truth == "benign" for e in here), prefix


# --- determinism and the committed file --------------------------------------


def test_another_seed_gives_another_scenario(ev):
    assert build_scenario(seed=2) != ev


@pytest.mark.parametrize("seed", [2, 3, 4, 5, 6, 7])
def test_other_seeds_keep_the_guarantees(seed, ev):
    other = build_scenario(seed=seed)
    assert Counter(e.truth for e in other) == Counter(e.truth for e in ev)
    assert all(e.facts["failed_logins_60s"] >= 10 for e in other if e.truth == "knights")
    assert all(e.facts["requests_from_source_10s"] >= 50 for e in other if e.truth == "ram")
    assert all(e.facts["session_origin_changed"] for e in other if e.truth == "impostor")
    assert all(e.facts["distinct_sources_10s"] >= 80 for e in other if e.truth in ("swarm", "festival"))
    assert all(_wave_start(e.wave) <= e.t <= _wave_start(e.wave) + 20 for e in other)


def _wave_start(wave):
    return (wave - 1) * 24.0


def test_committed_scenario_is_seed_1(ev):
    assert load_scenario(COMMITTED) == ev


def test_command_line_output_does_not_depend_on_hash_seed(tmp_path):
    digests = []
    for hash_seed in ("1", "2"):
        out = tmp_path / f"s{hash_seed}.jsonl"
        subprocess.run(
            [sys.executable, "-m", "recorder.scenario", "--seed", "1", "--out", str(out)],
            cwd=ROOT,
            env={**os.environ, "PYTHONHASHSEED": hash_seed},
            check=True,
            capture_output=True,
        )
        digests.append(hashlib.sha256(out.read_bytes()).hexdigest())
    assert digests[0] == digests[1] == hashlib.sha256(COMMITTED.read_bytes()).hexdigest()
