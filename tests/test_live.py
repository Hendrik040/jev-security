"""The live server: the page asks, the server asks the lookouts, the round grows while it plays.

No test here calls a model API, needs a real key or reads the repo's `.env`.
The server runs in-process on a free port of 127.0.0.1 with fixture lookouts
(whose waits are shortened) or stub clients, and writes its rounds into the
test's temp folder. Connecting anywhere but 127.0.0.1 fails the test.
"""

from __future__ import annotations

import hashlib
import http.client
import io
import json
import os
import shutil
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

import serve
from recorder import live, run
from recorder.clients import FAKE_NAMES
from recorder.clients.base import Answer, CallFailed, LookoutClient, Reply
from recorder.clients.fake import FakeClient
from recorder.prices import cost_usd, price_for
from recorder.questions import llm_prompt
from recorder.scenario import load_scenario

SCENARIO = "scenarios/siege-v1.jsonl"
EVENTS = load_scenario(SCENARIO)
EVENT = EVENTS[0]
IDS = [event.id for event in EVENTS]
SHA = hashlib.sha256(Path(SCENARIO).read_bytes()).hexdigest()
FAKES = list(FAKE_NAMES)
MARK = "SIEGE-MARKER-sk-live-0123456789-never-shown"
GOOD = {"any_attack": 0.93, "hostile": 0.88, "kind": "password_guessing", "severity": 3}
ENV_NAMES = (
    "TYPESAFE_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY",
    "SIEGE_GEMINI_MODEL", "SIEGE_TERRA_MODEL", "SIEGE_TEST_MARK",
)  # fmt: skip


