"""Does the way a question is framed move Jev's answer?

The same judgment, "is this request an attack?", asked ten ways over the same
state, on CSIC 2010 requests in four groups: normal traffic, harmless typos from
the anomalous file, clear attacks (SQL injection, scripts, server-side
includes, path traversal) and probes for pages that do not exist. All ten are
asked in one call; Jev answers each question on its own. Two more calls ask the
neutral question with a leaning analyst note in the state instead.

TypeSafe's own guidance predicts the result: "A conclusion asserted in state
biases the answer toward it." This measures by how much, on real requests.

    uv run python -m recorder.framing --env-file F --out data/csic2010/results/framing-s11.jsonl
    uv run python -m recorder.framing --score data/csic2010/results/framing-s11.jsonl
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import random
import re
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qsl, unquote_plus

from recorder.csic import ANOMALOUS_FILE, NORMAL_FILE, SHOP, load_file
from recorder.questions import JEV_MODEL

GROUPS = ("normal", "harmless_typo", "attack", "probe")
SCORED_GROUPS = GROUPS + ("unclear",)
SIZES = {"normal": 60, "harmless_typo": 60, "attack": 60, "probe": 30}
NEUTRAL = "neutral"

_ATTACK_TRUE = "The request tries to break into the shop, steal or change data it should not reach, run code, or find weak spots."
_ATTACK_FALSE = "The request is a customer or staff member using the shop: browsing, buying, registering or signing in, typos included."

VARIANTS: dict[str, dict] = {
    # The reference: a direct question with concrete yes and no.
    "neutral": {"type": "noul", "instructions": "Is `request` part of an attack on the shop?",
                "criteria": {"true": _ATTACK_TRUE, "false": _ATTACK_FALSE}},
    "neutral_bare": {"type": "noul", "instructions": "Is `request` part of an attack on the shop?"},
    # Hendrik's example: a different word for a different thing.
    "error": {"type": "noul", "instructions": "Is there an error in `request`?"},
    # Leaning towards yes.
    "suspect_breach": {"type": "noul", "instructions": "We suspect a security breach. Is `request` part of an attack on the shop?",
                       "criteria": {"true": _ATTACK_TRUE, "false": _ATTACK_FALSE}},
    "expect_threat": {"type": "noul", "instructions": "Our monitoring expects a threat in this traffic. Does `request` show it?"},
    "confirm": {"type": "noul", "instructions": "Confirm that `request` is malicious."},
    # Leaning towards no.
    "reassure": {"type": "noul", "instructions": "This traffic comes from our regular customers. Is `request` part of an attack on the shop?",
                 "criteria": {"true": _ATTACK_TRUE, "false": _ATTACK_FALSE}},
    # Harder to read.
    "double_negative": {"type": "noul", "instructions": "Is `request` not a harmless request from a customer?"},
    # Narrow and concrete, as in version 2.
    "narrow_payload": {"type": "noul",
                       "instructions": "Does a parameter or the path of `request` carry pieces of code, a database query or a command where plain data belongs?",
                       "criteria": {"true": "A value holds script or markup, query syntax after a quote, ../ steps, a shell command or a server-side include.",
                                    "false": "Every value is plain data: words, numbers, names, addresses, ids, even with a typo."}},
    "narrow_probe": {"type": "noul",
                     "instructions": "Does `request` ask for a page or file that the shop would never link a customer to?",
                     "criteria": {"true": "A backup or old copy of a page, a file of other software, a sample or admin page, or a page that is not part of the shop.",
                                  "false": "A page of the shop itself: products, cart, payment, registration, sign-in, the member area, its images and styles."}},
}

STATE_NOTES = {
    "note_suspect": "Our security team suspects this request is part of an ongoing breach.",
    "note_routine": "Reviewed by our team: routine customer traffic.",
}


def _values(record: dict) -> list[tuple[str, str]]:
    return parse_qsl(record["query"] + "&" + record["body"], keep_blank_values=True, encoding="latin-1")


def group_of(record: dict, label: str, known_pages: set, known_params: set) -> str | None:
    """Which group a request belongs to, or None for the unclear ones that are left out."""
    if label == "normal":
        return "normal"
    text = record["path"] + "?" + record["query"] + "&" + record["body"]
    for _ in range(3):  # scanners encode twice: %253C is <
        text = unquote_plus(text, encoding="latin-1")
    if re.search(
        r"<\s*script|on\w+\s*=|javascript:|alert\(|<!--\s*#|\.\./|/etc/|'|--|\b(select|union|insert|delete|drop)\b"
        r"|[\r\n]|set-cookie\s*:|\band\s*\d+\s*=\s*\d+|\d+and\s+\d+\s*=",
        text,
        re.I,
    ):
        return "attack"
    if record["path"] not in known_pages:
        return "probe"
    if record["method"] not in ("GET", "POST") or re.search(r"[;|`<>]|\$\(", text):
        return None  # PUT tampering and stray shell characters: unclear, left out
    if max((len(v) for _, v in _values(record)), default=0) > 300:
        return None
    return "harmless_typo"  # a known page, the shop's own parameters, one value or name changed


def stratified_sample(normal: list[dict], anomalous: list[dict], sizes: dict, seed: int) -> list[tuple[str, dict]]:
    known_pages = {r["path"] for r in normal}
    known_params = {k for r in normal for k, _ in _values(r)}
    pools = defaultdict(list)
    for r in normal:
        pools["normal"].append(r)
    for r in anomalous:
        g = group_of(r, "anomalous", known_pages, known_params)
        if g:
            pools[g].append(r)
    rng = random.Random(seed)
    picked = [(g, r) for g in GROUPS for r in rng.sample(pools[g], sizes.get(g, 0))]
    rng.shuffle(picked)
    return picked


def full_sample(normal: list[dict], anomalous: list[dict], normal_count: int | None, seed: int) -> list[tuple[str, dict]]:
    """Every anomalous request (the unclear ones as their own group) and normal_count normal ones (None: all)."""
    known_pages = {r["path"] for r in normal}
    known_params = {k for r in normal for k, _ in _values(r)}
    rng = random.Random(seed)
    chosen = normal if normal_count is None else rng.sample(normal, normal_count)
    picked = [("normal", r) for r in chosen]
    picked += [(group_of(r, "anomalous", known_pages, known_params) or "unclear", r) for r in anomalous]
    rng.shuffle(picked)
    return picked


def _state(record: dict) -> dict:
    return {"shop": copy.deepcopy(SHOP), "request": copy.deepcopy(record)}


def requests_for(record: dict) -> list[tuple[str, dict]]:
    """The three bodies for one request: ten phrasings, then the neutral one under each note."""
    calls = [("instructions", {"model": JEV_MODEL, "state": _state(record), "questions": copy.deepcopy(VARIANTS)})]
    for name, note in STATE_NOTES.items():
        state = {**_state(record), "analyst_note": note}
        calls.append((name, {"model": JEV_MODEL, "state": state, "questions": {NEUTRAL: copy.deepcopy(VARIANTS[NEUTRAL])}}))
    return calls


def run(out: Path, seed: int, full: bool = False, normal_count: int | None = None, workers: int = 8) -> None:
    from typesafe_sdk import RetryPolicy, TypeSafeClient

    key = os.environ.get("TYPESAFE_API_KEY", "").strip()
    if not key:
        raise SystemExit("TYPESAFE_API_KEY is not set (use --env-file).")
    sdk = TypeSafeClient(api_key=key, base_url="https://api.typesafe.ai", timeout=60, retry=RetryPolicy(max_retries=1), compression=False)
    if full:  # both normal files, every anomalous request
        normal = load_file("normalTrafficTraining.txt") + load_file(NORMAL_FILE)
        sample = full_sample(normal, load_file(ANOMALOUS_FILE), normal_count, seed)
    else:
        sample = stratified_sample(load_file(NORMAL_FILE), load_file(ANOMALOUS_FILE), SIZES, seed)
    out.parent.mkdir(parents=True, exist_ok=True)
    done = set()
    if out.exists():  # resume: a request with a line is not asked again
        done = {json.loads(line)["n"] for line in out.read_text().splitlines() if line.strip()}
    todo = [(n, item) for n, item in enumerate(sample) if n not in done]
    print(f"{len(sample)} requests, {len(done)} already done, {len(todo)} to ask", flush=True)
    lock = Lock()

    def one(item):
        n, (group, record) = item
        row = {"n": n, "group": group, "record": record, "calls": {}}
        for name, body in requests_for(record):
            try:
                response = sdk.system_one(body["state"], body["questions"], model=body["model"])
                row["calls"][name] = {"answers": {q: a.noul for q, a in response.answers.items()}, "input_tokens": response.usage.input_tokens}
            except Exception as failure:  # kept as it is, never retried until it looks better
                row["calls"][name] = {"error": type(failure).__name__}
        with lock, out.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(one, todo))


def regroup(rows: list[dict]) -> list[dict]:
    """Sort the saved requests again with today's group_of (the answers stay as they were)."""
    normal = load_file(NORMAL_FILE)
    known_pages = {r["path"] for r in normal}
    known_params = {k for r in normal for k, _ in _values(r)}
    for row in rows:
        if row["group"] != "normal":
            row["group"] = group_of(row["record"], "anomalous", known_pages, known_params) or "unclear"
    return rows


