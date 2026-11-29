# The Siege, live

Status: decided with Hendrik on 2026-11-29. Extends `2026-11-27-siege-design.md`,
which said outcomes come only from recordings. Now pressing play asks the
models on the spot, and every live run is also saved as a recording.

## What the room sees

- Press play. Each visitor that steps onto the map is sent, at that moment, to
  the four lookouts.
- A **call feed** over the map shows, per castle, the visitor going out, the
  answer coming back with its real time and cost, and the line of `if` code it
  fired ("hostile 0.97 >= 0.7: send archers and mason").
- The **map runs a few seconds behind the feed** (the display delay, below), so
  everything it shows is already decided. A slow lookout still shows up late on
  the map, by exactly as much as it was slow.
- A **budget** set when the live server starts; when it is spent, no more calls
  go out and the feed says so.
- **Replay as backup:** every live run is written as a round folder in the
  recording format; one key switches the map to the last good recorded round.

## How it works

One idea keeps it simple: a live run is a recording that grows while it plays.

1. `python -m recorder live --models jev,haiku-5.5,sonnet-5.5,sol-6.2 --budget 5`
   loads the keys from the env file, checks every model has a verified price,
   prints the plan and serves the page on 127.0.0.1:8770 (the static folders of
   `serve.py` plus `/live/...`). Keys never leave this process.
2. The page asks the server to start a run: the server makes a round folder
   `recordings/live/<date>-<time>/` with `meta.json` and `questions.json`.
3. The page's ask-clock runs at real time. When a visitor's start time comes,
   the page posts its event id; the server asks the four lookouts in parallel
   and appends each answer to that lookout's `.jsonl` in the usual format.
4. Answers are streamed to the page (server-sent events). The page rebuilds the
   round from the lines so far (`buildRound`, `resolve`, `buildShow`) and draws
   the map at **ask-clock minus the display delay**.
5. Display delay = live call timeout + 1 s. Live calls time out at **15 s**
   (retry included); a lookout slower than that is recorded as a timeout, which
   the rules already treat as silent. So the map delay is 16 s, and the feed
   fills that gap with the calls going out and coming back.

Live runs at 1x with the latency dial at "as recorded": real answer times are
the point. Replay keeps every control.

## Safety

- The server listens on 127.0.0.1 only. Every `/live` POST must carry an
  `Origin` of this server (or none from a non-browser client is refused too),
  and a JSON body, so no other web page in the browser can make it spend.
- The budget is enforced on the server from recorded costs: before each ask it
  checks spent + the cost of one more call for every lookout against the cap.
- No key, header or env value is ever sent to the page or written to a round.

## Not in scope

Opus 5.5 stays out of the live cast for now: it refused every attack in the
probe (a safety filter, zero output tokens). GPT-6.2 Sol takes its castle.
