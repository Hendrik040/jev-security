"""Ask Jev one version of the questions over a whole scenario, keep every answer, score it.

    uv run python -m recorder.eval_jev --version v2 --scenario scenarios/siege-v1.jsonl \\
        --env-file ../other/.env --out experiments/jev-questions/v2-siege-v1.jsonl

Each line of --out is one event: {event_id, truth, version, request (the exact
body sent), answers (every answer with its probabilities), decision,
input_tokens, latency_s}. A file that already has lines is resumed, so a result
can always be rerun from its saved request. `--score` reads a finished file
and prints the table without calling anyone.

The key comes from the environment (or --env-file) and is never printed.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Lock

from recorder import questions as v1
from recorder import questions_v2 as v2
from recorder.kinds import KINDS
from recorder.prices import cost_usd, price_for
from recorder.run import load_env
from recorder.scenario import load_scenario

ATTACKS = set(KINDS)


def decide_v1(answers: dict | None) -> dict:
    """Version 1's code path, as siege/src/rules.js decide() runs it."""
    if not answers or not isinstance(answers.get("hostile"), (int, float)):
        return {"action": "silent", "kind": None, "rule": "no usable answer"}
    hostile, any_attack = answers["hostile"], answers.get("any_attack")
    forced = isinstance(any_attack, (int, float)) and any_attack < v1_unsure()
    if hostile >= 0.7 and not forced:
        return {"action": "alarm", "kind": v1.OPTION_KINDS.get(answers.get("kind")), "rule": "hostile >= 0.7"}
    if hostile >= v1_unsure():
        return {"action": "unsure", "kind": None, "rule": "hostile between 0.3 and 0.7"}
    return {"action": "pass", "kind": None, "rule": "hostile below 0.3"}


def v1_unsure() -> float:
    return 0.3


def _plain(answer) -> dict:
    """One SDK answer as plain JSON, every field the API returned."""
    if hasattr(answer, "model_dump"):
        return answer.model_dump(mode="json", exclude_none=True)
    return dict(answer)


def _ask(sdk, body: dict) -> tuple[dict, int, float]:
    start = time.monotonic()
    response = sdk.system_one(body["state"], body["questions"], model=body["model"])
    latency = time.monotonic() - start
    answers = {qid: _plain(answer) for qid, answer in response.answers.items()}
    return answers, response.usage.input_tokens, latency


def _values(answers: dict) -> dict:
    """Question id -> the value code reads: the noul, the chosen option, the score."""
    out = {}
    for qid, answer in answers.items():
        for field in ("noul", "choice", "score"):
            if field in answer:
                out[qid] = answer[field]
                break
    return out


def run(version: str, scenario: str, out: Path, workers: int = 8, events_file: str | None = None) -> None:
    import typesafe_sdk  # noqa: F401  (imported here so --score needs no SDK)
    from typesafe_sdk import RetryPolicy, TypeSafeClient

    key = os.environ.get("TYPESAFE_API_KEY", "").strip()
    if not key:
        raise SystemExit("TYPESAFE_API_KEY is not set (use --env-file).")
    sdk = TypeSafeClient(api_key=key, base_url="https://api.typesafe.ai", timeout=60, retry=RetryPolicy(max_retries=1), compression=False)
    shop = None
    if events_file:  # a held-out sample such as CSIC 2010: its own shop, labels normal/anomalous
        from recorder import csic

        events, shop = csic.load_events(events_file), csic.SHOP
    else:
        events = load_scenario(scenario)
    done = set()
    if out.exists():
        done = {json.loads(line)["event_id"] for line in out.read_text().splitlines() if line.strip()}
    todo = [event for event in events if event.id not in done]
    module = v1 if version == "v1" else v2
    out.parent.mkdir(parents=True, exist_ok=True)
    lock = Lock()

    def one(event):
        body = module.jev_request(event)
        if shop is not None:
            body["state"]["shop"] = copy.deepcopy(shop)
        try:
            answers, tokens, latency = _ask(sdk, body)
            error = None
        except Exception as failure:  # recorded, never retried until it looks better
            answers, tokens, latency, error = None, None, None, type(failure).__name__
        values = _values(answers) if answers else None
        decision = decide_v1(values) if version == "v1" else v2.decide(values, event.facts, event.record)
        row = {
            "event_id": event.id, "truth": event.truth, "version": version, "error": error,
            "request": body, "answers": answers, "values": values, "decision": decision,
            "input_tokens": tokens, "latency_s": latency,
        }  # fmt: skip
        with lock, out.open("a", encoding="utf-8") as file:
            file.write(json.dumps(row) + "\n")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(one, todo))


