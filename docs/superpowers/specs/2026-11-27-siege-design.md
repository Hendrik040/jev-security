# The Siege: design

Date: 2026-11-27 · Status: draft, waiting for Hendrik's approval

## Intent

A two-minute segment in the talk "Find Your One Decision" (the `demo` slide of the jevacation deck). It shows why live security monitoring with AI only becomes practical with a fast, cheap judgment model like Jev, and how to structure the questions you ask it.

The picture is a siege. Several castles face the same attack waves. Each castle's lookout is a different model. The lookout reports, plain code turns the report into orders, and the orders spawn the right defenders. Speed matters because the raid does not wait for a slow lookout.

The audience is mixed: engineers who have read the Jev docs, and people who have only heard the hype. Both should leave with two ideas:

1. **The model judges, code decides.** Typed answers in, an `if` statement out.
2. **Speed and price decide what you can afford to watch.** A model that answers in a third of a second can look at every request; one that takes two seconds cannot.

## Goals

- Look good and run smoothly on a laptop in a browser, at a steady 60 frames per second.
- Every outcome on screen comes from real recorded model answers, latencies and token costs: no invented results.
- Clicking any attacker shows the lookout's report (question cards plugged into code), then the truth table with the unsure middle highlighted.
- Fits a two-minute live slot, with a recorded fallback.

## Non-goals

- Not a playable game: no economy, no building, no player input beyond controls.
- Not a benchmark. The test set is ours, hand-written, and the page says so.
- Not an inline firewall. As in both source projects, the lookout sits beside the traffic and raises alerts; defenders act afterwards.

## Anti-goals (failure even if it works)

