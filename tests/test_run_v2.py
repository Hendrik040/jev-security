"""A round with lookouts asked different question sets, and copying lookouts from another round.

No test here touches the network or reads a .env. The v2 lookout is the real
JevV2Client behind an in-process mock transport; the copied rounds are temp
copies of the rounds in recordings/, which are never written.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import socket
from pathlib import Path

import httpx2
import pytest

from recorder import questions_v2, run
from recorder.clients import make_client
from recorder.clients.base import ANSWER_KEYS
from recorder.run import main
from recorder.scenario import load_scenario
from recorder.v2_line import SIDECAR_LINE_KEYS, questions_block, questions_v2_sha256

ROOT = Path(__file__).resolve().parent.parent
SCENARIO = "scenarios/siege-v1.jsonl"
EVENTS = load_scenario(SCENARIO)
IDS = [event.id for event in EVENTS]
SHA = hashlib.sha256(Path(SCENARIO).read_bytes()).hexdigest()
V2SHA = questions_v2_sha256(EVENTS)
SOL = ROOT / "recordings/live/2026-11-29-sol"
KEY = "sk-test-not-a-real-key-0123456789abcdef"
CLOCK = "2026-12-03T10:00:00+00:00"
CALM = {
    "non_public": 0.02, "code_in_data": 0.1, "code_kind": "database_query_or_file_path", "junk_values": 0.05,
    "access_change": 0.01, "sends_value": 0.01, "takes_data": 0.01, "severity": 0.2,
}  # fmt: skip


@pytest.fixture(autouse=True)
def sealed(monkeypatch, tmp_path):
    def refuse(*args, **kwargs):
        raise AssertionError("a test tried to open a network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(run, "DEFAULT_ENV_FILE", str(tmp_path / "no-such.env"))
    monkeypatch.setattr(run, "_now", lambda: CLOCK)
    before = os.environ.pop("TYPESAFE_API_KEY", None)
    yield
    os.environ.pop("TYPESAFE_API_KEY", None)
    if before is not None:
        os.environ["TYPESAFE_API_KEY"] = before


def v2_reply(values: dict) -> httpx2.Response:
    answers = {}
    for qid, question in questions_v2.QUESTIONS.items():
        value = values[qid]
        if question["type"] == "noul":
            answers[qid] = {"type": "noul", "noul": value}
        elif question["type"] == "choice":
            answers[qid] = {"type": "choice", "choice": value, "confidence": 0.8, "probabilities": {o: (0.9 if o == value else 0.05) for o in question["criteria"]}}
        else:
            answers[qid] = {"type": "score", "score": value, "confidence": 0.5, "legend": {str(k): "x" for k in range(5)}, "probabilities": {str(k): 0.2 for k in range(5)}}
    return httpx2.Response(200, json={"model": "jev-1.14.0", "usage": {"input_tokens": 1500, "output_tokens": 0}, "answers": answers})


@pytest.fixture
def jev_v2(monkeypatch):
    """The real jev-v2 client behind a mock transport; `.asked` lists the event ids it was sent."""
    from recorder.clients.jev_v2 import JevV2Client

    asked: list[str] = []
    client = JevV2Client(KEY, transport=httpx2.MockTransport(lambda request: v2_reply(CALM)), sleep=lambda s: None)
    ask = client.ask

    def counted(event, timeout_s=None):
        asked.append(event.id)
        return ask(event, timeout_s)

    client.ask = counted
    client.asked = asked
    real = run.make_client
    monkeypatch.setattr(run, "make_client", lambda name: client if name == "jev-v2" else real(name))
    return client


def record(*args) -> int:
    return main([str(arg) for arg in args], stdin=io.StringIO())


def rows_of(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def meta_of(out: Path) -> dict:
    return json.loads((out / "meta.json").read_text(encoding="utf-8"))


# --- a v2 lookout's round ------------------------------------------------------------


def test_a_v2_lookout_writes_its_line_and_a_sidecar_line_per_event(tmp_path, jev_v2):
    out = tmp_path / "recordings" / "live" / "v2"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes") == 0
    assert sorted(p.name for p in out.iterdir()) == ["jev-v2.jsonl", "jev-v2.v2.jsonl", "meta.json", "questions.json"]
    lines, side = rows_of(out / "jev-v2.jsonl"), rows_of(out / "jev-v2.v2.jsonl")
    assert [row["event_id"] for row in lines] == [row["event_id"] for row in side] == IDS
    assert all(list(row) == list(ANSWER_KEYS) + ["scenario_sha256"] for row in lines)
    assert all(tuple(row) == SIDECAR_LINE_KEYS for row in side)
    assert {row["questions_sha256"] for row in side} == {V2SHA} and {row["scenario_sha256"] for row in side} == {SHA}
    assert side[0]["values"] == CALM and side[0]["probabilities"]["code_kind"]["database_query_or_file_path"] == 0.9


def test_meta_and_questions_json_say_which_lookout_was_asked_which_questions(tmp_path, jev_v2):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2,fake:steady", "--out", out, "--yes") == 0
    meta = meta_of(out)
    assert meta["questions_sha256"] == run.questions_sha256(EVENTS) and meta["questions_v2_sha256"] == V2SHA
    jev, fake = meta["models"]
    assert (jev["questions"], jev["v2_file"]) == ("v2", "jev-v2.v2.jsonl")
    assert fake["questions"] == "v1" and "v2_file" not in fake
    doc = json.loads((out / "questions.json").read_text(encoding="utf-8"))
    assert list(doc)[-1] == "jev_v2"
    assert doc["jev_v2"] == json.loads(json.dumps(questions_block(V2SHA)))
    assert doc["jev_v2"]["questions"] == questions_v2.QUESTIONS
    v1_only = json.loads(run.questions_json(meta["questions_sha256"]))
    assert {key: value for key, value in doc.items() if key != "jev_v2"} == v1_only


def test_a_round_of_v1_lookouts_alone_keeps_the_old_format(tmp_path):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 3) == 0
    meta = meta_of(out)
    assert "questions_v2_sha256" not in meta and "questions" not in meta["models"][0]
    assert "jev_v2" not in json.loads((out / "questions.json").read_text())


def test_a_v2_round_resumes_both_files_and_asks_only_what_is_missing(tmp_path, jev_v2):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 10) == 0
    jev_v2.asked.clear()
    assert record("run", "--models", "jev-v2", "--out", out, "--yes") == 0
    assert jev_v2.asked == IDS[10:]
    assert [row["event_id"] for row in rows_of(out / "jev-v2.v2.jsonl")] == IDS


def test_a_sidecar_line_written_for_an_answer_line_that_never_came_is_dropped(tmp_path, jev_v2):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 10) == 0
    lines = (out / "jev-v2.jsonl").read_text().splitlines(keepends=True)
    (out / "jev-v2.jsonl").write_text("".join(lines[:9]))  # the crash came between the two writes
    jev_v2.asked.clear()
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 1) == 0
    assert jev_v2.asked == [IDS[9]]
    assert [row["event_id"] for row in rows_of(out / "jev-v2.v2.jsonl")] == IDS[:10]


def test_an_answer_line_without_its_sidecar_line_is_refused(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 10) == 0
    lines = (out / "jev-v2.v2.jsonl").read_text().splitlines(keepends=True)
    (out / "jev-v2.v2.jsonl").write_text("".join(lines[:5]))
    assert record("run", "--models", "jev-v2", "--out", out, "--yes") == 2
    assert "jev-v2.v2.jsonl" in capsys.readouterr().err


def test_a_sidecar_from_other_v2_questions_is_refused(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 3) == 0
    path = out / "jev-v2.v2.jsonl"
    path.write_text(path.read_text().replace(V2SHA, "0" * 64))
    jev_v2.asked.clear()
    assert record("run", "--models", "jev-v2", "--out", out, "--yes") == 2
    assert "other" in capsys.readouterr().err and jev_v2.asked == []


def test_a_round_whose_v2_questions_changed_is_refused(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 3) == 0
    meta = meta_of(out)
    meta["questions_v2_sha256"] = "1" * 64
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    assert record("run", "--models", "jev-v2", "--out", out, "--yes") == 2
    assert "version 2" in capsys.readouterr().err


def test_a_lookout_recorded_with_one_question_set_is_not_resumed_with_the_other(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 3) == 0
    meta = meta_of(out)
    meta["models"][0]["questions"] = "v1"
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    assert record("run", "--models", "jev-v2", "--out", out, "--yes") == 2
    assert "questions" in capsys.readouterr().err


def test_a_v2_lookout_is_not_added_to_a_round_whose_questions_json_has_no_v2_block(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 3) == 0
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", "--limit", 3) == 2
    assert "questions.json" in capsys.readouterr().err and jev_v2.asked == []


def test_the_live_server_does_not_take_a_v2_lookout(monkeypatch, capsys):
    monkeypatch.setenv("TYPESAFE_API_KEY", KEY)
    code = main(["live", "--models", "jev-v2", "--budget", "1", "--port", "0"], stdin=io.StringIO())
    assert code == 2 and "jev-v2" in capsys.readouterr().err


# --- the rounds already recorded are left as they are --------------------------------


class Stub:
    """A lookout as meta.json names it, asked nothing (every event has its line)."""

    fixture = False
    questions = "v1"

    def __init__(self, entry, price):
        self.name, self.model_id, self.settings, self.price = entry["name"], entry["model_id"], entry["settings"], price

    def ask(self, event):
        raise AssertionError("a finished round asked a lookout")


def test_resuming_a_finished_round_of_before_leaves_every_byte_as_it_was(tmp_path, monkeypatch):
    out = tmp_path / "recordings" / "live" / "2026-11-29-sol"
    shutil.copytree(SOL, out)
    before = {p.name: p.read_bytes() for p in out.iterdir()}
    meta = meta_of(out)
    stubs = {entry["name"]: Stub(entry, meta["prices"][entry["name"]]) for entry in meta["models"]}
    monkeypatch.setattr(run, "make_client", lambda name: stubs[name])
    monkeypatch.setattr(run, "_now", lambda: "2027-01-01T00:00:00+00:00")
    assert record("run", "--models", ",".join(stubs), "--out", out, "--yes") == 0
    assert {p.name: p.read_bytes() for p in out.iterdir()} == before


def test_the_fixture_round_resumes_unchanged(tmp_path, monkeypatch):
    out = tmp_path / "recordings" / "fixture"
    shutil.copytree(ROOT / "recordings/fixture", out)
    before = {p.name: p.read_bytes() for p in out.iterdir()}
    assert record("run", "--models", "fake:steady,fake:slow,fake:sloppy,fake:pricey", "--out", out, "--yes") == 0
    assert {p.name: p.read_bytes() for p in out.iterdir()} == before


# --- copying lookouts from another round ------------------------------------------


COPIED = ["haiku-5.5", "sonnet-5.5", "sol-6.2"]


def copy_round(tmp_path, out, *extra) -> int:
    return record("run", "--models", "jev-v2", "--out", out, "--yes", "--copy-from", SOL, "--copy", ",".join(COPIED), *extra)


def test_copied_lookouts_are_byte_for_byte_and_keep_their_dates(tmp_path, jev_v2):
    source_before = {p.name: p.read_bytes() for p in SOL.iterdir()}
    out = tmp_path / "recordings" / "live" / "2026-12-03-jev-v2"
    assert copy_round(tmp_path, out) == 0
    for name in COPIED:
        assert (out / f"{name}.jsonl").read_bytes() == (SOL / f"{name}.jsonl").read_bytes()
    meta, theirs = meta_of(out), meta_of(SOL)
    assert [entry["name"] for entry in meta["models"]] == ["jev-v2", *COPIED]
    old = {entry["name"]: entry for entry in theirs["models"]}
    for entry in meta["models"][1:]:
        original = old[entry["name"]]
        for key in ("model_id", "file", "fixture", "settings", "first_recorded", "last_recorded"):
            assert entry[key] == original[key], key
        assert entry["questions"] == "v1"
        assert entry["copied_from"] == "live/2026-11-29-sol"
        assert meta["prices"][entry["name"]] == theirs["prices"][entry["name"]]
    assert meta["models"][0]["last_recorded"] == CLOCK
    assert meta["questions_sha256"] == theirs["questions_sha256"]
    assert {p.name: p.read_bytes() for p in SOL.iterdir()} == source_before


def test_copying_again_into_the_same_round_changes_nothing(tmp_path, jev_v2):
    out = tmp_path / "round"
    assert copy_round(tmp_path, out) == 0
    before = {p.name: p.read_bytes() for p in out.iterdir()}
    jev_v2.asked.clear()
    assert copy_round(tmp_path, out) == 0
    assert jev_v2.asked == []
    assert {p.name: p.read_bytes() for p in out.iterdir()} == before


def test_the_plan_names_what_is_copied_and_copies_nothing(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    code = record("plan", "--models", "jev-v2", "--out", out, "--copy-from", SOL, "--copy", ",".join(COPIED))
    assert code == 0 and not out.exists()
    text = capsys.readouterr().out
    assert all(f"{name}" in text for name in COPIED) and "copied from" in text


def broken_source(tmp_path, change) -> Path:
    source = tmp_path / "source"
    shutil.copytree(SOL, source)
    change(source)
    return source


def _other_questions(source):
    meta = meta_of(source)
    meta["questions_sha256"] = "2" * 64
    (source / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")


def _other_scenario(source):
    meta = meta_of(source)
    meta["scenario_sha256"] = "3" * 64
    (source / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")


def _holes(source):
    lines = (source / "haiku-5.5.jsonl").read_text().splitlines(keepends=True)
    (source / "haiku-5.5.jsonl").write_text("".join(lines[:-1]))


def _other_model(source):
    path = source / "sonnet-5.5.jsonl"
    path.write_text(path.read_text().replace("claude-sonnet-5-5", "claude-opus-5-5", 1))


@pytest.mark.parametrize("change", [_other_questions, _other_scenario, _holes, _other_model])
def test_a_source_round_that_does_not_fit_is_refused_and_nothing_is_copied(tmp_path, jev_v2, change, capsys):
    source = broken_source(tmp_path, change)
    out = tmp_path / "round"
    code = record("run", "--models", "jev-v2", "--out", out, "--yes", "--copy-from", source, "--copy", ",".join(COPIED))
    assert code == 2 and capsys.readouterr().err.startswith("error:")
    assert not out.exists() and jev_v2.asked == []


@pytest.mark.parametrize(
    "args",
    [
        ["--copy-from", str(SOL)],  # what to copy is not said
        ["--copy", "haiku-5.5"],  # from where is not said
        ["--copy-from", str(SOL), "--copy", "opus-5.5"],  # not in that round
        ["--copy-from", str(SOL), "--copy", "jev-v2"],  # asked in this run too
        ["--copy-from", str(SOL), "--copy", "haiku-5.5,haiku-5.5"],
    ],
)
def test_copy_arguments_that_make_no_sense_are_refused(tmp_path, jev_v2, args):
    out = tmp_path / "round"
    assert record("run", "--models", "jev-v2", "--out", out, "--yes", *args) == 2
    assert not out.exists()


def test_a_copy_over_a_different_file_in_the_round_is_refused(tmp_path, jev_v2, capsys):
    out = tmp_path / "round"
    assert copy_round(tmp_path, out) == 0
    path = out / "sol-6.2.jsonl"
    path.write_bytes(path.read_bytes()[:-10] + b"0000000}\n")
    assert copy_round(tmp_path, out) == 2
    assert "sol-6.2.jsonl" in capsys.readouterr().err


def test_make_client_is_not_called_for_a_copied_lookout(tmp_path, jev_v2, monkeypatch):
    # No key for haiku, sonnet or sol is needed to copy their answers.
    real = run.make_client

    def only_v2(name):
        assert name == "jev-v2", name
        return real(name)

    monkeypatch.setattr(run, "make_client", only_v2)
    assert copy_round(tmp_path, tmp_path / "round") == 0
    assert make_client  # imported for the reader: copied lookouts are never built
