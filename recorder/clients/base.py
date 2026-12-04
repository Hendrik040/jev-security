"""One Answer type and one calling rule for every lookout.

A client asks one model about one event and returns an `Answer`. Whatever
happens on the way (timeout, refusal, a kind that was never offered, a
probability of 1.4, a reply that is not the provider's at all) ends as an
Answer with `ok: false` and a short `error`, never as a guess, never as a "no"
and never as an exception that would end the run. The siege page treats such an
answer as "lookout silent".

The calling rule is the same for all four providers and lives here, so their
SDKs' own retries are switched off:

- one call per event, cut off after `TIMEOUT_S`;
- one retry on HTTP 429 or 5xx, after the wait the server asked for;
- `latency_s` is the wall time of the call that produced the answer. Time spent
  waiting to retry is the recorder's rate limit, not the model's speed.

The live server (recorder/live.py) passes `ask(event, timeout_s=...)`: then the
whole call, the one retry and its wait included, has at most that many seconds.
A call still out when they are up ends as `error: "timeout"` and is not waited
for: it runs on in a thread of its own until the SDK's own `TIMEOUT_S`, and
whatever it brings back is dropped. A retry whose wait would not end before the
deadline is not made; the answer keeps the error that asked for it. The batch
recorder passes no timeout and keeps `TIMEOUT_S`.

`error` comes from a fixed list of words. Provider messages are never copied
into an Answer, so nothing from a request (a key, a header) can end up in a
recording.
"""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass
from typing import Callable, Protocol

from recorder.prices import cost_usd
from recorder.questions import OPTION_KINDS, SEVERITY_LEVELS
from recorder.scenario import Event

ANSWER_KEYS = (
    "event_id", "model", "ok", "error", "any_attack", "hostile", "kind", "kind_probs",
    "severity", "latency_s", "input_tokens", "output_tokens", "cost_usd",
)  # fmt: skip

TIMEOUT_S = 60.0  # one call; a lookout slower than this is no lookout
RETRY_WAIT_S = 1.0  # when the server names no wait
MAX_RETRY_WAIT_S = 30.0


class ConfigError(Exception):
    """A lookout cannot be set up: unknown name, missing key, missing model id."""


@dataclass
class Answer:
    event_id: str
    model: str  # the lookout's name, as in the recording's file name
    ok: bool
    error: str | None
    any_attack: float | None
    hostile: float | None
    kind: str | None  # a castle id from recorder.kinds.KINDS
    kind_probs: dict[str, float] | None  # only from a model that reports them
    severity: float | None
    latency_s: float
    input_tokens: int
    output_tokens: int
    cost_usd: float | None  # None when the cost is unknown: no verified price, or a reply without token counts

    def to_json(self) -> dict:
        return {key: getattr(self, key) for key in ANSWER_KEYS}

    @classmethod
    def from_json(cls, row: dict) -> "Answer":
        if set(row) != set(ANSWER_KEYS):
            raise ValueError(f"answer needs exactly the fields {ANSWER_KEYS}, got {sorted(row)}")
        return cls(**row)


class Client(Protocol):
    name: str  # lookout name: file name of the recording and `model` in every Answer
    model_id: str  # what the provider calls the model
    fixture: bool  # True for the made-up lookouts of the fixture round
    price: dict  # this model's entry from recorder.prices
    settings: dict  # how the model is called beyond the questions (thinking level, effort); goes into meta.json

    def ask(self, event: Event, timeout_s: float | None = None) -> Answer: ...


# --- checking what a model said --------------------------------------------------


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except OverflowError:  # an integer of hundreds of digits
        return None
    return number if math.isfinite(number) else None


def _probability(value) -> float | None:
    number = _number(value)
    return number if number is not None and 0 <= number <= 1 else None


def check_judgment(raw, *, whole_severity: bool) -> dict | None:
    """Check one model's four answers; return them with castle ids, or None if any is unusable.

    `raw` is what the model said: `any_attack` and `hostile` as probabilities,
    `kind` as one of the option names from `recorder.questions`, `severity` as a
    level from 0 to 4 (a whole number when `whole_severity`, else an expected
    score), and optionally `kind_probs` by option name.
    """
    if not isinstance(raw, dict):
        return None
    any_attack, hostile = _probability(raw.get("any_attack")), _probability(raw.get("hostile"))
    severity = _number(raw.get("severity"))
    kind = raw.get("kind")
    if any_attack is None or hostile is None or severity is None:
        return None
    if not 0 <= severity <= len(SEVERITY_LEVELS) - 1 or (whole_severity and severity != int(severity)):
        return None
    if not isinstance(kind, str) or kind not in OPTION_KINDS:
        return None
    probabilities = raw.get("kind_probs")
    if probabilities is not None:
        if not isinstance(probabilities, dict) or not set(probabilities) <= set(OPTION_KINDS):
            return None
        probabilities = {OPTION_KINDS[o]: _probability(probabilities[o]) for o in OPTION_KINDS if o in probabilities}
        if None in probabilities.values():
            return None
    return {
        "any_attack": any_attack,
        "hostile": hostile,
        "kind": OPTION_KINDS[kind],
        "kind_probs": probabilities,
        "severity": severity,
    }


