"""The live server: a round that is recorded while it plays.

    python -m recorder live --models jev,haiku-5.5,sonnet-5.5,sol-6.2 --budget 5
    python -m recorder live --models fake:steady,fake:slow,fake:sloppy,fake:pricey   (a rehearsal: costs nothing)

It loads the keys (only when a lookout is not a fixture), refuses a model
without a verified price, prints the plan with its estimated spend, and serves
on 127.0.0.1:<port> until Ctrl-C: the static folders of serve.py, by the same
handler and the same path rules, plus these endpoints (JSON in and out):

    GET  /live/status  {state, round, lookouts: [{name, model_id, fixture, badge}], budget_usd,
                        spent_usd, reserved_usd, asked, answered, in_flight, timeout_s, display_delay_s}
    POST /live/start   {} -> 200 {round: "live/<YYYY-MM-DD-HHMMSS>"}; 409 while a run is running
                       or when the budget has no room for one more visitor
    POST /live/ask     {event_ids: [...]} (at most MAX_IDS_PER_ASK) -> 202 {queued, ignored, not_asked,
                       held, state, spent_usd[, message]}
    POST /live/stop    {} -> 200 {state, round, spent_usd, in_flight}
    GET  /live/feed    text/event-stream of `state`, `asked` and `answer` events

`start` makes `recordings/live/<date>-<time>/` with meta.json and
questions.json written exactly as `python -m recorder run` writes them. `ask`
hands each event to every lookout at once (one thread pool per lookout, so
events overlap and a slow lookout holds up nobody else) and returns at once.
Each answer is appended to `<lookout>.jsonl` as the recorder's line, one lock
per file, flushed line by line. The folder is therefore an ordinary round:
`python -m recorder run --out recordings/live/<...>` resumes it and asks what
the live run did not get to.

States: `idle` (no run yet), `running`, `stopped` (no new asks; calls already
out finish and are written; `start` makes a new round), `spent` (the budget had
no room for the next visitor: as stopped, and it stays so for the life of the
server, so no new round can start). Event ids that are not in the scenario refuse the whole
ask with 400 and nothing is asked. An event already asked in this round, or
named twice, is not asked again: it is listed under `ignored`.

The budget is kept here, not on the page, and it is a hard cap: what the
providers bill can never pass it. Until a live call answers, it is reckoned at
its worst case: every byte of its request as an input token (a token is at
least one byte), plus `INPUT_OVERHEAD_TOKENS`, plus the client's whole output
cap, at list price. A model whose output nothing caps has no worst case, so
`live` refuses it, as it refuses a model without a price. When the answer comes
back, the call counts at the cost the provider reported. A call that timed out,
or failed with no token count (an SDK error over a 200, a dropped connection, a
5xx), stays at its worst case: the provider may have billed it, and the call
the server stopped waiting for may still be generating. Only an HTTP 4xx (429
included) is known to be unbilled and counts at nothing.

Before an event is handed out, the server adds what is spent, what the calls
still out are reckoned at, and one more call to every lookout. If that would
pass the budget only because calls are still out, the event is held back: it
is listed under `not_asked` and `held`, and the run goes on. If what is spent
and one more visitor would pass it, the event and every later one are not
asked, the state becomes `spent` and the reply says so. Only lookouts that are
models count; when every lookout is a fixture, their made-up costs count (each
call reckoned at the plan's estimate, which a fake never passes), so a
rehearsal shows the cut-off. One ask names `MAX_IDS_PER_ASK` events at most.

Each live call has at most `--timeout` seconds (default 15), counted from the
ask, its one retry and any wait for a free worker included; a call still out
then is written as a failed line with error `timeout`, which the rules treat as
silent. The page draws the map `display_delay_s` = timeout + 1 seconds behind
the feed, so everything it shows is already decided.

Safety: the server binds 127.0.0.1 only. Every request needs the Host
`127.0.0.1:<port>` or `localhost:<port>`. Every POST needs `Content-Type:
application/json` and an `Origin` of exactly `http://127.0.0.1:<port>` or
`http://localhost:<port>`, else 403: no other web page can make the browser
spend, and a client that sends no Origin is refused too. Keys stay in the
clients; no reply, feed event, log line or round file carries a key, a header
or an env value.
"""

