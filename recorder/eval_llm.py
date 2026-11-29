"""Ask one language-model lookout the version 1 questions over a held-out sample, keep every answer, score it.

    uv run python -m recorder.eval_llm --lookout gemini-flash --events data/csic2010/sample-7-150.jsonl \\
        --env-file ../other/.env --out data/csic2010/results/gemini-flash-csic2010-sample-7-150.jsonl

The lookout is built exactly as for a recording (`recorder.clients.make_client`),
so model, settings and structured output are the recorded ones. The shop in the
state is the sample's own shop (`recorder.csic.SHOP`), set for the duration of
the run. The decision is version 1's code path (`eval_jev.decide_v1`, the same
as siege/src/rules.js). A file that already has lines is resumed.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import median
from threading import Lock

from recorder import csic
from recorder import questions as v1
from recorder.clients import make_client
from recorder.eval_jev import decide_v1
from recorder.run import load_env


def run(lookout: str, events_file: str, out: Path, workers: int = 8) -> None:
    client = make_client(lookout)
    events = csic.load_events(events_file)
    done = set()
    if out.exists():
        done = {json.loads(line)["event_id"] for line in out.read_text().splitlines() if line.strip()}
    todo = [event for event in events if event.id not in done]
    out.parent.mkdir(parents=True, exist_ok=True)
    lock = Lock()
    original = v1.SHOP
    v1.SHOP = csic.SHOP  # the state names the sample's shop; restored below
    try:

        def one(event):
            answer = client.ask(event)
            values = answer.to_json() if answer.ok else None
            row = {
                "event_id": event.id, "truth": event.truth, "lookout": lookout, "model": client.model_id,
                "answer": answer.to_json(), "decision": decide_v1(values),
                "input_tokens": answer.input_tokens, "output_tokens": answer.output_tokens,
                "cost_usd": answer.cost_usd, "latency_s": answer.latency_s,
            }  # fmt: skip
            with lock, out.open("a", encoding="utf-8") as file:
                file.write(json.dumps(row) + "\n")

        with ThreadPoolExecutor(max_workers=workers) as pool:
            list(pool.map(one, todo))
    finally:
        v1.SHOP = original


def score(path: Path) -> str:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    per: dict[str, Counter] = defaultdict(Counter)
    errors = Counter(row["answer"]["error"] for row in rows if not row["answer"]["ok"])
    for row in rows:
        per[row["truth"]][row["decision"]["action"]] += 1
    cost = sum(row["cost_usd"] or 0 for row in rows)
    latencies = [row["latency_s"] for row in rows if row["answer"]["ok"]]
    lines = [
        f"{path.name}: {len(rows)} events, ${cost:.4f}, median answer {median(latencies):.2f} s"
        + (f", failed: {dict(errors)}" if errors else "")
    ]
    for truth in ("anomalous", "normal"):
        counts = per.get(truth, Counter())
        lines.append(f"  {truth:10s} n={sum(counts.values())}: " + ", ".join(f"{a} {counts[a]}" for a in ("alarm", "unsure", "pass", "silent") if counts[a]))
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m recorder.eval_llm")
    parser.add_argument("--lookout", required=True)
    parser.add_argument("--events", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--env-file")
    parser.add_argument("--score", action="store_true")
    args = parser.parse_args(argv)
    out = Path(args.out)
    if not args.score:
        if args.env_file:
            load_env(args.env_file)
        run(args.lookout, args.events, out)
    print(score(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
