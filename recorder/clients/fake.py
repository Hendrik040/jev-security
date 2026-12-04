"""The four made-up lookouts of the fixture round. They are not models.

A fake reads the event's truth label, which no real lookout ever sees, and
answers right or wrong with fixed odds. Everything is drawn from a generator
seeded with the lookout's name and the event id: no wall clock, no global
random state, the same answer every time. The page shows these lookouts with
the badge "fixture, not a model".

    fixture-steady   0.3 s   cheap          about 90% right
    fixture-slow     2.4 s   20x the price  about 92% right, and now and then silent
    fixture-sloppy   0.3 s   cheap          about 70% right, most slips are false alarms
    fixture-pricey   1.0 s   60x the price  about 95% right

"Right" means: an attack is alarmed (hostile >= 0.7) with its own kind, a
harmless request is let through (hostile < 0.3).

For the batch recorder a fake answers at once. The live server builds it with
`sleep=time.sleep`: then it waits its latency before answering, so a rehearsal
looks like a live run and costs nothing. Its answer is the same either way.
Asked with `timeout_s` shorter than its latency, it waits that long and is a
timeout, as a real lookout would be.
"""

from __future__ import annotations

import json
import random
from dataclasses import dataclass
from typing import Callable

from recorder.clients.base import Answer
from recorder.kinds import KINDS
from recorder.prices import cost_usd, price_for
from recorder.questions import jev_request
from recorder.scenario import Event


@dataclass(frozen=True)
class Profile:
    latency_s: float
    right: float  # odds of a right call on one event; set so that the share on siege-v1 lands on the figure above
    alarm_when_wrong: float  # a wrong call on a harmless request: odds that it is a full alarm, else "unsure"
    silent: float = 0.0  # odds that the call fails


PROFILES: dict[str, Profile] = {
    "steady": Profile(latency_s=0.3, right=0.90, alarm_when_wrong=0.4),
    "slow": Profile(latency_s=2.4, right=0.93, alarm_when_wrong=0.4, silent=0.02),
    "sloppy": Profile(latency_s=0.3, right=0.71, alarm_when_wrong=0.9),
    "pricey": Profile(latency_s=1.0, right=0.94, alarm_when_wrong=0.4),
}

SEED = "siege-fixture-1"
SILENT_LATENCY_S = 10.0  # how long a fake "timeout" took
OUTPUT_TOKENS = 40

_LOW, _MIDDLE, _HIGH = (0.02, 0.27), (0.33, 0.67), (0.73, 0.98)  # hostile: pass, unsure, alarm
# The severity level a careful reader would give each kind (see SEVERITY_LEVELS).
_HARM = {"scouts": 1, "swarm": 2, "ram": 2, "knights": 3, "ladder_crew": 4, "archers": 3, "impostor": 3, "catapult": 4}
# The kind each one is most easily taken for.
_MIXED_UP = {
    "scouts": "ladder_crew", "swarm": "ram", "ram": "swarm", "knights": "ladder_crew",
    "ladder_crew": "archers", "archers": "ladder_crew", "impostor": "knights", "catapult": "ladder_crew",
}  # fmt: skip
assert tuple(_HARM) == tuple(_MIXED_UP) == KINDS


class FakeClient:
    fixture = True
    settings: dict = {}  # a fake calls nobody
    questions = "v1"

    def __init__(self, profile: str, *, sleep: Callable[[float], None] | None = None):
        self.profile = PROFILES[profile]
        self._sleep = sleep  # None: answer at once
        self.name = f"fixture-{profile}"
        # One id per fake, the name it is asked for by. Every line of its recording carries it, so the
        # page notices when two fixture files are swapped. The price is looked up by `name`.
        self.model_id = f"fake:{profile}"
        self.price = price_for(self.name)

    def __repr__(self) -> str:
        return f"FakeClient(name={self.name!r})"

    def ask(self, event: Event, timeout_s: float | None = None) -> Answer:
        answer = self._judge(event)
        if timeout_s is not None and answer.latency_s > timeout_s:
            answer = Answer(event.id, self.name, False, "timeout", None, None, None, None, None, timeout_s, 0, 0, 0.0)
        if self._sleep is not None:
            self._sleep(answer.latency_s)
        return answer

    def _judge(self, event: Event) -> Answer:
        profile = self.profile
        rng = random.Random(f"{SEED}:{self.name}:{event.id}")
        latency = round(profile.latency_s * rng.uniform(0.85, 1.15), 3)
        if rng.random() < profile.silent:
            return Answer(event.id, self.name, False, "timeout", None, None, None, None, None, SILENT_LATENCY_S, 0, 0, 0.0)

        right = rng.random() < profile.right
        if event.truth in KINDS:
            slip = None if right else rng.choices(("miss", "unsure", "mixed up"), weights=(40, 25, 35))[0]
            kind = _MIXED_UP[event.truth] if slip == "mixed up" else event.truth
            band = {"miss": _LOW, "unsure": _MIDDLE}.get(slip, _HIGH)
        else:
            alarm = rng.random() < profile.alarm_when_wrong
            kind = "swarm" if event.truth == "festival" else rng.choice(KINDS)
            band = _LOW if right else _HIGH if alarm else _MIDDLE

        hostile = round(rng.uniform(*band), 3)
        any_attack = round(min(1.0, max(0.0, hostile + rng.uniform(-0.05, 0.08))), 3)
        top = rng.uniform(0.55, 0.92) if band is _HIGH else rng.uniform(0.30, 0.50)
        weights = {other: rng.uniform(0.5, 1.5) for other in KINDS if other != kind}
        share = (1 - top) / sum(weights.values())
        kind_probs = {k: round(top if k == kind else weights[k] * share, 3) for k in KINDS}
        harm = {_HIGH: _HARM[kind], _MIDDLE: _HARM[kind] / 2, _LOW: 0.25}[band] + rng.uniform(-0.25, 0.25)
        severity = round(min(4.0, max(0.0, harm)), 2)

        input_tokens = len(json.dumps(jev_request(event))) // 4
        cost = cost_usd(self.price, input_tokens, OUTPUT_TOKENS)
        return Answer(
            event.id, self.name, True, None, any_attack, hostile, kind, kind_probs, severity,
            latency, input_tokens, OUTPUT_TOKENS, cost,
        )  # fmt: skip
