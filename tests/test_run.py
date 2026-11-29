"""The recorder command: plan, typed yes, record, resume.

No test here touches the network, needs a key or reads the repo's `.env`.
Connecting a socket fails the test, the default env file points into the
test's temp folder, and live lookouts are stubs unless a test builds the real
clients with made-up keys (which only constructs them).
"""

from __future__ import annotations

import datetime
import hashlib
import io
import json
import os
import socket
import subprocess
import sys
from pathlib import Path

import httpx2
import pytest

from recorder import questions, run
from recorder.clients import FAKE_NAMES, make_client
from recorder.clients.base import ANSWER_KEYS, Answer
from recorder.kinds import KINDS
from recorder.prices import cost_usd, price_for
from recorder.run import load_env, main
from recorder.scenario import load_scenario, save_scenario

SCENARIO = "scenarios/siege-v1.jsonl"
EVENTS = load_scenario(SCENARIO)
IDS = [event.id for event in EVENTS]
SHA = hashlib.sha256(Path(SCENARIO).read_bytes()).hexdigest()
FAKES = ",".join(FAKE_NAMES)
FIXTURE_NAMES = ["fixture-steady", "fixture-slow", "fixture-sloppy", "fixture-pricey"]
FIXTURE_MODEL_IDS = {name: name.replace("fixture-", "fake:") for name in FIXTURE_NAMES}
ROUND_FILES = ["meta.json", "questions.json"]
KEY = "sk-test-not-a-real-key-0123456789abcdef"
ENV_NAMES = (
    "TYPESAFE_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY",
    "SIEGE_GEMINI_MODEL", "SIEGE_TERRA_MODEL",
)  # fmt: skip