from __future__ import annotations

import json
import math
import queue
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Callable

import serve
from recorder import run
from recorder.clients import FAKE_NAMES, ConfigError, make_client
from recorder.clients.base import Answer, Client
from recorder.clients.fake import FakeClient
from recorder.prices import cost_usd
from recorder.questions import jev_request, llm_prompt
from recorder.run import Lookout, Refused
from recorder.scenario import Event, load_scenario

DEFAULT_PORT = serve.PORT
DEFAULT_TIMEOUT_S = 15.0
DISPLAY_MARGIN_S = 1.0  # the map runs this much more than the timeout behind the feed
HEARTBEAT_S = 10.0
MAX_LOOKOUTS = 4
MAX_BODY_BYTES = 64 * 1024
DRAIN_BYTES = 1024 * 1024  # a body too large is read away up to this much, so the client hears the 413
# Calls one lookout can have out at once. The timeout counts from the ask, so a full pool cannot make
# an answer late; this is only large enough that it rarely fills (siege-v1 asks 36 visitors in 16 s).
WORKERS_PER_LOOKOUT = 64
MAX_IDS_PER_ASK = 16  # the page asks one visitor at a time; a replayed or broken page cannot ask the whole scenario at once
# Input tokens a provider may count beyond the request's own bytes: message framing, and the schema
# it wraps into its own prompt for structured output.
INPUT_OVERHEAD_TOKENS = 2000
FIXTURE_BADGE = "fixture, not a model"  # as siege/src/load.js says it
LIVE_BADGE = "live"


def live_clients(names: list[str], *, sleep: Callable[[float], None] = time.sleep) -> list[Client]:
    """The lookouts for a live run: as `make_client` builds them, except that a fake waits its latency."""
    return [FakeClient(name.removeprefix("fake:"), sleep=sleep) if name in FAKE_NAMES else make_client(name) for name in names]


def output_cap(client: Client) -> int | None:
    """The most output tokens one call to this lookout can bill, or None when nothing caps them.

    0 when output is free (Jev). Else the client's `max_output_tokens`, or the
    cap it sends with every call as named in its settings (`max_tokens` for
    Claude, `max_output_tokens` for OpenAI and Gemini).
    """
    if client.price.get("output") == 0:
        return 0
    settings = getattr(client, "settings", None) or {}
    for value in (getattr(client, "max_output_tokens", None), settings.get("max_output_tokens"), settings.get("max_tokens")):
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return value
    return None


def request_bytes(client: Client, event: Event) -> int:
    """The UTF-8 bytes of one request: Jev's body, or system text, state and schema for a language model."""
    if client.name == "jev":
        return len(json.dumps(jev_request(event)).encode("utf-8"))
    prompt = llm_prompt(event)
    return sum(len(text.encode("utf-8")) for text in (prompt.system, prompt.user, json.dumps(prompt.schema)))


def worst_call_usd(client: Client, event: Event, cap: int) -> float:
    """The most one call can be billed: every request byte as an input token, the overhead, the whole output cap."""
    return cost_usd(client.price, request_bytes(client, event) + INPUT_OVERHEAD_TOKENS, cap) or 0.0


class Conflict(Exception):
    """The request does not fit the state of the run (HTTP 409)."""


class BadRequest(Exception):
    """The request body is not what the endpoint takes (HTTP 400)."""


@dataclass
class _Round:
    name: str  # "live/<stamp>", the page's round name
    out: Path
    lookouts: dict[str, Lookout]  # by lookout name, in the order of the clients
    file_locks: dict[str, threading.Lock]
    first_meta: dict  # meta.json as written at start
    started_at: float  # the run clock at start; `t` in the feed counts from here
    asked_ids: set[str] = field(default_factory=set)
    asked: int = 0  # calls that went out
    answered: int = 0  # lines written
    in_flight: int = 0  # calls handed to a pool and not written yet
    meta_final: bool = False


