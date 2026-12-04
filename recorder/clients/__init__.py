"""The lookouts: four real model clients and four fixture fakes behind one interface.

    client = make_client("jev")          # or gemini-flash, opus-5.5, terra-medium, fake:steady, ...
    answer = client.ask(event)           # an Answer, also when the call failed

Keys and model ids are read from the environment here and nowhere else:

    jev            TYPESAFE_API_KEY
    jev-v2         TYPESAFE_API_KEY (Jev asked the version 2 questions, recorder/questions_v2.py)
    gemini-flash   GEMINI_API_KEY or GOOGLE_API_KEY, SIEGE_GEMINI_MODEL (default gemini-3.6-flash)
    opus-5.5       ANTHROPIC_API_KEY
    sonnet-5.5     ANTHROPIC_API_KEY
    haiku-5.5      ANTHROPIC_API_KEY
    terra-medium   OPENAI_API_KEY, SIEGE_TERRA_MODEL (no default)
    sol-6.2        OPENAI_API_KEY (model gpt-6.2-sol)

This module does not read `.env`; whoever starts a recording puts the keys into
the environment. A fake needs no key and imports no SDK.
"""

from __future__ import annotations

import os

from recorder.clients.base import Answer, Client, ConfigError
from recorder.clients.fake import PROFILES, FakeClient
from recorder.prices import PRICES

CLIENT_NAMES = ("jev", "jev-v2", "gemini-flash", "opus-5.5", "sonnet-5.5", "haiku-5.5", "terra-medium", "sol-6.2")
FAKE_NAMES = tuple(f"fake:{profile}" for profile in PROFILES)

# Listed on Google's price page on 2026-11-27. Not yet confirmed by a call.
GEMINI_DEFAULT_MODEL = "gemini-3.6-flash"

__all__ = ["Answer", "Client", "ConfigError", "CLIENT_NAMES", "FAKE_NAMES", "make_client"]


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def _key(name: str, lookout: str, also: str | None = None) -> str:
    """The key in `name`, else the one in `also` (a second name the same key goes by)."""
    key = _env(name) or (_env(also) if also else "")
    if not key:
        if also:
            raise ConfigError(
                f"Neither {also} nor {name} is set. The lookout {lookout!r} needs one of them "
                "in the environment (see .env.example)."
            )
        raise ConfigError(f"{name} is not set. The lookout {lookout!r} needs it in the environment (see .env.example).")
    return key


def make_client(name: str) -> Client:
    """Build the lookout called `name`. Raises ConfigError before anything is sent if it cannot be set up."""
    if name in FAKE_NAMES:
        return FakeClient(name.removeprefix("fake:"))
    if name == "jev":
        from recorder.clients.jev import JevClient

        return JevClient(_key("TYPESAFE_API_KEY", name))
    if name == "jev-v2":
        from recorder.clients.jev_v2 import JevV2Client

        return JevV2Client(_key("TYPESAFE_API_KEY", name))
    if name == "gemini-flash":
        from recorder.clients.gemini import GeminiClient

        # .env.example calls the key GOOGLE_API_KEY; GEMINI_API_KEY is Google's other name for it and wins.
        return GeminiClient(_key("GEMINI_API_KEY", name, also="GOOGLE_API_KEY"), _env("SIEGE_GEMINI_MODEL") or GEMINI_DEFAULT_MODEL)
    if name in ("opus-5.5", "sonnet-5.5", "haiku-5.5"):
        from recorder.clients.anthropic_client import HaikuClient, OpusClient, SonnetClient

        claude = {"opus-5.5": OpusClient, "sonnet-5.5": SonnetClient, "haiku-5.5": HaikuClient}[name]
        return claude(_key("ANTHROPIC_API_KEY", name))
    if name == "terra-medium":
        model_id = _env("SIEGE_TERRA_MODEL")
        if not model_id:
            listed = ", ".join(model for model in PRICES if "terra" in model)
            raise ConfigError(
                "SIEGE_TERRA_MODEL is not set. Set it to the OpenAI model id of Terra; there is no default, "
                f"because the id was never confirmed. OpenAI's price page lists: {listed}."
            )
        from recorder.clients.openai_client import TerraClient

        return TerraClient(_key("OPENAI_API_KEY", name), model_id)
    if name == "sol-6.2":
        from recorder.clients.openai_client import SolClient

        return SolClient(_key("OPENAI_API_KEY", name))
    raise ConfigError(f"Unknown lookout {name!r}. Choose from: {', '.join(CLIENT_NAMES + FAKE_NAMES)}.")