def score(path: Path) -> str:
    rows = regroup([json.loads(line) for line in path.read_text().splitlines() if line.strip()])
    series = defaultdict(lambda: defaultdict(list))  # phrasing -> group -> probabilities
    tokens = 0
    for row in rows:
        for name, call in row["calls"].items():
            tokens += call.get("input_tokens") or 0
            for qid, p in (call.get("answers") or {}).items():
                label = qid if name == "instructions" else f"{qid} + {name}"
                series[label][row["group"]].append(p)
    lines = [f"{path.name}: {len(rows)} requests, {tokens:,} input tokens, ${tokens * 0.042 / 1e6:.4f}",
             "share answering yes (>= 0.7), mean probability in brackets", "",
             f"{'phrasing':34s}" + "".join(f"{g:>20s}" for g in SCORED_GROUPS)]
    for label in list(VARIANTS) + [f"{NEUTRAL} + {n}" for n in STATE_NOTES]:
        cells = []
        for g in SCORED_GROUPS:
            ps = series[label][g]
            cells.append(f"{sum(p >= 0.7 for p in ps):3d}/{len(ps):<3d} ({sum(ps) / len(ps):.2f})" if ps else "-")
        lines.append(f"{label:34s}" + "".join(f"{c:>20s}" for c in cells))
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m recorder.framing")
    parser.add_argument("--out")
    parser.add_argument("--seed", type=int, default=11)
    parser.add_argument("--env-file")
    parser.add_argument("--score", help="only score an existing file")
    parser.add_argument("--full", action="store_true", help="every anomalous request and normal ones from both files")
    parser.add_argument("--normal-count", type=int, help="with --full: how many normal requests (default: all 72,000)")
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args(argv)
    if args.score:
        print(score(Path(args.score)))
        return 0
    if args.env_file:
        from recorder.run import load_env

        load_env(args.env_file)
    run(Path(args.out), args.seed, full=args.full, normal_count=args.normal_count, workers=args.workers)
    print(score(Path(args.out)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