class LiveRun:
    """One server's live runs, its budget and its feed. The HTTP handler only translates."""

    def __init__(
        self,
        clients: list[Client],
        events: list[Event],
        *,
        root: Path | str,
        scenario_file: str,
        sha: str,
        budget_usd: float | None,
        timeout_s: float = DEFAULT_TIMEOUT_S,
        clock: Callable[[], float] = time.monotonic,
        heartbeat_s: float = HEARTBEAT_S,
        workers_per_lookout: int = WORKERS_PER_LOOKOUT,
    ):
        self.clients = list(clients)
        self.events = list(events)
        self._by_id = {event.id: event for event in self.events}
        self.root = Path(root)
        self.scenario_file = scenario_file
        self.sha = sha
        self.questions_sha = run.questions_sha256(self.events)
        self.budget_usd = budget_usd
        self.timeout_s = float(timeout_s)
        self.heartbeat_s = heartbeat_s
        self._clock = clock

        models = [client for client in self.clients if not client.fixture]
        self._counted = {client.name for client in (models or self.clients)}
        self._plan: dict[str, float] = {}  # the plan's estimate of one call, for the printout
        self._worst: dict[str, dict[str, float]] = {}  # what one call is reckoned at until it answers, by event id
        for client in self.clients:
            name = client.name
            estimate = run._estimate(Lookout(client, None, [], None, self.events))
            if estimate.spend is None and name in self._counted:
                raise Refused(f"{name} (model id {client.model_id}) has no price, so the budget cannot be kept.")
            self._plan[name] = (estimate.spend or 0.0) / len(self.events)
            if name not in self._counted:
                self._worst[name] = dict.fromkeys(self._by_id, 0.0)
            elif client.fixture:  # a fake's made-up cost is below the plan's estimate
                self._worst[name] = dict.fromkeys(self._by_id, self._plan[name])
            else:
                cap = output_cap(client)
                if cap is None:
                    raise Refused(
                        f"{name} (model id {client.model_id}) has no output cap: nothing limits what one call can be "
                        "billed, so the budget cannot be kept. Give the client a cap that it sends with every call "
                        "(max_output_tokens) first."
                    )
                self._worst[name] = {event.id: worst_call_usd(client, event, cap) for event in self.events}
        self._dearest = dict.fromkeys(self._plan, 0.0)  # an answer dearer than its worst case raises the reckoning

        self._lock = threading.Lock()
        self._drained = threading.Condition(self._lock)
        self._meta_lock = threading.Lock()
        self._state = "idle"
        self._round: _Round | None = None
        self._spent = 0.0
        self._reserved = 0.0  # the worst cases of calls handed out and not answered yet
        self._subscribers: list[queue.Queue] = []
        self._subscribers_lock = threading.Lock()
        self._pools = {
            client.name: ThreadPoolExecutor(workers_per_lookout, thread_name_prefix=f"live-{client.name}")
            for client in self.clients
        }

    # --- what the page reads ---------------------------------------------------

    def per_call_usd(self, name: str, event_id: str | None = None) -> float:
        """What one call to this lookout is reckoned at until it answers: its worst case (for the
        largest request, without `event_id`), or the dearest answer it has given if that is more."""
        if name not in self._counted:
            return 0.0
        worst = self._worst[name][event_id] if event_id is not None else max(self._worst[name].values())
        return max(worst, self._dearest[name])

    def per_event_usd(self) -> float:
        """One more call to every lookout, at the worst case."""
        return sum(self.per_call_usd(client.name) for client in self.clients)

    def estimate_per_event_usd(self) -> float:
        """One more call to every lookout, at the plan's estimate: what a visitor is likely to cost."""
        return sum(self._plan[client.name] for client in self.clients if client.name in self._counted)

    def busiest_window(self) -> int:
        """The most events the scenario asks within one timeout: how many visitors can be out at once."""
        times = sorted(event.t for event in self.events)
        return max((sum(1 for u in times if t <= u < t + self.timeout_s) for t in times), default=0)

    def lookouts(self) -> list[dict]:
        return [
            {
                "name": client.name,
                "model_id": client.model_id,
                "fixture": bool(client.fixture),
                "badge": FIXTURE_BADGE if client.fixture else LIVE_BADGE,
            }
            for client in self.clients
        ]

    def status(self) -> dict:
        with self._lock:
            current = self._round
            return {
                "state": self._state,
                "round": current.name if current else None,
                "lookouts": self.lookouts(),
                "budget_usd": self.budget_usd,
                "spent_usd": self._spent_now(),
                "reserved_usd": max(0.0, round(self._reserved, 10)),
                "asked": current.asked if current else 0,
                "answered": current.answered if current else 0,
                "in_flight": current.in_flight if current else 0,
                "timeout_s": self.timeout_s,
                "display_delay_s": self.timeout_s + DISPLAY_MARGIN_S,
            }

    def _spent_now(self) -> float:
        return round(self._spent, 10)

    def _state_event(self) -> dict:
        return {"state": self._state, "round": self._round.name if self._round else None, "spent_usd": self._spent_now()}

    def _fits(self, extra: float) -> bool:
        """Room now: what is spent, what the calls still out are reckoned at, and `extra`."""
        return self.budget_usd is None or self._spent + self._reserved + extra <= self.budget_usd + 1e-12

    def _ever_fits(self, extra: float) -> bool:
        """Room once the calls still out are back: what is spent only grows, so without it the budget is spent."""
        return self.budget_usd is None or self._spent + extra <= self.budget_usd + 1e-12

    # --- what the page does ----------------------------------------------------

    def start(self) -> dict:
        with self._lock:
            if self._state == "running":
                raise Conflict(f"A run is already running ({self._round.name}). Stop it first.")
            if self._state == "spent" or not self._ever_fits(self.per_event_usd()):
                self._state = "spent"
                raise Conflict(f"The budget of {run._money(self.budget_usd)} is spent ({run._money(self._spent)}).")
            out = self._new_folder()
            lookouts = {client.name: Lookout(client, out / f"{client.name}.jsonl", [], None, []) for client in self.clients}
            run._write_meta(out, {}, self.scenario_file, self.sha, self.questions_sha, list(lookouts.values()), run._now())
            run._write_questions_file(out, self.questions_sha)
            self._round = _Round(
                name=f"live/{out.name}",
                out=out,
                lookouts=lookouts,
                file_locks={name: threading.Lock() for name in lookouts},
                first_meta=json.loads((out / "meta.json").read_text(encoding="utf-8")),
                started_at=self._clock(),
            )
            self._state = "running"
            reply, event = {"round": self._round.name}, self._state_event()
        self._broadcast("state", event)
        return reply

    def _new_folder(self) -> Path:
        base = self.root / "recordings" / "live"
        base.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y-%m-%d-%H%M%S")
        for number in range(1, 100):
            folder = base / (stamp if number == 1 else f"{stamp}-{number}")
            try:
                folder.mkdir()
            except FileExistsError:
                continue
            return folder
        raise Conflict("Could not make a new round folder.")

    def ask(self, event_ids) -> dict:
        if not isinstance(event_ids, list) or not all(isinstance(event_id, str) for event_id in event_ids):
            raise BadRequest('The body must be {"event_ids": [...]}, a list of event ids.')
        if len(event_ids) > MAX_IDS_PER_ASK:
            raise BadRequest(f"One ask names {MAX_IDS_PER_ASK} events at most, got {len(event_ids)}. Nothing was asked.")
        unknown = [event_id for event_id in event_ids if event_id not in self._by_id]
        if unknown:
            raise BadRequest(f"Not events of {self.scenario_file}: {', '.join(unknown[:10])}. Nothing was asked.")
        queued, ignored, not_asked, held, handed = [], [], [], [], []
        with self._lock:
            current, was = self._round, self._state
            if self._state != "running":
                raise Conflict(f"No run is running (state {self._state}).")
            asked_at = self._clock()  # each call's timeout counts from here, not from when a worker takes it
            for event_id in event_ids:
                if event_id in current.asked_ids or event_id in queued:
                    ignored.append(event_id)
                    continue
                need = {client.name: self.per_call_usd(client.name, event_id) for client in self.clients}
                if self._state == "spent" or not self._ever_fits(sum(need.values())):
                    self._state = "spent"
                    not_asked.append(event_id)
                    continue
                if not self._fits(sum(need.values())):  # no room until calls still out come back
                    not_asked.append(event_id)
                    held.append(event_id)
                    continue
                self._reserved += sum(need.values())
                current.asked_ids.add(event_id)
                current.in_flight += len(self.clients)
                queued.append(event_id)
                handed.append((self._by_id[event_id], need))
            reply = {
                "queued": queued, "ignored": ignored, "not_asked": not_asked, "held": held,
                "state": self._state, "spent_usd": self._spent_now(),
            }  # fmt: skip
            if self._state == "spent" and not_asked:
                reply["message"] = (
                    f"The budget of {run._money(self.budget_usd)} has no room for another visitor: "
                    f"{run._money(self._spent)} spent, {run._money(self._reserved)} still out, "
                    f"{run._money(self.per_event_usd())} for one more call to every lookout. No more calls go out."
                )
            elif held:
                reply["message"] = (
                    f"No room in the budget of {run._money(self.budget_usd)} right now: {run._money(self._spent)} spent "
                    f"and {run._money(self._reserved)} held for calls still out, each at its worst case until it answers; "
                    f"one more visitor needs {run._money(self.per_event_usd())}. {len(held)} not asked; the run goes on."
                )
            event = self._state_event() if self._state != was else None
        for item, need in handed:
            for client in self.clients:
                self._pools[client.name].submit(self._call, current, client, item, need[client.name], asked_at)
        if event:
            self._broadcast("state", event)
            self._finish_meta_if_drained(current)
        return reply

    def stop(self) -> dict:
        with self._lock:
            current, changed = self._round, self._state == "running"
            if changed:
                self._state = "stopped"
            reply = {"state": self._state, "round": current.name if current else None, "spent_usd": self._spent_now(),
                     "in_flight": current.in_flight if current else 0}  # fmt: skip
            event = self._state_event()
        if changed:
            self._broadcast("state", event)
            self._finish_meta_if_drained(current)
        return reply

    def close(self, wait_s: float = DEFAULT_TIMEOUT_S + 5) -> None:
        """Stop, wait for the calls still out, write meta.json once more and end every feed."""
        self.stop()
        current = self._round
        if current:
            with self._drained:
                self._drained.wait_for(lambda: current.in_flight == 0, timeout=wait_s)
            self._finish_meta(current)
        for pool in self._pools.values():
            pool.shutdown(wait=False)
        with self._subscribers_lock:
            for subscriber in self._subscribers:
                subscriber.put(None)
            self._subscribers.clear()

    # --- one call --------------------------------------------------------------

    def _call(self, current: _Round, client: Client, event: Event, reserve: float, asked_at: float) -> None:
        name = client.name
        with self._lock:
            left = asked_at + self.timeout_s - self._clock()
            if self._round is not current or self._state == "stopped":  # stopped before it went out
                self._reserved -= reserve
                current.in_flight -= 1
                self._drained.notify_all()
                skipped = True
            else:
                sent = left > 0  # else its time ran out while it waited for a worker: it is not sent
                if sent:
                    current.asked += 1
                t = self._t(current)
                skipped = False
        if skipped:
            self._finish_meta_if_drained(current)
            return
        if not sent:
            waited = round(self._clock() - asked_at, 3)
            answer = Answer(event.id, name, False, "timeout", None, None, None, None, None, waited, 0, 0, cost_usd(client.price, 0, 0))
        else:
            self._broadcast("asked", {"event_id": event.id, "lookout": name, "t": t})
            try:
                answer = client.ask(event, timeout_s=left)
            except Exception:  # a client returns failures as answers; this is a last guard, its message is not kept
                answer = Answer(event.id, name, False, "api error", None, None, None, None, None, 0.0, 0, 0, cost_usd(client.price, 0, 0))
        line = json.dumps({**answer.to_json(), "model": client.model_id, "scenario_sha256": self.sha})
        with current.file_locks[name]:
            with current.lookouts[name].path.open("a", encoding="utf-8", newline="\n") as fh:
                fh.write(line + "\n")
                fh.flush()
        with self._lock:
            self._reserved -= reserve
            if name in self._counted:
                self._spent += self._charge(client, answer, reserve) if sent else 0.0
                self._dearest[name] = max(self._dearest[name], answer.cost_usd or 0.0)
            current.answered += 1
            current.in_flight -= 1
            current.lookouts[name].written += 1
            self._drained.notify_all()
            data = {"event_id": event.id, "lookout": name, "line": line, "t": self._t(current), "spent_usd": self._spent_now()}
        self._broadcast("answer", data)
        self._finish_meta_if_drained(current)

    @staticmethod
    def _charge(client: Client, answer: Answer, reserve: float) -> float:
        """What one call that went out counts at. `reserve` is its worst case."""
        known = reserve if answer.cost_usd is None else answer.cost_usd
        if client.fixture or answer.ok:
            return known
        if answer.error == "timeout":  # not waited for: it may still be generating, up to its output cap
            return max(known, reserve)
        if answer.input_tokens or answer.output_tokens:  # a refusal or an invalid answer: the provider counted it
            return known
        if (answer.error or "").startswith("http 4"):  # refused before anything was generated (429 included)
            return known
        return max(known, reserve)  # an SDK error over a 200, a dropped connection, a 5xx: it may have been billed

    def _t(self, current: _Round) -> float:
        return round(self._clock() - current.started_at, 3)

    def _finish_meta_if_drained(self, current: _Round) -> None:
        with self._lock:
            done = current.in_flight == 0 and (self._round is not current or self._state != "running")
        if done:
            self._finish_meta(current)

    def _finish_meta(self, current: _Round) -> None:
        """meta.json once more, with the dates of the lookouts that got lines. Once per round."""
        with self._meta_lock:
            if current.meta_final:
                return
            current.meta_final = True
            lookouts = list(current.lookouts.values())
            run._write_meta(current.out, current.first_meta, self.scenario_file, self.sha, self.questions_sha, lookouts, run._now())

    # --- the feed --------------------------------------------------------------

    def subscribe(self) -> queue.Queue:
        """A queue of (name, data) for one page, from now on; None ends it. Starts with the current state."""
        subscriber: queue.Queue = queue.Queue()
        with self._subscribers_lock:
            with self._lock:
                subscriber.put(("state", self._state_event()))
            self._subscribers.append(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: queue.Queue) -> None:
        with self._subscribers_lock:
            if subscriber in self._subscribers:
                self._subscribers.remove(subscriber)

    def _broadcast(self, name: str, data: dict) -> None:
        with self._subscribers_lock:
            for subscriber in self._subscribers:
                subscriber.put((name, data))


