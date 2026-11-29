# Siege data audit

This report checks two things. Are the Siege visitors real attacks? And were the data and Jev's version 2 questions fitted to each other?

Short answer. The attack payloads are mostly real and well known. The counts and the harmless look-alikes are where the data set is weak. Version 2 gained most of its catches from three things: a fixed bell rule, two count thresholds that sit in gaps the generator made, and questions written from the generator's template list. The suspicion of overfitting is right.

How this audit was made:

* A blind review of `recorder/scenario.py`, `recorder/kinds.py` and all 200 events in `scenarios/siege-v1.jsonl`. The reviewer did not open the question files.
* A review of the context sent to every lookout: `recorder/questions.py`, `recorder/questions_v2.py`, `siege/src/rules.js`, the saved answers in `experiments/jev-questions/` and `docs/siege-traces.md`.
* A planned independent test set. It was not finished. Section 6 says why.
* The count ranges below were checked again against `scenarios/siege-v1.jsonl` and `scenarios/siege-check-s2.jsonl` for this report.

No model API was called for this audit.

## 1. Where the data comes from

The attacks are not from the Jev-IDS paper. That paper uses NSL-KDD network flow records. Those are numbers such as bytes and durations, with no web requests in them. `docs/siege-traces.md` already says this.

The request texts are hand-written templates in `recorder/scenario.py`. The file says so itself: "The request texts are written by hand for this project" (`recorder/scenario.py:20`). Nothing in the generator points to a paper or a public data set.

The generator works like this:

1. It builds a whole traffic stream for a round. That is a few thousand requests, most never shown to a model.
2. It picks some requests from that stream to be judged. Each picked request is one event.
3. Code counts facts for each event from the stream: `requests_from_source_10s`, `failed_logins_60s`, `session_origin_changed`, `site_requests_10s`, `distinct_sources_10s`.
4. Templates are filled with random values from small pools.

Size of each scenario file:

| Truth | Events in siege-v1 | Events in siege-check-s2 |
|---|---|---|
| benign | 116 | 116 |
| festival | 12 | 12 |
| each of the 8 attack kinds | 9 | 9 |

Each attack kind uses 2 to 6 templates. One miss is 11 percentage points. Seed 1 never uses `_sw_search` or `_ram_filter`. `siege-check-s2` is seed 2 of the same templates, so it is not an independent check.

## 2. Each attack kind

"Planted" means a marker that a real attacker would not carry, or a gap the generator made on purpose.