@pytest.fixture(autouse=True)
def sealed(monkeypatch, tmp_path):
    """No network, no keys from the shell, and never the repo's own .env."""

    def refuse(*args, **kwargs):
        raise AssertionError("a test tried to open a network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(run, "DEFAULT_ENV_FILE", str(tmp_path / "no-such.env"))
    names = (*ENV_NAMES, "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "SIEGE_TEST_MARK")
    before = {name: os.environ.pop(name, None) for name in names}
    yield
    for name, value in before.items():  # also takes back what the command itself put there
        os.environ.pop(name, None)
        if value is not None:
            os.environ[name] = value


class Terminal(io.StringIO):
    """What a person types at a terminal."""

    def isatty(self) -> bool:
        return True


def record(*args, typed: str | None = None, piped: str = "") -> int:
    stdin = Terminal(typed) if typed is not None else io.StringIO(piped)
    return main([str(arg) for arg in args], stdin=stdin)


def rows_of(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def files_in(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir()) if folder.exists() else []


class StubLookout:
    """A lookout that is not a fixture, as the command sees a real model. It calls nobody."""

    fixture = False

    def __init__(self, name="jev", model_id="jev-1.14.0", errors=None, settings=None):
        self.name, self.model_id, self.price = name, model_id, price_for(model_id)
        self.errors = errors or {}  # event id -> error word
        self.settings = settings or {}
        self.asked: list[str] = []

    def ask(self, event) -> Answer:
        self.asked.append(event.id)
        error = self.errors.get(event.id) or self.errors.get("*")
        if error:
            return Answer(event.id, self.name, False, error, None, None, None, None, None, 0.2, 0, 0, cost_usd(self.price, 0, 0))
        cost = cost_usd(self.price, 2000, 50)
        return Answer(event.id, self.name, True, None, 0.1, 0.1, "scouts", None, 0.0, 0.2, 2000, 50, cost)


CLOCK = "2026-11-27T18:00:00+00:00"


@pytest.fixture
def clock(monkeypatch):
    """Set what the recorder takes for the time of a run: clock("2026-12-09T09:00:00+00:00")."""

    def set_to(stamp: str) -> str:
        monkeypatch.setattr(run, "_now", lambda: stamp)
        return stamp

    set_to(CLOCK)
    return set_to


@pytest.fixture
def lookouts(monkeypatch):
    """Put stub lookouts in place of real ones: lookouts(StubLookout(...), ...)."""
    real = run.make_client

    def install(*stubs):
        by_name = {stub.name: stub for stub in stubs}
        monkeypatch.setattr(run, "make_client", lambda name: by_name[name] if name in by_name else real(name))
        return stubs[0] if len(stubs) == 1 else stubs

    return install


@pytest.fixture
def asked(monkeypatch):
    """Every (lookout, event id) a fixture lookout is asked, in order."""
    log: list[tuple[str, str]] = []
    real = run.make_client

    def counting(name):
        client = real(name)
        ask = client.ask

        def counted(event):
            log.append((client.name, event.id))
            return ask(event)

        client.ask = counted
        return client

    monkeypatch.setattr(run, "make_client", counting)
    return log


# --- the typed yes ---------------------------------------------------------------


@pytest.mark.parametrize("typed", ["", "\n", "no\n", "y\n", "YES\n", "yes please\n", "yess\n"])
def test_without_the_typed_yes_nothing_is_written_and_nobody_is_asked(tmp_path, asked, typed):
    out = tmp_path / "round"
    assert record("run", "--models", FAKES, "--out", out, typed=typed) != 0
    assert not out.exists()
    assert asked == []


def test_the_plan_is_printed_before_the_question(tmp_path, capsys):
    record("run", "--models", "fake:steady", "--out", tmp_path / "round", typed="no\n")
    text = capsys.readouterr().out
    assert "fixture-steady" in text and "200" in text
    assert text.index("fixture-steady") < text.lower().index("type yes")
    assert "nothing was sent" in text.lower()


def test_a_fixture_round_can_be_confirmed_with_a_flag(tmp_path):
    out = tmp_path / "round"
    assert record("run", "--models", FAKES, "--out", out, "--yes") == 0
    assert files_in(out) == sorted([f"{name}.jsonl" for name in FIXTURE_NAMES] + ROUND_FILES)


@pytest.mark.parametrize("models", ["jev", "fake:steady,jev", "jev,fake:steady"])
def test_the_flag_is_refused_as_soon_as_one_lookout_is_a_live_model(tmp_path, lookouts, capsys, models):
    stub = lookouts(StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", models, "--out", out, "--yes", typed="yes\n") == 2
    assert not out.exists() and stub.asked == []
    assert "--yes" in capsys.readouterr().err


def test_a_live_run_needs_the_yes_typed_at_a_terminal_not_piped(tmp_path, lookouts, capsys):
    stub = lookouts(StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, piped="yes\n") == 2
    assert not out.exists() and stub.asked == []
    assert "terminal" in capsys.readouterr().err

    assert record("run", "--models", "jev", "--out", out, typed="no\n") == 1
    assert not out.exists() and stub.asked == []

    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert stub.asked == IDS


def test_a_fixture_round_takes_a_piped_yes(tmp_path):
    assert record("run", "--models", "fake:steady", "--out", tmp_path / "round", piped="yes\n") == 0


# --- a full run ------------------------------------------------------------------


@pytest.fixture(scope="module")
def full(tmp_path_factory):
    """One complete fixture round, recorded once for the tests that only read it."""
    out = tmp_path_factory.mktemp("full") / "recordings" / "fixture"
    assert main(["run", "--models", FAKES, "--out", str(out), "--yes"], stdin=io.StringIO()) == 0
    return out


def test_a_full_run_writes_one_line_per_event_in_scenario_order(full):
    for name in FIXTURE_NAMES:
        assert [row["event_id"] for row in rows_of(full / f"{name}.jsonl")] == IDS


def test_a_line_is_the_lookouts_answer_plus_the_scenario_hash(full):
    client = make_client("fake:pricey")
    for row, event in zip(rows_of(full / "fixture-pricey.jsonl"), EVENTS):
        assert tuple(row) == ANSWER_KEYS + ("scenario_sha256",)
        assert row == {**client.ask(event).to_json(), "model": client.model_id, "scenario_sha256": SHA}


def test_every_line_names_the_model_id_that_meta_gives_its_lookout(full):
    # siege/src/load.js refuses a recording whose lines name another model than meta.models[].model_id.
    meta = json.loads((full / "meta.json").read_text())
    for model in meta["models"]:
        assert {row["model"] for row in rows_of(full / model["file"])} == {model["model_id"]}


def test_a_failed_call_is_a_line_with_ok_false_and_the_run_goes_on(full):
    rows = rows_of(full / "fixture-slow.jsonl")
    failed = [row for row in rows if not row["ok"]]
    assert failed and len(rows) == len(EVENTS)
    for row in failed:
        assert row["error"] == "timeout"
        assert [row[key] for key in ("any_attack", "hostile", "kind", "kind_probs", "severity")] == [None] * 5


def test_recordings_are_plain_ascii_with_unix_line_ends(full):
    for name in files_in(full):
        data = (full / name).read_bytes()
        assert data.isascii() and b"\r" not in data and data.endswith(b"\n")


def test_meta_names_the_scenario_its_hash_the_lookouts_and_their_prices(full):
    meta = json.loads((full / "meta.json").read_text())
    assert list(meta) == ["round", "scenario_file", "scenario_sha256", "questions_sha256", "created", "models", "prices"]
    assert meta["round"] == "fixture"
    assert meta["scenario_file"] == SCENARIO
    assert meta["scenario_sha256"] == SHA == hashlib.sha256(Path(meta["scenario_file"]).read_bytes()).hexdigest()
    datetime.datetime.fromisoformat(meta["created"])
    assert meta["created"][:10] == datetime.date.today().isoformat()
    assert [list(model) for model in meta["models"]] == [
        ["name", "model_id", "file", "fixture", "settings", "first_recorded", "last_recorded"]
    ] * 4
    assert [{key: model[key] for key in ("name", "model_id", "file", "fixture")} for model in meta["models"]] == [
        {"name": name, "model_id": FIXTURE_MODEL_IDS[name], "file": f"{name}.jsonl", "fixture": True} for name in FIXTURE_NAMES
    ]
    assert meta["prices"] == {name: price_for(name) for name in FIXTURE_NAMES}


def test_each_fixture_lookout_has_its_own_model_id_so_swapped_files_are_noticed(full):
    # With one shared id the page could not tell fixture-steady.jsonl from fixture-slow.jsonl.
    assert FIXTURE_MODEL_IDS == {
        "fixture-steady": "fake:steady", "fixture-slow": "fake:slow", "fixture-sloppy": "fake:sloppy", "fixture-pricey": "fake:pricey",
    }  # fmt: skip
    for name, model_id in FIXTURE_MODEL_IDS.items():
        assert {row["model"] for row in rows_of(full / f"{name}.jsonl")} == {model_id}


# --- questions.json: the wording, for the page's report ------------------------------


def test_a_run_writes_the_wording_the_lookouts_were_asked_into_questions_json(full):
    text = (full / "questions.json").read_text(encoding="utf-8")
    doc = json.loads(text)
    assert list(doc) == [
        "questions_sha256", "jev_model", "questions", "kind_options", "severity_levels", "state_constants", "llm_system",
    ]  # fmt: skip
    assert doc["questions_sha256"] == json.loads((full / "meta.json").read_text())["questions_sha256"] == run.questions_sha256(EVENTS)
    assert doc["jev_model"] == questions.JEV_MODEL == "jev-1.14.0"

    assert doc["questions"] == questions.QUESTIONS
    assert list(doc["questions"]) == ["any_attack", "hostile", "kind", "severity"]
    assert [list(question) for question in doc["questions"].values()] == [["type", "instructions", "criteria"]] * 4
    assert [question["type"] for question in doc["questions"].values()] == ["noul", "noul", "choice", "score"]
    assert list(doc["questions"]["kind"]["criteria"]) == list(questions.OPTION_KINDS)  # in the order the models saw

    assert doc["kind_options"] == questions.KIND_OPTIONS and list(doc["kind_options"]) == list(KINDS)
    assert doc["severity_levels"] == questions.SEVERITY_LEVELS and len(doc["severity_levels"]) == 5
    assert list(doc["state_constants"]) == ["shop", "facts_guide"]
    assert doc["state_constants"] == {"shop": questions.SHOP, "facts_guide": questions.FACTS_GUIDE}
    assert list(doc["state_constants"]["facts_guide"]) == list(questions.FACTS_GUIDE)
    assert doc["llm_system"] == questions.LLM_SYSTEM


def test_questions_json_is_written_the_same_way_every_time(full, tmp_path):
    data = (full / "questions.json").read_bytes()
    assert data == (json.dumps(json.loads(data), indent=2) + "\n").encode("ascii")  # indent 2, key order kept, one newline
    assert data == run.questions_json(run.questions_sha256(EVENTS)).encode("ascii")
    # It holds no date, no lookout and no folder name: another round with the same questions gets the same bytes.
    other = tmp_path / "elsewhere"
    assert record("run", "--models", "fake:sloppy", "--out", other, "--yes", "--limit", 1) == 0
    assert (other / "questions.json").read_bytes() == data


def test_questions_json_is_written_before_the_first_request(tmp_path, monkeypatch):
    out = tmp_path / "round"
    seen = []
    real = run.make_client

    def watching(name):
        client = real(name)
        ask = client.ask
        client.ask = lambda event: (seen.append(files_in(out)), ask(event))[1]
        return client

    monkeypatch.setattr(run, "make_client", watching)
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 1) == 0
    assert seen == [ROUND_FILES]


def test_a_resumed_run_leaves_questions_json_alone_and_writes_it_only_when_it_is_missing(tmp_path, asked):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    path = out / "questions.json"
    written = path.read_bytes()
    os.utime(path, ns=(1_000_000_000, 1_000_000_000))  # as if written long ago

    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    assert path.read_bytes() == written and path.stat().st_mtime_ns == 1_000_000_000  # not written again

    path.unlink()  # a round recorded before the recorder wrote this file
    asked.clear()
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    assert path.read_bytes() == written
    assert asked == [("fixture-steady", event_id) for event_id in IDS[10:15]]


def test_a_finished_round_without_questions_json_gets_it_without_asking_anybody(tmp_path, asked):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    written = (out / "questions.json").read_bytes()
    (out / "questions.json").unlink()
    asked.clear()
    assert record("run", "--models", "fake:steady", "--out", out, typed="") == 0
    assert asked == [] and (out / "questions.json").read_bytes() == written


def test_plan_checks_questions_json_but_never_writes_it(tmp_path, lookouts, capsys):
    stub = lookouts(StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 5, typed="yes\n") == 0
    (out / "questions.json").unlink()
    assert record("plan", "--models", "jev", "--out", out) == 0
    assert files_in(out) == ["jev.jsonl", "meta.json"] and stub.asked == IDS[:5]


def edited_by_hand(data: bytes) -> bytes:
    assert b"acting against the shop" in data
    return data.replace(b"acting against the shop", b"acting against the bank")


def same_content_other_layout(data: bytes) -> bytes:
    return json.dumps(json.loads(data)).encode("ascii")


@pytest.mark.parametrize("command", ["run", "plan"])
@pytest.mark.parametrize("change", [edited_by_hand, same_content_other_layout, lambda data: b"not json\n", lambda data: b""])
def test_a_questions_json_that_differs_from_what_would_be_written_is_refused(tmp_path, lookouts, capsys, command, change):
    jev, opus = lookouts(StubLookout(), StubLookout("opus-5.5", "claude-opus-5-5"))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 5, typed="yes\n") == 0
    path = out / "questions.json"
    changed = change(path.read_bytes())
    path.write_bytes(changed)
    before = {name: (out / name).read_bytes() for name in files_in(out)}
    jev.asked.clear()
    capsys.readouterr()

    for models in ("opus-5.5", "jev"):  # neither a new lookout nor the old one goes on
        assert record(command, "--models", models, "--out", out, typed="yes\n") == 2
        output = capsys.readouterr()
        assert "questions.json" in output.err and "--out" in output.err
        assert "Type yes" not in output.out  # refused before the question, so before anything is sent
    assert jev.asked == opus.asked == []
    assert {name: (out / name).read_bytes() for name in files_in(out)} == before == {**before, "questions.json": changed}


def test_a_stray_questions_json_in_an_empty_folder_is_refused_too(tmp_path, asked, capsys):
    out = tmp_path / "round"
    out.mkdir()
    (out / "questions.json").write_text("{}\n")
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 2
    assert asked == [] and files_in(out) == ["questions.json"]
    assert "questions.json" in capsys.readouterr().err


def test_questions_json_catches_a_change_the_questions_hash_does_not_see(tmp_path, asked, monkeypatch, capsys):
    # Which castle an option stands for is not sent to a model, so it is not in questions_sha256.
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    hashed = run.questions_sha256(EVENTS)
    monkeypatch.setitem(questions.KIND_OPTIONS, "scouts", "distributed_flood")
    monkeypatch.setitem(questions.KIND_OPTIONS, "swarm", "reconnaissance_probe")
    assert run.questions_sha256(EVENTS) == hashed
    asked.clear()
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 2
    assert asked == [] and "questions.json" in capsys.readouterr().err


def test_a_round_below_recordings_is_named_by_its_path_from_there(tmp_path, lookouts, clock):
    lookouts(StubLookout())
    out = tmp_path / "recordings" / "live" / "2026-11-27"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    meta = json.loads((out / "meta.json").read_text())
    assert meta["round"] == "live/2026-11-27"
    assert meta["models"] == [
        {
            "name": "jev", "model_id": "jev-1.14.0", "file": "jev.jsonl", "fixture": False,
            "settings": {}, "first_recorded": CLOCK, "last_recorded": CLOCK,
        }
    ]  # fmt: skip
    assert meta["prices"] == {"jev": price_for("jev-1.14.0")}


# --- resuming --------------------------------------------------------------------


def cut(path: Path, keep) -> bytes:
    """Rewrite a recording with only the lines `keep(index)` says; returns what it held before."""
    before = path.read_bytes()
    lines = before.decode().splitlines(keepends=True)
    path.write_text("".join(line for i, line in enumerate(lines) if keep(i)), encoding="utf-8", newline="")
    return before


def test_a_resumed_run_asks_exactly_the_missing_events(tmp_path, asked):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    # The round keeps the date it was started on, however much later it is finished.
    meta = {**json.loads((out / "meta.json").read_text()), "created": "2026-01-02T03:04:05+00:00"}
    (out / "meta.json").write_text(json.dumps(meta))
    before = cut(out / "fixture-steady.jsonl", lambda i: i < len(IDS) - 5)
    asked.clear()

    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    assert asked == [("fixture-steady", event_id) for event_id in IDS[-5:]]
    assert (out / "fixture-steady.jsonl").read_bytes() == before
    assert json.loads((out / "meta.json").read_text())["created"] == "2026-01-02T03:04:05+00:00"


def test_a_finished_round_asks_nobody_again_and_needs_no_yes(tmp_path, asked, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    before = (out / "fixture-steady.jsonl").read_bytes()
    asked.clear()
    capsys.readouterr()
    assert record("run", "--models", "fake:steady", "--out", out, typed="") == 0
    assert asked == [] and (out / "fixture-steady.jsonl").read_bytes() == before
    assert "nothing left" in capsys.readouterr().out.lower()


def test_a_hole_in_the_middle_is_filled_and_the_file_ends_in_scenario_order(tmp_path, asked):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    before = cut(out / "fixture-steady.jsonl", lambda i: i not in (3, 77))
    asked.clear()
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    assert asked == [("fixture-steady", IDS[3]), ("fixture-steady", IDS[77])]
    assert (out / "fixture-steady.jsonl").read_bytes() == before


def test_a_line_torn_by_a_crash_is_dropped_and_asked_again(tmp_path, asked):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    path = out / "fixture-steady.jsonl"
    before = path.read_bytes()
    path.write_bytes(before[:-40])  # the last line lost its end
    asked.clear()
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    assert asked == [("fixture-steady", IDS[-1])]
    assert path.read_bytes() == before


def test_limit_asks_only_so_many_events_per_lookout_and_the_next_run_carries_on(tmp_path, asked, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady,fake:slow", "--out", out, "--yes", "--limit", 7) == 0
    assert [len(rows_of(out / f"{name}.jsonl")) for name in ("fixture-steady", "fixture-slow")] == [7, 7]
    assert asked == [(name, event_id) for name in ("fixture-steady", "fixture-slow") for event_id in IDS[:7]]
    asked.clear()
    capsys.readouterr()
    assert record("plan", "--models", "fake:steady", "--out", out) == 0
    assert "193" in capsys.readouterr().out
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    assert [event_id for _, event_id in asked] == IDS[7:]


def test_a_second_run_with_another_lookout_adds_it_to_meta(tmp_path, lookouts):
    lookouts(StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 0
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    meta = json.loads((out / "meta.json").read_text())
    assert [model["name"] for model in meta["models"]] == ["fixture-steady", "jev"]
    assert [model["fixture"] for model in meta["models"]] == [True, False]
    assert set(meta["prices"]) == {"fixture-steady", "jev"}


# --- what was asked, how and when ---------------------------------------------------


def meta_of(out: Path) -> dict:
    return json.loads((out / "meta.json").read_text())


def test_meta_pins_the_questions_and_says_how_and_when_each_lookout_was_asked(tmp_path, lookouts, clock):
    lookouts(StubLookout(), StubLookout("terra-medium", "gpt-6.1-terra", settings={"reasoning_effort": "medium"}))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    meta = meta_of(out)
    assert meta["questions_sha256"] == run.questions_sha256(EVENTS)
    assert len(meta["questions_sha256"]) == 64 and meta["questions_sha256"] != SHA
    assert meta["created"] == CLOCK

    later = clock("2026-12-09T09:00:00+00:00")
    assert record("run", "--models", "terra-medium", "--out", out, typed="yes\n") == 0
    meta = meta_of(out)
    assert meta["created"] == CLOCK  # the round keeps its first date
    jev, terra = meta["models"]
    assert (jev["settings"], jev["first_recorded"], jev["last_recorded"]) == ({}, CLOCK, CLOCK)
    # A lookout added later says so itself; it does not borrow the round's date.
    assert (terra["settings"], terra["first_recorded"], terra["last_recorded"]) == ({"reasoning_effort": "medium"}, later, later)


def test_a_lookout_recorded_over_two_days_shows_both_dates(tmp_path, lookouts, clock):
    lookouts(StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 5, typed="yes\n") == 0
    later = clock("2026-12-09T09:00:00+00:00")
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert [meta_of(out)["models"][0][key] for key in ("first_recorded", "last_recorded")] == [CLOCK, later]
    clock("2027-01-01T00:00:00+00:00")  # nothing is left to ask, so nothing was recorded on this day
    assert record("run", "--models", "jev", "--out", out, typed="") == 0
    assert [meta_of(out)["models"][0][key] for key in ("first_recorded", "last_recorded")] == [CLOCK, later]


def test_a_lookout_that_recorded_nothing_has_no_date(tmp_path, lookouts, clock):
    stub = lookouts(StubLookout(errors={"*": "http 401"}))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 1
    assert [meta_of(out)["models"][0][key] for key in ("first_recorded", "last_recorded")] == [None, None]
    stub.errors = {}
    later = clock("2026-12-09T09:00:00+00:00")
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert [meta_of(out)["models"][0][key] for key in ("first_recorded", "last_recorded")] == [later, later]


def test_the_questions_hash_follows_every_word_that_is_sent(monkeypatch):
    before = run.questions_sha256(EVENTS)
    assert before == run.questions_sha256(load_scenario(SCENARIO))
    monkeypatch.setitem(questions.QUESTIONS["hostile"], "instructions", "Is the sender a bot?")
    changed = run.questions_sha256(EVENTS)
    assert changed != before
    monkeypatch.undo()
    assert run.questions_sha256(EVENTS) == before
    monkeypatch.setattr(questions, "LLM_SYSTEM", questions.LLM_SYSTEM + " Be strict.")
    assert run.questions_sha256(EVENTS) not in (before, changed)
    monkeypatch.undo()
    monkeypatch.setitem(questions.SHOP, "about", "A bank.")  # the state is part of what is asked
    assert run.questions_sha256(EVENTS) != before


@pytest.mark.parametrize("command", ["run", "plan"])
def test_a_round_is_not_continued_after_the_questions_changed(tmp_path, lookouts, monkeypatch, capsys, command):
    jev, opus = lookouts(StubLookout(), StubLookout("opus-5.5", "claude-opus-5-5"))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 5, typed="yes\n") == 0
    before = (out / "meta.json").read_bytes(), (out / "jev.jsonl").read_bytes()
    wording = (out / "questions.json").read_bytes()
    jev.asked.clear()
    capsys.readouterr()

    monkeypatch.setitem(questions.QUESTIONS["hostile"], "instructions", "Is the sender a bot?")
    for models in ("opus-5.5", "jev"):  # neither a new lookout nor the old one goes on
        assert record(command, "--models", models, "--out", out, typed="yes\n") == 2
        error = capsys.readouterr().err
        assert "meta.json" in error and "questions" in error and "--out" in error
    assert (out / "questions.json").read_bytes() == wording  # still the wording the answers were given to
    assert jev.asked == opus.asked == []
    assert ((out / "meta.json").read_bytes(), (out / "jev.jsonl").read_bytes()) == before
    assert files_in(out) == ["jev.jsonl", "meta.json", "questions.json"]


def test_a_round_whose_meta_does_not_pin_the_questions_is_not_continued(tmp_path, lookouts, capsys):
    stub = lookouts(StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 5, typed="yes\n") == 0
    meta = meta_of(out)
    del meta["questions_sha256"]
    (out / "meta.json").write_text(json.dumps(meta))
    stub.asked.clear()
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 2
    assert stub.asked == [] and len(rows_of(out / "jev.jsonl")) == 5
    assert "questions" in capsys.readouterr().err


def test_answers_without_a_meta_json_are_not_continued(tmp_path, asked, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    (out / "meta.json").unlink()
    asked.clear()
    assert record("run", "--models", "fake:steady", "--out", out, "--yes") == 2
    assert asked == [] and files_in(out) == ["fixture-steady.jsonl", "questions.json"]
    error = capsys.readouterr().err
    assert "meta.json" in error and "fixture-steady.jsonl" in error


def test_a_lookout_is_not_continued_with_other_call_settings(tmp_path, lookouts, capsys):
    lookouts(StubLookout("terra-medium", "gpt-6.1-terra", settings={"reasoning_effort": "medium"}))
    out = tmp_path / "round"
    assert record("run", "--models", "terra-medium", "--out", out, "--limit", 3, typed="yes\n") == 0
    before = (out / "meta.json").read_bytes()
    second = lookouts(StubLookout("terra-medium", "gpt-6.1-terra", settings={"reasoning_effort": "high"}))
    assert record("run", "--models", "terra-medium", "--out", out, typed="yes\n") == 2
    assert second.asked == [] and len(rows_of(out / "terra-medium.jsonl")) == 3
    assert (out / "meta.json").read_bytes() == before
    error = capsys.readouterr().err
    assert "terra-medium" in error and "medium" in error and "high" in error


# --- recordings that do not belong ------------------------------------------------


def other_scenario(tmp_path) -> Path:
    path = tmp_path / "scenarios" / "other.jsonl"
    save_scenario(EVENTS[:50], path)
    return path


def test_a_folder_recorded_from_another_scenario_is_refused(tmp_path, asked, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    before = (out / "fixture-steady.jsonl").read_bytes(), (out / "meta.json").read_bytes()
    asked.clear()
    assert record("run", "--scenario", other_scenario(tmp_path), "--models", "fake:steady", "--out", out, "--yes") == 2
    assert asked == []
    assert ((out / "fixture-steady.jsonl").read_bytes(), (out / "meta.json").read_bytes()) == before
    error = capsys.readouterr().err
    assert "meta.json" in error and "another scenario" in error and SHA in error


def test_a_recording_file_from_another_scenario_is_refused_even_without_meta(tmp_path, asked, capsys):
    out = tmp_path / "round"
    assert record("run", "--models", "fake:steady", "--out", out, "--yes", "--limit", 5) == 0
    (out / "meta.json").unlink()
    asked.clear()
    assert record("run", "--scenario", other_scenario(tmp_path), "--models", "fake:steady", "--out", out, "--yes") == 2
    assert asked == [] and not (out / "meta.json").exists()
    error = capsys.readouterr().err
    assert "fixture-steady.jsonl:1" in error and "e0001" in error and "another scenario" in error


def test_a_recording_is_not_continued_with_another_model_id(tmp_path, lookouts, capsys):
    first = lookouts(StubLookout("terra-medium", "gpt-6.1-terra"))
    out = tmp_path / "round"
    assert record("run", "--models", "terra-medium", "--out", out, "--limit", 3, typed="yes\n") == 0
    assert first.asked == IDS[:3]
    second = lookouts(StubLookout("terra-medium", "gpt-5.6-terra"))
    assert record("run", "--models", "terra-medium", "--out", out, typed="yes\n") == 2
    assert second.asked == [] and len(rows_of(out / "terra-medium.jsonl")) == 3
    error = capsys.readouterr().err
    assert "terra-medium.jsonl:1" in error and "gpt-6.1-terra" in error and "gpt-5.6-terra" in error


@pytest.mark.parametrize(
    "line, said",
    [
        ('{"event_id": "e9999"}', "terra-medium.jsonl:4"),
        ("not json", "terra-medium.jsonl:4"),
        ("DUPLICATE", "e0002"),
        ("UNKNOWN", "e9999"),
    ],
)
def test_a_recording_with_a_line_that_does_not_fit_is_refused(tmp_path, lookouts, capsys, line, said):
    stub = lookouts(StubLookout("terra-medium", "gpt-6.1-terra"))
    out = tmp_path / "round"
    assert record("run", "--models", "terra-medium", "--out", out, "--limit", 3, typed="yes\n") == 0
    path = out / "terra-medium.jsonl"
    second = rows_of(path)[1]
    if line == "DUPLICATE":
        line = json.dumps(second)
    elif line == "UNKNOWN":
        line = json.dumps({**second, "event_id": "e9999"})
    with path.open("a", encoding="utf-8", newline="\n") as fh:
        fh.write(line + "\n")
    before = path.read_bytes()
    stub.asked.clear()
    assert record("run", "--models", "terra-medium", "--out", out, typed="yes\n") == 2
    assert stub.asked == [] and path.read_bytes() == before
    assert said in capsys.readouterr().err


# --- calls that fail ---------------------------------------------------------------


def test_a_wrong_key_stops_the_lookout_after_a_few_calls_and_writes_no_line(tmp_path, lookouts, capsys):
    jev, terra = lookouts(StubLookout(errors={"*": "http 401"}), StubLookout("terra-medium", "gpt-6.1-terra"))
    out = tmp_path / "round"
    assert record("run", "--models", "jev,terra-medium", "--out", out, typed="yes\n") == 1
    assert jev.asked == IDS[: run.SETUP_TRIES] and run.SETUP_TRIES <= 3
    assert not (out / "jev.jsonl").exists()  # an empty file would make the page refuse the whole round
    assert terra.asked == IDS  # the other lookout is still recorded
    text = capsys.readouterr()
    assert "http 401" in text.out + text.err and "jev" in text.out + text.err


# Every way a provider turns a call down before the model sees it: a wrong key (401, and 400 at
# Google), a wrong model id (404), no access (403), a request it does not accept (400, 422), an
# account without credit or quota (400, 429).
REFUSALS = ["http 400", "http 401", "http 403", "http 404", "http 422", "http 429"]


@pytest.mark.parametrize("error", REFUSALS)
def test_calls_refused_before_the_lookout_ever_answered_are_never_written(tmp_path, lookouts, capsys, error):
    stub = lookouts(StubLookout("gemini-flash", "gemini-3.6-flash", errors={"*": error}))
    out = tmp_path / "round"
    command = ("run", "--models", "gemini-flash", "--out", out)

    # The probe: fewer events than it takes to stop a full run.
    assert record(*command, "--limit", 2, typed="yes\n") == 1
    assert stub.asked == IDS[:2] and not (out / "gemini-flash.jsonl").exists()
    text = "".join(capsys.readouterr())
    assert error in text and "gemini-flash" in text and "no line" in text.lower()

    stub.asked.clear()
    assert record(*command, typed="yes\n") == 1
    assert stub.asked == IDS[: run.SETUP_TRIES] and not (out / "gemini-flash.jsonl").exists()
    assert error in "".join(capsys.readouterr())

    # Once the cause is fixed, every event is asked: none was written off as the lookout's silence.
    stub.errors = {}
    stub.asked.clear()
    assert record(*command, typed="yes\n") == 0
    assert stub.asked == IDS
    rows = rows_of(out / "gemini-flash.jsonl")
    assert [row["event_id"] for row in rows] == IDS and all(row["ok"] for row in rows)


@pytest.mark.parametrize("error", REFUSALS)
def test_one_refused_call_in_the_middle_of_a_run_is_a_failed_line_and_the_run_goes_on(tmp_path, lookouts, capsys, error):
    # What an edge filter blocking one payload looks like. The key and the model id had just worked.
    stub = lookouts(StubLookout(errors={IDS[9]: error}))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert stub.asked == IDS
    rows = rows_of(out / "jev.jsonl")
    assert [row["event_id"] for row in rows] == IDS
    assert [(row["event_id"], row["error"]) for row in rows if not row["ok"]] == [(IDS[9], error)]
    assert f"1 failed: {error}" in capsys.readouterr().out  # the summary names what failed


def test_a_refused_call_right_after_a_resume_is_a_failed_line_too(tmp_path, lookouts):
    stub = lookouts(StubLookout(errors={IDS[9]: "http 403"}))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 9, typed="yes\n") == 0
    for _ in range(2):  # the lookout answered in an earlier run; the second run has nothing left
        assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert stub.asked == IDS
    assert [row["error"] for row in rows_of(out / "jev.jsonl") if not row["ok"]] == ["http 403"]


def test_a_refusal_of_the_first_events_alone_does_not_stall_the_lookout(tmp_path, lookouts):
    stub = lookouts(StubLookout(errors={IDS[0]: "http 403", IDS[1]: "http 400"}))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert stub.asked == IDS
    rows = rows_of(out / "jev.jsonl")
    assert [row["event_id"] for row in rows] == IDS  # the held-back lines are in their place
    assert [row["error"] for row in rows[:3]] == ["http 403", "http 400", None]


def test_a_reply_the_model_gave_counts_as_reached_even_when_it_is_unusable(tmp_path, lookouts):
    # "invalid answer" and "refusal" come with a 200: the key, the model id and the request were accepted.
    stub = lookouts(StubLookout(errors={IDS[0]: "refusal", **{event_id: "http 403" for event_id in IDS[1:4]}}))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 0
    assert stub.asked == IDS
    assert [row["error"] for row in rows_of(out / "jev.jsonl")[:5]] == ["refusal", "http 403", "http 403", "http 403", None]


def test_a_run_with_a_live_client_goes_on_past_a_reply_that_is_not_the_providers(tmp_path, lookouts, capsys):
    # The real Opus client on a mock transport: its third reply is a sign-in page with status 200.
    from recorder.clients.anthropic_client import OpusClient

    good = {
        "id": "msg_stub", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
        "content": [{"type": "text", "text": json.dumps({"any_attack": 0.1, "hostile": 0.1, "kind": "reconnaissance_probe", "severity": 0})}],
        "stop_reason": "end_turn", "stop_sequence": None, "usage": {"input_tokens": 1800, "output_tokens": 150},
    }  # fmt: skip
    calls = []

    def handle(request):
        calls.append(request)
        if len(calls) == 3:
            return httpx2.Response(200, headers={"content-type": "text/html"}, text="<html>Sign in to the network</html>")
        return httpx2.Response(200, json=good)

    lookouts(OpusClient(KEY, transport=httpx2.MockTransport(handle), sleep=lambda wait: None))
    out = tmp_path / "round"
    assert record("run", "--models", "opus-5.5,fake:steady", "--out", out, "--limit", 6, typed="yes\n") == 0
    rows = rows_of(out / "opus-5.5.jsonl")
    assert [row["ok"] for row in rows] == [True, True, False, True, True, True]
    assert rows[2]["error"] == "api error"
    assert len(rows_of(out / "fixture-steady.jsonl")) == 6  # the lookout after it was still asked
    assert KEY not in "".join(capsys.readouterr())


def test_five_failed_calls_in_a_row_stop_the_lookout_and_stay_in_the_file(tmp_path, lookouts, capsys):
    errors = {IDS[1]: "timeout", **{event_id: "connection error" for event_id in IDS[4:]}}
    stub = lookouts(StubLookout(errors=errors))
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, typed="yes\n") == 1
    assert stub.asked == IDS[:9]  # one early failure does not count towards the five
    rows = rows_of(out / "jev.jsonl")
    assert [row["ok"] for row in rows] == [True, False, True, True] + [False] * 5
    text = "".join(capsys.readouterr())
    assert "connection error" in text
    assert "6 failed: connection error x5, timeout x1" in text
    # The advice names every cause that is not the model, not only the network.
    for cause in ("network", "quota", "key", "request"):
        assert cause in text


def test_answers_without_token_counts_are_reported_as_cost_unknown_not_as_free(tmp_path, lookouts, capsys):
    class NoUsage(StubLookout):
        def ask(self, event):
            answer = super().ask(event)
            return Answer(**{**answer.to_json(), "input_tokens": 0, "output_tokens": 0, "cost_usd": None})

    lookouts(NoUsage())
    out = tmp_path / "round"
    assert record("run", "--models", "jev", "--out", out, "--limit", 4, typed="yes\n") == 0
    assert [row["cost_usd"] for row in rows_of(out / "jev.jsonl")] == [None] * 4
    text = capsys.readouterr().out
    assert "4 answers have no cost" in text and "not zero" in text


def test_scattered_failures_do_not_stop_a_run(tmp_path, lookouts):
    stub = lookouts(StubLookout(errors={event_id: "timeout" for event_id in IDS[::2]}))
    assert record("run", "--models", "jev", "--out", tmp_path / "round", typed="yes\n") == 0
    assert stub.asked == IDS


# --- the plan ----------------------------------------------------------------------


def line_for(text: str, name: str) -> str:
    return next(line for line in text.splitlines() if line.strip().startswith(name))


def test_plan_prints_requests_per_lookout_and_the_spend_and_writes_nothing(tmp_path, lookouts, capsys):
    jev, opus = lookouts(StubLookout(), StubLookout("opus-5.5", "claude-opus-5-5"))
    out = tmp_path / "round"
    assert record("plan", "--models", "jev,opus-5.5,fake:steady", "--out", out) == 0
    text = capsys.readouterr().out
    assert not out.exists() and jev.asked == opus.asked == []
    for name, model_id in (("jev", "jev-1.14.0"), ("opus-5.5", "claude-opus-5-5")):
        line = line_for(text, name)
        assert model_id in line and "200" in line and "$" in line
    assert "nothing is sent" in line_for(text, "fixture-steady")
    assert "400 requests" in text  # the two live lookouts; the fixture calls nobody
    assert SHA in text and "WARNING" not in text


def test_the_estimate_is_the_dry_token_count_times_the_list_price(lookouts, capsys):
    lookouts(StubLookout("opus-5.5", "claude-opus-5-5"))
    assert record("plan", "--models", "opus-5.5") == 0
    text = capsys.readouterr().out
    from recorder.questions import llm_prompt

    chars = sum(len(p.system) + len(p.user) + len(json.dumps(p.schema)) for p in map(llm_prompt, EVENTS))
    input_tokens = chars // run.CHARS_PER_TOKEN
    output_tokens = len(EVENTS) * run.ASSUMED_OUTPUT_TOKENS["opus-5.5"]
    spend = cost_usd(price_for("claude-opus-5-5"), input_tokens, output_tokens)
    assert spend > 1
    assert f"${spend:,.2f}" in line_for(text, "opus-5.5")
    assert f"${spend:,.2f}" in line_for(text, "Total")
    assert "assumed" in text


def test_after_a_probe_the_estimate_uses_the_measured_tokens(tmp_path, lookouts, capsys):
    lookouts(StubLookout("opus-5.5", "claude-opus-5-5"))
    out = tmp_path / "round"
    assert record("run", "--models", "opus-5.5", "--out", out, "--limit", 10, typed="yes\n") == 0
    capsys.readouterr()
    assert record("plan", "--models", "opus-5.5", "--out", out) == 0
    text = capsys.readouterr().out
    spend = cost_usd(price_for("claude-opus-5-5"), 190 * 2000, 190 * 50)  # what the stub reports per call
    line = line_for(text, "opus-5.5")
    assert "190" in line and f"${spend:,.2f}" in line
    assert "measured" in text


def test_a_lookout_without_a_verified_price_gets_a_loud_warning(tmp_path, lookouts, capsys):
    lookouts(StubLookout("terra-medium", "gpt-99-made-up"), StubLookout())
    assert record("plan", "--models", "jev,terra-medium,fake:steady") == 0
    text = capsys.readouterr().out
    warning = text[text.index("WARNING") :]
    assert "NO VERIFIED PRICE" in warning and "terra-medium" in warning and "gpt-99-made-up" in warning
    assert "fixture-steady" not in warning and "jev " not in warning
    assert "unknown" in line_for(text, "terra-medium")
    assert "unknown" in line_for(text, "Total") or "not counting" in line_for(text, "Total")



@pytest.mark.parametrize("models", ["terra-medium", "jev,terra-medium", "terra-medium,fake:steady"])
def test_a_live_lookout_without_a_verified_price_is_not_recorded(tmp_path, lookouts, capsys, models):
    # No estimated spend can be printed for it, and its answers would carry no cost.
    terra, jev = lookouts(StubLookout("terra-medium", "gpt-6.2-terra"), StubLookout())
    out = tmp_path / "round"
    assert record("run", "--models", models, "--out", out, "--limit", 4, typed="yes\n") == 2
    assert terra.asked == jev.asked == [] and not out.exists()
    text = capsys.readouterr()
    assert "NO VERIFIED PRICE" in text.out and "type yes" not in text.out.lower()  # the plan is shown, the question is not
    assert "terra-medium" in text.err and "gpt-6.2-terra" in text.err and "recorder/prices.py" in text.err


def test_a_price_past_its_date_is_warned_about(lookouts, capsys, monkeypatch):
    lookouts(StubLookout("gemini-flash", "gemini-3.6-flash"))
    assert record("plan", "--models", "gemini-flash") == 0
    assert "WARNING" not in capsys.readouterr().out
    monkeypatch.setattr(run, "_today", lambda: datetime.date(2027, 1, 2))
    assert record("plan", "--models", "gemini-flash") == 0
    text = capsys.readouterr().out
    assert "WARNING" in text and "2026-12-31" in text and "gemini-flash" in text


def test_fixture_lookouts_are_never_warned_about(capsys):
    assert record("plan", "--models", FAKES) == 0
    text = capsys.readouterr().out
    assert "WARNING" not in text
    for name in FIXTURE_NAMES:
        assert "200" in line_for(text, name)


def env_file(tmp_path, **values) -> Path:
    path = tmp_path / "test.env"
    path.write_text("".join(f"{name}={value}\n" for name, value in values.items()))
    return path


def test_plan_for_the_four_real_lookouts_sends_nothing_and_shows_no_key(tmp_path, capsys):
    # Real clients, made-up keys from an env file. The sealed socket proves nothing is sent.
    env = env_file(
        tmp_path, TYPESAFE_API_KEY=KEY, ANTHROPIC_API_KEY=KEY, GOOGLE_API_KEY=KEY, OPENAI_API_KEY=KEY,
        SIEGE_TERRA_MODEL="gpt-6.1-terra",
    )  # fmt: skip
    out = tmp_path / "round"
    assert record("plan", "--models", "jev,gemini-flash,opus-5.5,terra-medium", "--out", out, "--env-file", env) == 0
    text = "".join(capsys.readouterr())
    assert KEY not in text and not out.exists()
    for name, model_id in (
        ("jev", "jev-1.14.0"), ("gemini-flash", "gemini-3.6-flash"), ("opus-5.5", "claude-opus-5-5"),
        ("terra-medium", "gpt-6.1-terra"),
    ):  # fmt: skip
        line = line_for(text, name)
        assert model_id in line and "200" in line and "$" in line
    assert "800 requests" in text and "WARNING" not in text
    assert "SIEGE_GEMINI_MODEL" in text  # the default Gemini id is pointed out as unconfirmed


def test_terra_without_a_model_id_is_a_clear_error_and_nothing_is_written(tmp_path, capsys):
    env = env_file(tmp_path, OPENAI_API_KEY=KEY)
    out = tmp_path / "round"
    assert record("run", "--models", "terra-medium", "--out", out, "--env-file", env, typed="yes\n") == 2
    text = "".join(capsys.readouterr())
    assert "SIEGE_TERRA_MODEL" in text and KEY not in text and not out.exists()


def test_a_missing_key_is_a_clear_error(tmp_path, capsys):
    assert record("plan", "--models", "jev") == 2
    assert "TYPESAFE_API_KEY" in capsys.readouterr().err


@pytest.mark.parametrize("models", ["dragon", "fake:steady,fake:steady", "", "fake:steady,,fake:slow"])
def test_unknown_or_repeated_lookouts_are_refused(tmp_path, capsys, models):
    out = tmp_path / "round"
    assert record("run", "--models", models, "--out", out, "--yes") == 2
    assert not out.exists() and capsys.readouterr().err.strip()


def test_a_missing_scenario_is_a_clear_error(tmp_path, capsys):
    assert record("plan", "--scenario", tmp_path / "nope.jsonl", "--models", "fake:steady") == 2
    assert "nope.jsonl" in capsys.readouterr().err


# --- keys ---------------------------------------------------------------------------


def test_load_env_puts_filled_in_names_into_the_environment_and_returns_only_names(tmp_path):
    path = tmp_path / "some.env"
    path.write_text(
        "# a comment\n\n"
        f"TYPESAFE_API_KEY={KEY}\n"
        "export OPENAI_API_KEY = 'quoted value'\n"
        'ANTHROPIC_API_KEY="double" # trailing comment\n'
        "SIEGE_TERRA_MODEL=gpt-6.1-terra   # which Terra\n"
        "SIEGE_GEMINI_MODEL=\n"
        "ALREADY=from-the-file\n"
        "a line without an equals sign\n"
    )
    environ = {"ALREADY": "from-the-shell"}
    names = load_env(path, environ)
    assert environ == {
        "ALREADY": "from-the-shell",  # the shell wins
        "TYPESAFE_API_KEY": KEY,
        "OPENAI_API_KEY": "quoted value",
        "ANTHROPIC_API_KEY": "double",
        "SIEGE_TERRA_MODEL": "gpt-6.1-terra",
    }
    assert names == ["TYPESAFE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "SIEGE_TERRA_MODEL"]


def test_load_env_passes_the_google_key_on_under_the_name_the_gemini_client_reads(tmp_path):
    path = tmp_path / "some.env"
    path.write_text(f"GOOGLE_API_KEY={KEY}\n")
    environ: dict = {}
    load_env(path, environ)
    assert environ["GEMINI_API_KEY"] == KEY

    environ = {"GEMINI_API_KEY": "already-there"}
    load_env(path, environ)
    assert environ["GEMINI_API_KEY"] == "already-there"


def test_load_env_without_a_file_is_fine(tmp_path):
    environ: dict = {}
    assert load_env(tmp_path / "missing.env", environ) == [] and environ == {}


def test_the_env_file_is_not_read_for_a_fixture_round(tmp_path):
    env = env_file(tmp_path, SIEGE_TEST_MARK="1")
    assert record("run", "--models", "fake:steady", "--out", tmp_path / "round", "--yes", "--env-file", env) == 0
    assert "SIEGE_TEST_MARK" not in os.environ


def test_the_env_file_is_read_for_a_live_lookout(tmp_path, lookouts):
    lookouts(StubLookout())
    env = env_file(tmp_path, SIEGE_TEST_MARK="1")
    assert record("plan", "--models", "jev", "--env-file", env) == 0
    assert os.environ.get("SIEGE_TEST_MARK") == "1"


def test_env_example_lists_the_six_names_with_empty_values():
    lines = Path(".env.example").read_text().splitlines()
    assignments = [line for line in lines if line.strip() and not line.startswith("#")]
    assert assignments == [
        "TYPESAFE_API_KEY=",
        "ANTHROPIC_API_KEY=",
        "GOOGLE_API_KEY=",
        "OPENAI_API_KEY=",
        "SIEGE_GEMINI_MODEL=",
        "SIEGE_TERRA_MODEL=",
    ]


# --- the command and the committed fixture ------------------------------------------


def test_python_m_recorder_runs_the_command():
    done = subprocess.run(
        [sys.executable, "-m", "recorder", "plan", "--models", "fake:steady"],
        capture_output=True, text=True, timeout=60, env={**os.environ, "PYTHONPATH": "."},
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    assert "fixture-steady" in done.stdout


def test_the_committed_fixture_round_is_what_the_command_writes(full):
    committed = Path("recordings/fixture")
    assert files_in(committed) == files_in(full) == sorted([f"{name}.jsonl" for name in FIXTURE_NAMES] + ROUND_FILES)
    for name in [f"{name}.jsonl" for name in FIXTURE_NAMES] + ["questions.json"]:
        assert (committed / name).read_bytes() == (full / name).read_bytes(), name
    ours, fresh = (json.loads((folder / "meta.json").read_text()) for folder in (committed, full))

    def undated(meta: dict) -> dict:
        models = [{**model, "first_recorded": None, "last_recorded": None} for model in meta["models"]]
        return {**meta, "created": None, "models": models}

    assert undated(ours) == undated(fresh)
    assert all(model["fixture"] is True for model in ours["models"])
    assert all(model["first_recorded"] and model["last_recorded"] for model in ours["models"])
    assert {model["name"]: model["model_id"] for model in ours["models"]} == FIXTURE_MODEL_IDS
    for model in ours["models"]:  # each committed file names its own lookout's model on every line
        assert {row["model"] for row in rows_of(committed / model["file"])} == {model["model_id"]}


def test_every_real_lookout_has_its_own_output_token_assumption():
    # A missing entry would fall back to the default without anyone deciding it.
    from recorder.clients import CLIENT_NAMES

    assert set(run.ASSUMED_OUTPUT_TOKENS) == set(CLIENT_NAMES)
    # Sonnet 5.5 thinks at effort high by default, Opus 5.5 and Haiku 5.5 at medium.
    assert run.ASSUMED_OUTPUT_TOKENS["sonnet-5.5"] >= run.ASSUMED_OUTPUT_TOKENS["opus-5.5"]