# --- HTTP ---------------------------------------------------------------------------


GET_PATHS = ("/live/status", "/live/feed")
POST_PATHS = ("/live/start", "/live/ask", "/live/stop")


class LiveHandler(serve.SiegeHandler):
    """serve.py's handler, the static folders unchanged, plus /live/...; the Host must name this port."""

    server_version = "SiegeLive/1"
    live: LiveRun

    def _origins(self) -> tuple[str, ...]:
        port = self.server.server_address[1]
        return tuple(f"{name}:{port}" for name in serve.LOCAL_NAMES)

    def addressed_to_this_machine(self) -> bool:
        # Stricter than serve.py: the port is part of it, as it is of the Origin below.
        return self.headers.get("Host", "").strip().lower() in self._origins()

    def _live_path(self) -> str | None:
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        return path if path == "/live" or path.startswith("/live/") else None

    def do_GET(self) -> None:
        path = self._live_path()
        if path is None:
            super().do_GET()
        elif not self.addressed_to_this_machine():
            self.plain(HTTPStatus.FORBIDDEN, "This server only answers on 127.0.0.1.")
        elif path == "/live/status":
            self.send_json(HTTPStatus.OK, self.live.status())
        elif path == "/live/feed":
            self.feed()
        elif path in POST_PATHS:
            self.send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Use POST."}, {"Allow": "POST"})
        else:
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})

    def do_HEAD(self) -> None:
        if self._live_path() is None:
            super().do_HEAD()
        else:
            self.plain(HTTPStatus.METHOD_NOT_ALLOWED, "Not for /live.", {"Allow": "GET, POST"}, send_body=False)

    def do_POST(self) -> None:
        path = self._live_path()
        if not self.addressed_to_this_machine():
            self.plain(HTTPStatus.FORBIDDEN, "This server only answers on 127.0.0.1.")
            return
        if path is None:
            self.refuse_method()
            return
        if path in GET_PATHS:
            self.send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Use GET."}, {"Allow": "GET"})
            return
        if path not in POST_PATHS:
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return
        if self.headers.get("Origin", "").strip() not in tuple(f"http://{origin}" for origin in self._origins()):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "Only the page of this server may post here (Origin)."})
            return
        if self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json":
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "The body must be JSON (Content-Type: application/json)."})
            return
        body = self.read_json()
        if body is None:
            return
        try:
            if path == "/live/start":
                self.send_json(HTTPStatus.OK, self.live.start())
            elif path == "/live/stop":
                self.send_json(HTTPStatus.OK, self.live.stop())
            else:
                if not isinstance(body, dict) or set(body) != {"event_ids"}:
                    raise BadRequest('The body must be {"event_ids": [...]}.')
                self.send_json(HTTPStatus.ACCEPTED, self.live.ask(body["event_ids"]))
        except BadRequest as error:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(error)})
        except Conflict as error:
            self.send_json(HTTPStatus.CONFLICT, {"error": str(error), **self.live.status()})

    def read_json(self):
        """The parsed body ({} when empty), or None after an error reply."""
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if length < 0:
            self.send_json(HTTPStatus.LENGTH_REQUIRED, {"error": "Content-Length is needed."})
            return None
        if length > MAX_BODY_BYTES:
            self.close_connection = True
            if length <= DRAIN_BYTES:
                self.rfile.read(length)
            self.send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": f"The body may have {MAX_BODY_BYTES} bytes at most."})
            return None
        raw = self.rfile.read(length) if length else b""
        if not raw.strip():
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "The body is not valid JSON."})
            return None

    def send_json(self, status: HTTPStatus, body, headers: dict | None = None) -> None:
        self.reply(status, "application/json; charset=utf-8", (json.dumps(body) + "\n").encode("utf-8"), headers)

    def feed(self) -> None:
        subscriber = self.live.subscribe()
        self.close_connection = True
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            while True:
                try:
                    item = subscriber.get(timeout=self.live.heartbeat_s)
                except queue.Empty:
                    self.wfile.write(b": heartbeat\n\n")
                    self.wfile.flush()
                    continue
                if item is None:
                    break
                name, data = item
                self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode("utf-8"))
                self.wfile.flush()
        except OSError:  # the page went away
            pass
        finally:
            self.live.unsubscribe(subscriber)


