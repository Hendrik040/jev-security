"""The lookout clients: one Answer type, checked answers, honest failures.

No test here touches the network or needs a key. The four real clients run
their real SDK against an in-process `httpx2.MockTransport`, so the request
each SDK would send is checked too.
"""

from __future__ import annotations

import dataclasses
import json
import math
import random
import statistics

import httpx2
import pytest

from recorder.clients import CLIENT_NAMES, FAKE_NAMES, make_client
from recorder.clients.base import (
    ANSWER_KEYS,
    MAX_RETRY_WAIT_S,
    Answer,
    CallFailed,
    ConfigError,
    LookoutClient,
    Reply,
    check_judgment,
)
from recorder.clients.fake import FakeClient
from recorder.kinds import KINDS, NON_ATTACKS
from recorder.prices import PRICES, cost_usd, price_for
from recorder.questions import KIND_OPTIONS, LLM_SCHEMA, LLM_SYSTEM, OPTION_KINDS, jev_request, llm_prompt
from recorder.scenario import load_scenario

EVENTS = load_scenario("scenarios/siege-v1.jsonl")
EVENT = EVENTS[0]
KEY = "sk-test-not-a-real-key-0123456789abcdef"
KEY_VARS = ("TYPESAFE_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY")
GOOD = {"any_attack": 0.93, "hostile": 0.88, "kind": "password_guessing", "severity": 3}


@pytest.fixture(autouse=True)
def no_keys_in_the_environment(monkeypatch):
    elsewhere = ("TYPESAFE_BASE_URL", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "OPENAI_BASE_URL", "GOOGLE_GEMINI_BASE_URL")
    for name in (*KEY_VARS, *elsewhere, "SIEGE_GEMINI_MODEL", "SIEGE_TERRA_MODEL"):
        monkeypatch.delenv(name, raising=False)


class Clock:
    """A clock that moves only when a stubbed call says so."""

    def __init__(self):
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


# --- a stubbed HTTP layer for each provider -------------------------------------


class Rig:
    """One provider behind a mock transport. `script` is a list of responses or
    exceptions, played in order; the last one repeats."""

    name = ""
    model_id = ""
    whole_severity = True  # a language model answers severity as a whole number

    def __init__(self, script, seconds_per_call: float = 0.5):
        self.script = list(script)
        self.requests: list[httpx2.Request] = []
        self.slept: list[float] = []
        self.clock = Clock()
        self.seconds_per_call = seconds_per_call
        self.client = self.build(httpx2.MockTransport(self._handle))

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        self.clock.now += self.seconds_per_call
        step = self.script[min(len(self.requests), len(self.script)) - 1]
        if isinstance(step, Exception):
            raise step
        return step

    def kwargs(self, transport):
        return {"transport": transport, "sleep": self.slept.append, "clock": self.clock}

    def body(self, index: int = -1) -> dict:
        return json.loads(self.requests[index].content)

    def build(self, transport):
        raise NotImplementedError

    @classmethod
    def ok(cls, judgment: dict, input_tokens: int = 1800, output_tokens: int = 150) -> httpx2.Response:
        raise NotImplementedError


class JevRig(Rig):
    name = "jev"
    model_id = "jev-1.14.0"
    whole_severity = False

    def build(self, transport):
        from recorder.clients.jev import JevClient

        return JevClient(KEY, **self.kwargs(transport))

    @classmethod
    def ok(cls, judgment, input_tokens=1800, output_tokens=150):
        rest = (1 - 0.8) / (len(OPTION_KINDS) - 1)
        probabilities = {option: 0.8 if option == judgment["kind"] else rest for option in OPTION_KINDS}
        probabilities.setdefault(judgment["kind"], 0.8)
        probabilities.update(judgment.get("kind_probs", {}))
        levels = {str(level): 0.2 for level in range(5)}
        return httpx2.Response(
            200,
            json={
                "model": "jev-1.14.0",
                "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens},
                "answers": {
                    "any_attack": {"type": "noul", "noul": float(judgment["any_attack"])},
                    "hostile": {"type": "noul", "noul": float(judgment["hostile"])},
                    "kind": {
                        "type": "choice",
                        "choice": judgment["kind"],
                        "confidence": 0.77,
                        "probabilities": probabilities,
                    },
                    "severity": {
                        "type": "score",
                        "score": float(judgment["severity"]),
                        "confidence": 0.6,
                        "legend": {level: f"level {level}" for level in levels},
                        "probabilities": levels,
                    },
                },
            },
        )


class OpusRig(Rig):
    name = "opus-5.5"
    model_id = "claude-opus-5-5"

    def build(self, transport):
        from recorder.clients.anthropic_client import OpusClient

        return OpusClient(KEY, **self.kwargs(transport))

    @classmethod
    def message(cls, text, input_tokens=1800, output_tokens=150, stop_reason="end_turn"):
        return httpx2.Response(
            200,
            json={
                "id": "msg_stub",
                "type": "message",
                "role": "assistant",
                "model": cls.model_id,
                "content": [{"type": "thinking", "thinking": "", "signature": "sig"}, {"type": "text", "text": text}],
                "stop_reason": stop_reason,
                "stop_sequence": None,
                "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens},
            },
        )

    @classmethod
    def ok(cls, judgment, input_tokens=1800, output_tokens=150):
        return cls.message(json.dumps(judgment), input_tokens, output_tokens)


