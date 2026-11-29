# Jev's questions, version 2

Status: measured 2026-11-29. Results and the worked example: `docs/jev-questions-before-after.md`. Measured version: `recorder/questions_v2.py` (adds headers to the code question, `entered_values`, and a bulk-export question to the draft below).

## Why version 1 lost

Version 1 gives Jev the same four questions the language models get: "is this
an attack", "is the sender hostile", "which kind", "how bad". It worked for
everything a person can see in the request itself (injection, scripts, commands:
44 of 44 alarms named the right kind, no false alarm). It failed where the
answer depends on numbers:

| Missed | Of 9 | What separates it from harmless traffic |
|---|---|---|
| swarm | 9 | Sale traffic has the same site-wide counts. The flood's requests carry junk (postcode 00000, quantity 999), no session, no referring page. |
| impostor | 9 | A travelling customer also has `session_origin_changed`. The thief changes the e-mail, the payout, API keys, or ships to a parcel locker. |
| scouts | 5 | Paths no shopper asks for (adminer.php, /webmail/, PUT /probe.txt). |
| ram, catapult | 2 each | Answers near 0.55: the right reading, just under 0.7. |

TypeSafe's own page on Jev's weak spots says it "does not count reliably" and
is "not a calculator". Version 1 asked it to compare `requests_from_source_10s:
78` against "1 to 5 for one person, up to 30 for an office", and to weigh
`site_requests_10s` against a sale. That is the job code should do.

## The design: code counts, Jev reads

**Code decides from the counts alone** (no question needed):

| Code fact | Rule | Kind |
|---|---|---|
| `requests_from_source_10s` | above 40 (an office is up to 30) | ram |
| `failed_logins_60s` | above 5 (a mistyped password is 1 to 3) | knights |
| `session_origin_changed` | true | only a precondition, see impostor |

**Jev answers six narrow questions about the request itself**, all in one call
over the same state (the record, plus the counts as words code wrote, not as
raw numbers):

| Question | Type | Feeds |
|---|---|---|
| Does the request ask for a page, file or method that no shopper needs and that should not be public? | noul | scouts |
| Does a field, parameter or path carry pieces of code, markup, a query or a command where plain data belongs? | noul | injection family |
| Which kind of code is it? (query or path injection / script for other visitors' browsers / command or code for the server) | choice | ladder crew, archers, catapult |
| Does the request carry values no real customer would enter, such as placeholder or impossible values? | noul | swarm |
| Does the request change how the account is signed in to or used by programs (e-mail, password, API keys)? | noul | impostor |
| Does the request send money or goods somewhere new (a payout, a new delivery address)? | noul | impostor |

Severity stays as today (a Score), for the squad size.

**The truth table, in code:**

| If | Then |
|---|---|
| source rate above 40 | alarm: ram |
| failed logins above 5 | alarm: knights |
| code-in-data ≥ 0.7 | alarm: the picked code kind |
| session origin changed and (account access ≥ 0.7 or sends value ≥ 0.7) | alarm: impostor |
| junk values ≥ 0.7 and no session cookie | alarm: swarm |
| asks for non-public things ≥ 0.7 | alarm: scouts |
| any of those nouls between 0.3 and 0.7 | unsure: send one scout to look |
| otherwise | let the visitor pass |

A sale crowd is busy but carries real shopping, so it passes; a traveller has a
changed origin but only browses, so they pass.

## How it is measured

1. Send version 2 to Jev for all 200 events of `scenarios/siege-v1.jsonl` and
   compare against version 1, per kind.
2. Generate a second scenario with another seed and run it untouched, to check
   the rules and wording were not fitted to the first one.
3. Read individual answers, not only totals. No criteria may name a test item.

The language models keep their version 1 prompt. On stage this is the point:
the same model does much better once the question fits it.
