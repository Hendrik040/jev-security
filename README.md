# The Siege

Four castles face the same attack waves. Each castle's lookout is a different
model: Jev, Gemini Flash, Claude Opus 5.5 and OpenAI's Terra. The lookout
answers four typed questions about every visitor, plain code turns the answers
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

## Recording format

A round is one folder under `recordings/`. `python -m recorder run` writes it
and the siege page reads it. `recordings/fixture/` is such a round, made by four
made-up lookouts that call nobody; the page badges them "fixture, not a model".
A test compares it byte for byte with what this command writes:

```sh
uv run python -m recorder run --models fake:steady,fake:slow,fake:sloppy,fake:pricey --out recordings/fixture --yes
```

### `<lookout>.jsonl`: one line per event

Each line is one lookout's answer to one event, in scenario order, with these
14 fields:

| field | what it holds |
| --- | --- |
| `event_id` | The event's `id` in the scenario file. |
| `model` | The provider's model id, e.g. `jev-1.14.0`. A fixture has `fake:steady`, `fake:slow`, `fake:sloppy` or `fake:pricey`. |
| `ok` | `true` when the call brought a usable answer. |
| `error` | `null` when `ok`, else one short word: `timeout`, `connection error`, `http <status>`, `refusal`, `invalid answer` or `api error`. Provider messages are never copied. |
| `any_attack` | Probability, 0 to 1, that the request is part of any attack. |
| `hostile` | Probability, 0 to 1, that the sender is acting against the shop. |
| `kind` | The attack kind the model picked, as a castle id: `scouts`, `swarm`, `ram`, `knights`, `ladder_crew`, `archers`, `impostor` or `catapult`. |
| `kind_probs` | Castle id to probability, from a lookout that reports one per kind (Jev, the fixtures). `null` for the language models. |
| `severity` | Harm level, 0 to 4. A language model names one whole level; Jev returns an expected level, which can be a fraction. |
| `latency_s` | Seconds the answering call took. Time spent waiting to retry is not counted. |
| `input_tokens` | Input tokens the provider reported for the call; 0 when it reported none. |
| `output_tokens` | Output tokens the provider reported, thinking included; 0 when it reported none. |
| `cost_usd` | List price times those tokens. `null` means unknown, not zero: the model has no verified price, or the reply came without token counts. |
| `scenario_sha256` | SHA-256 of the scenario file the event came from. |

When `ok` is `false`, `any_attack`, `hostile`, `kind`, `kind_probs` and
`severity` are `null`. A failed call is still a line and is not asked again.
The one exception is a call the provider turns down (HTTP 4xx) before the
lookout has answered once, which is a wrong key or model id: it writes no line.

### `meta.json`: what the round is

| field | what it holds |
| --- | --- |
| `round` | The folder's path below `recordings/`, e.g. `fixture` or `live/2026-11-27`. |
| `scenario_file` | The scenario the events came from. |
| `scenario_sha256` | SHA-256 of that file. Every answer line repeats it. |
| `questions_sha256` | SHA-256 of everything sent for the scenario's events: Jev's request bodies, and the system text, state and answer schema the language models get. |
| `created` | When the round was started. |
| `models` | One entry per lookout: `name` (the lookout; also its key in `prices`), `model_id` (what every line of its file has as `model`), `file`, `fixture` (`true` for a made-up lookout), `settings` (how the model was called, e.g. thinking level or effort), `first_recorded` and `last_recorded` (when lines were written for it; `null` if none were). |
| `prices` | Per lookout name, the list price its costs were worked out with: `input` and `output` in USD per million tokens, `source` (the price page), `date` (when it was read), `verified`, `fixture`. A price that is known to change also has `valid_through` and `note`. The fixtures' prices are made up and say so with `fixture: true`. |

### `questions.json`: the wording

What the lookouts of the round were asked, written once before the first
request, so the page can show it:

| field | what it holds |
| --- | --- |
| `questions_sha256` | The same value as in `meta.json`. |
| `jev_model` | The Jev model the questions are sent to. |
| `questions` | The four questions `any_attack`, `hostile`, `kind`, `severity`, each with `type` (`noul`, `choice` or `score`), `instructions` and `criteria`. |
| `kind_options` | Castle id to the option name the models saw (`scouts` was offered as `reconnaissance_probe`, and so on). Answer lines hold the castle id. |
| `severity_levels` | The five harm levels, level 0 first. |
| `state_constants` | `shop` and `facts_guide`: the two blocks of the state that are the same for every event. The third block is the event's own `record` and `facts`. |
| `llm_system` | The system text the language models get: the same four questions, numbered. |

The file has no date and names no lookout. A later run of the same round does
not rewrite it, and refuses the folder if the file differs from what
`recorder/questions.py` would write.