def score_binary(path: Path, rows: list[dict]) -> str:
    """For a set labelled only normal / anomalous: how often each class raised the alarm."""
    per: dict[str, Counter] = defaultdict(Counter)
    kinds: Counter = Counter()
    for row in rows:
        per[row["truth"]][row["decision"]["action"]] += 1
        if row["truth"] == "anomalous" and row["decision"]["action"] == "alarm":
            kinds[row["decision"]["kind"]] += 1
    tokens = sum(row["input_tokens"] or 0 for row in rows)
    cost = cost_usd(price_for(v1.JEV_MODEL), tokens, 0)
    lines = [f"{path.name}: {len(rows)} events, {tokens:,} input tokens, ${cost:.4f}"]
    for truth in ("anomalous", "normal"):
        counts = per.get(truth, Counter())
        total = sum(counts.values())
        lines.append(f"  {truth:10s} n={total}: " + ", ".join(f"{a} {counts[a]}" for a in ("alarm", "unsure", "pass", "silent") if counts[a]))
    lines.append(f"  kinds named on anomalous alarms: {dict(kinds.most_common())}")
    return "\n".join(lines)


def score(path: Path) -> str:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    if rows and {row["truth"] for row in rows} <= {"normal", "anomalous"}:
        return score_binary(path, rows)
    per_kind: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        decision, truth = row["decision"], row["truth"]
        action = decision["action"]
        if truth in ATTACKS:
            per_kind[truth]["right kind" if action == "alarm" and decision["kind"] == truth else
                            "wrong kind" if action == "alarm" else action] += 1  # fmt: skip
        else:
            per_kind[truth]["false alarm" if action == "alarm" else action] += 1
    tokens = sum(row["input_tokens"] or 0 for row in rows)
    cost = cost_usd(price_for(v1.JEV_MODEL), tokens, 0)
    lines = [f"{path.name}: {len(rows)} events, {tokens:,} input tokens, ${cost:.4f}"]
    for kind in list(KINDS) + ["benign", "festival"]:
        counts = per_kind.get(kind, Counter())
        lines.append(f"  {kind:12s} " + ", ".join(f"{name} {n}" for name, n in sorted(counts.items())))
    caught = sum(per_kind[k]["right kind"] for k in KINDS)
    false = sum(per_kind[k]["false alarm"] for k in ("benign", "festival"))
    lines.append(f"  attacks caught with the right kind: {caught} of {sum(sum(per_kind[k].values()) for k in KINDS)}; false alarms: {false}")
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m recorder.eval_jev")
    parser.add_argument("--version", choices=("v1", "v2"), required=True)
    parser.add_argument("--scenario", help="a siege scenario file")
    parser.add_argument("--events", help="a held-out sample written by recorder.csic (instead of --scenario)")
    parser.add_argument("--out", required=True)
    parser.add_argument("--env-file")
    parser.add_argument("--score", action="store_true", help="only score an existing file")
    args = parser.parse_args(argv)
    out = Path(args.out)
    if not args.score:
        if args.env_file:
            load_env(args.env_file)
        if not (args.scenario or args.events):
            raise SystemExit("give --scenario or --events")
        run(args.version, args.scenario, out, events_file=args.events)
    print(score(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