class SonnetRig(OpusRig):
    name = "sonnet-5.5"
    model_id = "claude-sonnet-5-5"

    def build(self, transport):
        from recorder.clients.anthropic_client import SonnetClient

        return SonnetClient(KEY, **self.kwargs(transport))


class HaikuRig(OpusRig):
    name = "haiku-5.5"
    model_id = "claude-haiku-5-5"

    def build(self, transport):
        from recorder.clients.anthropic_client import HaikuClient

        return HaikuClient(KEY, **self.kwargs(transport))


class GeminiRig(Rig):
    name = "gemini-flash"
    model_id = "gemini-3.6-flash"

    def build(self, transport):
        from recorder.clients.gemini import GeminiClient

        return GeminiClient(KEY, self.model_id, **self.kwargs(transport))

    @classmethod
    def reply(cls, text, input_tokens=1800, output_tokens=150, thoughts=0, finish="STOP"):
        return httpx2.Response(
            200,
            json={
                "candidates": [{"content": {"role": "model", "parts": [{"text": text}]}, "finishReason": finish}],
                "usageMetadata": {
                    "promptTokenCount": input_tokens,
                    "candidatesTokenCount": output_tokens - thoughts,
                    "thoughtsTokenCount": thoughts,
                    "totalTokenCount": input_tokens + output_tokens,
                },
            },
        )

    @classmethod
    def ok(cls, judgment, input_tokens=1800, output_tokens=150):
        return cls.reply(json.dumps(judgment), input_tokens, output_tokens, thoughts=20)


class TerraRig(Rig):
    name = "terra-medium"
    model_id = "gpt-6.1-terra"

    def build(self, transport):
        from recorder.clients.openai_client import TerraClient

        return TerraClient(KEY, self.model_id, **self.kwargs(transport))

    @classmethod
    def response(cls, content, input_tokens=1800, output_tokens=150):
        return httpx2.Response(
            200,
            json={
                "id": "resp_stub",
                "object": "response",
                "created_at": 0,
                "status": "completed",
                "model": cls.model_id,
                "output": [
                    {"type": "reasoning", "id": "rs_stub", "summary": []},
                    {"type": "message", "id": "msg_stub", "role": "assistant", "status": "completed", "content": [content]},
                ],
                "parallel_tool_calls": True,
                "tool_choice": "auto",
                "tools": [],
                "usage": {
                    "input_tokens": input_tokens,
                    "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
                    "output_tokens": output_tokens,
                    "output_tokens_details": {"reasoning_tokens": 64},
                    "total_tokens": input_tokens + output_tokens,
                },
            },
        )

    @classmethod
    def ok(cls, judgment, input_tokens=1800, output_tokens=150):
        return cls.response({"type": "output_text", "text": json.dumps(judgment), "annotations": []}, input_tokens, output_tokens)


class SolRig(TerraRig):
    name = "sol-6.2"
    model_id = "gpt-6.2-sol"

    def build(self, transport):
        from recorder.clients.openai_client import SolClient

        return SolClient(KEY, **self.kwargs(transport))


RIGS = [JevRig, OpusRig, SonnetRig, HaikuRig, GeminiRig, TerraRig, SolRig]
LLM_RIGS = [OpusRig, SonnetRig, HaikuRig, GeminiRig, TerraRig, SolRig]
CLAUDE_RIGS = [OpusRig, SonnetRig, HaikuRig]
all_rigs = pytest.mark.parametrize("rig_type", RIGS, ids=lambda rig: rig.name)
llm_rigs = pytest.mark.parametrize("rig_type", LLM_RIGS, ids=lambda rig: rig.name)


def error_response(status: int, headers: dict | None = None, text: str = "upstream trouble") -> httpx2.Response:
    return httpx2.Response(status, headers=headers or {}, json={"error": {"type": "error", "message": text}})


def assert_failed(answer: Answer, error: str) -> None:
    assert answer.ok is False
    assert answer.error == error
    assert answer.any_attack is None and answer.hostile is None
    assert answer.kind is None and answer.kind_probs is None and answer.severity is None


# --- the Answer type ------------------------------------------------------------


def test_answer_json_line_has_exactly_the_agreed_fields_in_order():
    rig = OpusRig([OpusRig.ok(GOOD)])
    answer = rig.client.ask(EVENT)
    row = answer.to_json()
    assert tuple(row) == ANSWER_KEYS == (
        "event_id", "model", "ok", "error", "any_attack", "hostile", "kind", "kind_probs",
        "severity", "latency_s", "input_tokens", "output_tokens", "cost_usd",
    )  # fmt: skip
    assert Answer.from_json(json.loads(json.dumps(row))) == answer
    assert [f.name for f in dataclasses.fields(Answer)] == list(ANSWER_KEYS)


def test_answer_from_json_refuses_other_fields():
    row = FakeClient("steady").ask(EVENT).to_json()
    with pytest.raises(ValueError):
        Answer.from_json({**row, "truth": "benign"})
    row.pop("cost_usd")
    with pytest.raises(ValueError):
        Answer.from_json(row)


# --- checking what a model said (Review Focus 4) --------------------------------


def test_check_judgment_translates_the_option_name_to_the_castle_kind():
    checked = check_judgment(GOOD, whole_severity=True)
    assert checked == {"any_attack": 0.93, "hostile": 0.88, "kind": "knights", "kind_probs": None, "severity": 3.0}


