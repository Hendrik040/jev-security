"""List prices, in USD per million tokens, for the models a lookout can be.

Every real price here was read from the provider's own price page on the date
given, and `source` is the page that was fetched. A model that is not in this
table has no price: its entry is all null with `verified: false`, and the cost
of its answers is recorded as null instead of a guess.

Cost is list price times the token counts the provider reported for the call:
input tokens at the input price, output tokens (which include a model's
thinking tokens) at the output price. Cache discounts are not applied.

The four `fixture-*` entries are made up for the fixture round. They are not
anybody's prices; only their ratios (1 : 20 : 1 : 60) mean anything.
"""

from __future__ import annotations

import copy

CHECKED = "2026-11-27"
# Sonnet 5.5 and Haiku 5.5 were added later and read from the same page on this day.
CHECKED_CLAUDE = "2026-11-29"  # also gpt-6.2-sol, read from the OpenAI page that day


def _listed(input_usd: float, output_usd: float, source: str, **extra) -> dict:
    return {"input": input_usd, "output": output_usd, "source": source, "date": CHECKED, "verified": True, "fixture": False, **extra}


def _made_up(factor: int) -> dict:
    return {"input": 0.05 * factor, "output": 0.20 * factor, "source": None, "date": None, "verified": False, "fixture": True}


UNPRICED: dict = {"input": None, "output": None, "source": None, "date": None, "verified": False, "fixture": False}

_OPENAI = "https://developers.openai.com/api/docs/pricing"
_CLAUDE = "https://platform.claude.com/docs/en/about-claude/pricing"

PRICES: dict[str, dict] = {
    # "You pay per input token. Output tokens are free."
    "jev-1.14.0": _listed(0.042, 0.0, "https://docs.typesafe.ai/go/models.md"),
    "claude-opus-5-5": _listed(4.0, 20.0, _CLAUDE),
    "claude-sonnet-5-5": {**_listed(2.0, 10.0, _CLAUDE), "date": CHECKED_CLAUDE},
    "claude-haiku-5-5": {
        **_listed(
            0.10,
            0.50,
            _CLAUDE,
            note="Listed for prompts up to 100,000 tokens; above that 0.50 input and 2.50 output. A lookout's prompt is a few thousand tokens.",
        ),
        "date": CHECKED_CLAUDE,
    },
    # ai.google.dev/gemini-api/docs/pricing redirects to this page. Paid tier, standard.
    "gemini-3.6-flash": _listed(
        0.75,
        3.75,
        "https://aistudio.google.com/docs/pricing",
        valid_through="2026-12-31",
        note="The page lists 1.50 input and 7.50 output from 2027-01-01.",
    ),
    # Standard tier, short context. OpenAI lists two Terra models; SIEGE_TERRA_MODEL says which one is used.
    "gpt-6.1-terra": _listed(1.0, 5.0, _OPENAI),
    "gpt-5.6-terra": _listed(2.0, 12.0, _OPENAI),
    "gpt-6.2-sol": {
        **_listed(2.0, 10.0, _OPENAI, note="Standard tier, short context. Above 272K input tokens: 4.00 input and 15.00 output."),
        "date": CHECKED_CLAUDE,
    },
    "fixture-steady": _made_up(1),
    "fixture-slow": _made_up(20),
    "fixture-sloppy": _made_up(1),
    "fixture-pricey": _made_up(60),
}


def price_for(model_id: str) -> dict:
    """The price entry of a model, or the all-null entry when nobody checked its price."""
    return copy.deepcopy(PRICES.get(model_id, UNPRICED))


def cost_usd(price: dict, input_tokens: int | None, output_tokens: int | None) -> float | None:
    """List-price cost of one call, or None when the price or a token count is unknown."""
    if None in (price["input"], price["output"], input_tokens, output_tokens):
        return None
    return round((input_tokens * price["input"] + output_tokens * price["output"]) / 1_000_000, 10)
