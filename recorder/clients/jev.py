"""Jev, through the TypeSafe SDK.

The request is exactly `recorder.questions.jev_request(event)`: pinned model,
the state, four typed questions. Jev returns probabilities, so `kind_probs` is
filled and `severity` is the expected level (it may fall between two levels).
"""

from __future__ import annotations

import typesafe_sdk
from typesafe_sdk import RetryPolicy, TypeSafeClient

from recorder.clients.base import TIMEOUT_S, CallFailed, LookoutClient, Reply, http_failure
from recorder.prices import price_for
from recorder.questions import JEV_MODEL, jev_request
from recorder.scenario import Event

BASE_URL = "https://api.typesafe.ai"


class JevClient(LookoutClient):
    name = "jev"
    model_id = JEV_MODEL
    settings: dict = {}  # everything Jev is sent, the pinned model included, is in `jev_request`
    whole_severity = False
    questions = "v1"

    def __init__(self, api_key: str, *, transport=None, **timing):
        super().__init__(price_for(self.model_id), **timing)
        self._sdk = TypeSafeClient(
            api_key=api_key,
            base_url=BASE_URL,
            timeout=TIMEOUT_S,
            retry=RetryPolicy(max_retries=0),  # the one retry is made in LookoutClient.ask
            compression=False,
            transport=transport,
        )

    def _ask_jev(self, body: dict):
        """One SDK call with `body`; the response, or `CallFailed` with a short word."""
        try:
            response = self._sdk.system_one(body["state"], body["questions"], model=body["model"])
        except typesafe_sdk.TypeSafeAPITimeoutError:
            raise CallFailed("timeout") from None
        except typesafe_sdk.TypeSafeAPIConnectionError:
            raise CallFailed("connection error") from None
        except typesafe_sdk.TypeSafeAPIResponseValidationError:
            raise CallFailed("invalid answer") from None
        except typesafe_sdk.TypeSafeAPIError as error:
            raise http_failure(error.status, error.headers) from None
        return response

    def _call(self, event: Event) -> Reply:
        response = self._ask_jev(jev_request(event))

        def said(question: str, field: str):
            return getattr(response.answers.get(question), field, None)

        judgment = {
            "any_attack": said("any_attack", "noul"),
            "hostile": said("hostile", "noul"),
            "kind": said("kind", "choice"),
            "kind_probs": said("kind", "probabilities"),
            "severity": said("severity", "score"),
        }
        return Reply(judgment, response.usage.input_tokens, response.usage.output_tokens)