def test_check_judgment_translates_probability_keys_too():
    probabilities = {option: 1 / 8 for option in OPTION_KINDS}
    checked = check_judgment({**GOOD, "severity": 2.87, "kind_probs": probabilities}, whole_severity=False)
    assert list(checked["kind_probs"]) == list(KINDS)
    assert checked["severity"] == 2.87


@pytest.mark.parametrize(
    "change",
    [
        {"kind": "dragon"},
        {"kind": "knights"},  # the castle name is not an option a model was offered
        {"kind": "benign"},
        {"kind": None},
        {"hostile": 1.4},
        {"hostile": -0.01},
        {"any_attack": 1.0000001},
        {"any_attack": "0.9"},
        {"hostile": True},
        {"hostile": math.nan},
        {"hostile": None},
        {"severity": 5},
        {"severity": -1},
        {"severity": 2.5},  # a language model must name one level
        {"severity": "3"},
        {"severity": math.inf},
        pytest.param({"hostile": 10**400}, id="hostile 10**400"),  # an integer no float can hold
        pytest.param({"any_attack": -(10**400)}, id="any_attack -10**400"),
        pytest.param({"severity": 10**400}, id="severity 10**400"),
        pytest.param({"kind_probs": {"password_guessing": 10**400}}, id="kind_probs 10**400"),
        {"kind_probs": {"dragon": 1.0}},
        {"kind_probs": {"password_guessing": 1.4}},
        {"kind_probs": [0.5, 0.5]},
    ],
    ids=str,
)
def test_check_judgment_refuses(change):
    assert check_judgment({**GOOD, **change}, whole_severity=True) is None


def test_check_judgment_refuses_missing_fields_and_non_objects():
    for field in GOOD:
        assert check_judgment({k: v for k, v in GOOD.items() if k != field}, whole_severity=True) is None
    for junk in (None, "yes", 3, [GOOD]):
        assert check_judgment(junk, whole_severity=True) is None


def test_check_judgment_accepts_a_fractional_score_only_from_a_score_question():
    assert check_judgment({**GOOD, "severity": 3.6}, whole_severity=False)["severity"] == 3.6
    assert check_judgment({**GOOD, "severity": 4.2}, whole_severity=False) is None
    assert check_judgment({**GOOD, "severity": 2.0}, whole_severity=True)["severity"] == 2.0


# --- the retry rule, on a scripted client ---------------------------------------


class Scripted(LookoutClient):
    name = "scripted"
    model_id = "scripted-1"

    def __init__(self, script, **kwargs):
        super().__init__(price_for("fixture-steady"), **kwargs)
        self.script = list(script)
        self.calls = 0

    def _call(self, event):
        self.calls += 1
        self._clock.now += 0.25
        step = self.script[min(self.calls, len(self.script)) - 1]
        if isinstance(step, Exception):
            raise step
        return step


def scripted(script):
    slept: list[float] = []
    return Scripted(script, sleep=slept.append, clock=Clock()), slept


def test_a_timeout_is_recorded_not_retried_and_keeps_its_latency():
    client, slept = scripted([CallFailed("timeout")])
    answer = client.ask(EVENT)
    assert_failed(answer, "timeout")
    assert answer.latency_s == 0.25
    assert (client.calls, slept) == (1, [])
    assert (answer.input_tokens, answer.output_tokens, answer.cost_usd) == (0, 0, 0.0)


def test_one_retry_on_429_honours_retry_after_and_times_only_the_answering_call():
    client, slept = scripted([CallFailed("http 429", status=429, retry_after=7.0), Reply(GOOD, 1000, 100)])
    answer = client.ask(EVENT)
    assert answer.ok and answer.kind == "knights"
    assert (client.calls, slept) == (2, [7.0])
    assert answer.latency_s == 0.25  # the wait and the refused call are not the model's speed


def test_a_second_failure_ends_the_event():
    client, slept = scripted([CallFailed("http 503", status=503)])
    answer = client.ask(EVENT)
    assert_failed(answer, "http 503")
    assert client.calls == 2 and len(slept) == 1 and slept[0] > 0


def test_retry_after_is_capped_and_client_errors_are_not_retried():
    client, slept = scripted([CallFailed("http 429", status=429, retry_after=3600.0), Reply(GOOD, 1000, 100)])
    assert client.ask(EVENT).ok
    assert slept == [MAX_RETRY_WAIT_S]
    client, slept = scripted([CallFailed("http 400", status=400), Reply(GOOD, 1000, 100)])
    assert_failed(client.ask(EVENT), "http 400")
    assert (client.calls, slept) == (1, [])


def test_an_unusable_reply_keeps_its_tokens_and_cost():
    client, _ = scripted([Reply({**GOOD, "kind": "dragon"}, 1000, 100)])
    answer = client.ask(EVENT)
    assert_failed(answer, "invalid answer")
    assert (answer.input_tokens, answer.output_tokens) == (1000, 100)
    assert answer.cost_usd == pytest.approx(cost_usd(price_for("fixture-steady"), 1000, 100))
    client, _ = scripted([Reply(None, 900, 12, error="refusal")])
    assert_failed(client.ask(EVENT), "refusal")