# --- one call, one retry ---------------------------------------------------------


@dataclass
class Reply:
    """What a provider sent back for one call, before it is checked."""

    judgment: object  # the model's answer as parsed JSON; shape as in `check_judgment`
    input_tokens: int | None
    output_tokens: int | None
    error: str | None = None  # the provider answered, but not with a judgment (for example "refusal")


class CallFailed(Exception):
    """A call that brought no reply. `error` is the short word that goes into the Answer."""

    def __init__(self, error: str, *, status: int | None = None, retry_after: float | None = None):
        super().__init__(error)
        self.error = error
        self.status = status
        self.retry_after = retry_after

    @property
    def retryable(self) -> bool:
        return self.status is not None and (self.status == 429 or 500 <= self.status <= 599)


def http_failure(status: int, headers=None) -> CallFailed:
    """The failure for an HTTP error status, with the wait the server asked for, if any."""
    return CallFailed(f"http {status}", status=status, retry_after=_retry_after_s(headers))


def _retry_after_s(headers) -> float | None:
    for name, scale in (("retry-after-ms", 0.001), ("retry-after", 1.0)):
        try:
            wait = float(headers.get(name)) * scale
        except (AttributeError, TypeError, ValueError):
            continue
        if math.isfinite(wait) and wait >= 0:
            return wait
    return None


class _OutOfTime(Exception):
    """The live timeout ran out while a call was still out."""


class LookoutClient:
    """Base of the four real clients. A subclass makes one provider call in `_call`."""

    name = ""
    model_id = ""
    fixture = False
    settings: dict = {}  # a subclass names what it sets on the call; never changed in place
    whole_severity = True  # a language model names one level; Jev's score question returns an expected level
    questions = "v1"  # which question set the lookout is asked: "v1" (recorder.questions) or "v2" (questions_v2)

    def __init__(self, price: dict, *, sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.perf_counter):
        self.price = price
        self._sleep = sleep
        self._clock = clock

    def __repr__(self) -> str:
        return f"{type(self).__name__}(name={self.name!r}, model_id={self.model_id!r})"

    def _call(self, event: Event) -> Reply:
        """Ask the provider once. Raise `CallFailed` when no reply came back."""
        raise NotImplementedError

    def ask(self, event: Event, timeout_s: float | None = None) -> Answer:
        """One event's answer. With `timeout_s`, the whole call, retry included, ends within that time."""
        deadline = None if timeout_s is None else self._clock() + timeout_s
        retried = False
        while True:
            started = self._clock()
            try:
                reply = self._call(event) if deadline is None else self._call_before(event, deadline)
            except _OutOfTime:
                return self._answer(event, self._clock() - started, None, "timeout", 0, 0)
            except CallFailed as failure:
                latency = self._clock() - started
                if failure.retryable and not retried:
                    wait = min(RETRY_WAIT_S if failure.retry_after is None else failure.retry_after, MAX_RETRY_WAIT_S)
                    if deadline is None or self._clock() + wait < deadline:
                        retried = True
                        self._sleep(wait)
                        continue
                return self._answer(event, latency, None, failure.error, 0, 0)
            except Exception:
                # Whatever else an SDK throws, for example over a 200 reply that is a sign-in page and
                # not the provider's object. Its message is not copied: it may quote the request.
                return self._answer(event, self._clock() - started, None, "api error", 0, 0)
            latency = self._clock() - started
            judgment = None if reply.error else check_judgment(reply.judgment, whole_severity=self.whole_severity)
            error = reply.error or (None if judgment else "invalid answer")
            return self._answer(event, latency, judgment, error, reply.input_tokens, reply.output_tokens)

    def _call_before(self, event: Event, deadline: float) -> Reply:
        """`_call` in a thread of its own, waited for until `deadline` at most; then `_OutOfTime`."""
        remaining = deadline - self._clock()
        if remaining <= 0:
            raise _OutOfTime
        outcome: dict = {}

        def call() -> None:
            try:
                outcome["reply"] = self._call(event)
            except BaseException as error:  # handed to the waiting thread, which decides what it is
                outcome["error"] = error

        worker = threading.Thread(target=call, name=f"{self.name}-{event.id}", daemon=True)
        worker.start()
        worker.join(remaining)
        if worker.is_alive():
            raise _OutOfTime
        if "error" in outcome:
            raise outcome["error"]
        return outcome["reply"]

    def _answer(self, event, latency, judgment, error, input_tokens, output_tokens) -> Answer:
        judgment = judgment or dict.fromkeys(("any_attack", "hostile", "kind", "kind_probs", "severity"))
        return Answer(
            event_id=event.id,
            model=self.name,
            ok=error is None,
            error=error,
            **judgment,
            latency_s=round(latency, 3),
            input_tokens=input_tokens or 0,
            output_tokens=output_tokens or 0,
            cost_usd=cost_usd(self.price, input_tokens, output_tokens),
        )
