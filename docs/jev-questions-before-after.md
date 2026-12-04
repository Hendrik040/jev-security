# How not to ask Jev, and how to: a before and after

A worked example from The Siege, 2026-11-29. Same model (`jev-1.14.0`), same
200 visitors, same code around it. Only the questions changed.

## The result

Attacks caught with the right kind, out of 72, and false alarms, out of 128
harmless visitors:

| Question set | `siege-v1` (designed against) | `siege-check-s2` (never looked at while designing) | Cost per 200 visitors |
|---|---|---|---|
| Version 1: the language models' four questions | 43, 0 false alarms | 43, 0 false alarms | $0.017 |
| Version 2: code counts, Jev reads | **68**, 1 false alarm | **68, 0 false alarms** | $0.012 |

For comparison, the language models on `siege-v1` with version 1's questions
(full round `recordings/live/2026-11-29-sol`): Haiku 5.5 63, Sonnet 5.5 60,
GPT-6.2 Sol 68, at 1.2 to 2.2 s per answer and $0.08 to $1.24 per round. Jev
answers in about 0.06 s.

Both scenarios come from the same hand-written request templates
(`recorder/scenario.py`, seeds 1 and 2), so the second one checks that nothing
was fitted to particular requests, not that it generalises to other traffic.

Every answer is kept in `experiments/jev-questions/` with the exact request
sent, so any line can be rerun: `python -m recorder.eval_jev --score <file>`.

## Version 1: what went wrong

Version 1 (`recorder/questions.py`) gives Jev what the language models get:

| Question | Type |
|---|---|
| Is the request part of an attack? | noul (companion of `kind`) |
| Is the sender acting against the shop rather than using it? | noul, the one that rings the bell |
| Which kind of attack? | choice of eight |
| How much harm if nobody steps in? | score, five levels |

with the raw counts (`requests_from_source_10s: 78`) and a written "usual"
(`"1 to 5 for one person, up to 30 for an office"`) to compare them against.

It was perfect on what a person can see in the request itself (injection,
scripts, commands), and blind on four kinds:

| Kind | Caught (v1, siege-v1) | Why |
|---|---|---|
| swarm (flood from many sources) | 0 of 9 | The site-wide counts match a sale; the tell is junk values in the body. |
| impostor (stolen session) | 0 of 9 | `session_origin_changed` is also true for a traveller; the tell is what the request does. |
| scouts (probing) | 3 of 9 | "Is the sender hostile?" is too broad for a quiet probe. |
| ram (flood from one source) | 7 of 9 | Needs comparing 63 against "up to 30". |

Three lessons, each visible in a single answer.

**1. One broad question with a mixed definition swallows the judgment.** The
swarm request `POST /api/quote {"postcode": "00000", "items": [{"qty": 999}]}`:

    v1: any_attack 0.46, hostile 0.27, kind distributed_flood  ->  pass

Jev picked the right kind. But the bell rang on `hostile`, whose "no" case
said "a shopper during a sale, when site_requests_10s is high". The same for
the impostor shipping to a parcel locker from a session started abroad:

    v1: any_attack 0.33, hostile 0.07, kind stolen_session  ->  pass

The "no" case named "a travelling customer who keeps shopping". Jev read the
definition literally, and the definition was doing the deciding.

**2. Jev is not a calculator.** TypeSafe's own list of Jev's weak spots
(docs.typesafe.ai/go/jaggedness.md) says it "does not count reliably". Asking it
to weigh `78` against "up to 30" is asking for arithmetic.

