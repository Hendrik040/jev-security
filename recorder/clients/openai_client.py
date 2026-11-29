"""OpenAI's Terra and GPT-6.2 Sol, through the OpenAI SDK (Responses API).

Both are called with medium reasoning effort and the answer forced into the
schema from `recorder.questions` (strict structured output). Terra's model id is
not fixed in this repo: it comes from SIEGE_TERRA_MODEL. Sol is gpt-6.2-sol. Reasoning tokens are part of the
reported output tokens and are billed as output.
"""

from __future__ import annotations

import json

import openai

from recorder.clients.base import TIMEOUT_S, CallFailed, LookoutClient, Reply, http_failure
from recorder.prices import price_for
from recorder.questions import llm_prompt
from recorder.scenario import Event

BASE_URL = "https://api.openai.com/v1"
REASONING_EFFORT = "medium"


class OpenAIClient(LookoutClient):
    """One OpenAI reasoning model as a lookout."""

    name: str
    settings = {"reasoning_effort": REASONING_EFFORT}

    def __init__(self, api_key: str, model_id: str, *, transport=None, **timing):
        self.model_id = model_id
        super().__init__(price_for(model_id), **timing)
        self._sdk = openai.OpenAI(
            api_key=api_key,
            base_url=BASE_URL,
            timeout=TIMEOUT_S,
            max_retries=0,  # the one retry is made in LookoutClient.ask
            http_client=openai.DefaultHttpxClient(transport=transport) if transport else None,
        )

    def _call(self, event: Event) -> Reply:
        prompt = llm_prompt(event)
        try:
            response = self._sdk.responses.create(
                model=self.model_id,
                instructions=prompt.system,
                input=prompt.user,
                reasoning={"effort": REASONING_EFFORT},
                text={"format": {"type": "json_schema", "name": "lookout_report", "schema": prompt.schema, "strict": True}},
                store=False,
            )
        except openai.APITimeoutError:
            raise CallFailed("timeout") from None
        except openai.APIConnectionError:
            raise CallFailed("connection error") from None
        except openai.APIStatusError as error:
            raise http_failure(error.status_code, error.response.headers) from None
        except openai.APIError:
            raise CallFailed("api error") from None

        usage = response.usage
        input_tokens, output_tokens = (usage.input_tokens, usage.output_tokens) if usage else (None, None)
        parts = [part for item in response.output if item.type == "message" for part in item.content]
        if any(part.type == "refusal" for part in parts):
            return Reply(None, input_tokens, output_tokens, error="refusal")
        try:
            judgment = json.loads("".join(part.text for part in parts if part.type == "output_text"))
        except ValueError:
            judgment = None
        return Reply(judgment, input_tokens, output_tokens)


class TerraClient(OpenAIClient):
    name = "terra-medium"


class SolClient(OpenAIClient):
    name = "sol-6.2"
    model_id = "gpt-6.2-sol"

    def __init__(self, api_key: str, *, transport=None, **timing):
        super().__init__(api_key, SolClient.model_id, transport=transport, **timing)
