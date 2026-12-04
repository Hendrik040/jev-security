"""Jev asked the version 2 questions (`recorder.questions_v2`): the lookout `jev-v2`.

Same SDK, same model, same price and the same one-retry rule as `JevClient`;
only the body differs: `questions_v2.jev_request(event)`. The answer line is
filled from the v2 truth table by the mapping in `recorder.v2_line`, so the
siege page's rules.js plays exactly what the truth table ordered. Every v2
value Jev gave is kept for the sidecar line (`sidecar_row`), which the recorder
writes beside the answer line.
"""

from __future__ import annotations

import threading

from recorder import questions_v2
from recorder.clients.base import Answer, Reply
from recorder.clients.jev import JevClient
from recorder.scenario import Event
from recorder.v2_line import line_judgment, sidecar_row

_VALUE_FIELDS = ("noul", "choice", "score")


class JevV2Client(JevClient):
    name = "jev-v2"
    questions = "v2"

    def __init__(self, api_key: str, **kwargs):
        super().__init__(api_key, **kwargs)
        self._said: dict[str, tuple[dict, dict | None]] = {}  # event id -> (values, probabilities)
        self._lock = threading.Lock()

    def _call(self, event: Event) -> Reply:
        response = self._ask_jev(questions_v2.jev_request(event))
        values, probabilities = {}, {}
        for qid, answer in response.answers.items():
            values[qid] = next((getattr(answer, f) for f in _VALUE_FIELDS if getattr(answer, f, None) is not None), None)
            probs = getattr(answer, "probabilities", None)
            if probs is not None:
                probabilities[qid] = dict(probs)
        with self._lock:
            self._said[event.id] = (values, probabilities or None)
        judgment = line_judgment(values, event.facts, event.record)
        return Reply(judgment, response.usage.input_tokens, response.usage.output_tokens)

    def sidecar_row(self, event: Event, answer: Answer) -> dict:
        """The sidecar line for the answer just given to `event`. The values are handed out once."""
        with self._lock:
            values, probabilities = self._said.pop(event.id, (None, None))
        return sidecar_row(event, values, probabilities, ok=answer.ok)