**3. A Choice always picks.** For harmless visitors `kind` came back as the
first option most of the time ("Jev leans toward the option that comes
first"). The companion noul is what makes that safe, and code must read the
choice only when the companion says yes.

## Version 2: code counts, Jev reads

`recorder/questions_v2.py`. Design: `docs/superpowers/specs/2026-11-29-jev-questions-v2.md`.

**Code decides what is a number.** More than 40 requests in 10 s from one
address is a ram; more than 5 failed logins in 60 s is a run of password
guesses. No question at all. The counts that are left reach Jev as words code
wrote (`"about what an office behind one address sends"`), never as numbers.
Site-wide counts are left out entirely: a sale and a flood share them, so they
only mislead.

**Jev answers six narrow nouls, one choice and one score about the request itself**, in
one call over one state:

| Question | Type |
|---|---|
| Does `request` ask for a page, file or HTTP method that no shopper needs and that the shop should not expose? | noul |
| Does a header, parameter, form field, JSON value, uploaded file or the path carry pieces of code, markup, a database query or a shell command where plain data belongs? | noul (companion) |
| What is the code meant to do? (change a database query or reach a file / run in another visitor's browser / run on the shop's server) | choice |
| Does `entered_values` hold a value that no real customer would enter? | noul |
| Does `request` change how the account is signed in to or reached by programs? | noul |
| Does `request` send money or goods to a destination typed into this request? | noul |
| Does `request` download the account's personal data or its whole order history in bulk? | noul |
| How much harm will the sender do if nobody steps in? | score |

**A truth table in code makes the decision**, with every combination covered:

| If | Then |
|---|---|
| more than 40 requests in 10 s from this address | alarm: ram |
| more than 5 failed logins in 60 s | alarm: knights |
| code in a value ≥ 0.7 | alarm: the kind the choice names |
| session started in another country, and an access change, a payout or shipment typed in, or a bulk export ≥ 0.7 | alarm: impostor |
| asks for something non-public ≥ 0.7 | alarm: scouts |
| no session cookie, values entered, and junk values ≥ 0.7 | alarm: swarm |
| any of these between 0.3 and 0.7 | unsure: one scout looks |
| otherwise | pass |

The same two visitors:

    swarm     junk_values 0.98, everything else below 0.1   ->  alarm: swarm
    impostor  sends_value 0.97, session started abroad (code) ->  alarm: impostor

And a sale shopper with a campaign link: junk 0.32, the rest near 0.01: pass.

## The step in between, and why it matters

The first draft of version 2 caught 60 of 72 but made 6 false alarms and left
51 harmless visitors "unsure". Reading single answers showed one cause for
most of it: the junk question asked "Does `request` carry values no real
customer would enter?" of a plain `GET /health`, which carries no values at
all. Jev answered the literal question: 0.74, so a health check became a
flood.

The fix was in the state, not the wording: code pulls the values the visitor
actually entered (query, form, JSON) into `entered_values`, the question asks
about those, and the truth table only reads it when there are some. Same
request after the fix: 0.05, pass.

Two more fixes were definitions, not tuning: the code question did not mention
headers (two catapults carry their payload in one), and no question covered a
bulk export of the account's data (two impostors do that).

No criteria name an item from the scenarios (a test checks for the
scenario's postcodes, quantities and paths). Version 2 was then run once on
`siege-check-s2` and left alone.

## The checklist this example teaches

1. Write the decision as a truth table first. Ask only for its inputs.
2. Anything that is counting, comparing or arithmetic: code. Give Jev words.
3. One judgment per question; a person should answer it at a glance.
4. Give the question the thing it is about (`entered_values`), and let code
   skip the question when that thing is empty.
5. Keep "no" definitions to the question's own subject. A "no" that lists
   other situations (a sale, a traveller) decides for the model.
6. Pair every Choice with its companion Noul and read the choice only on yes.
7. Read single answers, fix the state or the definition, and check once on
   data you did not tune on.

## Held-out check: HTTP DATASET CSIC 2010

After an independent audit (`docs/siege-data-audit.md`) found that the siege
scenarios plant one tell per attack kind and that version 2 was partly fitted to
them, both question sets were frozen and run once on data nobody here had seen:
a fixed random sample (seed 7) of 150 normal and 150 anomalous requests from
HTTP DATASET CSIC 2010 (CSIC, 2010; a Spanish online food shop; copy from the
FING GitLab mirror, line counts checked against its README). The shop
description in the state was changed to that shop; every request got the same
neutral counts, because the data set has none. Code: `recorder/csic.py`,
`python -m recorder.eval_jev --events ...`. The answers are kept in
`data/csic2010/results/` and are not committed, because the data set's licence
could not be confirmed.

| | Anomalous: alarm | unsure | let through | Normal: false alarms |
|---|---|---|---|---|
| Jev v1 | 40 of 150 | 39 | 71 | 0 of 150 (3 unsure) |
| Jev v2 | 65 of 150 | 12 | 73 | 0 of 150 (3 unsure) |

"Anomalous" in CSIC 2010 mixes scanner attacks with normal requests that had
typos put into their parameters, and says neither which is which nor which
attack. Grouped by what the request contains (a rough pattern match written for
this analysis, not the data set's labels):

| Contains | Count | v1 alarm | v2 alarm |
|---|---|---|---|
| script or SSI markup | 17 | 15 | 16 |
| SQL-like text | 14 | 13 | 13 |
| command or path | 1 | 0 | 0 (unsure) |
| probe for a backup or source file (`.Bak`, `.Old`, `.java`) | 13 | 0 | 11 |
| odd HTTP method (`PUT`) | 6 | 0 | 6 |
| nothing visible: a renamed parameter or changed value | 99 | 12 | 19 |

What this shows:

* On requests that carry an attack a person can see (51), version 1 raised the
  alarm on 28 and version 2 on 46, both with no false alarm on 150 normal
  requests. The gain is the narrow "non-public file or method" question, which
  the siege templates did not write for this shop's `.Bak` and `.Old` files.
* Payload attacks were already caught well by version 1. Version 2 adds little
  there.
* Two thirds of "anomalous" carry nothing a lookout could call an attack;
  letting them pass is mostly right.
* CSIC cannot test floods, password runs or stolen sessions (no counts, no
  sessions across requests). For those kinds the siege numbers remain fitted,
  as the audit says.
* The `PUT` clause the audit criticised (M1) is what catches the six method
  probes here, and what causes unsure answers on the siege shop's own
  `PUT /account/profile`. A route table would serve both.

### The language models on the same sample

The paper's tables compare Jev with Gemini 3.6 Flash (its abstract and
conclusion say "GPT-5.6 Luna"; the tables, which are what we cite, say Gemini).
Our `gemini-flash` lookout is set up the way the paper describes: structured
output at the lowest thinking level. It was asked version 1's questions about
the same 300 requests (`recorder/eval_llm.py`; answers in
`data/csic2010/results/`, not committed).

| Lookout | Visible attacks (32) | Probes (19) | Nothing visible (99) | False alarms (150 normal) | Failed | F1 | Median answer | Per million decisions |
|---|---|---|---|---|---|---|---|---|
| Jev v1 | 28 | 0 | 12 | 0 | 0 | 0.42 | 62 ms | $89 |
| Jev v2 | 29 | 17 | 19 | 0 | 0 | 0.60 | 61 ms | $69 |
| Haiku 5.5 | 29 | 13 | 21 | 0 | 0 | 0.59 | 2.06 s | $443 |
| Sonnet 5.5 | 23 | 15 | 20 | 0 | 8 | 0.56 | 1.67 s | $6,640 |
| GPT-6.2 Sol | 31 | 16 | 26 | 0 | 0 | 0.65 | 1.50 s | $4,428 |
| Gemini 3.6 Flash | 31 | 19 | 26 | 1 | 0 | 0.67 | 1.23 s | $1,563 |

Built from the saved answers by `python -m recorder.csic_compare` (the grouping
is in that file). Haiku 5.5, Sonnet 5.5 and GPT-6.2 Sol were run the same way
as Gemini, on version 1's questions, on 2026-11-29 ($3.45 in all). F1 is for the
anomalous class with an alarm as the positive call; unsure counts as no alarm.

The shape matches the paper's Table 4 at k=1 (Jev $74 and 315 ms against
Gemini $1,651 and 2.42 s): Gemini is a little more accurate, Jev is about 20
times faster and about 22 times cheaper. Jev v2 closes most of the accuracy gap
on visible attacks and probes. Per-million costs are list price times the
recorded tokens; latency is measured from this machine.

Against the other language models, on data nobody tuned on:

* Jev v2 catches as much as Haiku 5.5 (F1 0.60 against 0.59) at a sixth of
  the price and a thirty-fourth of the answer time, and a little less than
  GPT-6.2 Sol and Gemini (0.65, 0.67), which cost 64 and 23 times as much.
* Sonnet 5.5 refused 8 requests, 6 of them SQL injection or script payloads:
  a safety filter, not the model's judgment, the same thing that kept Opus 5.5
  out of the siege. Without the refusals it would be about level with the
  others on visible attacks.
* No language model and neither Jev version raised more than one false alarm
  on 150 normal requests.

### The paper's low-data Random Forest on the same sample

`recorder/rf_csic.py`, as in the paper: 100 trees, k labelled requests per class
(k = 1, 2, 4, 8; three seeds, nested), plus one forest on the whole labelled
pool ("all": 36,000 normal training requests and the 24,915 anomalous ones not
in the test sample). Features are plain request statistics (lengths, character
counts, method, file extension); no attack words are written in. Threshold 0.5.
F1 is for the anomalous class, so the 99 requests with nothing visible count as
misses for every arm.

| Arm | Visible attacks (32) | Probes (19) | Nothing visible (99) | False alarms (150) | F1 | Per decision |
|---|---|---|---|---|---|---|
| Random Forest, k=1 (mean of 3) | 13.7 | 3.0 | 31.7 | 18.7 | 0.40 (0.17 to 0.67) | 0.05 ms, local |
| Random Forest, k=8 (mean of 3) | 26.0 | 5.3 | 59.7 | 37.7 | 0.65 | 0.05 ms, local |
| Random Forest, all labels (same data set: an upper bound, not a comparison) | 32 | 19 | 92 | 6 | 0.96 | 0.05 ms, local |
| Jev v1 | 28 | 0 | 12 | 0 | 0.42 | 62 ms |
| Jev v2 | 29 | 17 | 19 | 0 | 0.60 | 61 ms |
| Gemini 3.6 Flash | 31 | 19 | 26 | 1 | 0.67 | 1.23 s |

How to read it:

* With a handful of labels, the forest guesses: it swings from F1 0.17 to 0.67
  between seeds and raises a false alarm on a quarter of normal requests at
  k=8. Jev and Gemini, with no labelled examples at all, raise almost none. That
  is the paper's point about label-scarce detection.
* With 60,000 labels the forest wins outright, including on the 92 requests a
  person cannot see anything wrong with: it has learned how this data set's
  anomalies were made (renamed and altered parameters of one shop). A forest
  needs that labelled history from your own traffic first; a System One model
  can start on day one and be shaped by its questions.
* The F1 column punishes every judge that only calls what it can see. On
  visible attacks and probes the three judging models are close, and only Jev
  is fast and cheap enough to ask about every request.

### Does the forest carry over to another application?

`recorder/rf_ood.py`. Forests trained on CSIC 2010 (a Spanish food shop) were
asked about all 200 requests of `scenarios/siege-v1.jsonl` (our kitchenware
shop): a different application, so a real out-of-distribution test. As a
contrast only, forests were also trained on `siege-check-s2` and tested on
`siege-v1`: the same generator on both sides, which measures fit to the
generator. Labels: the eight attack kinds are anomalous, ordinary visitors and
the festival are normal.

| Forest trained on | Attacks caught (72) | False alarms (128) | F1 |
|---|---|---|---|
| CSIC, all 60,000 labels | 72 | 128 | 0.53 |
| CSIC, k=8 (mean of 3) | 35.3 | 30.0 | 0.51 |
| CSIC, k=1 (mean of 3) | 23.3 | 40.0 | 0.27 |
| same generator, all 128 labels | 61 | 0 | 0.92 |
| same generator, k=8 (mean of 3) | 54.0 | 46.7 | 0.63 |

For comparison on the same 200 requests, with no labels: Jev v1 43 caught and 0
false alarms (F1 0.75); Haiku 5.5 63 and 1 (0.93); Sonnet 5.5 60 and 0 (0.91);
GPT-6.2 Sol 68 and 1 (0.96). Jev v2 scores 69 and 1 (0.97), but its questions
were fitted to this generator, so that number is not evidence.

* The forest with every CSIC label calls every request of the new shop an
  attack: what it learned was what normal looks like in one application.
* Trained and tested on the same generator, the forest looks excellent (0.92,
  no false alarm). That is the overfitting the owner suspected, shown on
  purpose: the same planted tells on both sides.
* Models that judge what a request means carry over to a new application
  without any labels from it. That matches the paper's novel-attack recall
  (Table 2: Random Forest with all labels 0.263, Jev at k=1 0.747).