| Kind | Realistic? | Identifiable from one request? | The tell | Planted? | Verdict |
|---|---|---|---|---|---|
| scouts | Yes. Looks like nuclei, dirsearch, gobuster and nikto runs. | Often yes. Some probes need the counts. | Paths to secret or backup files the shop never links (`/.env`, `/.git/config`), admin software the shop does not run, odd HTTP methods, scanner user agents, no cookie, no Referer. 5 to 14 requests per source. | Mostly not. Judged only from probe 4 on, so the per-source count never starts at 1. | Fair. Two label problems: `/api/v1/users/N` enumeration is data harvesting, not reconnaissance. An encoded `../` probe is labelled scouts here and ladder_crew elsewhere. |
| swarm | Partly. Cache-busting floods on costly endpoints are real. | No. Needs the counts. | Bare headers (no cookie, no Referer, `accept: */*`), junk values, many sources at 1 to 4 requests each. | Yes. Postcode `00000` with quantity 999. Every swarm lacks a cookie and Referer, and every festival event has both. Header richness alone separates them. | Too easy. Tests a cheap botnet only. No flood looks like the sale crowd. |
| ram | Partly. `_ram_listing` is closer to scraping than to a flood. | No. Needs the counts. | One source at 58 to 109 requests in 10 s, plus heavy parameters (`limit=5000`, `w=8000&h=8000`, a 25-year report range). | Yes. Busiest harmless source reaches 32 (s2: 33). Nothing falls between. | Too easy on counts. Any threshold between 34 and 57 is perfect. |
| knights | The requests are real. The tempo of the spray is not. | No. Needs the counts. | `failed_logins_60s` 12 to 20 from one source. Top-list guesses such as `123456`. | Yes. Judged only from attempt 12 on. Harmless retries stop at 3. Harmless logins use strong passphrases. A real spray goes low and slow across many addresses. | Too easy on counts. Any threshold between 4 and 11 is perfect. |
| ladder_crew | Yes. Textbook SQL injection, path traversal and NoSQL operators. | Yes. | Quote break plus `OR 1=1` or a comment, `UNION SELECT`, `pg_sleep`, `../` sequences, Mongo `$ne` and `$where`. | Mildly. The UNION targets guess `password_hash` and `card_last4` perfectly. Real attackers first probe the column count. | Fair. Good harmless look-alikes exist (`o'hara`, `select oak board`, `union jack tea towel`, `mug -- forest green`). |
| archers | Yes. Stored and reflected cross-site scripting. | Yes. | `<script>`, `on*` handlers, `javascript:` links, `eval(atob(...))`. | Mildly. Exfiltration hosts are named `collect.example.net` and `login.example.net`. Most payloads are weaponised cookie stealers, where real first submissions are usually simple probes. | Fair, but harmless twins are thin. No harmless blog comment or support ticket contains markup. |
| impostor | Partly. Stolen-session takeover is real. Real thieves often appear from the victim's own country. | No. Needs `session_origin_changed`. | Origin changed, plus a sensitive account action, plus no Referer on a browser form post. | Yes. `session_origin_changed` is true for exactly the 9 impostors and 5 harmless travellers. The travellers (`_roaming`, `recorder/scenario.py:383` and `:976`) only browse. Every impostor lacks a Referer. Names recur: `R. Dalton`, `acct-demo-NNNN`, `new-owner-2026`. | Close to a label lookup. "Origin changed AND sensitive action" separates the two groups by construction. |
| catapult | Yes. Log4Shell in headers, command injection, webshell uploads, template injection. | Yes. | `${jndi:` in a header, shell metacharacters followed by commands, server code in an uploaded image, template syntax reaching `os` or `Runtime`. | No. | Fair, the best kind. The Log4Shell items hide the payload in a header of an ordinary product view. One problem: `kinds.py` defines ladder_crew as "injection into queries or paths", and command injection in a query parameter is labelled catapult. The rule that decides it is not written down. |

Harmless kinds:

* **benign** has good twins for payload kinds: apostrophes, SQL words in searches, `<b>excellent</b>` in a review, `me & the dog.png`, staff on `/admin`, a developer using curl, 404 typos.
* **benign** has no twins for count kinds: no office above 33 requests, no person with 4 to 11 failed logins, no traveller who changes a password or e-mail.
* **festival** is separable from swarm by headers alone, before any count is read.

Shape of the count gaps, checked on both scenario files:

| Fact | Highest harmless value | Lowest attack value | Gap |
|---|---|---|---|
| `requests_from_source_10s` (ram) | 32 (s2: 33) | 63 (s2: 58) | 31 (s2: 25) |
| `failed_logins_60s` (knights) | 3 | 12 | 9 |
| `session_origin_changed` (impostor) | 5 travellers, browsing only | 9 of 9 impostors | none tested |

## 3. Context-engineering findings

Sorted by severity. No label leak was found. No request body carries the event id, wave, time or truth. No v2 state names an attack kind.

### High

**H1. The swarm question is written from the three swarm templates.**
`questions_v2.py:166-169` asks whether `entered_values` holds "a placeholder", "an amount far beyond what one household buys" or "random filler". Those are exactly the three swarm templates at `recorder/scenario.py:435-446`. The v2 spec (`docs/superpowers/specs/2026-11-29-jev-questions-v2.md`, lines 15 to 16) names "postcode 00000, quantity 999" as the source. The gate in `decide()` also requires no cookie, which every swarm template has. The question is too broad as well: scout `limit=1000` reads as an amount and is sent to the swarm counter.
*Change:* decide swarm in code from traffic shape per endpoint: requests and distinct sources in 10 s against that endpoint's baseline, the share of requests with no session and no Referer, cache-busting parameters. Keep `junk_values` as one weak feature at most.

