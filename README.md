# The Siege

Four castles face the same attack waves. Each castle's lookout is a different
model: Jev, Gemini Flash, Claude Opus 5.5 and OpenAI's Terra. The lookout
answers three typed questions about every visitor, plain code turns the answers
into orders, and a browser page replays what each model really answered, how
long it took and what it cost.

Two parts, joined by files:

- `recorder/` (Python) sends a scenario of labelled events to each model and
  writes one recording per model.
- `siege/` (plain ES modules, no build step) loads a scenario and its
  recordings and plays the round on one canvas.

Design: `docs/superpowers/specs/2026-11-27-siege-design.md`.

## The test set is ours, and it is not a benchmark

`scenarios/siege-v1.jsonl` holds 200 events in five waves: 116 ordinary
requests, 12 from a sale crowd, and 9 for each of eight attack kinds. Every
request text was written by hand for this demo. It is small, it was made by the
people showing the demo, and it has not been checked against real traffic. It
shows how the lookouts behave on these events; it does not rank the models.

Each line is one event:

```json
{"id": "e0001", "wave": 1, "t": 0.478, "truth": "benign", "record": {...}, "facts": {...}}
```

`record` is what a monitor beside the traffic would see of one request
(`method, path, query, headers, source_ip, body`). `facts` are five counts that
code makes from the whole traffic stream, so that no model has to count:
`requests_from_source_10s`, `failed_logins_60s`, `session_origin_changed`,
`site_requests_10s`, `distinct_sources_10s`. `truth` is the label and is never
sent to a model.

All addresses are from the documentation ranges and all hosts are
`example.com`, `example.net` or `example.org`.

## Run

Needs [uv](https://docs.astral.sh/uv/) and Python 3.11.

```sh
uv run pytest -q                 # Python tests
uv run python -m recorder.scenario --seed 1 --out scenarios/siege-v1.jsonl   # rebuild the scenario
```

The same seed always gives the same file; a test compares the committed
scenario with a fresh build.

## Keys

Recording a live round needs four API keys. Copy `.env.example` to `.env` and
fill it in. `.env` is git-ignored and must never be printed, logged or
committed. Nothing in this repo sends a paid request without first printing the
planned request count and estimated spend and getting a typed `yes`.
