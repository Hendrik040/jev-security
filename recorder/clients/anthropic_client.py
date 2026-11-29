"""Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5, through the Anthropic SDK.

The three are asked the same way; only the model id differs. Each is called with
API defaults: no thinking setting, no effort setting, no sampling
parameters, no prompt caching and no fallback model. A fallback would let a
different model answer under Opus's name, so a refusal is recorded as a
refusal. API defaults are not the same on all three: thinking is adaptive on
each, effort defaults to medium on Opus 5.5 and Haiku 5.5 and to high on Sonnet
5.5. That is how each model comes out of the box, and meta.json records it as
"API default". The answer is forced into the schema from `recorder.questions` with
`output_config.format`.
"""

from __future__ import annotations

import json

import anthropic

from recorder.clients.base import TIMEOUT_S, CallFailed, LookoutClient, Reply, http_failure
from recorder.prices import price_for
from recorder.questions import llm_prompt
from recorder.scenario import Event

BASE_URL = "https://api.anthropic.com"
# `max_tokens` is required. Thinking counts toward it, so it is set well above the few
# tokens the answer needs; a low cap would cut answers off and record that as the model's fault.
MAX_TOKENS = 16000


class ClaudeClient(LookoutClient):
    """One Claude model as a lookout. Subclasses name the lookout and the model id."""

    name: str
    model_id: str
    settings = {"max_tokens": MAX_TOKENS, "thinking": "API default", "effort": "API default"}

    def __init__(self, api_key: str, *, transport=None, **timing):
        super().__init__(price_for(self.model_id), **timing)
        self._sdk = anthropic.Anthropic(
            api_key=api_key,
            base_url=BASE_URL,
            timeout=TIMEOUT_S,
            max_retries=0,  # the one retry is made in LookoutClient.ask
            http_client=anthropic.DefaultHttpxClient(transport=transport) if transport else None,
        )

    def _call(self, event: Event) -> Reply:
        prompt = llm_prompt(event)
        try:
            message = self._sdk.messages.create(
                model=self.model_id,
                max_tokens=self.settings["max_tokens"],
                system=prompt.system,
                messages=[{"role": "user", "content": prompt.user}],
                output_config={"format": {"type": "json_schema", "schema": prompt.schema}},
            )
        except anthropic.APITimeoutError:
            raise CallFailed("timeout") from None
        except anthropic.APIConnectionError:
            raise CallFailed("connection error") from None
        except anthropic.APIStatusError as error:
            raise http_failure(error.status_code, error.response.headers) from None
        except anthropic.APIError:
            raise CallFailed("api error") from None

        usage = message.usage
        # Without `cache_control` the two cache counts are zero; they are added so the count stays whole if that changes.
        input_tokens = usage.input_tokens + (usage.cache_creation_input_tokens or 0) + (usage.cache_read_input_tokens or 0)
        if message.stop_reason == "refusal":
            return Reply(None, input_tokens, usage.output_tokens, error="refusal")
        text = next((block.text for block in message.content if block.type == "text"), "")
        return Reply(_parse(text), input_tokens, usage.output_tokens)


class OpusClient(ClaudeClient):
    name = "opus-5.5"
    model_id = "claude-opus-5-5"


class SonnetClient(ClaudeClient):
    name = "sonnet-5.5"
    model_id = "claude-sonnet-5-5"


class HaikuClient(ClaudeClient):
    name = "haiku-5.5"
    model_id = "claude-haiku-5-5"


def _parse(text: str):
    try:
        return json.loads(text)
    except ValueError:
        return None