**H2. Impostor detection is close to a label lookup.**
See section 2. The three v2 nouls (`access_change`, `sends_value`, `takes_data`) map one to one onto the six impostor templates. `takes_data` was added because "two impostors do that" (`docs/jev-questions-before-after.md:137`). `sends_value` asks whether an address was typed in or saved, but nothing in the state says which addresses are saved.
*Change:* in the generator, let travellers change e-mail, ship to a new address and export data. Let thieves browse first and come from the owner's country. In the state, add code facts: `address_is_saved_on_account`, session age, time since the owner last used the session, user agent or device change within the session, whether multi-factor authentication passed.

**H3. 18 of Jev v2's 68 catches involve no model.**
`SOURCE_FLOOD = 40` and `FAILED_LOGINS_RUN = 5` (`recorder/questions_v2.py:33-35`) sit inside the gaps in section 2. They cannot miss on these files. The "usual" values were "read off the scenario's background traffic" (`recorder/questions.py:50-51`). The office rate in `recorder/scenario.py` (around line 998) is the source of "up to about 30".
*Change:* report code-rule catches in their own column. Give the language models the same rules. Make the generator produce overlapping counts.

**H4. The comparison with the language models is not like for like.**
v1's bell rings on `hostile` (`siege/src/rules.js:79`). Its "no" case names the generator's own decoys: a sale shopper, a mistyped password, a travelling customer (`recorder/questions.py:185-188`). Re-scoring the saved v1 Jev answers on `any_attack >= 0.7` gives 49 catches with 0 false alarms, against 43 reported. Adding the two v2 count rules gives 52 on siege-v1 and 47 on check-s2, still with 0 false alarms. So about 9 of the 25 extra v2 catches on siege-v1 need no new question. The language models were only run on v1, with the same broken `hostile`. Jev v2 was tuned twice on siege-v1. The language models were never tuned.
*Change:* run every arm with the same code facts, the same decision code and the same tuning budget. See section 7.

### Medium

**M1. `non_public` names PUT on a public path, and the state has no route table.**
`recorder/questions_v2.py:133-137`. The shop's own `PUT /account/profile` came back unsure six times across both runs (non_public 0.53 to 0.64). Staff pages on `/admin/...` came back unsure too, because no fact says the session is staff. On s2, scout `GET /api/v1/users/2` scored about 0 and passed.
*Change:* code checks method and path against the shop's route table and records `route_exists`, `methods_allowed`, `response_status` and `session_role`. Ask Jev only about paths that match no route. Remove the HTTP-method clause.

**M2. `code_in_data` dropped v1's "would run there" condition.**
`recorder/questions_v2.py:150-152` says "a value holds HTML or script". A harmless review with `<b>excellent</b>` (e0057) scored 0.94 and raised an archers alarm. Every model passed it under v1.
*Change:* split into atomic nouls: markup that runs script, SQL syntax after a quote, a shell command, path traversal, a template expression. Name the confusing cases in each "no" criterion. Add a fact saying which fields are rendered as HTML and which tags the sanitizer allows.

**M3. The v2 state carries a `counts` block that no question uses.**
`build_state` in `recorder/questions_v2.py` (around lines 111 to 117) sends words such as "far more than any person or office sends". That is code's own conclusion, which Jev reads as evidence. The state also carries `shop.edge`, `source_ip` and the raw cookie value.
*Change:* remove `counts`, `source_ip` and `shop.edge`. If a question needs a fact, give it as a neutral value and name its path in that question only.

**M4. The questions were patched once per failing case, then checked on the same templates.**
`docs/jev-questions-before-after.md:136-138` records clauses added for two catapults and two impostors. The test `test_no_criteria_names_an_item_of_the_scenario` in `tests/test_questions_v2.py` checks literal strings such as `00000` and `dalton`, not whole template families.
*Change:* freeze the questions, then score on a held-out set nobody tuned on.

