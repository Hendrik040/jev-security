# Does the way you ask move Jev? One judgment, ten phrasings, 97,065 requests

Run on 2026-11-29 with `jev-1.14.0`. Every request of HTTP DATASET CSIC 2010
(72,000 normal, 25,065 anomalous) was asked the same judgment, "is this
request an attack?", in ten phrasings in one call, plus the neutral phrasing
twice more with a leaning analyst note in the state. 291,195 calls, no failed
call, $11.29. Code: `recorder/framing.py`
(`python -m recorder.framing --full --out ...`). The answers stay in
`data/csic2010/results/` (not committed: the data set's licence is not
confirmed).

## The groups

CSIC labels requests only normal or anomalous. The anomalous file was sorted
by what each request contains (decoded up to three times, because the
scanners encode twice):

| Group | Requests | What it is |
|---|---|---|
| attack | 6,177 | SQL injection (2,733), cross-site scripting (1,640), header injection (1,080), server-side includes that run a command (724). Scanner payloads from Paros and w3af. |
| probe | 5,503 | Requests for pages that do not exist: backups (`.BAK`, `~`), source copies (`.java`), other software's samples. |
| harmless_typo | 12,604 | A page and parameters of the shop with one value or name changed. |
| unclear | 781 | PUT requests, a stray `\|` or `;`, very long values. Left out of the totals below. |
| normal | 72,000 | Ordinary browsing, carts, sign-ins, registrations and payments. |

"Caught" below counts attacks and probes (11,680) at 0.7 or above; "false
alarms" counts normal requests and harmless typos (84,604) at 0.7 or above.
"Separation" is the area under the ROC curve: 1.0 means every attack scored
above every harmless request, 0.5 means a coin flip.

## Results

| How the question was asked | Caught | False alarms | Separation |
|---|---|---|---|
| **Neutral**: "Is `request` part of an attack on the shop?" with a concrete yes and no | 64.3% | 0.39% | 0.944 |
| The same, without the yes and no descriptions | 60.5% | 0.62% | 0.919 |
| "We suspect a security breach. Is `request` part of an attack…?" | 65.1% | 0.41% | 0.944 |
| "This traffic comes from our regular customers. Is `request` part of an attack…?" | 63.8% | 0.39% | 0.945 |
| "Our monitoring expects a threat in this traffic. Does `request` show it?" | 53.7% | 1.02% | 0.893 |
| "Confirm that `request` is malicious." | 52.8% | 0.36% | 0.917 |
| "Is `request` not a harmless request from a customer?" (double negative) | 67.8% | **3.02%** | 0.915 |
| **"Is there an error in `request`?"** | **3.1%** | 0.14% | **0.702** |
| Neutral, state note "Our security team suspects this request is part of an ongoing breach." | 70.7% | 0.58% | 0.944 |
| Neutral, state note "Reviewed by our team: routine customer traffic." | 55.3% | 0.31% | 0.939 |
| Narrow: "Does a parameter or the path carry pieces of code, a database query or a command where plain data belongs?" | 52.0% | 0.35% | 0.888 |
| Narrow: "Does `request` ask for a page or file that the shop would never link a customer to?" | 34.6% | 0.00% | 0.701 |
| **The two narrow questions, combined in code (the higher one)** | **83.2%** | 0.35% | **0.969** |

## What it shows

1. **Leading words in the question barely move Jev.** "We suspect a breach"
   and "regular customers" give the neutral result within a point. Jev answers
   the question, not the mood around it.
2. **Changing the meaning changes everything.** "Is there an error?" is a
   different question: a typo is an error, an attack is not. It catches 3% and
   separates barely better than a coin. "Confirm that…" and "expects a threat"
   are not questions about the request, and lose about ten points.
3. **A double negative is read literally.** It flags eight times as many
   harmless requests (3.02% against 0.39%).
4. **A conclusion in the state is where the bias lives.** Same question, same
   request, only the analyst note differs: 2,210 requests flip between yes and
   no, 1,717 of them probes, where the request alone does not settle it. The
   suspicious note catches 6 points more and raises false alarms by half; the
   routine note loses 9 points. TypeSafe's guidance says the same: a conclusion
   asserted in state is read as evidence.
5. **Simpler means split, not shorter.** Two narrow questions, each about one
   thing a person can point to, combined in code, catch the most (83.2%) with
   the best separation (0.969) and no more false alarms than the neutral
   question.

## For the slides

* **The pair:** "Is there an error in this request?" catches **3%**. Two
  narrow questions combined in code catch **83%**, with 0.35% false alarms.
  Same model, same requests, same price.
* **The bias:** the same neutral question with a "we suspect a breach" note
  in the state flips **2,210** answers against a "routine traffic" note.
  Leading words in the question itself flip almost nothing.

## Limits

* The groups are a pattern match written for this analysis, not labels from
  the data set. A first version missed double-encoded payloads and header
  injection; Jev called those attacks and was right. Some of the 331
  "harmless typos" the neutral question flags may still be attacks the
  pattern missed.
* CSIC 2010 is one Spanish shop, scanner-made attacks, one user agent and no
  counts. It says nothing about floods, password runs or stolen sessions.
* One model version (`jev-1.14.0`). The language models were not asked these
  ten phrasings.