def test_anything_else_a_call_throws_is_a_failed_answer_not_a_crash():
    # An SDK or a strange reply can throw what no client foresaw. The run must go on.
    for error in (AttributeError("'str' object has no attribute 'usage'"), TypeError("x"), ValueError("x"), RuntimeError("x")):
        client, slept = scripted([error, Reply(GOOD, 1000, 100)])
        answer = client.ask(EVENT)
        assert_failed(answer, "api error")
        assert answer.latency_s == 0.25
        assert (client.calls, slept) == (1, [])  # not retried
        assert (answer.input_tokens, answer.output_tokens, answer.cost_usd) == (0, 0, 0.0)


def test_an_interrupt_is_not_swallowed_as_a_failed_answer():
    class Interrupted(Scripted):
        def _call(self, event):
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        Interrupted([], sleep=lambda wait: None, clock=Clock()).ask(EVENT)


# --- all four real clients against their stubbed HTTP layer ----------------------


@all_rigs
def test_a_good_reply_becomes_an_answer(rig_type):
    rig = rig_type([rig_type.ok(GOOD, input_tokens=2000, output_tokens=300)])
    answer = rig.client.ask(EVENT)
    assert answer.ok is True and answer.error is None
    assert (answer.event_id, answer.model) == (EVENT.id, rig.name)
    assert rig.client.name == rig.name and rig.client.model_id == rig.model_id and rig.client.fixture is False
    assert (answer.any_attack, answer.hostile, answer.kind, answer.severity) == (0.93, 0.88, "knights", 3.0)
    assert answer.latency_s == 0.5
    assert (answer.input_tokens, answer.output_tokens) == (2000, 300)
    assert len(rig.requests) == 1


@all_rigs
def test_cost_is_tokens_times_the_list_price(rig_type):
    rig = rig_type([rig_type.ok(GOOD, input_tokens=2000, output_tokens=300)])
    answer = rig.client.ask(EVENT)
    price = PRICES[rig.model_id]
    assert price["verified"] and rig.client.price == price
    assert answer.cost_usd == pytest.approx((2000 * price["input"] + 300 * price["output"]) / 1_000_000)
    assert answer.cost_usd > 0


@all_rigs
def test_a_timeout_gives_ok_false_with_latency(rig_type):
    rig = rig_type([httpx2.ReadTimeout("stub timeout")], seconds_per_call=4.0)
    answer = rig.client.ask(EVENT)
    assert_failed(answer, "timeout")
    assert answer.latency_s == 4.0
    assert len(rig.requests) == 1 and rig.slept == []


@all_rigs
def test_a_dropped_connection_is_recorded(rig_type):
    rig = rig_type([httpx2.ConnectError("stub refused")])
    assert_failed(rig.client.ask(EVENT), "connection error")
    assert len(rig.requests) == 1


@all_rigs
def test_a_kind_that_was_never_offered_is_an_invalid_answer(rig_type):
    rig = rig_type([rig_type.ok({**GOOD, "kind": "dragon"})])
    answer = rig.client.ask(EVENT)
    assert_failed(answer, "invalid answer")
    assert answer.input_tokens == 1800 and answer.cost_usd > 0  # the call was still paid for


@all_rigs
def test_a_probability_outside_0_to_1_is_an_invalid_answer(rig_type):
    rig = rig_type([rig_type.ok({**GOOD, "hostile": 1.4})])
    assert_failed(rig.client.ask(EVENT), "invalid answer")


@all_rigs
def test_rate_limit_then_answer_is_one_retry_after_the_asked_wait(rig_type):
    rig = rig_type([error_response(429, {"retry-after": "3"}), rig_type.ok(GOOD)])
    answer = rig.client.ask(EVENT)
    assert answer.ok
    assert len(rig.requests) == 2 and rig.slept == [3.0]
    assert answer.latency_s == 0.5


@all_rigs
def test_a_server_error_twice_is_ok_false_after_exactly_one_retry(rig_type):
    rig = rig_type([error_response(503)])
    answer = rig.client.ask(EVENT)
    assert_failed(answer, "http 503")
    assert len(rig.requests) == 2 and len(rig.slept) == 1


@all_rigs
def test_a_rejected_key_is_recorded_once_and_the_key_never_reaches_the_answer(rig_type):
    rig = rig_type([error_response(401, text=f"bad key {KEY}")])
    answer = rig.client.ask(EVENT)
    assert_failed(answer, "http 401")
    assert len(rig.requests) == 1
    for text in (repr(answer), json.dumps(answer.to_json()), repr(rig.client)):
        assert KEY not in text


@all_rigs
def test_the_key_is_not_in_a_good_answer_either(rig_type):
    rig = rig_type([rig_type.ok(GOOD)])
    answer = rig.client.ask(EVENT)
    assert KEY not in repr(answer) and KEY not in json.dumps(answer.to_json())
    assert KEY not in repr(rig.client) and KEY not in str(vars(rig.client).get("price"))


@llm_rigs
def test_text_that_is_not_the_asked_json_is_an_invalid_answer(rig_type):
    for judgment in ("I think this is fine.", [GOOD], {k: v for k, v in GOOD.items() if k != "severity"}):
        rig = rig_type([rig_type.ok(judgment)])
        assert_failed(rig.client.ask(EVENT), "invalid answer")


@llm_rigs
def test_a_number_no_float_can_hold_is_an_invalid_answer(rig_type):
    for field in ("any_attack", "hostile", "severity"):
        rig = rig_type([rig_type.ok({**GOOD, field: 10**400})])
        answer = rig.client.ask(EVENT)
        assert_failed(answer, "invalid answer")
        assert answer.input_tokens == 1800  # the call was still paid for