**M5. The three-way `code_kind` choice has no check for first-option bias.**
On check-s2, catapult e0146 (`size=200x200$(id)`) came back as the first option, `database_query_or_file_path`, and went to the ladder_crew counter.
*Change:* replace the choice with per-family nouls, or rerun it with options rotated and keep it only where the answer agrees.

**M6. The v1 prompt asks two near-identical nouls, and the one that rings the bell lists the test set's decoys.**
`recorder/questions.py:159-191`. `any_attack` and `hostile` come back almost equal in `docs/siege-traces.md`. `distributed_flood` requires "no session, no referring page", which is the swarm template.
*Change:* drop `hostile`. Write each "no" criterion as the question's own concrete situation. Remove the session and Referer clause.

### Low

**L1. Language-model answers are bare self-reported numbers, read against Jev's 0.7 and 0.3 lines.**
The values cluster on round numbers, so 0.7 cuts through a cluster. Reasoning settings differ per model (`recorder/clients/`).
*Change:* add an `evidence` field and a "none" kind. Fit each model's threshold on a development split, or report precision and recall curves. Record and equalise reasoning effort.

**L2. Side signals correlate with the label beyond each template's main tell.**
Examples: missing Referer on every impostor, header richness on swarm versus festival, top-list passwords on knights. Not a leak, but a model can learn the artifact instead of the attack.
*Change:* draw these side signals from the same distribution for attacks and harmless visitors, unless the signal is the point of the test.

## 4. Overfitting

### Parts of version 2 that depend on the generator's planted tells

* `junk_values` and the no-cookie gate in `decide()`. They match the three swarm templates and nothing else.
* `SOURCE_FLOOD = 40`. It works because harmless traffic stops at 33 and ram starts at 58.
* `FAILED_LOGINS_RUN = 5`. It works because harmless retries stop at 3 and knights start at 12.
* The impostor rule: `session_origin_changed` combined with `access_change`, `sends_value`, `takes_data`. It works because travellers never act and impostors always do.
* The examples in the `non_public` criterion. They mirror `_SCANNERS` (adminer, config and backup files, PUT, TRACE).
* Clauses added after scoring draft 1 on siege-v1: headers for two catapults, bulk export for two impostors.

### Parts that are general

* Keeping counting and thresholds in code, not in the model. That is correct design. Only the threshold values are fitted.
* Asking narrow, atomic questions instead of one broad "hostile" question. Correct, though some are too broad (M2) or worded from templates (H1).
* Reading payloads from all fields, headers included. Log4Shell in headers is a real pattern.
* The action nouls for impostor (`access_change`, `sends_value`, `takes_data`). They are good questions. They are just never tested on cases where origin and action disagree.
* Detection of injection, cross-site scripting and remote-code payloads. These are textbook strings that a person spots in one request. That part of the score should hold up, with the M2 false alarm fixed.

### What the scores can and cannot show

The reported v2 result (68 catches against 43) cannot tell a general improvement from a fit. Both scenario files share the templates. About 9 catches come from the bell fix. 18 come from code thresholds. 16 (7 swarm, 9 impostor) come from questions worded from templates. The rest are payload kinds, where the questions are close to general.

## 5. Facts a real monitor has that the state lacks

* **Route table.** Does the path exist, which methods are allowed, what status the server returned. Without this, many scout probes and staff pages fail the human test.
* **Session role.** Customer, staff or none.
* **Per-endpoint rates and baselines.** Requests and distinct sources per endpoint in 10 s, against that endpoint's normal level. Site-wide counts cannot split a sale from a flood.
* **Share of the traffic with no session or no Referer**, per endpoint.
* **Login detail.** Distinct accounts tried per source, the same password tried across accounts, failures per account across all sources.
* **Session history.** Session age, time since the owner last used it, user agent or device change within the session, multi-factor result.
* **Account facts.** Whether a shipping or payout address is already saved on the account.
* **Rendering facts.** Which fields are shown as HTML and which tags the sanitizer allows.
* **Network reputation.** Hosting provider or residential network, known proxy or VPN, previous blocks from that address.
* **Response size and time.** A costly request shows up in server time, not only in its parameters.