- Copying Stronghold, Castellan or any other game's art, names, units or maps. Units are designed fresh, in the deck's look.
- Showing numbers for a model that were not measured.
- Quoting the Jev-IDS paper's abstract or conclusion. They contradict its own tables (different model named, Jev called best overall). Cite only Tables 2–4.
- Implying Jev is more accurate than the language models. In the paper it is not (F1 0.856 against Gemini's 0.880). The claim is speed and price.

## Constraints

- The take-home asks for about 4 hours of prep. Hendrik's call: this is also a project for fun and for himself, so going past that is fine. The plan still puts a showable version first.
- The API key stays on the server, never in the page. `.env` is never printed or committed.
- Recording runs cost money and need a TypeSafe, an Anthropic, a Google and an OpenAI key; spend is approved before each run.
- Jev is weak at counting, arithmetic and comparing numbers (TypeSafe's jaggedness page). Code counts first and puts the result in the state.
- Attacker text can steer Jev (also on that page). The bard/flattering-letter case is shown on purpose, not hidden.

## Approaches considered

| Approach | Trade-off | Chosen? |
|---|---|---|
| **Record our own runs, replay them as the siege** | Real answers per model and per attack kind; costs an evening and a few dollars of API spend; test set is ours | **Yes** (Hendrik picked it) |
| Published numbers only | Free, but no per-attack picks, Gemini and Sonnet come from different tests, nothing for Haiku/Opus/Fable | No |
| Fully live during the talk | Most impressive, but the network or a rate limit can wreck the slot | Optional switch only |

Earlier directions dropped along the way: a two-lane scoreboard over a public dataset (no fitting labelled set; CSIC 2010 has no licence), and abstract flow charts (Hendrik wanted a simulation).

## The cast (decided with Hendrik)

| Attacker | Real attack | Paper family | Counter (what the code sends) |
|---|---|---|---|
| Scouts circling the walls | port scan, reconnaissance | Probe | fast patrol: block the source |
| Swarm of cheap torch-bearers | flood from many sources (DDoS) | DoS | barricades, gate stays shut: filter upstream |
| Battering ram at one gate | flood from one source (DoS) | DoS | brace that gate: rate-limit the source |
| Knights charging the portcullis again and again | password guessing (brute force) | R2L | drop the portcullis: lock the account |
| Ladder crew climbing the wall | SQL injection, web exploit | R2L | archers knock ladders down, mason patches the wall: block and patch |
| Archers shooting over the wall at people inside | cross-site scripting (attacks your users) | R2L | shield-bearers inside, mason: sanitise output |
| Impostor in your own colours | stolen login or session | R2L | gatekeeper challenges: end the session |
| Catapult lobbing from afar | remote code execution | U2R | knights sortie, mason: isolate and patch |

Harmless look-alike: **festival crowd** (a sale) that looks like the swarm. Shutting the gate on it costs gold.

Not yet covered, optional extras: **sapper** tunnelling out (data smuggled out via DNS) and **turncoat** signalling from a window (infected machine calling home). Both come from NetworkSentinel's simulator.

## How a castle decides

One request per event, with three typed questions over the same state:

- **Noul** `is_hostile`: "Is `event` an attempt to attack the application?" → rings the bell.
- **Choice** `attack_kind` over the eight kinds above → picks the counter.
- **Score** `severity`, levels described as concrete situations → how many defenders go.
- **Companion noul** for the no-match case, instead of a "none" option.

State holds the event record plus facts code has already computed: requests from this source in the last 10 s, failed logins in the last 60 s, whether the session's origin changed. Code reads the answers through a truth table:

- hostile ≥ 0.7 → bell, spawn the counter for `attack_kind`
- 0.3–0.7 → "unsure": a single scout goes to look, and the table row is highlighted
- < 0.3 → let through

The language-model castles get the same state and the same three questions as structured output, so only the model differs.

## Rules of the game (added with Hendrik)

The players are the four lookout models: Jev, Gemini Flash, Claude Opus 5.5 and OpenAI's Terra (medium effort). Every castle gets the same waves in the same order.

- **The king.** Each castle has a king in the keep with hit points. If the king dies, that castle is out. Walls and gates have hit points too and shield the king until they break.
- **Gold.** Every castle starts with the same purse and earns a trickle of income from harmless visitors who get through (customers pay). Gold is spent on two things:
  - **Defenders.** Each counter unit has a price; heavy units cost more. A castle can't field what it can't pay for.
  - **Looking.** Every question the lookout answers costs gold in proportion to that model's recorded list-price cost per call. (Hendrik's call pending: this is the proposal.)
- **Punishment for wrong decisions**, all following from the recording:
  - **False alarm:** defenders spawned against harmless visitors waste gold, and turning away the festival crowd loses its income.
  - **Wrong kind:** the wrong counter is spawned (archers against a ram); the gold is spent and the real attacker keeps going.
  - **Miss:** the attacker reaches the walls or the king unopposed.
  - **Too slow:** defenders spawn only after the lookout's recorded latency, so a slow lookout's defenders arrive late and attackers get further.
- **What a castle can't afford to look at, it doesn't see.** If a lookout's per-question cost drains the purse faster than income refills it, the castle has to skip visitors, and skipped attackers walk in unjudged. This is how the paper's cost difference (22×) shows up on screen without a chart.
- **End of a round:** the last king standing wins, or the round ends after a set number of waves with the score per castle: kings alive, wall damage, gold left, attacks stopped, false alarms.

All of it is deterministic: the same recording plays out the same way every time, so the demo can be rehearsed.

## The two parts

**1. Recorder (Python).** A scenario file with a few hundred labelled events per attack kind plus harmless traffic, written by us and modelled on NetworkSentinel's `simulate.py` and the Jev-IDS request shape. A script sends each event to each model and writes one JSON line per answer: answers, probabilities, latency, input and output tokens, list-price cost, errors. Four castles (Hendrik's pick): **Jev** (pinned `jev-1.14.0`), **Gemini Flash** (3.6 Flash, lowest reasoning setting, as in the paper), **Claude Opus 5.5** (`claude-opus-5-5`) and **OpenAI's Terra at medium reasoning effort** (exact model ID to confirm before the first run). It prints the planned spend and asks before sending.

**2. Siege page (browser).** One canvas, isometric, ordered dithering in the deck's black, white and pink (#F386A1), the deck's fonts. It replays a recording: the same wave hits every castle at once, and each castle's lookout answers after its recorded latency, scaled by a visible speed dial. A gold budget per castle drains by recorded cost. Controls: play, pause, speed, jump to an event. Side panel: the report (cards into code), then the truth table. A badge always names the recording, its date, and "our own test set".

The one-castle sketch in `.superpowers/brainstorm/` proves the rendering approach and runs smoothly; it is throwaway.

## Where it lives

`~/Projects/jev-sec-monitor`, its own repo. The deck's `demo` slide gets a text update and opens the siege in a second tab. The deck repo (busy with a cloud thread and ~4,800 tests) is not touched otherwise.

## Left to the builder

File layout, sprite technique (code-drawn or a small sprite sheet), the exact scenario wording, wave timing, how the castles are arranged on the board, and the paper-numbers slide layout.
