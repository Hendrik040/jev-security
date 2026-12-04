"""The recorder command: plan a round, confirm it, record it, resume it.

    python -m recorder plan --models jev,gemini-flash,opus-5.5,terra-medium
    python -m recorder run  --models jev,gemini-flash,opus-5.5,terra-medium --out recordings/live/2026-11-27
    python -m recorder live --models jev,haiku-5.5,sonnet-5.5,sol-6.2 --budget 5   (see recorder/live.py)

`plan` prints how many requests each lookout would get and what they would
cost at list price. It sends nothing and writes nothing.

`run` prints the same plan, then asks for `yes`. `--yes` confirms it in
advance, also for live models, so a round can be recorded unattended (Hendrik's
call, 2026-11-29). The plan and its estimated spend are printed either way.

A live lookout whose model has no verified list price is not recorded: no
spend could be printed for it, and its answers would carry no cost.

A round is a folder:

    <out>/meta.json       {round, scenario_file, scenario_sha256, questions_sha256, created, models, prices}
                          models: [{name, model_id, file, fixture, settings, first_recorded, last_recorded}]
    <out>/questions.json  {questions_sha256, jev_model, questions, kind_options, severity_levels,
                          state_constants: {shop, facts_guide}, llm_system}
    <out>/<lookout>.jsonl one line per event: the lookout's Answer, with `model`
                          set to the provider's model id, plus `scenario_sha256`

Each line says for itself which scenario it answers and which model gave it;
the siege page (siege/src/load.js) checks both. Lines are written and flushed
one by one, so an interrupted run loses nothing. Running the same command
again resumes: events that already have a line are not asked again, and that
includes failed calls. A failure is part of what the lookout did, so it is not
quietly retried until it looks better.

The exception is a call the provider turns down (HTTP 4xx) before the lookout
has answered once in the round. That is a wrong key, a wrong model id, an
account without credit or a request the provider does not accept. It says
nothing about the model, so no line is written and the lookout stops after
`SETUP_TRIES` such calls. Once the lookout has answered, a refused call is one
event's failure and becomes a line like any other.

A round holds one set of questions. `questions_sha256` in meta.json is the hash
of everything that is sent for the scenario's events (`questions_sha256()`
below), and each lookout's entry says with which call settings and on which
days it was recorded. A folder whose questions or settings differ from today's
is refused, as a folder from another scenario is, so that within a round only
the model differs.

`questions.json` holds that wording in a form the page can show: the four
questions, the option name each castle id stands for, the severity levels, the
two constant blocks of the state and the system text of the language models. It
is written once, before the first request, and has no date in it. A later run
leaves it alone. If it is there and is not, byte for byte, what
`questions_json()` writes today, the folder is refused like one with other
questions.

Keys come from the environment. For a live lookout the env file (default
`.env`) is read into the environment first; its values are never printed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

from recorder import questions as wording
from recorder.clients import FAKE_NAMES, GEMINI_DEFAULT_MODEL, ConfigError, make_client
from recorder.clients.base import ANSWER_KEYS, Client
from recorder.prices import cost_usd
from recorder.questions import jev_request, llm_prompt
from recorder.scenario import Event, load_scenario

DEFAULT_SCENARIO = "scenarios/siege-v1.jsonl"
DEFAULT_ENV_FILE = ".env"
LINE_KEYS = ANSWER_KEYS + ("scenario_sha256",)
CONFIRM_WORD = "yes"

# Errors that came with a reply: the provider took the key, the model id and the request.
MODEL_ERRORS = ("invalid answer", "refusal")
# A lookout that has not answered once and is refused this many times in a row stops, with no line
# written. More than one, because the first event alone may be refused (an edge filter that blocks
# its payload), and that must not stall the lookout for good.
SETUP_TRIES = 3
# This many failed calls in a row look like a dead network or a spent quota.
MAX_FAILURES_IN_A_ROW = 5

# The dry token count. Nothing is sent to count tokens, so input is the length
# of the request text divided by this (on the high side for JSON-heavy text).
CHARS_PER_TOKEN = 3
# Output tokens per call (the answer plus the model's own thinking). Nobody has
# measured these yet; once a round has answers, their real counts are used.
ASSUMED_OUTPUT_TOKENS = {
    "jev": 0,
    "jev-v2": 0,
    "gemini-flash": 200,
    "opus-5.5": 1500,
    # Sonnet 5.5 thinks at effort high by default, Opus 5.5 and Haiku 5.5 at medium.
    "sonnet-5.5": 2000,
    "haiku-5.5": 1000,
    "terra-medium": 1000,
    "sol-6.2": 1000,
}
DEFAULT_ASSUMED_OUTPUT_TOKENS = 1000


class Refused(Exception):
    """The command cannot go on. Nothing was sent; the message says why."""


# --- keys ------------------------------------------------------------------------


def load_env(path: str | Path, environ=None) -> list[str]:
    """Put the filled-in NAME=value lines of an env file into the environment.

    A name the environment already has keeps its value. Returns the names that
    were set, never a value. A missing file is fine: the keys may already be there.
    """
    environ = os.environ if environ is None else environ
    path = Path(path)
    names = []
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            name, equals, value = line.strip().removeprefix("export ").partition("=")
            name, value = name.strip(), value.strip()
            if not equals or not name or name.startswith("#"):
                continue
            if value[:1] in ('"', "'"):
                value = value[1:].partition(value[0])[0]
            else:
                value = value.partition(" #")[0].strip()
            if value and not environ.get(name):
                environ[name] = value
                names.append(name)
    # .env.example calls the Google key GOOGLE_API_KEY; the Gemini client reads GEMINI_API_KEY.
    if environ.get("GOOGLE_API_KEY") and not environ.get("GEMINI_API_KEY"):
        environ["GEMINI_API_KEY"] = environ["GOOGLE_API_KEY"]
    return names


# --- what is already on disk -------------------------------------------------------


def scenario_sha256(path: str | Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def questions_sha256(events: list[Event]) -> str:
    """The hash of everything a lookout is sent for these events: Jev's body, and for a
    language model the system text, the state and the answer schema. Any change of wording,
    of the state or of the schema changes it."""
    sent = []
    for event in events:
        prompt = llm_prompt(event)
        sent.append({"jev": jev_request(event), "llm": [prompt.system, prompt.user, prompt.schema]})
    return hashlib.sha256(json.dumps(sent).encode("utf-8")).hexdigest()


def questions_json(asked: str) -> str:
    """The text of questions.json: the wording behind the hash `asked`, for the page to show.

    The same wording always gives the same text: indent 2, the keys in this order, one newline
    at the end, no date and no lookout in it."""
    doc = {
        "questions_sha256": asked,
        "jev_model": wording.JEV_MODEL,
        "questions": wording.QUESTIONS,
        "kind_options": wording.KIND_OPTIONS,
        "severity_levels": wording.SEVERITY_LEVELS,
        "state_constants": {"shop": wording.SHOP, "facts_guide": wording.FACTS_GUIDE},
        "llm_system": wording.LLM_SYSTEM,
    }
    return json.dumps(doc, indent=2) + "\n"


def _check_questions_file(out: Path, asked: str) -> None:
    """Refuse a folder whose questions.json is not what would be written today. A missing one is fine."""
    path = out / "questions.json"
    if not path.exists():
        return
    try:
        theirs = path.read_bytes()
    except OSError:
        raise Refused(f"{path} cannot be read. Choose another --out folder.") from None
    if theirs != questions_json(asked).encode("utf-8"):
        raise Refused(
            f"{path} is not what recorder/questions.py would write today, so it no longer says what the lookouts "
            "of this round were asked. If the file was changed by hand, delete it: the next run writes it again. "
            "If recorder/questions.py changed, choose another --out folder."
        )


def _write_questions_file(out: Path, asked: str) -> None:
    """Write questions.json unless the round has it; `_check_questions_file` has already passed what is there."""
    path = out / "questions.json"
    if not path.exists():
        path.write_text(questions_json(asked), encoding="utf-8", newline="\n")


@dataclass
class Lookout:
    """One lookout's part of a round: its client, its file, what is done and what is left."""

    client: Client
    path: Path | None  # None for a plan without --out
    rows: list[dict]  # the complete lines already in the file
    keep_bytes: int | None  # where to cut the file when its last line is torn, else None
    todo: list[Event]  # still to ask in this run, in scenario order
    written: int = 0  # lines this run has added to the file