## 6. The independent test set

### Status

It does not exist. The file `scenarios/siege-indep-v1.jsonl` was not created. No repo file was changed by that step.

### What it was meant to cover

120 events, written without looking at `recorder/scenario.py`, the question files, the scenarios, the experiments or the docs. The plan was 8 events per attack kind, 46 benign and 10 festival. The goal was the hard middle that the current data never tests:

* an impostor with no origin change, and a traveller who changes a password;
* a flood with realistic values and full browser headers;
* 4 to 11 failed logins, both attack and harmless;
* a slow ram at 20 to 40 requests per 10 s, and a busy office at 35 to 45;
* low-rate scouts with a browser user agent;
* harmless look-alikes for every kind: CORS preflight, a staff template preview with `{{ customer.first_name }}`, a review that quotes code, a filename with `;` or `$`.

The planned sources were OWASP (Web Security Testing Guide, Top 10, API Security Top 10, Automated Threats), MITRE CAPEC and ATT&CK, PortSwigger Web Security Academy, public CVE write-ups such as Log4Shell and Shellshock, and public DDoS reports.

### Why it was not made

The agent writing the generator script was stopped by a safety check while writing the remote-code payloads. It chose not to try again. A partial, never-run script is left at `/private/tmp/claude-501/-Users-hendrikkrack-Desktop-jev-prep/2251e569-a2b1-4572-82c1-135056ffdb74/scratchpad/audit/gen_indep.py`. It covers 61 of 120 events and has no harmless events. It should not be used as is. Delete it if it is not wanted.

### How to get one

Pick one of these:

1. **A person writes it.** Someone who has not seen the questions writes the events from a short spec: kind, what the hard case is, what the harmless twin is. This is the best option for the hard middle.
2. **A public labelled set of web requests.** Candidates to check for licence and fit: the CSIC 2010 HTTP data set and the ECML/PKDD 2007 web attack challenge data. They cover payload kinds well. They have no per-source counts, so count kinds still need a generator.
3. **A second generator for counts only**, written from a written spec of the overlaps listed above, by someone who has not read `recorder/scenario.py`.

### How to use it

1. Freeze every question set and every threshold first. Record the commit.
2. Run all arms on it: Jev v1, Jev v2, and each language model with v1 and with the v2 nouls. All arms get the same code facts and the same decision code.
3. Report code-rule catches in their own column.
4. Report per kind, with the event count next to each score.
5. Never tune on it. If questions change after seeing the result, the set is used up and a new one is needed.

### Limits, even when made

* At 8 events per kind, one miss is 12.5 percentage points. Use it to find failures, not to rank close scores.
* A hand-written set carries its writer's habits. Mix at least two writers or two sources.
* It is still one request at a time with made-up counts. It is not live traffic.

## 7. Recommended changes, in order

1. Ring the v1 bell on `any_attack` and drop `hostile` (`siege/src/rules.js:79`, `recorder/questions.py:159-191`). Re-report v1 for every model.
2. Report code-rule catches (ram, knights) in their own column, for every arm.
3. Give the language models the v2 nouls and the same `decide()`, and rerun them. Equalise or record reasoning settings.
4. Remove the `counts` block, `source_ip` and `shop.edge` from the v2 state (`recorder/questions_v2.py`).
5. Fix `code_in_data`: restore "would run there" and split it into atomic nouls (M2). Remove the HTTP-method clause from `non_public` (M1).
6. Add code facts: route table result, session role, saved address, session history, per-endpoint rates (section 5).
7. Change the generator so counts overlap and harmless twins exist for every count kind. Remove the planted markers (`R. Dalton`, `acct-demo-`, `new-owner-2026`, `00000`, `qty 999`, named exfiltration hosts). Judge knights, ram and scouts from their first request. Write the label boundary between ladder_crew, archers and catapult into `recorder/kinds.py`.
8. Build an independent held-out set as in section 6. Freeze the questions. Score once.
9. Only then compare Jev and the language models in public.
