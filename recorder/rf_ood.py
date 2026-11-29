"""Does the Random Forest carry over to another application? Two runs on the siege requests.

1. Out of distribution: forests trained on CSIC 2010 (a Spanish food shop) are
   asked about the siege scenario (our kitchenware shop): k = 1, 2, 4, 8 per
   class with three seeds, and all labels, exactly as in `recorder.rf_csic`.
2. Same generator, shown only as the contrast: forests trained on
   `scenarios/siege-check-s2.jsonl` and asked about `scenarios/siege-v1.jsonl`.
   Both come from the same templates, so this measures fit to the generator,
   not detection.

Labels: the eight attack kinds are anomalous; ordinary visitors and the
festival are normal. Features are the request statistics of `rf_csic.features`;
the siege counts are not used.

    uv run python -m recorder.rf_ood
"""

from __future__ import annotations

import json
import random
from pathlib import Path

from recorder import csic
from recorder.kinds import KINDS
from recorder.rf_csic import features
from recorder.scenario import load_scenario

OUT = Path("data/csic2010/results/random-forest-ood-siege-v1.jsonl")


def label(truth: str) -> int:
    return 1 if truth in KINDS else 0


def forest_rows(train_normal, train_anomalous, test, condition, seed):
    from sklearn.ensemble import RandomForestClassifier

    model = RandomForestClassifier(n_estimators=100, random_state=seed, n_jobs=-1)
    model.fit([features(r) for r in train_normal + train_anomalous], [0] * len(train_normal) + [1] * len(train_anomalous))
    p = model.predict_proba([features(e.record) for e in test])[:, list(model.classes_).index(1)]
    return [
        {"event_id": e.id, "truth": e.truth, "attack": label(e.truth), "condition": condition, "seed": seed,
         "p_anomalous": float(q), "alarm": bool(q >= 0.5)}
        for e, q in zip(test, p)
    ]  # fmt: skip


def run(seeds=(1, 2, 3), ks=(1, 2, 4, 8)) -> list[dict]:
    test = load_scenario("scenarios/siege-v1.jsonl")
    rows = []
    # 1. trained on CSIC
    normal_pool, anomalous_pool = csic.load_file("normalTrafficTraining.txt"), csic.load_file(csic.ANOMALOUS_FILE)
    for seed in seeds:
        rng = random.Random(seed)
        n, a = rng.sample(normal_pool, max(ks)), rng.sample(anomalous_pool, max(ks))
        for k in ks:
            rows += forest_rows(n[:k], a[:k], test, f"csic k={k}", seed)
    rows += forest_rows(normal_pool, anomalous_pool, test, "csic all", 0)
    # 2. trained on the same generator (contrast only)
    other = load_scenario("scenarios/siege-check-s2.jsonl")
    s_normal = [e.record for e in other if not label(e.truth)]
    s_attack = [e.record for e in other if label(e.truth)]
    for seed in seeds:
        rng = random.Random(seed)
        n, a = rng.sample(s_normal, max(ks)), rng.sample(s_attack, max(ks))
        for k in ks:
            rows += forest_rows(n[:k], a[:k], test, f"same generator k={k}", seed)
    rows += forest_rows(s_normal, s_attack, test, "same generator all", 0)
    return rows


def main() -> int:
    rows = run()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("".join(json.dumps(r) + "\n" for r in rows))
    print(f"{len(rows)} decisions -> {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