def make_live_server(live_run: LiveRun, *, root: Path | str, port: int = DEFAULT_PORT):
    """serve.py's server with the live handler, on 127.0.0.1 only."""
    return serve.make_server(root, port, handler=LiveHandler, live=live_run)


# --- the command --------------------------------------------------------------------


def add_arguments(command) -> None:
    command.add_argument(
        "--models", required=True, help="up to four lookouts, comma-separated: jev, gemini-flash, opus-5.5, sonnet-5.5, haiku-5.5, terra-medium, sol-6.2, fake:<profile>"
    )
    command.add_argument("--budget", type=float, help="the most this server may spend, in USD at list price; needed for live models")
    command.add_argument("--env-file", help=f"env file with the keys (default {run.DEFAULT_ENV_FILE}); read only for live lookouts")
    command.add_argument("--scenario", default=run.DEFAULT_SCENARIO, help=f"scenario file in scenarios/ (default {run.DEFAULT_SCENARIO})")
    command.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"port on 127.0.0.1 (default {DEFAULT_PORT})")
    command.add_argument(
        "--timeout", type=float, default=DEFAULT_TIMEOUT_S, help=f"seconds one live call may take, retry included (default {DEFAULT_TIMEOUT_S:g})"
    )


def serve_until_interrupted(httpd, live_run: LiveRun, say) -> None:
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        say()
        say("Stopping. Calls still out are finished and written.")