def not_the_providers_object() -> list:
    return [
        httpx2.Response(200, headers={"content-type": "text/html"}, text="<html>Sign in to the network</html>"),
        httpx2.Response(200, json={}),
        httpx2.Response(200, json=[1, 2, 3]),
        httpx2.Response(200, text=""),
        httpx2.DecodingError("stub: body is not what its encoding says"),
        httpx2.TooManyRedirects("stub: redirected for ever"),
    ]


@all_rigs
def test_a_reply_that_is_not_the_providers_object_is_a_failed_answer_not_a_crash(rig_type):
    for step in not_the_providers_object():
        rig = rig_type([step])
        answer = rig.client.ask(EVENT)  # must not raise
        assert answer.ok is False
        assert answer.error in ("api error", "invalid answer", "connection error")
        assert answer.any_attack is None and answer.hostile is None and answer.kind is None
        assert (answer.event_id, answer.model) == (EVENT.id, rig.name)
        assert len(rig.requests) == 1


@llm_rigs
def test_a_language_model_gets_the_questions_the_state_and_the_schema_and_no_probabilities(rig_type):
    rig = rig_type([rig_type.ok(GOOD)])
    answer = rig.client.ask(EVENT)
    assert answer.kind_probs is None
    sent = rig.requests[0].content.decode()
    assert "x-geo-country" in sent and "facts_guide" in sent  # the state went out
    assert "Which kind of attack" in sent and "password_guessing" in sent  # so did the questions and the schema
    for label in (EVENT.id, "truth", "wave"):
        assert label not in sent


# --- what each SDK is asked to send ---------------------------------------------


def test_jev_sends_exactly_the_body_from_questions_and_keeps_its_probabilities():
    rig = JevRig([JevRig.ok({**GOOD, "severity": 2.87})])
    answer = rig.client.ask(EVENT)
    request = rig.requests[0]
    assert (request.method, request.url.path) == ("POST", "/v1/systemone")
    assert rig.body() == jev_request(EVENT)
    assert rig.body()["model"] == "jev-1.14.0"
    assert answer.severity == 2.87
    assert list(answer.kind_probs) == list(KINDS)
    assert answer.kind_probs["knights"] == pytest.approx(0.8)
    assert sum(answer.kind_probs.values()) == pytest.approx(1.0)


def test_jev_probability_for_an_unknown_option_is_an_invalid_answer():
    rig = JevRig([JevRig.ok({**GOOD, "kind_probs": {"dragon": 0.1}})])
    assert_failed(rig.client.ask(EVENT), "invalid answer")


def test_jev_output_tokens_are_free():
    rig = JevRig([JevRig.ok(GOOD, input_tokens=1_000_000, output_tokens=1_000_000)])
    assert rig.client.ask(EVENT).cost_usd == pytest.approx(0.042)


@pytest.mark.parametrize("Rig_", CLAUDE_RIGS, ids=lambda r: r.name)
def test_claude_lookouts_are_called_with_api_defaults_and_the_schema(Rig_):
    rig = Rig_([Rig_.ok(GOOD)])
    answer = rig.client.ask(EVENT)
    assert answer.ok and answer.model == Rig_.name
    request, body = rig.requests[0], rig.body()
    assert request.url.path == "/v1/messages"
    assert body["model"] == Rig_.model_id
    assert body["system"] == LLM_SYSTEM
    assert body["messages"] == [{"role": "user", "content": llm_prompt(EVENT).user}]
    assert body["output_config"] == {"format": {"type": "json_schema", "schema": LLM_SCHEMA}}
    assert isinstance(body["max_tokens"], int)
    # API defaults: nothing that steers thinking, effort, sampling, caching or routing.
    assert set(body) == {"model", "max_tokens", "system", "messages", "output_config"}


@pytest.mark.parametrize("Rig_", CLAUDE_RIGS, ids=lambda r: r.name)
def test_claude_refusal_is_recorded_as_a_refusal(Rig_):
    rig = Rig_([Rig_.message("", stop_reason="refusal", output_tokens=4)])
    answer = rig.client.ask(EVENT)
    assert_failed(answer, "refusal")
    assert answer.input_tokens == 1800


def test_opus_overloaded_is_retried_like_any_5xx():
    rig = OpusRig([error_response(529), OpusRig.ok(GOOD)])
    assert rig.client.ask(EVENT).ok
    assert len(rig.requests) == 2


def test_gemini_asks_for_the_lowest_thinking_level_and_the_schema():
    rig = GeminiRig([GeminiRig.ok(GOOD)])
    rig.client.ask(EVENT)
    request, body = rig.requests[0], rig.body()
    assert request.url.path.endswith("/models/gemini-3.6-flash:generateContent")
    assert KEY not in str(request.url)
    assert body["systemInstruction"]["parts"][0]["text"] == LLM_SYSTEM
    assert body["contents"][0]["parts"][0]["text"] == llm_prompt(EVENT).user
    config = body["generationConfig"]
    assert config["responseMimeType"] == "application/json"
    assert config["responseJsonSchema"] == LLM_SCHEMA
    # The SDK passes this object through with its own field spelling (thinking_level); the API reads both.
    thinking = {key.replace("_", "").lower(): value for key, value in config["thinkingConfig"].items()}
    assert thinking == {"thinkinglevel": "MINIMAL"}
    assert set(config) == {"responseMimeType", "responseJsonSchema", "thinkingConfig"}