@pytest.fixture(autouse=True)
def sealed(monkeypatch, tmp_path):
    """Only 127.0.0.1 can be reached, no keys from the shell, never the repo's own .env."""
    real_connect = socket.socket.connect

    def local_only(self, address, *args, **kwargs):
        if not (isinstance(address, tuple) and address[0] == "127.0.0.1"):
            raise AssertionError(f"a test tried to connect to {address!r}")
        return real_connect(self, address, *args, **kwargs)

    monkeypatch.setattr(socket.socket, "connect", local_only)
    monkeypatch.setattr(run, "DEFAULT_ENV_FILE", str(tmp_path / "no-such.env"))
    names = (*ENV_NAMES, "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "OPENAI_BASE_URL")
    before = {name: os.environ.pop(name, None) for name in names}
    yield
    for name, value in before.items():  # also takes back what the command itself put there
        os.environ.pop(name, None)
        if value is not None:
            os.environ[name] = value


@pytest.fixture
def root(tmp_path) -> Path:
    """A folder that looks like the repo: the three served folders, plus a secret that must never leave."""
    folder = tmp_path / "repo"
    (folder / "scenarios").mkdir(parents=True)
    shutil.copy(SCENARIO, folder / SCENARIO)
    (folder / "siege").mkdir()
    (folder / "siege" / "index.html").write_text("<!doctype html><title>siege</title>")
    (folder / "recordings").mkdir()
    (folder / ".env").write_text(f"OPENAI_API_KEY={MARK}\n")
    return folder


def fast_sleep(seconds: float) -> None:
    """A fixture's wait, a hundred times shorter: the order of answers stays, the test stays quick."""
    time.sleep(seconds / 100)


class Server:
    """A live server on a free port, and a small client that talks to it the way the page does."""

    def __init__(self, live_run: live.LiveRun, root: Path):
        self.live = live_run
        self.root = root
        self.httpd = live.make_live_server(live_run, root=root, port=0)
        self.port = self.httpd.server_address[1]
        self.origin = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, args=(0.02,), daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.live.close(wait_s=5)
        self.httpd.shutdown()
        self.httpd.server_close()

    def request(self, method: str, path: str, body=None, headers: dict | None = None, raw: bytes | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        sent = {"Host": f"127.0.0.1:{self.port}"}
        if method == "POST":
            sent |= {"Origin": self.origin, "Content-Type": "application/json"}
        sent |= headers or {}
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        for name, value in sent.items():
            if value is not None:
                conn.putheader(name, value)
        if data is not None:
            conn.putheader("Content-Length", str(len(data)))
        conn.endheaders(data)
        response = conn.getresponse()
        text = response.read().decode("utf-8")
        conn.close()
        return response.status, response.getheader("Content-Type", ""), text

    def get(self, path: str, **kwargs):
        return self.request("GET", path, **kwargs)

    def post(self, path: str, body=None, **kwargs):
        return self.request("POST", path, {} if body is None and "raw" not in kwargs else body, **kwargs)

    def json(self, method: str, path: str, body=None) -> tuple[int, dict]:
        status, _, text = self.request(method, path, body)
        return status, json.loads(text)

    def status(self) -> dict:
        status, reply = self.json("GET", "/live/status")
        assert status == 200
        return reply

    def wait_for(self, condition, timeout: float = 10.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            now = self.status()
            if condition(now):
                return now
            time.sleep(0.01)
        raise AssertionError(f"timed out waiting; last status {self.status()}")

    def round_folder(self) -> Path:
        return self.root / "recordings" / self.status()["round"]


class Feed:
    """One page's /live/feed connection, read event by event."""

    def __init__(self, server: Server):
        self.conn = http.client.HTTPConnection("127.0.0.1", server.port, timeout=10)
        self.conn.request("GET", "/live/feed", headers={"Host": f"127.0.0.1:{server.port}"})
        self.response = self.conn.getresponse()
        assert self.response.status == 200
        assert self.response.getheader("Content-Type").startswith("text/event-stream")
        self.heartbeats = 0

    def next(self) -> tuple[str, dict]:
        """The next event as (name, data); heartbeat comments are counted and skipped."""
        name, data = None, []
        while True:
            line = self.response.readline().decode("utf-8")
            if line == "":
                raise EOFError("the feed closed")
            line = line.rstrip("\n")
            if line.startswith(":"):
                self.heartbeats += 1
                continue
            if line.startswith("event: "):
                name = line.removeprefix("event: ")
            elif line.startswith("data: "):
                data.append(line.removeprefix("data: "))
            elif line == "" and name is not None:
                return name, json.loads("\n".join(data))

    def until(self, count: int, names=("asked", "answer")) -> list[tuple[str, dict]]:
        found = []
        while len(found) < count:
            name, data = self.next()
            if name in names:
                found.append((name, data))
        return found

    def close(self) -> None:
        self.conn.close()


@pytest.fixture
def make(root):
    servers: list[Server] = []

    def build(names=FAKES, *, clients=None, budget=None, timeout_s=15.0, sleep=fast_sleep, heartbeat_s=10.0) -> Server:
        chosen = clients if clients is not None else live.live_clients(names, sleep=sleep)
        live_run = live.LiveRun(
            chosen,
            EVENTS,
            root=root,
            scenario_file=SCENARIO,
            sha=SHA,
            budget_usd=budget,
            timeout_s=timeout_s,
            heartbeat_s=heartbeat_s,
        )
        server = Server(live_run, root)
        servers.append(server)
        return server

    yield build
    for server in servers:
        server.close()


def rows_of(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def expected_row(client, event) -> dict:
    return {**client.ask(event).to_json(), "model": client.model_id, "scenario_sha256": SHA}


# --- the live timeout and the waiting fakes -------------------------------------


class Hanging(LookoutClient):
    """A provider that does not answer for a long time."""

    name = "hanging"
    model_id = "hanging-1"
    max_output_tokens = 1000  # what it caps one call's output at, as a real client sets it

    def __init__(self, script=(), *, hang_s: float = 5.0, **kwargs):
        super().__init__(price_for("fixture-steady"), **kwargs)
        self.script = list(script)
        self.calls = 0
        self.hang_s = hang_s
        self.release = threading.Event()

    def _call(self, event):
        self.calls += 1
        if self.calls <= len(self.script):
            step = self.script[self.calls - 1]
            if isinstance(step, Exception):
                raise step
            return step
        self.release.wait(self.hang_s)
        return Reply(GOOD, 1000, 100)


def test_a_call_that_runs_past_the_live_timeout_is_a_timeout_answer():
    client = Hanging()
    started = time.monotonic()
    answer = client.ask(EVENT, timeout_s=0.2)
    took = time.monotonic() - started
    client.release.set()
    assert (answer.ok, answer.error) == (False, "timeout")
    assert 0.15 <= answer.latency_s <= 0.5 and took < 1.0
    assert (answer.input_tokens, answer.output_tokens, answer.cost_usd) == (0, 0, 0.0)


def test_the_one_retry_counts_toward_the_live_timeout():
    slept: list[float] = []
    client = Hanging([CallFailed("http 503", status=503, retry_after=0.0)], sleep=slept.append)
    started = time.monotonic()
    answer = client.ask(EVENT, timeout_s=0.3)
    client.release.set()
    assert (answer.error, client.calls, len(slept)) == ("timeout", 2, 1)
    assert time.monotonic() - started < 0.8


def test_a_retry_wait_that_would_pass_the_live_timeout_is_not_waited():
    slept: list[float] = []
    client = Hanging([CallFailed("http 429", status=429, retry_after=10.0)], sleep=slept.append)
    answer = client.ask(EVENT, timeout_s=1.0)
    assert (answer.error, client.calls, slept) == ("http 429", 1, [])


def test_a_live_call_in_time_is_answered_as_without_a_timeout():
    client = Hanging([Reply(GOOD, 1000, 100)])
    answer = client.ask(EVENT, timeout_s=5.0)
    assert answer.ok and answer.kind == "knights" and answer.input_tokens == 1000


def test_the_batch_recorder_timeout_is_unchanged():
    from recorder.clients import base

    assert base.TIMEOUT_S == 60.0


def test_a_live_fake_really_waits_its_latency_and_answers_as_the_batch_fake():
    slept: list[float] = []
    waiting = FakeClient("slow", sleep=slept.append)
    answer = waiting.ask(EVENT)
    assert answer == FakeClient("slow").ask(EVENT)
    assert slept == [answer.latency_s]


def test_a_live_fake_slower_than_the_timeout_is_a_timeout_after_the_timeout():
    slept: list[float] = []
    answer = FakeClient("slow", sleep=slept.append).ask(EVENT, timeout_s=0.5)
    assert (answer.ok, answer.error, answer.latency_s, answer.cost_usd) == (False, "timeout", 0.5, 0.0)
    assert slept == [0.5]


def test_a_batch_fake_does_not_wait():
    started = time.monotonic()
    for event in EVENTS[:20]:
        FakeClient("slow").ask(event)
    assert time.monotonic() - started < 1.0


# --- status, start, ask, stop -----------------------------------------------------


def test_the_server_binds_127_0_0_1_only(make):
    server = make()
    assert server.httpd.server_address[0] == "127.0.0.1"


def test_status_before_a_run(make):
    reply = make(budget=None, timeout_s=15.0).status()
    assert reply["state"] == "idle" and reply["round"] is None
    assert reply["timeout_s"] == 15.0 and reply["display_delay_s"] == 16.0
    assert (reply["budget_usd"], reply["spent_usd"], reply["asked"], reply["answered"]) == (None, 0.0, 0, 0)
    assert reply["lookouts"] == [
        {"name": f"fixture-{p}", "model_id": f"fake:{p}", "fixture": True, "badge": "fixture, not a model"}
        for p in ("steady", "slow", "sloppy", "pricey")
    ]


def test_start_writes_a_round_folder_the_page_and_the_recorder_accept(make, root):
    server = make()
    status, reply = server.json("POST", "/live/start")
    assert status == 200 and reply["round"].startswith("live/")
    stamp = reply["round"].removeprefix("live/")
    assert serve.SAFE_SEGMENT.fullmatch(stamp) and len(stamp) == len("2026-11-29-235959")
    out = root / "recordings" / reply["round"]
    assert sorted(p.name for p in out.iterdir()) == ["meta.json", "questions.json"]
    asked = run.questions_sha256(EVENTS)
    assert (out / "questions.json").read_bytes() == run.questions_json(asked).encode()
    meta = json.loads((out / "meta.json").read_text())
    assert meta["round"] == reply["round"]
    assert (meta["scenario_file"], meta["scenario_sha256"], meta["questions_sha256"]) == (SCENARIO, SHA, asked)
    assert [m["name"] for m in meta["models"]] == [f"fixture-{p}" for p in ("steady", "slow", "sloppy", "pricey")]
    assert all(m["fixture"] is True and m["file"] == f"{m['name']}.jsonl" for m in meta["models"])
    now = server.status()
    assert (now["state"], now["round"]) == ("running", reply["round"])
    # Served at once, so the page can fetch it.
    assert server.get(f"/recordings/{reply['round']}/meta.json")[0] == 200


def test_starting_again_while_running_is_409(make):
    server = make()
    assert server.json("POST", "/live/start")[0] == 200
    status, reply = server.json("POST", "/live/start")
    assert status == 409 and "running" in reply["error"]


def test_asking_before_start_is_409(make):
    status, reply = make().json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    assert status == 409 and reply["state"] == "idle"


def test_ask_answers_every_lookout_in_the_recorders_line_format(make):
    server = make()
    server.json("POST", "/live/start")
    status, reply = server.json("POST", "/live/ask", {"event_ids": IDS[:3]})
    assert status == 202
    assert (reply["queued"], reply["ignored"], reply["not_asked"], reply["state"]) == (IDS[:3], [], [], "running")
    now = server.wait_for(lambda s: s["answered"] == 12)
    assert now["asked"] == 12
    out = server.round_folder()
    for name in FAKES:
        client = FakeClient(name.removeprefix("fake:"))
        rows = rows_of(out / f"{client.name}.jsonl")
        assert set(rows[0]) == set(run.LINE_KEYS)
        by_id = {row["event_id"]: row for row in rows}
        assert sorted(by_id) == IDS[:3] and len(rows) == 3
        for event in EVENTS[:3]:
            assert by_id[event.id] == expected_row(client, event)


def test_ask_returns_at_once_while_the_lookouts_are_still_out(make):
    gate = threading.Event()
    server = make(sleep=lambda seconds: gate.wait(5))
    server.json("POST", "/live/start")
    started = time.monotonic()
    status, _ = server.json("POST", "/live/ask", {"event_ids": IDS[:2]})
    assert status == 202 and time.monotonic() - started < 1.0
    assert server.status()["answered"] == 0
    gate.set()
    server.wait_for(lambda s: s["answered"] == 8)


def test_an_unknown_event_id_refuses_the_whole_ask_with_400(make):
    server = make()
    server.json("POST", "/live/start")
    status, reply = server.json("POST", "/live/ask", {"event_ids": [IDS[0], "e9999"]})
    assert status == 400 and "e9999" in reply["error"]
    time.sleep(0.05)
    assert server.status()["asked"] == 0


@pytest.mark.parametrize(
    "body",
    [{}, {"event_ids": "e0001"}, {"event_ids": [1]}, {"event_ids": [None]}, [], {"event_ids": ["e0001"], "x": 1}],
)
def test_an_ask_that_is_not_a_list_of_event_ids_is_400(make, body):
    server = make()
    server.json("POST", "/live/start")
    assert server.json("POST", "/live/ask", body)[0] == 400


def test_a_body_that_is_not_json_is_400(make):
    server = make()
    server.json("POST", "/live/start")
    assert server.request("POST", "/live/ask", raw=b"{not json")[0] == 400


def test_an_event_asked_again_is_ignored_not_asked_twice(make):
    server = make()
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": [IDS[0], IDS[0], IDS[1]]})
    status, reply = server.json("POST", "/live/ask", {"event_ids": [IDS[1], IDS[2]]})
    assert status == 202 and (reply["queued"], reply["ignored"]) == ([IDS[2]], [IDS[1]])
    server.wait_for(lambda s: s["answered"] == 12)
    time.sleep(0.05)
    assert server.status()["asked"] == 12
    for path in server.round_folder().glob("*.jsonl"):
        assert sorted(row["event_id"] for row in rows_of(path)) == IDS[:3]


def test_stop_lets_calls_in_flight_finish_and_asks_nothing_new(make):
    gate = threading.Event()
    server = make(sleep=lambda seconds: gate.wait(5))
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    server.wait_for(lambda s: s["asked"] == 4)
    status, reply = server.json("POST", "/live/stop")
    assert status == 200 and reply["state"] == "stopped"
    status, reply = server.json("POST", "/live/ask", {"event_ids": [IDS[1]]})
    assert status == 409 and reply["state"] == "stopped"
    gate.set()
    now = server.wait_for(lambda s: s["answered"] == 4)
    assert (now["state"], now["asked"]) == ("stopped", 4)
    out = server.round_folder()
    assert all(len(rows_of(path)) == 1 for path in out.glob("*.jsonl"))
    # The dates of the lookouts that got lines are in meta.json once the run is over.
    meta = json.loads((out / "meta.json").read_text())
    assert all(model["last_recorded"] for model in meta["models"])


def test_after_stop_a_new_start_makes_a_new_round(make, root):
    server = make()
    first = server.json("POST", "/live/start")[1]["round"]
    server.json("POST", "/live/stop")
    status, reply = server.json("POST", "/live/start")
    assert status == 200 and reply["round"] != first
    assert (root / "recordings" / first).is_dir() and (root / "recordings" / reply["round"]).is_dir()


def test_a_live_round_passes_the_recorders_resume_checks_and_can_be_filled_in(make, root, monkeypatch, capsys):
    server = make()
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": [IDS[4], IDS[0], IDS[2]]})
    server.wait_for(lambda s: s["answered"] == 12)
    server.json("POST", "/live/stop")
    out = server.round_folder()

    clients = [FakeClient(name.removeprefix("fake:")) for name in FAKES]
    asked = run.questions_sha256(EVENTS)
    meta = run._read_meta(out, SHA)
    lookouts = run._lookouts(clients, EVENTS, SHA, out, None)
    run._check_asked_alike(out, meta, lookouts, asked)
    run._check_questions_file(out, asked)
    assert all(len(lookout.rows) == 3 for lookout in lookouts)

    monkeypatch.chdir(root)
    code = run.main(["run", "--models", ",".join(FAKES), "--out", str(out), "--limit", "2", "--yes"], stdin=io.StringIO())
    assert code == 0, capsys.readouterr().err
    for path in out.glob("*.jsonl"):
        assert [row["event_id"] for row in rows_of(path)] == [IDS[0], IDS[1], IDS[2], IDS[3], IDS[4]]


# --- the budget -------------------------------------------------------------------


def test_the_budget_stops_asking_before_it_would_be_passed(make):
    probe = make()
    per_event = probe.live.per_event_usd()
    assert per_event > 0
    server = make(budget=per_event * 2.5)
    server.json("POST", "/live/start")
    for number, event_id in enumerate(IDS[:40]):
        status, reply = server.json("POST", "/live/ask", {"event_ids": [event_id]})
        assert status == 202
        if reply["not_asked"]:
            break
        server.wait_for(lambda s: s["answered"] == 4 * (number + 1))
    assert (reply["queued"], reply["not_asked"], reply["state"]) == ([], [event_id], "spent")
    assert "budget" in reply["message"]
    now = server.status()
    assert now["state"] == "spent" and now["spent_usd"] <= now["budget_usd"]
    assert now["spent_usd"] + per_event > now["budget_usd"]  # spent for good: not even one more visitor fits
    status, reply = server.json("POST", "/live/ask", {"event_ids": [IDS[60]]})
    assert status == 409 and reply["state"] == "spent"
    assert server.json("POST", "/live/start")[0] == 409


class Billing(LookoutClient):
    """A live model at Haiku's price whose provider bills every call it takes, answered or not.

    It bills the request's tokens (as the plan counts them) and `output_tokens`,
    by default the whole output cap, as a model that thinks long does. `mode`
    says what comes back after the provider has billed: the answer, an SDK
    exception over a 200 ("api error") or a dropped connection.
    """

    model_id = "claude-haiku-5-5"
    settings = {"max_tokens": 16000}

    def __init__(self, name: str, *, latency_s: float, mode: str = "answer", output_tokens: int | None = None, gate=None):
        super().__init__(price_for("claude-haiku-5-5"))
        self.name = name
        self.latency_s = latency_s
        self.mode = mode
        self.output_tokens = self.settings["max_tokens"] if output_tokens is None else output_tokens
        self.gate = gate
        self.lock = threading.Lock()
        self.started = self.done = 0
        self.billed = 0.0

    def _call(self, event):
        with self.lock:
            self.started += 1
        if self.gate is not None:
            self.gate.wait(5)
        time.sleep(self.latency_s)
        input_tokens = run._request_chars(self, event) // run.CHARS_PER_TOKEN
        with self.lock:
            self.billed += cost_usd(self.price, input_tokens, self.output_tokens)
            self.done += 1
        if self.mode == "api error":
            raise ValueError("the SDK could not build its object from the 200 reply")
        if self.mode == "connection error":
            raise CallFailed("connection error")
        return Reply(GOOD, input_tokens, self.output_tokens)


def wait_until_billed(lookouts, timeout: float = 5.0) -> None:
    """Until every call a provider took has finished, also the ones the server stopped waiting for."""
    deadline = time.monotonic() + timeout
    while any(lookout.done < lookout.started for lookout in lookouts):
        assert time.monotonic() < deadline, "a stub call never finished"
        time.sleep(0.01)


@pytest.mark.parametrize(
    "mode, latency_s, timeout_s",
    [("answer", 0.2, 2.0), ("timeout", 0.6, 0.3), ("api error", 0.2, 2.0), ("connection error", 0.2, 2.0)],
)
def test_the_budget_holds_against_what_the_provider_bills(make, mode, latency_s, timeout_s):
    # Each call bills about ten times the plan's estimate. Before the fix: answers dearer than the estimate,
    # calls cut off by the live timeout and failures with no token counts all went past the budget.
    behaves = "answer" if mode == "timeout" else mode
    lookouts = [Billing(name, latency_s=latency_s, mode=behaves) for name in ("bill-a", "bill-b")]
    budget = 0.08
    server = make(clients=lookouts, budget=budget, timeout_s=timeout_s)
    server.json("POST", "/live/start")
    for event_id in IDS[:30]:
        status, _ = server.json("POST", "/live/ask", {"event_ids": [event_id]})
        assert status in (202, 409)
        time.sleep(0.01)
    server.wait_for(lambda s: s["in_flight"] == 0)
    wait_until_billed(lookouts)
    billed = sum(lookout.billed for lookout in lookouts)
    now = server.status()
    assert billed > 0
    assert billed <= budget + 1e-12, f"the providers billed {billed:.4f} against a budget of {budget}"
    assert now["spent_usd"] >= billed - 1e-9  # the server never shows less than was billed
    assert now["spent_usd"] <= budget + 1e-12


def test_a_failed_call_the_provider_refused_with_4xx_costs_nothing(make):
    refused = CallFailed("http 429", status=429, retry_after=0.0)
    client = Hanging([refused, refused], sleep=lambda seconds: None)
    server = make(clients=[client], budget=1.0)
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    now = server.wait_for(lambda s: s["answered"] == 1)
    [row] = rows_of(server.round_folder() / "hanging.jsonl")
    assert row["error"] == "http 429"
    assert now["spent_usd"] == 0.0 and now["reserved_usd"] == 0.0


def test_a_visitor_with_no_room_while_calls_are_out_is_held_back_and_the_run_goes_on(make):
    gate = threading.Event()
    lookout = Billing("bill-a", latency_s=0.0, output_tokens=100, gate=gate)
    probe = make(clients=[Billing("bill-a", latency_s=0.0)], budget=1.0)
    per_event = probe.live.per_event_usd()
    server = make(clients=[lookout], budget=per_event * 2.5)
    server.json("POST", "/live/start")
    replies = [server.json("POST", "/live/ask", {"event_ids": [event_id]})[1] for event_id in IDS[:3]]
    assert [reply["queued"] for reply in replies] == [[IDS[0]], [IDS[1]], []]
    held = replies[2]
    assert (held["not_asked"], held["state"]) == ([IDS[2]], "running")
    assert "still out" in held["message"]
    each = [server.live.per_call_usd("bill-a", event_id) for event_id in IDS[:2]]
    assert server.status()["reserved_usd"] == pytest.approx(sum(each)) and sum(each) <= 2 * per_event
    gate.set()
    server.wait_for(lambda s: s["answered"] == 2)
    status, reply = server.json("POST", "/live/ask", {"event_ids": [IDS[3]]})
    assert (status, reply["queued"], reply["state"]) == (202, [IDS[3]], "running")


def test_a_live_model_with_no_output_cap_is_refused(root):
    class Uncapped(LookoutClient):
        name = "uncapped"
        model_id = "gpt-6.2-sol"

    with pytest.raises(run.Refused, match="output cap"):
        live.LiveRun([Uncapped(price_for("gpt-6.2-sol"))], EVENTS, root=root, scenario_file=SCENARIO, sha=SHA, budget_usd=1.0)


def test_one_call_is_reckoned_at_its_input_and_its_whole_output_cap(make):
    lookout = Billing("bill-a", latency_s=0.0)
    server = make(clients=[lookout], budget=1.0)
    def request_bytes(event) -> int:
        prompt = llm_prompt(event)
        return len(prompt.system.encode()) + len(prompt.user.encode()) + len(json.dumps(prompt.schema).encode())

    # A token is at least one byte, so the bytes of the request bound its input tokens.
    longest = max(request_bytes(event) for event in EVENTS)
    assert server.live.per_call_usd("bill-a") >= cost_usd(lookout.price, longest, 16000)
    assert server.live.per_call_usd("bill-a") > 5 * server.live.estimate_per_event_usd()


def test_an_ask_names_a_few_visitors_at_most(make):
    server = make()
    server.json("POST", "/live/start")
    status, reply = server.json("POST", "/live/ask", {"event_ids": IDS[: live.MAX_IDS_PER_ASK + 1]})
    assert status == 400 and str(live.MAX_IDS_PER_ASK) in reply["error"]
    assert server.status()["asked"] == 0
    status, reply = server.json("POST", "/live/ask", {"event_ids": IDS[: live.MAX_IDS_PER_ASK]})
    assert status == 202 and len(reply["queued"]) == live.MAX_IDS_PER_ASK


def test_the_live_timeout_counts_from_the_ask_also_when_the_pool_is_full(root):
    # Two workers for eight calls to a provider that never answers. Before the fix the timeout started
    # when a worker took the call, so the last ones were written long after the display delay.
    client = Hanging(hang_s=10.0)
    timeout_s = 0.3
    live_run = live.LiveRun(
        [client], EVENTS, root=root, scenario_file=SCENARIO, sha=SHA, budget_usd=None, timeout_s=timeout_s, workers_per_lookout=2
    )
    try:
        live_run.start()
        feed = live_run.subscribe()
        started = time.monotonic()
        asked_at = {}
        for event_id in IDS[:8]:
            asked_at[event_id] = time.monotonic() - started
            live_run.ask([event_id])
            time.sleep(0.02)
        answers = {}
        while len(answers) < 8:
            name, data = feed.get(timeout=5)
            if name == "answer":
                answers[data["event_id"]] = (data["t"], json.loads(data["line"]))
        for event_id, (t, line) in answers.items():
            assert line["error"] == "timeout"
            assert t - asked_at[event_id] <= timeout_s + 0.15, f"{event_id} was decided {t - asked_at[event_id]:.2f} s after its ask"
    finally:
        client.release.set()
        live_run.close(wait_s=5)


class Stub:
    """A lookout that is not a fixture, answers at once and never calls anybody. It holds a key."""

    fixture = False
    settings: dict = {"max_tokens": 2000}

    def __init__(self, name: str, cost: float = 0.001, model_id: str = "claude-haiku-5-5"):
        self.name = name
        self.model_id = model_id
        self.price = price_for("claude-haiku-5-5")
        self._key = MARK
        self.cost = cost
        self.timeouts: list = []

    def ask(self, event, timeout_s=None) -> Answer:
        self.timeouts.append(timeout_s)
        return Answer(event.id, self.name, True, None, 0.9, 0.9, "knights", None, 3, 0.01, 1000, 50, self.cost)


def test_the_budget_counts_what_the_answers_cost_and_the_timeout_is_passed_to_the_client(make):
    stubs = [Stub("stub-a", cost=0.25), Stub("stub-b", cost=0.25)]
    server = make(clients=stubs, budget=100.0, timeout_s=7.0)
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": IDS[:2]})
    now = server.wait_for(lambda s: s["answered"] == 4)
    assert now["spent_usd"] == pytest.approx(1.0)
    # What is left of the 7 s counted from the ask: a hair less than all of it.
    assert all(len(stub.timeouts) == 2 and all(6.5 < left <= 7.0 for left in stub.timeouts) for stub in stubs)
    assert now["lookouts"][0] == {"name": "stub-a", "model_id": "claude-haiku-5-5", "fixture": False, "badge": "live"}


def test_an_answer_dearer_than_the_estimate_raises_the_next_reservation(make):
    stubs = [Stub("stub-a", cost=1.0)]
    server = make(clients=stubs, budget=2.5)
    assert server.live.per_event_usd() < 0.01
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    server.wait_for(lambda s: s["answered"] == 1)
    server.json("POST", "/live/ask", {"event_ids": [IDS[1]]})
    server.wait_for(lambda s: s["answered"] == 2)
    status, reply = server.json("POST", "/live/ask", {"event_ids": [IDS[2]]})
    assert reply["not_asked"] == [IDS[2]] and reply["state"] == "spent"
    assert server.status()["spent_usd"] == pytest.approx(2.0)


def test_with_fixtures_only_the_fixtures_made_up_cost_is_what_the_budget_counts(make):
    server = make()
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": IDS[:2]})
    now = server.wait_for(lambda s: s["answered"] == 8)
    lines = [row for path in server.round_folder().glob("*.jsonl") for row in rows_of(path)]
    assert now["spent_usd"] == pytest.approx(sum(row["cost_usd"] for row in lines))


def test_a_live_timeout_is_written_as_a_timeout_line_and_charged_at_its_worst_case(make):
    class Slow(Hanging):
        name = "slow-live"
        model_id = "claude-haiku-5-5"
        fixture = False

        def __init__(self):
            super().__init__(hang_s=5.0)
            self.price = price_for("claude-haiku-5-5")

    slow = Slow()
    server = make(clients=[slow], budget=10.0, timeout_s=0.2)
    server.json("POST", "/live/start")
    server.json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    now = server.wait_for(lambda s: s["answered"] == 1)
    slow.release.set()
    [row] = rows_of(server.round_folder() / "slow-live.jsonl")
    assert (row["ok"], row["error"], row["cost_usd"]) == (False, "timeout", 0.0)
    # The provider may still bill the call it was not waited for, up to its whole output cap.
    assert now["spent_usd"] == pytest.approx(server.live.per_call_usd("slow-live", IDS[0]))
    assert now["spent_usd"] >= cost_usd(slow.price, 0, Slow.max_output_tokens)


# --- the feed ---------------------------------------------------------------------


def test_the_feed_says_asked_then_answer_for_each_lookout_with_the_written_line(make):
    server = make()
    server.json("POST", "/live/start")
    feed = Feed(server)
    name, first = feed.next()
    assert name == "state" and first["state"] == "running"
    server.json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    seen = feed.until(8)
    feed.close()
    out = server.round_folder()
    for lookout in ("fixture-steady", "fixture-slow", "fixture-sloppy", "fixture-pricey"):
        mine = [(n, d) for n, d in seen if d.get("lookout") == lookout]
        assert [n for n, _ in mine] == ["asked", "answer"]
        assert mine[0][1]["event_id"] == IDS[0]
        assert mine[1][1]["t"] >= mine[0][1]["t"]
        written = (out / f"{lookout}.jsonl").read_text().splitlines()
        assert mine[1][1]["line"] == written[0]
    # The fast lookout's answer comes before the slow one's.
    answers = [d["lookout"] for n, d in seen if n == "answer"]
    assert answers.index("fixture-steady") < answers.index("fixture-slow")


def test_every_connected_page_gets_the_events_from_its_connect_time_on(make):
    server = make()
    server.json("POST", "/live/start")
    early = Feed(server)
    early.next()
    server.json("POST", "/live/ask", {"event_ids": [IDS[0]]})
    server.wait_for(lambda s: s["answered"] == 4)
    late = Feed(server)
    late.next()
    server.json("POST", "/live/ask", {"event_ids": [IDS[1]]})
    early_seen = early.until(16)
    late_seen = late.until(8)
    assert {d["event_id"] for _, d in early_seen if "event_id" in d} == {IDS[0], IDS[1]}
    assert {json.loads(d["line"])["event_id"] for n, d in late_seen if n == "answer"} == {IDS[1]}
    early.close()
    late.close()


def test_the_feed_sends_state_changes_and_heartbeats(make):
    server = make(heartbeat_s=0.05)
    feed = Feed(server)
    assert feed.next() == ("state", {"state": "idle", "round": None, "spent_usd": 0.0})
    server.json("POST", "/live/start")
    name, data = feed.next()
    assert name == "state" and data["state"] == "running" and data["round"].startswith("live/")
    time.sleep(0.2)
    server.json("POST", "/live/stop")
    assert feed.next()[1]["state"] == "stopped"
    assert feed.heartbeats >= 1
    feed.close()


def test_concurrent_asks_write_whole_lines_and_never_twice(make):
    server = make(sleep=lambda seconds: time.sleep(0.001))
    server.json("POST", "/live/start")
    batches = [IDS[i : i + 10] for i in range(0, 60, 10)]
    with ThreadPoolExecutor(6) as pool:
        replies = list(pool.map(lambda ids: server.json("POST", "/live/ask", {"event_ids": ids + IDS[:3]}), batches))
    assert all(status == 202 for status, _ in replies)
    server.wait_for(lambda s: s["answered"] == 240)
    for path in server.round_folder().glob("*.jsonl"):
        text = path.read_text()
        assert text.endswith("\n")
        rows = rows_of(path)
        assert sorted(row["event_id"] for row in rows) == sorted(IDS[:60])
        assert all(set(row) == set(run.LINE_KEYS) for row in rows)


# --- who may ask ------------------------------------------------------------------


@pytest.mark.parametrize("host", ["evil.example:{port}", "127.0.0.1:1", "localhost", "127.0.0.1.nip.io:{port}", None])
def test_a_request_for_another_host_is_403(make, host):
    server = make()
    value = None if host is None else host.format(port=server.port)
    for method, path in (("GET", "/live/status"), ("GET", "/siege/index.html"), ("POST", "/live/start")):
        status, _, _ = server.request(method, path, {} if method == "POST" else None, headers={"Host": value})
        assert status == 403, (method, path, value)
    assert server.status()["state"] == "idle"


def test_localhost_is_this_server_too(make):
    server = make()
    headers = {"Host": f"localhost:{server.port}", "Origin": f"http://localhost:{server.port}"}
    assert server.request("POST", "/live/start", {}, headers=headers)[0] == 200


@pytest.mark.parametrize(
    "origin", [None, "null", "http://evil.example", "http://127.0.0.1:1", "https://127.0.0.1:{port}", "http://127.0.0.1:{port}.evil"]
)
def test_a_post_from_another_origin_is_403(make, origin):
    server = make()
    value = None if origin is None else origin.format(port=server.port)
    for path in ("/live/start", "/live/ask", "/live/stop"):
        status, _, _ = server.request("POST", path, {"event_ids": [IDS[0]]}, headers={"Origin": value})
        assert status == 403, (path, value)
    assert server.status()["state"] == "idle"


@pytest.mark.parametrize("content_type", [None, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data"])
def test_a_post_that_is_not_json_is_403(make, content_type):
    server = make()
    status, _, _ = server.request("POST", "/live/start", {}, headers={"Content-Type": content_type})
    assert status == 403
    assert server.status()["state"] == "idle"


def test_json_with_a_charset_is_json(make):
    server = make()
    headers = {"Content-Type": "application/json; charset=utf-8"}
    assert server.request("POST", "/live/start", {}, headers=headers)[0] == 200


def test_a_preflight_and_other_methods_are_refused(make):
    server = make()
    assert server.request("OPTIONS", "/live/start")[0] == 405
    assert server.request("PUT", "/live/start", {})[0] == 405
    assert server.request("GET", "/live/start")[0] == 405
    assert server.request("POST", "/live/status", {})[0] == 405
    assert server.request("POST", "/live/nothing", {})[0] == 404
    assert server.get("/live/nothing")[0] == 404


def test_a_body_too_large_is_refused(make):
    server = make()
    server.json("POST", "/live/start")
    big = json.dumps({"event_ids": ["e0001"] * 20000}).encode()
    assert server.request("POST", "/live/ask", raw=big)[0] == 413


def test_the_live_server_serves_the_same_folders_by_the_same_rules(make):
    server = make()
    assert server.get("/siege/index.html")[0] == 200
    assert server.get(f"/{SCENARIO}")[0] == 200
    for path in ("/.env", "/siege/../.env", "/%2e%2e/.env", "/recorder/live.py", "/recordings/"):
        assert server.get(path)[0] == 404, path
    status, _, _ = server.get("/")
    assert status == 302


def test_serve_py_keeps_serving_on_its_own(root):
    httpd = serve.make_server(root, port=0)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, args=(0.02,), daemon=True).start()
    try:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/siege/index.html")
        assert conn.getresponse().status == 200
        conn.close()
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("POST", "/live/start", body=b"{}", headers={"Content-Type": "application/json"})
        assert conn.getresponse().status == 405
        conn.close()
    finally:
        httpd.shutdown()
        httpd.server_close()


# --- no key leaves the process ----------------------------------------------------


def test_no_reply_log_line_or_round_file_holds_a_key_or_an_env_value(make, monkeypatch, capsys):
    monkeypatch.setenv("SIEGE_TEST_MARK", MARK)
    monkeypatch.setenv("ANTHROPIC_API_KEY", MARK)
    server = make(clients=[Stub("stub-a"), Stub("stub-b")], budget=1.0)
    seen = []
    feed = Feed(server)
    seen.append(json.dumps(feed.next()))
    for method, path, body in (
        ("GET", "/live/status", None),
        ("POST", "/live/start", {}),
        ("POST", "/live/ask", {"event_ids": IDS[:3]}),
        ("POST", "/live/ask", {"event_ids": ["e9999"]}),
        ("GET", "/live/nothing", None),
    ):
        seen.append(server.request(method, path, body)[2])
    seen += [json.dumps(event) for event in feed.until(12)]
    server.wait_for(lambda s: s["answered"] == 6)
    seen.append(server.request("POST", "/live/stop", {})[2])
    seen.append(json.dumps(server.status()))
    feed.close()
    files = [path.read_text() for path in server.round_folder().iterdir()]
    logged = capsys.readouterr()
    for text in (*seen, *files, logged.out, logged.err):
        assert MARK not in text


# --- the command ------------------------------------------------------------------


@pytest.fixture
def command(root, monkeypatch, capsys):
    """Runs `python -m recorder live ...` in the fake repo; the server answers one status request and ends."""
    monkeypatch.chdir(root)
    monkeypatch.setattr(serve, "ROOT", root)
    served = {}

    def serve_once(httpd, live_run, say):
        port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, args=(0.02,), daemon=True).start()
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/live/status", headers={"Host": f"127.0.0.1:{port}"})
        served["status"] = json.loads(conn.getresponse().read())
        conn.close()
        httpd.shutdown()

    monkeypatch.setattr(live, "serve_until_interrupted", serve_once)

    def call(*args):
        code = run.main(["live", *map(str, args)], stdin=io.StringIO())
        out = capsys.readouterr()
        return code, out.out, out.err, served.get("status")

    return call


def test_the_command_prints_the_plan_and_serves_fixtures_without_a_budget(command):
    code, out, err, status = command("--models", ",".join(FAKES), "--port", 0)
    assert code == 0, err
    assert "fixture-steady" in out and "nothing is sent" in out
    assert "http://127.0.0.1:" in out
    assert status["state"] == "idle" and len(status["lookouts"]) == 4 and status["timeout_s"] == 15.0


def test_the_command_takes_a_timeout(command):
    code, _, err, status = command("--models", "fake:steady", "--port", 0, "--timeout", 5)
    assert code == 0, err
    assert (status["timeout_s"], status["display_delay_s"]) == (5.0, 6.0)


@pytest.mark.parametrize("budget", [None, "0", "-1", "nan", "inf"])
def test_a_live_model_needs_a_positive_budget(command, root, budget):
    env = root / "keys.env"
    env.write_text(f"OPENAI_API_KEY={MARK}\n")
    extra = [] if budget is None else ["--budget", budget]
    code, out, err, status = command("--models", "sol-6.2", "--env-file", env, "--port", 0, *extra)
    assert code == 2 and "--budget" in err and status is None
    assert MARK not in out + err


def test_the_command_with_a_live_model_loads_the_env_file_prints_spend_and_never_a_key(command, root):
    env = root / "keys.env"
    env.write_text(f"ANTHROPIC_API_KEY={MARK}\nSIEGE_TEST_MARK={MARK}\n")
    code, out, err, status = command("--models", "haiku-5.5,fake:steady", "--env-file", env, "--budget", 2, "--port", 0)
    assert code == 0, err
    assert "haiku-5.5" in out and "estimated spend" in out and "$2.00" in out
    assert "worst case" in out and "busiest" in out
    assert status["budget_usd"] == 2.0 and status["lookouts"][0]["fixture"] is False
    assert MARK not in out + err + json.dumps(status)


def test_a_live_model_whose_output_nothing_caps_is_refused_by_the_command(command, root):
    env = root / "keys.env"
    env.write_text(f"OPENAI_API_KEY={MARK}\n")
    code, out, err, status = command("--models", "sol-6.2,fake:steady", "--env-file", env, "--budget", 2, "--port", 0)
    assert code == 2 and "output cap" in err and status is None
    assert MARK not in out + err


def test_fixtures_only_never_read_the_env_file(command, root, monkeypatch):
    env = root / "keys.env"
    env.write_text(f"SIEGE_TEST_MARK={MARK}\n")
    code, _, err, _ = command("--models", "fake:steady", "--env-file", env, "--port", 0)
    assert code == 0, err
    assert "SIEGE_TEST_MARK" not in os.environ


def test_an_unverified_price_is_refused(command, root):
    env = root / "keys.env"
    env.write_text(f"OPENAI_API_KEY={MARK}\nSIEGE_TERRA_MODEL=gpt-unpriced-1\n")
    code, out, err, status = command("--models", "terra-medium", "--env-file", env, "--budget", 1, "--port", 0)
    assert code == 2 and "No verified list price" in err and status is None
    assert MARK not in out + err


@pytest.mark.parametrize(
    "models", ["fake:steady,fake:slow,fake:sloppy,fake:pricey,fake:steady", "fake:steady,fake:steady", "", "nobody"]
)
def test_four_named_lookouts_at_most_each_once(command, models):
    code, _, err, status = command("--models", models, "--port", 0)
    assert code == 2 and status is None and err.startswith("error:")


def test_more_than_four_lookouts_is_refused(command):
    code, _, err, _ = command("--models", "fake:steady,fake:slow,fake:sloppy,fake:pricey,jev", "--port", 0)
    assert code == 2 and "four" in err


def test_a_scenario_the_page_cannot_fetch_is_refused(command, root, tmp_path):
    elsewhere = tmp_path / "elsewhere.jsonl"
    shutil.copy(SCENARIO, elsewhere)
    code, _, err, _ = command("--models", "fake:steady", "--scenario", elsewhere, "--port", 0)
    assert code == 2 and "scenarios/" in err


def test_the_rounds_go_into_the_repos_recordings_folder(command, root):
    code, _, err, _ = command("--models", "fake:steady", "--port", 0)
    assert code == 0, err
    assert not (root / "recordings" / "live").exists()  # nothing is written before the page presses play
