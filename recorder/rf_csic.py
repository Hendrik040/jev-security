"""The paper's low-data Random Forest, on the CSIC 2010 sample.

As in Jev-IDS (arXiv 2610.01079, Section 5.2): 100 trees, trained on k labelled
examples per class (k = 1, 2, 4, 8) with three seeds, smaller sets nested in
larger ones, plus one model trained on the whole labelled pool ("all"). A
request is called anomalous when the forest's probability is 0.5 or more.

Classes are CSIC's own: normal and anomalous. The training pool is
normalTrafficTraining.txt plus every anomalous request that is not in the test
sample, so no test request is ever trained on. Features are plain statistics of
the request text (lengths, character counts, method, file extension), with no
attack keywords written in by hand.

    uv run python -m recorder.rf_csic --events data/csic2010/sample-7-150.jsonl
"""

from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path
from urllib.parse import parse_qsl, unquote_plus

from recorder import csic

SPECIALS = "'\"<>;|()-%=&$`/.,!*#{}[]\\:+~@"
METHODS = ("GET", "POST", "PUT")
EXTENSIONS = ("jsp", "html", "htm", "gif", "jpg", "css", "js")


def features(record: dict) -> list[float]:
    """One request as numbers. Decoded once, as a server would read it."""
    raw = f"{record['path']}?{record['query']}&{record['body']}"
    text = unquote_plus(raw, encoding="latin-1")
    params = parse_qsl(record["query"], keep_blank_values=True) + parse_qsl(record["body"], keep_blank_values=True)
    values = [v for _, v in params]
    ext = record["path"].rsplit(".", 1)[-1].lower() if "." in record["path"].rsplit("/", 1)[-1] else ""
    row = [
        len(record["path"]), len(record["query"]), len(record["body"]), len(text),
        record["path"].count("/"), len(params), max((len(v) for v in values), default=0),
        sum(c.isdigit() for c in text), sum(c.isalpha() for c in text), sum(c.isupper() for c in text),
        sum(ord(c) > 127 for c in text), raw.count("%"),
    ]  # fmt: skip
    row += [text.count(c) for c in SPECIALS]
    row += [float(record["method"] == m) for m in METHODS] + [float(record["method"] not in METHODS)]
    row += [float(ext == e) for e in EXTENSIONS] + [float(ext not in EXTENSIONS and ext != "")]
    return [float(x) for x in row]


def _key(record: dict) -> str:
    return json.dumps(record, sort_keys=True)


def run(events_file: str, seeds=(1, 2, 3), ks=(1, 2, 4, 8)) -> list[dict]:
    from sklearn.ensemble import RandomForestClassifier

    test = csic.load_events(events_file)
    in_test = {_key(e.record) for e in test}
    normal_pool = csic.load_file("normalTrafficTraining.txt")
    anomalous_pool = [r for r in csic.load_file(csic.ANOMALOUS_FILE) if _key(r) not in in_test]
    x_test = [features(e.record) for e in test]

    def fit_and_score(normal, anomalous, condition, seed):
        model = RandomForestClassifier(n_estimators=100, random_state=seed, n_jobs=-1)
        model.fit([features(r) for r in normal + anomalous], [0] * len(normal) + [1] * len(anomalous))
        start = time.perf_counter()
        p = model.predict_proba(x_test)[:, list(model.classes_).index(1)]
        per_request_ms = (time.perf_counter() - start) * 1000 / len(test)
        return [
            {"event_id": e.id, "truth": e.truth, "condition": condition, "seed": seed, "p_anomalous": float(q),
             "decision": {"action": "alarm" if q >= 0.5 else "pass"}, "ms_per_request": per_request_ms}
            for e, q in zip(test, p)
        ]  # fmt: skip

    rows = []
    for seed in seeds:
        rng = random.Random(seed)
        normal_order, anomalous_order = rng.sample(normal_pool, max(ks)), rng.sample(anomalous_pool, max(ks))
        for k in ks:  # nested: the first k of one fixed order per seed
            rows += fit_and_score(normal_order[:k], anomalous_order[:k], f"k={k}", seed)
    rows += fit_and_score(normal_pool, anomalous_pool, "all", 0)
    return rows


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m recorder.rf_csic")
    parser.add_argument("--events", required=True)
    parser.add_argument("--out", default="data/csic2010/results/random-forest-csic2010-sample-7-150.jsonl")
    args = parser.parse_args(argv)
    rows = run(args.events)
    Path(args.out).write_text("".join(json.dumps(r) + "\n" for r in rows))
    print(f"{len(rows)} decisions -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
