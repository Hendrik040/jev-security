"""Gemini Flash, through the google-genai SDK.

Called at the lowest thinking level the SDK names (`MINIMAL`), with the answer
forced into the schema from `recorder.questions` (`response_json_schema`).
Thinking tokens are billed as output, so they are counted as output.
"""

from __future__ import annotations

import json

import httpx2
from google import genai
from google.genai import errors, types

from recorder.clients.base import TIMEOUT_S, CallFailed, LookoutClient, Reply, http_failure
from recorder.prices import price_for
from recorder.questions import llm_prompt
from recorder.scenario import Event

BASE_URL = "https://generativelanguage.googleapis.com/"
THINKING_LEVEL = types.ThinkingLevel.MINIMAL  # the lowest the SDK names
_BLOCKED = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"}


class GeminiClient(LookoutClient):
    name = "gemini-flash"
    settings = {"thinking_level": THINKING_LEVEL.value}

    def __init__(self, api_key: str, model_id: str, *, transport=None, **timing):
        self.model_id = model_id
        super().__init__(price_for(model_id), **timing)
        self._sdk = genai.Client(
            api_key=api_key,
            vertexai=False,
            http_options=types.HttpOptions(
                base_url=BASE_URL,
                timeout=int(TIMEOUT_S * 1000),
                retry_options=types.HttpRetryOptions(attempts=1),  # the one retry is made in LookoutClient.ask
                # Our own HTTP client, so that a timeout is always an httpx2 exception.
                httpx_client=httpx2.Client(transport=transport, timeout=TIMEOUT_S),
            ),
        )

    def _call(self, event: Event) -> Reply:
        prompt = llm_prompt(event)
        try:
            response = self._sdk.models.generate_content(
                model=self.model_id,
                contents=prompt.user,
                config=types.GenerateContentConfig(
                    system_instruction=prompt.system,
                    response_mime_type="application/json",
                    response_json_schema=prompt.schema,
                    thinking_config=types.ThinkingConfig(thinking_level=THINKING_LEVEL),
                ),
            )
        except httpx2.TimeoutException:
            raise CallFailed("timeout") from None
        except httpx2.TransportError:
            raise CallFailed("connection error") from None
        except errors.APIError as error:
            raise http_failure(error.code, getattr(error.response, "headers", None)) from None

        usage = response.usage_metadata
        input_tokens = usage.prompt_token_count if usage else None
        output_tokens = (usage.candidates_token_count or 0) + (usage.thoughts_token_count or 0) if usage else None
        feedback, candidates = response.prompt_feedback, response.candidates or []
        finish = candidates[0].finish_reason if candidates else None
        if (feedback and feedback.block_reason) or getattr(finish, "value", finish) in _BLOCKED:
            return Reply(None, input_tokens, output_tokens, error="refusal")
        try:
            judgment = json.loads(response.text or "")
        except ValueError:
            judgment = None
        return Reply(judgment, input_tokens, output_tokens)