def _read_recording(path: Path, client: Client, event_ids: set[str], sha: str) -> tuple[list[dict], int | None]:
    """The lines of an existing recording, each checked to belong to this scenario and this model."""
    data = path.read_bytes()
    complete = data.rfind(b"\n") + 1  # a line without its newline was torn by a crash
    rows, seen = [], set()
    for number, line in enumerate(data[:complete].decode("utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        where = f"{path}:{number}"
        try:
            row = json.loads(line)
        except ValueError:
            raise Refused(f"{where} is not valid JSON.") from None
        if not isinstance(row, dict) or set(row) != set(LINE_KEYS):
            raise Refused(f"{where} is not a recording line (it needs exactly the fields {', '.join(LINE_KEYS)}).")
        event_id = row["event_id"]
        if row["scenario_sha256"] != sha:
            raise Refused(
                f"{where}: the answer for {event_id} was recorded from another scenario "
                f"(sha256 {row['scenario_sha256']}, this one has {sha}). Choose another --out folder."
            )
        if row["model"] != client.model_id:
            raise Refused(
                f"{where}: the answer for {event_id} came from the model {row['model']!r}, but the lookout "
                f"{client.name} is now {client.model_id!r}. One recording holds one model: choose another --out folder."
            )
        if event_id not in event_ids:
            raise Refused(f"{where}: {event_id} is not an event of the scenario.")
        if event_id in seen:
            raise Refused(f"{where}: {event_id} is answered twice in this file.")
        seen.add(event_id)
        rows.append(row)
    return rows, (complete if complete < len(data) else None)


def _read_meta(out: Path, sha: str) -> dict:
    path = out / "meta.json"
    if not path.is_file():
        return {}
    try:
        meta = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        raise Refused(f"{path} is not valid JSON.") from None
    if not isinstance(meta, dict) or meta.get("scenario_sha256") != sha:
        theirs = meta.get("scenario_sha256") if isinstance(meta, dict) else None
        raise Refused(
            f"{path}: this round was recorded from another scenario (sha256 {theirs}, "
            f"this one has {sha}). Choose another --out folder."
        )
    return meta


def _check_asked_alike(out: Path, meta: dict, lookouts: list[Lookout], asked: str) -> None:
    """Refuse a folder whose answers were given to other questions, or with other call settings, than today's."""
    path = out / "meta.json"
    recorded = [lookout for lookout in lookouts if lookout.rows]
    if not meta:
        if recorded:
            raise Refused(
                f"{recorded[0].path} holds answers, but {path} is missing, so nothing says which questions "
                "they answer. Choose another --out folder."
            )
        return
    theirs = meta.get("questions_sha256")
    if theirs != asked:
        was = f"its questions have sha256 {theirs}" if theirs else "it does not say which questions it asked"
        raise Refused(
            f"{path}: this round was recorded with other questions than recorder/questions.py asks now "
            f"({was}, today's have {asked}). Every lookout of a round gets the same questions: "
            "choose another --out folder."
        )
    entries = {model.get("name"): model for model in meta.get("models", []) if isinstance(model, dict)}
    for lookout in recorded:
        client = lookout.client
        entry = entries.get(client.name)
        if entry is None or entry.get("settings") != client.settings:
            was = "meta.json does not list it" if entry is None else f"it was recorded with the settings {entry.get('settings')!r}"
            raise Refused(
                f"{lookout.path} holds answers of the lookout {client.name}, but {was}; it would now be called with "
                f"{client.settings!r}. One recording holds one way of asking: choose another --out folder."
            )


def _lookouts(clients: list[Client], events: list[Event], sha: str, out: Path | None, limit: int | None) -> list[Lookout]:
    event_ids = {event.id for event in events}
    found = []
    for client in clients:
        path = out / f"{client.name}.jsonl" if out else None
        rows, keep_bytes = _read_recording(path, client, event_ids, sha) if path and path.is_file() else ([], None)
        done = {row["event_id"] for row in rows}
        todo = [event for event in events if event.id not in done]
        found.append(Lookout(client, path, rows, keep_bytes, todo if limit is None else todo[:limit]))
    return found


# --- the plan ----------------------------------------------------------------------


def _today() -> date:
    return date.today()


def _now() -> str:
    """The time a run starts, as written into meta.json."""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _request_chars(client: Client, event: Event) -> int:
    """How much text one request carries: Jev's body, or system text, state and schema for a language model."""
    if client.name == "jev":
        return len(json.dumps(jev_request(event)))
    prompt = llm_prompt(event)
    return len(prompt.system) + len(prompt.user) + len(json.dumps(prompt.schema))


@dataclass
class Estimate:
    input_tokens: int
    output_tokens: int
    spend: float | None  # None when the lookout has no price
    basis: str


def _estimate(lookout: Lookout) -> Estimate:
    client, calls = lookout.client, len(lookout.todo)
    counted = [row for row in lookout.rows if row["input_tokens"]]  # calls the provider reported tokens for
    if counted:
        input_tokens = round(calls * sum(row["input_tokens"] for row in counted) / len(counted))
        output_tokens = round(calls * sum(row["output_tokens"] for row in counted) / len(counted))
        basis = f"measured on {len(counted)} recorded answers"
    else:
        input_tokens = sum(_request_chars(client, event) for event in lookout.todo) // CHARS_PER_TOKEN
        per_call = ASSUMED_OUTPUT_TOKENS.get(client.name, DEFAULT_ASSUMED_OUTPUT_TOKENS)
        output_tokens = calls * per_call
        basis = f"assumed: {per_call:,} output tokens per call"
    return Estimate(input_tokens, output_tokens, cost_usd(client.price, input_tokens, output_tokens), basis)


def _price_problem(client: Client) -> str | None:
    """Why this lookout's cost cannot be trusted, or None. A fixture's made-up price is no problem."""
    price = client.price
    if price.get("fixture"):
        return None
    if not price.get("verified"):
        return (
            f"NO VERIFIED PRICE for {client.name} (model id {client.model_id}).\n"
            "Its spend is NOT in the estimate, and its answers would carry no cost.\n"
            "`run` does not record it. Put the model's list price into recorder/prices.py first."
        )
    through = price.get("valid_through")
    if through and _today().isoformat() > through:
        return (
            f"THE PRICE of {client.name} (model id {client.model_id}) IS OUT OF DATE.\n"
            f"It was valid through {through}. The estimate and every recorded cost_usd would\n"
            "use the old price. Update recorder/prices.py before recording it."
        )
    return None


def _money(amount: float) -> str:
    return f"${amount:,.2f}" if amount >= 0.1 else f"${amount:.4f}"


def describe(scenario_file: str, sha: str, events: list[Event], lookouts: list[Lookout], out: Path | None) -> str:
    """The plan as text: requests per lookout, estimated spend, and every warning."""
    lines = [f"Scenario  {scenario_file}  ({len(events)} events, sha256 {sha})"]
    if out:
        lines.append(f"Round     {out}")
    lines.append("")

    table = [("lookout", "model id", "requests", "est. tokens in / out", "est. spend", "")]
    live_requests, total, unpriced = 0, 0.0, []
    for lookout in lookouts:
        client, calls = lookout.client, len(lookout.todo)
        already = f"{len(lookout.rows)} already recorded" if lookout.rows else ""
        if client.fixture:
            table.append((client.name, client.model_id, f"{calls:,}", "-", "nothing is sent: a fixture, not a model", already))
            continue
        live_requests += calls
        estimate = _estimate(lookout)
        if estimate.spend is None:
            unpriced.append(client.name)
        else:
            total += estimate.spend
        table.append((
            client.name,
            client.model_id,
            f"{calls:,}",
            f"{estimate.input_tokens:,} / {estimate.output_tokens:,}",
            "unknown" if estimate.spend is None else _money(estimate.spend),
            "; ".join(part for part in (estimate.basis, already) if part),
        ))  # fmt: skip
    widths = [max(len(row[column]) for row in table) for column in range(5)]
    for row in table:
        cells = [row[0].ljust(widths[0]), row[1].ljust(widths[1]), row[2].rjust(widths[2]), row[3].ljust(widths[3]), row[4].ljust(widths[4]), row[5]]
        lines.append("  ".join(cells).rstrip())
    lines.append("")

    if live_requests:
        spend = f"estimated spend {_money(total)} at list price"
        if unpriced:
            spend += f", not counting {', '.join(unpriced)} (price unknown)"
        lines.append(f"Total: {live_requests:,} requests to model APIs, {spend}.")
        lines.append(f"A request refused with HTTP 429 or 5xx is retried once, so at most {2 * live_requests:,} go out.")
        lines.append(
            f"The estimate is rough. Input tokens are the request text divided by {CHARS_PER_TOKEN} characters; "
            "output tokens are assumed until a round has recorded answers to measure them on."
        )
    else:
        lines.append("Total: no request goes to a model API.")

    for lookout in lookouts:
        client = lookout.client
        if client.name == "gemini-flash" and not client.fixture and client.model_id == GEMINI_DEFAULT_MODEL:
            lines.append(
                f"Note: gemini-flash uses the default model id {GEMINI_DEFAULT_MODEL}. No call has confirmed it yet; "
                "set SIEGE_GEMINI_MODEL to use another."
            )
    for problem in filter(None, (_price_problem(lookout.client) for lookout in lookouts)):
        bar = "!" * 78
        lines += ["", bar, "WARNING", *problem.splitlines(), bar]
    return "\n".join(lines)


# --- recording ---------------------------------------------------------------------


def _round_name(out: Path) -> str:
    """The round's name for the page: its path below `recordings/`, else the folder's name."""
    parts = out.resolve().parts
    if "recordings" in parts[:-1]:
        return "/".join(parts[len(parts) - parts[::-1].index("recordings") :])
    return out.name


def _write_meta(out: Path, old: dict, scenario_file: str, sha: str, asked: str, lookouts: list[Lookout], now: str) -> None:
    """Write meta.json. Called before the first request and again when the run ends, so that a
    lookout's dates say when lines were written for it, not when somebody tried."""
    models = {model["name"]: model for model in old.get("models", [])}
    prices = dict(old.get("prices", {}))
    for lookout in lookouts:
        client = lookout.client
        before = models.get(client.name, {}) if lookout.rows else {}  # dates count only with lines to show for them
        models[client.name] = {
            "name": client.name,
            "model_id": client.model_id,
            "file": f"{client.name}.jsonl",
            "fixture": bool(client.fixture),
            "settings": client.settings,
            "first_recorded": before.get("first_recorded") or (now if lookout.written else None),
            "last_recorded": now if lookout.written else before.get("last_recorded"),
        }
        prices[client.name] = client.price
    meta = {
        "round": _round_name(out),
        "scenario_file": scenario_file,
        "scenario_sha256": sha,
        "questions_sha256": asked,
        "created": old.get("created") or now,
        "models": list(models.values()),
        "prices": prices,
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8", newline="\n")


def _refused(error: str | None) -> bool:
    """An HTTP 4xx: the provider turned the call down before the model saw it."""
    return bool(error) and error.startswith("http 4")


def _reached(row: dict) -> bool:
    """This line shows that the provider took the key, the model id and the request."""
    return row["ok"] or row["error"] in MODEL_ERRORS


def _record(lookout: Lookout, events: list[Event], sha: str, say) -> bool:
    """Ask the lookout its remaining events, one line each. False when it had to stop early."""
    client, path, name = lookout.client, lookout.path, lookout.client.name
    if lookout.keep_bytes is not None:
        with path.open("r+b") as fh:
            fh.truncate(lookout.keep_bytes)
    rows, failures, stopped = list(lookout.rows), 0, []
    # A fixture calls nobody, so nothing about its setup can be wrong.
    reached = bool(client.fixture) or any(_reached(row) for row in rows)
    held: list[dict] = []  # refused calls, not written while the lookout has not answered once
    asked = 0
    fh = None

    def write(row: dict) -> None:
        nonlocal fh
        fh = fh or path.open("a", encoding="utf-8", newline="\n")
        fh.write(json.dumps(row) + "\n")
        fh.flush()
        rows.append(row)
        lookout.written += 1

    try:
        for number, event in enumerate(lookout.todo, start=1):
            answer = client.ask(event)
            asked += 1
            row = {**answer.to_json(), "model": client.model_id, "scenario_sha256": sha}
            if not reached and _refused(answer.error):
                held.append(row)
                if len(held) >= SETUP_TRIES:
                    break
                continue
            if not reached and _reached(row):
                reached = True
                for earlier in held:  # the lookout works, so these were refusals of single events
                    write(earlier)
                held = []
            write(row)
            failures = 0 if answer.ok else failures + 1
            if failures >= MAX_FAILURES_IN_A_ROW:
                stopped.append(
                    f"{name}: stopped at {event.id} after {failures} failed calls in a row (last: {answer.error}). "
                    "Their lines are in the file and will not be asked again. If the cause was the network, a quota, "
                    "the key or the request rather than the model, delete those lines before running again."
                )
                break
            if number % 25 == 0 and number < len(lookout.todo):
                say(f"  {name}: {number}/{len(lookout.todo)}")
    finally:
        if fh:
            fh.close()
    if held:
        words = ", ".join(sorted({row["error"] for row in held}))
        stopped.append(
            f"{name}: stopped at {held[-1]['event_id']}: {len(held)} calls were refused ({words}) and the lookout has "
            "not answered once. That is a wrong key, a wrong model id, an account without credit or quota, or a "
            "request the provider does not accept. It says nothing about the model, so no line was written for "
            "these events. Fix the cause and run the same command again; they will be asked again."
        )

    order = {event.id: index for index, event in enumerate(events)}
    in_order = sorted(rows, key=lambda row: order[row["event_id"]])
    if in_order != rows:  # a hole was filled: put the file back into scenario order
        scratch = path.with_name(path.name + ".tmp")
        scratch.write_text("".join(json.dumps(row) + "\n" for row in in_order), encoding="utf-8", newline="\n")
        os.replace(scratch, path)

    errors: dict[str, int] = {}
    for row in rows[len(lookout.rows) :] + held:
        if not row["ok"]:
            errors[row["error"]] = errors.get(row["error"], 0) + 1
    failed = sum(errors.values())
    words = ", ".join(f"{error} x{count}" for error, count in sorted(errors.items())) if failed > 1 else "".join(errors)
    costs = [row["cost_usd"] for row in rows]
    spent = _money(sum(cost for cost in costs if cost is not None))
    say(
        f"  {name}: {asked} asked now ({failed} failed{': ' if failed else ''}{words}), "
        f"{len(rows)}/{len(events)} in {path}, {spent} at list price so far"
    )
    unknown = costs.count(None)
    if unknown:
        say(
            f"{name}: {unknown} answers have no cost (cost_usd null): no token counts came with them. "
            "Their cost is unknown, not zero, and is not in the sum above."
        )
    for message in stopped:
        say(message)
    return not stopped


# --- the command -------------------------------------------------------------------


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m recorder", description="Record what each lookout answers to a scenario.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, text in (
        ("plan", "print requests per lookout and estimated spend; send and write nothing"),
        ("run", "print the plan, ask for a typed yes, then record"),
    ):
        command = commands.add_parser(name, help=text, description=text)
        command.add_argument("--scenario", default=DEFAULT_SCENARIO, help=f"scenario file (default {DEFAULT_SCENARIO})")
        command.add_argument(
            "--models", required=True, help="lookouts, comma-separated: jev, gemini-flash, opus-5.5, sonnet-5.5, haiku-5.5, terra-medium, sol-6.2, fake:<profile>"
        )
        command.add_argument("--limit", type=int, help="ask each lookout at most this many events now (a probe)")
        command.add_argument("--env-file", help=f"env file with the keys (default {DEFAULT_ENV_FILE}); read only for live lookouts")
        command.add_argument(
            "--out", required=name == "run", help="round folder, e.g. recordings/live/2026-11-27; what is already there is kept"
        )
        if name == "run":
            command.add_argument("--yes", action="store_true", help="confirm in advance instead of answering the yes question (also for live models)")
    from recorder import live

    text = "print the plan, then serve the page and ask the lookouts while it plays (127.0.0.1 only)"
    live.add_arguments(commands.add_parser("live", help=text, description=text))
    return parser


def _run(args, stdin) -> int:
    if args.command == "live":
        from recorder import live

        return live.command(args)

    def say(text: str = "") -> None:
        print(text, flush=True)

    names = [name.strip() for name in args.models.split(",")]
    if not all(names) or len(set(names)) != len(names):
        raise Refused(f"--models needs lookout names separated by commas, each once; got {args.models!r}.")
    if args.limit is not None and args.limit < 1:
        raise Refused("--limit needs a number of events, 1 or more.")
    if any(name not in FAKE_NAMES for name in names):
        load_env(args.env_file or DEFAULT_ENV_FILE)

    scenario = Path(args.scenario)
    try:
        events = load_scenario(scenario)
        sha = scenario_sha256(scenario)
    except (OSError, ValueError) as error:
        raise Refused(f"The scenario {scenario} cannot be read: {error}") from None
    try:
        scenario_file = scenario.resolve().relative_to(Path.cwd().resolve()).as_posix()
    except ValueError:
        scenario_file = scenario.as_posix()

    try:
        clients = [make_client(name) for name in names]
    except ConfigError as error:
        raise Refused(str(error)) from None

    out = Path(args.out) if args.out else None
    asked = questions_sha256(events)
    old_meta = _read_meta(out, sha) if out else {}
    lookouts = _lookouts(clients, events, sha, out, args.limit)
    if out:
        _check_asked_alike(out, old_meta, lookouts, asked)
        _check_questions_file(out, asked)
    say(describe(scenario_file, sha, events, lookouts, out))
    if args.command == "plan":
        return 0

    unpriced = [lookout.client for lookout in lookouts if not lookout.client.fixture and not lookout.client.price.get("verified")]
    if unpriced:
        which = ", ".join(f"{client.name} (model id {client.model_id})" for client in unpriced)
        raise Refused(
            f"No verified list price for {which}. Without it no estimated spend can be printed and the answers "
            "would be recorded without a cost, so nothing was sent. Put the model's list price into "
            "recorder/prices.py and run again."
        )

    live = [lookout.client.name for lookout in lookouts if not lookout.client.fixture]
    requests = sum(len(lookout.todo) for lookout in lookouts)
    say()
    if requests == 0:
        say("Nothing left to ask: every event already has its line.")
    elif not args.yes:
        to_whom = "to model APIs" if live else "to fixture lookouts (no network)"
        print(f"Type {CONFIRM_WORD} to send these requests {to_whom}: ", end="", flush=True)
        if stdin.readline().strip() != CONFIRM_WORD:
            say()
            say("Not confirmed. Nothing was sent and nothing was written.")
            return 1

    out.mkdir(parents=True, exist_ok=True)
    now = _now()
    _write_meta(out, old_meta, scenario_file, sha, asked, lookouts, now)
    _write_questions_file(out, asked)
    finished = True
    try:
        for lookout in lookouts:
            if lookout.todo:
                finished = _record(lookout, events, sha, say) and finished
    finally:  # also after Ctrl-C: the dates of the lookouts that got lines
        _write_meta(out, old_meta, scenario_file, sha, asked, lookouts, now)
    return 0 if finished else 1


def main(argv: list[str] | None = None, *, stdin=None) -> int:
    args = _parser().parse_args(argv)
    try:
        return _run(args, sys.stdin if stdin is None else stdin)
    except Refused as refusal:
        print(f"error: {refusal}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("\nInterrupted. The lines written so far are kept; run the same command again to carry on.", file=sys.stderr)
        return 130
