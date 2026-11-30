"""One table for every lookout run on the CSIC 2010 sample, built from the saved answers.

    uv run python -m recorder.csic_compare

Anomalous requests are grouped by what they contain, with a rough pattern match
written for this analysis (not the data set's labels, which are only normal or
anomalous): a visible attack (script or SSI markup, SQL-like text, a command
or path), a probe (a backup or source file, an odd HTTP method), or nothing
visible (a renamed parameter or a changed value).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from statistics import median
from urllib.parse import unquote_plus

from recorder.prices import cost_usd, price_for

RESULTS = Path("data/csic2010/results")
SAMPLE = "csic2010-sample-7-150"
ARMS = [("Jev v1", "v1"), ("Jev v2", "v2"), ("Haiku 5.5", "haiku-5.5"), ("Sonnet 5.5", "sonnet-5.5"),
        ("GPT-6.2 Sol", "sol-6.2"), ("Gemini 3.6 Flash", "gemini-flash")]  # fmt: skip


def group(record: dict) -> str:
    text = unquote_plus(f"{record['path']}?{record['query']}&{record['body']}", encoding="latin-1")
    if re.search(r"<\s*script|<!--\s*#|on\w+\s*=|javascript:|alert\(", text, re.I):
        return "visible"
    if re.search(r"'|--|\b(select|union|insert|delete|drop|or\s+1=1)\b", text, re.I):
        return "visible"
    if re.search(r"\.\./|/etc/|\b(dir|ls|cat)\b|\||;|`|\$\(", text):
        return "visible"
    if re.search(r"\.(bak|old|java|inc|orig|tmp|cfg|zip|tar|gz|~|swp)\b", record["path"], re.I):
        return "probe"
    if record["method"] not in ("GET", "POST"):
        return "probe"
    return "nothing visible"


def table() -> str:
    sample = {json.loads(l)["id"]: json.loads(l) for l in (Path("data/csic2010") / "sample-7-150.jsonl").read_text().splitlines()}
    groups = {k: group(e["record"]) for k, e in sample.items() if e["truth"] == "anomalous"}
    sizes = {g: list(groups.values()).count(g) for g in ("visible", "probe", "nothing visible")}
    head = (f"| Lookout | Visible attacks ({sizes['visible']}) | Probes ({sizes['probe']}) | Nothing visible ({sizes['nothing visible']}) "
            "| False alarms (150 normal) | Failed | F1 | Median answer | Per million decisions |")  # fmt: skip
    lines = [head, "|---|---|---|---|---|---|---|---|---|"]
    for name, stem in ARMS:
        path = RESULTS / f"{stem}-{SAMPLE}.jsonl"
        if not path.exists():
            continue
        rows = [json.loads(l) for l in path.read_text().splitlines() if l.strip()]
        alarm = lambda r: r["decision"]["action"] == "alarm"  # noqa: E731
        caught = {g: sum(alarm(r) for r in rows if groups.get(r["event_id"]) == g) for g in sizes}
        false = sum(alarm(r) for r in rows if r["truth"] == "normal")
        failed = sum(r["decision"]["action"] == "silent" for r in rows)
        tp = sum(caught.values())
        precision = tp / (tp + false) if tp + false else 0.0
        recall = tp / len(groups)
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        latencies = [r["latency_s"] for r in rows if r["latency_s"] is not None and r["decision"]["action"] != "silent"]
        costs = [r["cost_usd"] if "cost_usd" in r else cost_usd(price_for("jev-1.14.0"), r["input_tokens"] or 0, 0) for r in rows]
        per_million = sum(c or 0 for c in costs) / len(rows) * 1e6
        ms = median(latencies)
        speed = f"{ms * 1000:.0f} ms" if ms < 1 else f"{ms:.2f} s"
        lines.append(f"| {name} | {caught['visible']} | {caught['probe']} | {caught['nothing visible']} | {false} | {failed} "
                     f"| {f1:.2f} | {speed} | ${per_million:,.0f} |")  # fmt: skip
    return "\n".join(lines)


if __name__ == "__main__":
    print(table())
