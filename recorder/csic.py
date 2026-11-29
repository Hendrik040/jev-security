"""HTTP DATASET CSIC 2010 as lookout events: a held-out check nobody tuned on.

The data set (CSIC, Spanish National Research Council, 2010) holds full HTTP
requests to a Spanish online food shop ("tienda1"): 36,000 normal requests for
training, 36,000 for testing and 25,065 anomalous ones. The anomalous ones were
made with the scanners Paros and w3af, plus normal requests with typos put into
parameters; the mix is not known, and each request is labelled only normal or
anomalous. It has no per-source counts, so every event here gets the same
neutral counts and only what the request itself shows can be judged.

The files are not in the repo. Put them in data/csic2010/ (git-ignored), from
https://gitlab.fing.edu.uy/gsi/web-application-attacks-datasets (csic_2010).

    uv run python -m recorder.csic --per-class 150 --seed 7 --out data/csic2010/sample-7-150.jsonl
"""

from __future__ import annotations

import argparse
import json
import random
import re
from pathlib import Path
from urllib.parse import urlsplit

from recorder.scenario import Event

FOLDER = Path("data/csic2010")
NORMAL_FILE = "normalTrafficTest.txt"
ANOMALOUS_FILE = "anomalousTrafficTest.txt"

# The counts of an ordinary visitor on an ordinary day, the same for every event.
NEUTRAL_FACTS = {
    "requests_from_source_10s": 1,
    "failed_logins_60s": 0,
    "session_origin_changed": False,
    "site_requests_10s": 80,
    "distinct_sources_10s": 30,
}

# What the lookouts are told the shop is, instead of the kitchenware shop of the siege.
SHOP = {
    "about": (
        "An online shop in Spanish at localhost:8080/tienda1 that sells food and drink such as ham, cheese and wine. "
        "Customers browse products, add them to a cart, register, sign in, and pay."
    ),
    "edge": "The shop adds no headers of its own. Every header was sent by the visitor.",
}

_START = re.compile(r"^(GET|POST|PUT|DELETE|HEAD|OPTIONS|TRACE|PATCH) (\S+) HTTP/\d\.\d$")


def parse_requests(text: str) -> list[dict]:
    """Every request in one CSIC file, as a record of the siege format."""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    starts = [i for i, line in enumerate(lines) if _START.match(line)]
    records = []
    for n, start in enumerate(starts):
        chunk = lines[start : starts[n + 1] if n + 1 < len(starts) else len(lines)]
        method, url = _START.match(chunk[0]).groups()
        headers, i = {}, 1
        while i < len(chunk) and chunk[i].strip():
            name, _, value = chunk[i].partition(":")
            headers[name.strip()] = value.strip()
            i += 1
        body = "\n".join(line for line in chunk[i:] if line.strip()).strip()
        parts = urlsplit(url)
        records.append(
            {"method": method, "path": parts.path, "query": parts.query, "headers": headers, "source_ip": "", "body": body}
        )
    return records


def load_file(name: str, folder: Path = FOLDER) -> list[dict]:
    return parse_requests((folder / name).read_text(encoding="latin-1"))


def sample_events(normal: list[dict], anomalous: list[dict], per_class: int, seed: int) -> list[Event]:
    """per_class requests from each file, drawn with a fixed seed, shuffled together."""
    rng = random.Random(seed)
    picked = [("normal", r) for r in rng.sample(normal, per_class)] + [("anomalous", r) for r in rng.sample(anomalous, per_class)]
    rng.shuffle(picked)
    return [
        Event(id=f"c{n + 1:04d}", wave=1, t=float(n), truth=truth, record=record, facts=dict(NEUTRAL_FACTS))
        for n, (truth, record) in enumerate(picked)
    ]


def load_events(path: str | Path) -> list[Event]:
    """A sample written by main(). Labels are normal/anomalous, so load_scenario's checks do not apply."""
    return [Event(**json.loads(line)) for line in Path(path).read_text().splitlines() if line.strip()]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m recorder.csic")
    parser.add_argument("--per-class", type=int, default=150)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    events = sample_events(load_file(NORMAL_FILE), load_file(ANOMALOUS_FILE), args.per_class, args.seed)
    Path(args.out).write_text("".join(json.dumps(e.to_json()) + "\n" for e in events))
    print(f"{len(events)} events -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