def command(args) -> int:
    def say(text: str = "") -> None:
        print(text, flush=True)

    names = [name.strip() for name in args.models.split(",")]
    if not all(names) or len(set(names)) != len(names):
        raise Refused(f"--models needs lookout names separated by commas, each once; got {args.models!r}.")
    if len(names) > MAX_LOOKOUTS:
        raise Refused(f"The board has four castles: --models takes four lookouts at most, got {len(names)}.")
    models = [name for name in names if name not in FAKE_NAMES]
    budget = args.budget
    if budget is not None and not (math.isfinite(budget) and budget > 0):
        raise Refused(f"--budget needs an amount in USD above 0; got {budget}.")
    if models and budget is None:
        raise Refused(f"--budget is needed: {', '.join(models)} would be called at the provider's expense. Give the most this server may spend, e.g. --budget 5.")
    if not (math.isfinite(args.timeout) and args.timeout > 0):
        raise Refused(f"--timeout needs a number of seconds above 0; got {args.timeout}.")
    if not 0 <= args.port <= 65535:
        raise Refused(f"--port needs a port number; got {args.port}.")
    if models:
        run.load_env(args.env_file or run.DEFAULT_ENV_FILE)

    root = Path(serve.ROOT)
    scenario = Path(args.scenario)
    try:
        events = load_scenario(scenario)
        sha = run.scenario_sha256(scenario)
    except (OSError, ValueError) as error:
        raise Refused(f"The scenario {scenario} cannot be read: {error}") from None
    if scenario.resolve().parent != (root / "scenarios").resolve():
        raise Refused(f"The scenario {scenario} is not in {root / 'scenarios'}/, so the page cannot fetch it. Put it in scenarios/.")
    scenario_file = scenario.resolve().relative_to(root.resolve()).as_posix()

    try:
        clients = live_clients(names)
    except ConfigError as error:
        raise Refused(str(error)) from None
    asked_v2 = [client.name for client in clients if getattr(client, "questions", "v1") == "v2"]
    if asked_v2:
        raise Refused(
            f"{', '.join(asked_v2)} is asked the version 2 questions, whose raw answers go into a sidecar file that "
            "the live server does not write. Record it with `python -m recorder run` instead."
        )
    unpriced = [client for client in clients if not client.fixture and not client.price.get("verified")]
    if unpriced:
        which = ", ".join(f"{client.name} (model id {client.model_id})" for client in unpriced)
        raise Refused(
            f"No verified list price for {which}. Without it no estimated spend can be printed and the budget "
            "cannot be kept, so the server was not started. Put the model's list price into recorder/prices.py."
        )

    live_run = LiveRun(clients, events, root=root, scenario_file=scenario_file, sha=sha, budget_usd=budget, timeout_s=args.timeout)
    plan = [Lookout(client, None, [], None, events) for client in clients]
    say(run.describe(scenario_file, sha, events, plan, None))
    say()
    if budget is not None:
        money = run._money
        per_event, likely, busiest = live_run.per_event_usd(), live_run.estimate_per_event_usd(), live_run.busiest_window()
        visitors = f"about {int(budget // likely):,} visitors" if likely > 0 else "every visitor"
        held = busiest * per_event
        say(
            f"Budget {money(budget)} for this server, a hard cap on what the providers can bill. Until a call answers it is "
            f"reckoned at its worst case: its whole request and its whole output cap, {money(per_event)} for one visitor to "
            "every lookout. Then it counts at what the provider reported; a call that timed out, or failed with no token "
            "count, stays at its worst case. A visitor that would pass the budget while calls are still out is held back "
            "(not asked; the run goes on); once what is spent leaves no room for one more, no more calls go out."
        )
        say(
            f"At the plan's estimate ({money(likely)} a visitor) the budget covers {visitors}. In the busiest "
            f"{args.timeout:g} s of the scenario {busiest} visitors can be out at once, which holds up to {money(held)} "
            "at the worst case"
            + ("; with a budget below that, visitors are held back in those moments." if budget < held else ".")
        )
    else:
        say("No budget: every lookout is a fixture, nothing is sent and nothing is spent.")
    say(f"Each live call times out after {args.timeout:g} s, its retry included; the map runs {args.timeout + DISPLAY_MARGIN_S:g} s behind the feed.")

    try:
        httpd = make_live_server(live_run, root=root, port=args.port)
    except OSError as error:
        live_run.close(wait_s=0)
        raise Refused(f"Could not listen on {serve.HOST}:{args.port}: {error}. Is serve.py or another live server running?") from None
    port = httpd.server_address[1]
    say(f"The Siege, live: http://{serve.HOST}:{port}/siege/  (Ctrl-C stops it; every run is saved under recordings/live/)")
    try:
        serve_until_interrupted(httpd, live_run, say)
    finally:
        live_run.close(wait_s=args.timeout + 5)
        httpd.server_close()
    return 0