def test_gemini_thinking_tokens_are_billed_as_output():
    rig = GeminiRig([GeminiRig.reply(json.dumps(GOOD), input_tokens=1000, output_tokens=90, thoughts=40)])
    answer = rig.client.ask(EVENT)
    assert (answer.input_tokens, answer.output_tokens) == (1000, 90)


def test_gemini_blocked_reply_is_a_refusal():
    blocked = httpx2.Response(
        200,
        json={"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}, "usageMetadata": {"promptTokenCount": 1700}},
    )
    answer = GeminiRig([blocked]).client.ask(EVENT)
    assert_failed(answer, "refusal")
    assert answer.input_tokens == 1700
    stopped = GeminiRig.reply("", finish="SAFETY")
    assert_failed(GeminiRig([stopped]).client.ask(EVENT), "refusal")


def test_terra_is_asked_with_medium_effort_and_a_strict_schema():
    rig = TerraRig([TerraRig.ok(GOOD)])
    rig.client.ask(EVENT)
    request, body = rig.requests[0], rig.body()
    assert request.url.path == "/v1/responses"
    assert body["model"] == "gpt-6.1-terra"
    assert body["reasoning"] == {"effort": "medium"}
    assert body["instructions"] == LLM_SYSTEM
    assert body["input"] == llm_prompt(EVENT).user
    assert body["text"]["format"]["type"] == "json_schema"
    assert body["text"]["format"]["strict"] is True
    assert body["text"]["format"]["schema"] == LLM_SCHEMA
    assert body["store"] is False


def test_sol_is_gpt_6_2_sol_asked_like_terra():
    rig = SolRig([SolRig.ok(GOOD)])
    answer = rig.client.ask(EVENT)
    assert answer.ok and answer.model == "sol-6.2"
    body = rig.body()
    assert body["model"] == "gpt-6.2-sol"
    assert body["reasoning"] == {"effort": "medium"}
    assert body["text"]["format"]["strict"] is True
    assert rig.client.settings == {"reasoning_effort": "medium"}
    # Read from developers.openai.com/api/docs/pricing on 2026-11-29: standard tier, short context.
    price = PRICES["gpt-6.2-sol"]
    assert (price["input"], price["output"], price["verified"], price["date"]) == (2.0, 10.0, True, "2026-11-29")
    assert "272K" in price["note"]


def test_terra_refusal_is_recorded_as_a_refusal():
    rig = TerraRig([TerraRig.response({"type": "refusal", "refusal": "I can't help with that."})])
    assert_failed(rig.client.ask(EVENT), "refusal")


def test_terra_with_an_unpriced_model_id_records_no_cost():
    rig = TerraRig([TerraRig.ok(GOOD)])
    from recorder.clients.openai_client import TerraClient

    client = TerraClient(KEY, "gpt-9-terra-unlisted", **rig.kwargs(httpx2.MockTransport(rig._handle)))
    answer = client.ask(EVENT)
    assert answer.ok and answer.cost_usd is None
    assert client.price["verified"] is False and client.price["input"] is None


def test_each_client_says_which_call_settings_it_uses():
    # These go into meta.json, so a round shows how each lookout was asked.
    assert JevRig([JevRig.ok(GOOD)]).client.settings == {}
    for Rig_ in CLAUDE_RIGS:
        assert Rig_([Rig_.ok(GOOD)]).client.settings == {"max_tokens": 16000, "thinking": "API default", "effort": "API default"}
    assert GeminiRig([GeminiRig.ok(GOOD)]).client.settings == {"thinking_level": "MINIMAL"}
    assert TerraRig([TerraRig.ok(GOOD)]).client.settings == {"reasoning_effort": "medium"}
    assert FakeClient("steady").settings == {}
    # What is said is what is sent.
    opus = OpusRig([OpusRig.ok(GOOD)])
    opus.client.ask(EVENT)
    assert opus.body()["max_tokens"] == opus.client.settings["max_tokens"]
    terra = TerraRig([TerraRig.ok(GOOD)])
    terra.client.ask(EVENT)
    assert terra.body()["reasoning"] == {"effort": terra.client.settings["reasoning_effort"]}
    gemini = GeminiRig([GeminiRig.ok(GOOD)])
    gemini.client.ask(EVENT)
    assert list(gemini.body()["generationConfig"]["thinkingConfig"].values()) == [gemini.client.settings["thinking_level"]]


# --- prices ---------------------------------------------------------------------


def test_jev_price_is_input_only():
    assert (PRICES["jev-1.14.0"]["input"], PRICES["jev-1.14.0"]["output"]) == (0.042, 0.0)
    assert PRICES["jev-1.14.0"]["source"] == "https://docs.typesafe.ai/go/models.md"


def test_every_price_is_either_sourced_or_null():
    assert {"jev-1.14.0", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gemini-3.6-flash"} <= set(PRICES)
    for model_id, price in PRICES.items():
        assert {"input", "output", "source", "date", "verified", "fixture"} <= set(price), model_id
        if price["fixture"]:
            assert price["source"] is None and price["verified"] is False, model_id
            assert price["input"] > 0, model_id
        elif price["verified"]:
            assert price["source"].startswith("https://") and len(price["date"]) == 10, model_id
            assert price["input"] > 0 and price["output"] >= 0, model_id
        else:
            assert price["input"] is None and price["output"] is None, model_id


def test_an_unknown_model_has_no_price_and_no_cost():
    price = price_for("some-model-nobody-priced")
    assert price == {"input": None, "output": None, "source": None, "date": None, "verified": False, "fixture": False}
    assert cost_usd(price, 1000, 1000) is None
    assert cost_usd(PRICES["claude-opus-5-5"], None, 10) is None
    assert cost_usd(PRICES["claude-opus-5-5"], 1_000_000, 1_000_000) == pytest.approx(
        PRICES["claude-opus-5-5"]["input"] + PRICES["claude-opus-5-5"]["output"]
    )
    price["input"] = 1.0
    assert price_for("some-model-nobody-priced")["input"] is None  # a copy, not the table


def test_claude_prices_are_the_listed_ones():
    # Read from platform.claude.com/docs/en/about-claude/pricing on 2026-11-29.
    listed = {"claude-opus-5-5": (4.0, 20.0), "claude-sonnet-5-5": (2.0, 10.0), "claude-haiku-5-5": (0.10, 0.50)}
    for model_id, (input_usd, output_usd) in listed.items():
        price = PRICES[model_id]
        assert (price["input"], price["output"], price["verified"]) == (input_usd, output_usd, True), model_id
        assert price["source"] == "https://platform.claude.com/docs/en/about-claude/pricing"
    # Haiku 5.5 costs more above 100,000 prompt tokens; a lookout's prompt is far below that, and the entry says so.
    assert "100,000" in PRICES["claude-haiku-5-5"]["note"]


# --- the factory ----------------------------------------------------------------


def test_client_names():
    assert CLIENT_NAMES == ("jev", "jev-v2", "gemini-flash", "opus-5.5", "sonnet-5.5", "haiku-5.5", "terra-medium", "sol-6.2")
    assert FAKE_NAMES == ("fake:steady", "fake:slow", "fake:sloppy", "fake:pricey")
    with pytest.raises(ConfigError, match="fake:steady"):
        make_client("fake")
    with pytest.raises(ConfigError, match="dragon"):
        make_client("dragon")


def test_real_clients_are_built_from_the_environment_only(monkeypatch):
    for name in KEY_VARS:
        monkeypatch.setenv(name, KEY)
    monkeypatch.setenv("SIEGE_TERRA_MODEL", "gpt-6.1-terra")
    built = {name: make_client(name) for name in CLIENT_NAMES}
    assert {name: client.name for name, client in built.items()} == {name: name for name in CLIENT_NAMES}
    assert [client.model_id for client in built.values()] == [
        "jev-1.14.0", "jev-1.14.0", "gemini-3.6-flash", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6.1-terra", "gpt-6.2-sol",
    ]  # fmt: skip
    for client in built.values():
        assert client.fixture is False and KEY not in repr(client)


def test_gemini_model_id_comes_from_the_environment(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    monkeypatch.setenv("SIEGE_GEMINI_MODEL", "gemini-3.8-flash")
    assert make_client("gemini-flash").model_id == "gemini-3.8-flash"
    monkeypatch.setenv("SIEGE_GEMINI_MODEL", "  ")
    assert make_client("gemini-flash").model_id == "gemini-3.6-flash"


def test_terra_has_no_default_model(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", KEY)
    for value in (None, "", "   "):
        if value is not None:
            monkeypatch.setenv("SIEGE_TERRA_MODEL", value)
        with pytest.raises(ConfigError, match="SIEGE_TERRA_MODEL") as raised:
            make_client("terra-medium")
        assert KEY not in str(raised.value)


@pytest.mark.parametrize(
    "name, variable",
    [
        ("jev", "TYPESAFE_API_KEY"),
        ("gemini-flash", "GEMINI_API_KEY"),
        ("opus-5.5", "ANTHROPIC_API_KEY"),
        ("sonnet-5.5", "ANTHROPIC_API_KEY"),
        ("haiku-5.5", "ANTHROPIC_API_KEY"),
        ("terra-medium", "OPENAI_API_KEY"),
        ("sol-6.2", "OPENAI_API_KEY"),
    ],
)
def test_a_missing_key_is_named_before_anything_is_sent(monkeypatch, name, variable):
    monkeypatch.setenv("SIEGE_TERRA_MODEL", "gpt-6.1-terra")
    with pytest.raises(ConfigError, match=variable):
        make_client(name)


def test_a_missing_google_key_is_named_by_both_names_it_can_have():
    with pytest.raises(ConfigError) as raised:
        make_client("gemini-flash")
    assert "GOOGLE_API_KEY" in str(raised.value) and "GEMINI_API_KEY" in str(raised.value)
    assert ".env.example" in str(raised.value)


@pytest.mark.parametrize(
    "environment, used",
    [
        ({"GOOGLE_API_KEY": "google-name"}, "google-name"),
        ({"GEMINI_API_KEY": "gemini-name"}, "gemini-name"),
        ({"GOOGLE_API_KEY": "google-name", "GEMINI_API_KEY": "gemini-name"}, "gemini-name"),  # as load_env: GEMINI_API_KEY wins
        ({"GOOGLE_API_KEY": "google-name", "GEMINI_API_KEY": "  "}, "google-name"),
    ],
)
def test_the_google_key_is_taken_under_either_name(monkeypatch, environment, used):
    from recorder.clients import gemini

    built = []
    monkeypatch.setattr(gemini, "GeminiClient", lambda key, model_id: built.append((key, model_id)))
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    make_client("gemini-flash")
    assert built == [(used, "gemini-3.6-flash")]


# --- the four fixture lookouts --------------------------------------------------

PROFILES = {  # name: (latency s, price factor, share right)
    "steady": (0.3, 1, 0.90),
    "slow": (2.4, 20, 0.92),
    "sloppy": (0.3, 1, 0.70),
    "pricey": (1.0, 60, 0.95),
}


def run_fake(profile: str) -> list[Answer]:
    client = make_client(f"fake:{profile}")
    return [client.ask(event) for event in EVENTS]


def is_right(event, answer: Answer) -> bool:
    if not answer.ok:
        return False
    if event.truth in NON_ATTACKS:
        return answer.hostile < 0.3
    return answer.hostile >= 0.7 and answer.kind == event.truth


def test_fakes_need_no_key_and_are_marked_as_fixtures():
    for profile in PROFILES:
        client = make_client(f"fake:{profile}")
        assert isinstance(client, FakeClient)
        assert client.name == f"fixture-{profile}" and client.fixture is True
        assert client.model_id == f"fake:{profile}"  # one id each, so the page can tell their files apart
        assert client.price == PRICES[client.name] and client.price["fixture"] is True
        for real in ("jev", "gemini", "flash", "opus", "claude", "terra", "gpt", "openai"):
            assert real not in client.name and real not in client.model_id


def test_fakes_are_deterministic_and_leave_the_global_random_state_alone():
    random.seed(1234)
    before = random.getstate()
    first = {profile: run_fake(profile) for profile in PROFILES}
    assert random.getstate() == before
    random.seed(99)
    assert {profile: run_fake(profile) for profile in PROFILES} == first
    assert first["steady"] != first["sloppy"]
    # An answer depends on the event alone, not on what was asked before it.
    assert make_client("fake:steady").ask(EVENTS[57]) == first["steady"][57]


@pytest.mark.parametrize("profile", PROFILES)
def test_fake_answers_are_well_formed(profile):
    client = make_client(f"fake:{profile}")
    for event, answer in zip(EVENTS, run_fake(profile)):
        assert (answer.event_id, answer.model) == (event.id, client.name)
        assert tuple(answer.to_json()) == ANSWER_KEYS
        assert answer.latency_s > 0 and answer.input_tokens >= 0
        if not answer.ok:
            assert_failed(answer, answer.error)
            assert isinstance(answer.error, str) and answer.error
            continue
        assert 0 <= answer.any_attack <= 1 and 0 <= answer.hostile <= 1 and 0 <= answer.severity <= 4
        assert answer.kind in KINDS
        assert list(answer.kind_probs) == list(KINDS)
        assert all(0 <= p <= 1 for p in answer.kind_probs.values())
        assert sum(answer.kind_probs.values()) == pytest.approx(1.0, abs=0.01)
        assert max(answer.kind_probs, key=answer.kind_probs.get) == answer.kind
        assert answer.cost_usd == pytest.approx(cost_usd(client.price, answer.input_tokens, answer.output_tokens))


@pytest.mark.parametrize("profile", PROFILES)
def test_fake_profile_has_its_speed_and_accuracy(profile):
    latency, _, share_right = PROFILES[profile]
    answers = run_fake(profile)
    answered = [a for a in answers if a.ok]
    assert statistics.median(a.latency_s for a in answered) == pytest.approx(latency, rel=0.05)
    assert all(abs(a.latency_s - latency) <= 0.2 * latency for a in answered)
    right = sum(is_right(event, answer) for event, answer in zip(EVENTS, answers)) / len(EVENTS)
    assert right == pytest.approx(share_right, abs=0.015)  # on siege-v1; a silent call counts as not right
    assert len(answers) - len(answered) <= 0.03 * len(answers)


def test_fake_prices_are_1_20_1_and_60_times_the_cheap_one():
    costs = {profile: sum(a.cost_usd for a in run_fake(profile) if a.ok and a.input_tokens) for profile in PROFILES}
    looks = {profile: sum(1 for a in run_fake(profile) if a.ok) for profile in PROFILES}
    per_look = {profile: costs[profile] / looks[profile] for profile in PROFILES}
    for profile, (_, factor, _) in PROFILES.items():
        assert per_look[profile] / per_look["steady"] == pytest.approx(factor, rel=0.02)
        assert PRICES[f"fixture-{profile}"]["input"] == pytest.approx(factor * PRICES["fixture-steady"]["input"])
        assert PRICES[f"fixture-{profile}"]["output"] == pytest.approx(factor * PRICES["fixture-steady"]["output"])


def test_the_sloppy_fake_raises_many_more_false_alarms():
    def false_alarms(profile):
        return sum(
            1 for event, answer in zip(EVENTS, run_fake(profile))
            if event.truth in NON_ATTACKS and answer.ok and answer.hostile >= 0.7
        )  # fmt: skip

    assert false_alarms("sloppy") >= 3 * max(false_alarms("steady"), 1)
    assert false_alarms("sloppy") >= 20


def test_the_fixture_round_has_a_silent_lookout_to_show():
    assert any(not a.ok for a in run_fake("slow"))
    assert all(a.ok for profile in ("steady", "sloppy", "pricey") for a in run_fake(profile))


def test_fake_kinds_use_castle_ids_that_the_questions_know():
    assert set(KIND_OPTIONS) == set(KINDS)
    seen = {a.kind for profile in PROFILES for a in run_fake(profile) if a.ok}
    assert seen == set(KINDS)
