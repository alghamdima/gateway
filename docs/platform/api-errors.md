# API errors

The reference for developers calling Lemru (SPEC API-08). It covers the inference routes of the gateway (`/v1/...`, `/openai/v1/...`, `/anthropic/v1/...`) and the control plane's `/api/v1/...`. There is no customer docs site yet; when there is, this page moves there.

## Answers (the public shape, 2026-12-01)

Every answer on the inference routes is the OpenAI standard, the same on every route and for every provider, with OpenRouter's additions, so an SDK pointed at Lemru sees what it sees on OpenAI or OpenRouter (`lib.PublicShaper`, with the shipped `client.extra_fields_placement: "headers"`):

- `id` is the platform's generation id, `gen-` and the gateway's request id, never the provider's (`chatcmpl-`, `resp_`, `msg_`); the same on every chunk of a stream, and in the `X-Generation-Id` header of every answer. `GET /api/v1/generation?id=gen-...` reads the request back (the bare id is read too).
- `model` is the model as the caller named it (`openai/gpt-4o`).
- `usage.cost` is what the request was charged, **in SAR** (the account's currency), exactly the ledger's amount, every attempt summed; `usage.is_byok` is `false`. On a chat stream it is on the usage chunk.
- Nothing of the engine's or the provider's own: no `extra_fields`, `tool_usage`, a chat completion's `speed` or `inference_geo`, and no `x-bifrost-*` header (the edge removes them).
- The Responses API keeps nothing at the provider, as OpenRouter's: `previous_response_id`, a stored `conversation`, `store: true` and `background: true` are refused with 400; send the whole conversation in `input`.

## Batches (2026-12-01)

`/api/v1/batches` is OpenRouter's Batch API: `POST` with `{model, endpoint, requests: [{custom_id, body}], completion_window?: "24h", metadata?}` (endpoint one of `/v1/chat/completions`, `/v1/responses`, `/v1/embeddings` for OpenAI-shaped providers, `/v1/messages` for Anthropic's) answers 202 with the batch object; `GET /api/v1/batches` (pages: `limit`, `cursor`), `GET /api/v1/batches/{id}`, `GET /api/v1/batches/{id}/results` (pages of `{id, custom_id, response: {status_code, request_id, body}, error}`; 410 once deleted) and `DELETE /api/v1/batches/{id}` (409 while it runs). The batch runs at the model's batch rate within 24 hours; its cost is held at create and charged once the provider has finished (`usage.cost`, in SAR, on the batch object; each result's body carries the batch's generation id and no cost of its own, since the ledger rounds the batch once). Only the key that made a batch reads it. Its prompts and results stay at the provider until it is deleted or the platform's keep period (30 days by default) ends. A batch is refused with 403 `retention_not_allowed` when the organization's data policy requires zero retention, and with 400 when a request inside it carries what a request sent alone could not (`stream`, `store: true`, a priority tier, an unknown parameter) or the model has no batch price. A file-based batch (`input_file_id`, OpenAI's SDK `batches.create`) is not taken, as on OpenRouter.

## Videos (2026-12-01)

`/api/v1/videos` is OpenRouter's Video API: `POST` with `{model, prompt, duration?, resolution?, aspect_ratio?, size?, frame_images?, input_references?, seed?}` answers 202 `{id, polling_url, status: "pending"}`; `GET /api/v1/videos/{id}` answers `{id, generation_id, status (pending, in_progress, completed, failed, expired), polling_url, unsigned_urls, expires_at, progress?, usage {cost, is_byok} (completed only, in SAR, from the ledger), error}`; `GET /api/v1/videos/{id}/content` passes the video on; `GET /api/v1/videos/models` lists the models with their durations, sizes, resolutions, aspect ratios and `pricing_skus` (USD a second, and SAR). The cost is held when the video is asked for and charged once it is made; a failed video is not charged. A duration or size outside the model's is refused; one not named is the model's default. Images go inline (data URIs). Only the key that asked reads a video. Refused under a zero-retention data policy, as OpenRouter's. `previous_job_id`, `callback_url` and upscaling are refused by name.

## The envelope

A request the product refuses before any provider is called gets an HTTP error status and this body:

```json
{
  "error": {
    "code": 402,
    "message": "This API key has reached its spending limit. Raise the limit, wait for it to reset, or lower max_tokens.",
    "type": "credits_key_limit",
    "metadata": {
      "limit_source": "key_limit",
      "reason": "key_limit_reached",
      "remedy_hint": "Raise this key's spending limit in the dashboard, or wait for it to reset.",
      "limit": 10,
      "spent": 9.9,
      "remaining": 0.1,
      "required": 0.036882,
      "limit_reset": "monthly",
      "resets_at": "2026-12-01T00:00:00Z",
      "currency": "SAR"
    }
  }
}
```

- `error.code` is the HTTP status, as a number. `error.message` is for people and may change. `error.type` is kept for OpenAI SDKs, which read `message`, `type` and `code`.
- **Branch on `metadata.limit_source` and `metadata.reason`**, never on the message.
- Amounts are SAR, as decimal numbers, with `currency: "SAR"`.
- `Retry-After` (seconds) is sent only when the same request can succeed later; `metadata.retry_after_seconds` repeats it. No `Retry-After` means retrying the same request will not help.
- On the public routes the body is the `error` object alone (since 2026-12-01): the engine's own fields beside it (`is_bifrost_error`, `status_code`, `extra_fields`) are taken out before it is written (`lib.PublicShaper`, `apps/gateway/transports/bifrost-http/lib/publicresponse.go`).
- On `/anthropic/v1/...` the body is Anthropic's envelope, `{"type":"error","error":{"type":"billing_error","message":...}}`, with the same `metadata` inside `error`. Anthropic's `type` follows the status: 401 `authentication_error`, 402 `billing_error`, 403 `permission_error`, 429 `rate_limit_error`.
- An error a provider gives about the request itself (its 400, 404, 413, 422: a bad parameter, a prompt that is too long) is passed on in the provider's words and has no `metadata`. Every other provider error is replaced by one of the `provider` rows below: the provider's own message, which may be about the platform's account with it, is never sent.
- An error after the response has started streaming keeps the 200 it began with; its body follows the same rules.

## Codes

| HTTP | `limit_source`     | `reason`                                       | When                                                                                                                                                                                                    | `Retry-After`                            | Other metadata                                                        |
| ---- | ------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------- |
| 401  | `key`              | `key_missing`                                  | No API key was sent                                                                                                                                                                                     | no                                       |                                                                       |
| 401  | `key`              | `key_invalid`                                  | The key does not exist, was deleted, or the header is malformed                                                                                                                                         | no                                       |                                                                       |
| 401  | `key`              | `key_disabled`                                 | The key is disabled; it can be enabled again. The credits plugin answers the same for the key of a member who left the organization until the gateway disables it (SPEC C2)                             | no                                       |                                                                       |
| 401  | `key`              | `key_expired`                                  | The key has expired; create a new one                                                                                                                                                                   | no                                       |                                                                       |
| 402  | `credits`          | `insufficient_balance`                         | The organization has no credit left                                                                                                                                                                     | no                                       | `balance`, `held`, `available`, `required`                            |
| 402  | `credits`          | `request_exceeds_balance`                      | The most this one request can cost is more than the whole balance; add credits or lower `max_tokens`                                                                                                    | no                                       | as above                                                              |
| 402  | `credits`          | `balance_held_by_requests_in_flight`           | The balance covers the request once requests still running finish                                                                                                                                       | yes                                      | as above                                                              |
| 402  | `key_limit`        | `key_limit_reached`                            | The key's spending limit for its window is used up                                                                                                                                                      | no                                       | `limit`, `spent`, `remaining`, `required`, `limit_reset`, `resets_at` |
| 402  | `key_limit`        | `request_exceeds_key_limit`                    | The most this one request can cost is more than the key's whole limit                                                                                                                                   | no                                       | as above                                                              |
| 402  | `workspace_budget` | `workspace_budget_reached`                     | A budget of the key's workspace is used up for its window: the workspace's keys together have spent it (the tightest budget is named)                                                                   | no                                       | `limit`, `spent`, `remaining`, `required`, `limit_reset`, `resets_at` |
| 402  | `workspace_budget` | `request_exceeds_workspace_budget`             | The most this one request can cost is more than a workspace budget's whole limit                                                                                                                        | no                                       | as above                                                              |
| 402  | `member_budget`    | `member_budget_reached`                        | A budget of the member who made the key is used up for its window: their keys together, across every workspace of the organization, have spent it (the tightest budget is named; SPEC C2)               | no                                       | `limit`, `spent`, `remaining`, `required`, `limit_reset`, `resets_at` |
| 402  | `member_budget`    | `request_exceeds_member_budget`                | The most this one request can cost is more than a member budget's whole limit                                                                                                                           | no                                       | as above                                                              |
| 402  | `credits`          | `plan_free_models_only`                        | The account is on the Free plan, which uses free models only (SPEC C3)                                                                                                                                  | no                                       |                                                                       |
| 400  | `credits`          | `model_priced_zero`                            | The model's price is 0 but staff do not offer it free: a price of 0 alone never gives a model away (SPEC C3)                                                                                            | no                                       |                                                                       |
| 403  | `credits`          | `free_models_disabled`                         | Staff switched free models off                                                                                                                                                                          | no                                       |                                                                       |
| 429  | `credits`          | `free_model_daily_limit`                       | The account used today's free-model requests (50 a day, 1,000 once it has bought credit, staff-set); resets at midnight in the platform's time zone (Saudi time to start; `resets_at` gives the moment) | yes, after `Retry-After`                 | `limit`, `limit_reset`, `resets_at`                                   |
| 400  | `credits`          | `free_request_too_large`                       | A free request carries more input than the staff-set ceiling (8,192 tokens to start, as the credits plugin estimates them); not counted                                                                 | no                                       | `max_input_tokens`, `input_tokens`                                    |
| 402  | `budget`           | `budget_exceeded`                              | A gateway budget is spent (not used for money today)                                                                                                                                                    | no                                       |                                                                       |
| 403  | `data_policy`      | `provider_not_allowed`                         | The organization's data policy allows no endpoint of this provider                                                                                                                                      | no                                       |                                                                       |
| 403  | `data_policy`      | `model_not_allowed`                            | The data policy does not allow this model                                                                                                                                                               | no                                       |                                                                       |
| 403  | `guardrail`        | `model_not_allowed`                            | An access policy (a guardrail) on the key, its creator or its workspace does not list this model; an admin of the organization changes it on the workspace's Guardrails page                            | no                                       |                                                                       |
| 403  | `guardrail`        | `provider_not_allowed`                         | A guardrail on the key, its creator or its workspace does not allow this provider. What the key made there before can still be read: a batch's status and results, a video's status and content         | no                                       |                                                                       |
| 403  | `request_type`     | `request_type_not_enabled`                     | The request type (speech, images, ...) is not switched on yet                                                                                                                                           | no                                       | `request_type`                                                        |
| 403  | `key`              | `key_has_no_organization`                      | The key belongs to no organization                                                                                                                                                                      | no                                       |                                                                       |
| 400  | `credits`          | `cost_cannot_be_bounded`                       | The request uses a feature whose cost cannot be bounded before it is sent (the message names it)                                                                                                        | no                                       |                                                                       |
| 400  | `credits`          | `model_not_priced`                             | The model has no price                                                                                                                                                                                  | no                                       |                                                                       |
| 400  | `credits`          | `model_not_offered`                            | The model is not on offer: staff have not published it yet, or have hidden it                                                                                                                           | no                                       |                                                                       |
| 400  | `request_type`     | `request_empty`                                | The request has no body                                                                                                                                                                                 | no                                       |                                                                       |
| 429  | `rate_limit`       | `request_limit_reached`, `token_limit_reached` | The organization is over a rate limit of its plan, or of its own: requests a second or a minute, tokens a minute (ADR 0022; `window` is `1s` or `1m`)                                                   | yes, until the window resets             | `limit_kind`, `limit`, `used`, `window`, `resets_at`                  |
| 503  | `service`          | `ledger_unavailable`                           | Credits or prices could not be read; temporary                                                                                                                                                          | yes                                      |                                                                       |
| 503  | `service`          | `credits_not_configured`                       | The gateway is misconfigured; retrying will not fix it                                                                                                                                                  | no                                       |                                                                       |
| 503  | `service`          | `catalog_unavailable`                          | `GET /api/v1/models` could not reach the model catalog                                                                                                                                                  | yes                                      |                                                                       |
| 503  | `provider`         | `provider_unavailable`                         | The model's provider refused the platform (its account, key, quota or billing there). Nothing is wrong with the request or the caller's account; use another model or try later                         | no                                       |                                                                       |
| 429  | `provider`         | `provider_rate_limited`                        | The model's provider is limiting the platform's requests                                                                                                                                                | yes, when the provider said for how long |                                                                       |
| 502  | `provider`         | `provider_error`                               | The model's provider failed or timed out                                                                                                                                                                | no fixed time; retry with backoff        |                                                                       |

A refusal names only the caller's own key and organization; it never carries another customer's data or a provider key.

## Management keys (`/api/v1/keys`)

A `guardrail` refusal means the name the request asked for is not on the key's list (or the request named no model while the key has a list). A model that is on the list is never refused under this source: if the provider keys the data policy leaves cannot serve it, the request fails later, at key selection, as a provider error. The one case the gateway cannot tell apart is a key alias (a second name a provider key gives a model): an alias the permitted keys do not define is answered `guardrail`, `model_not_allowed`, since the name asked for is not on the list. The product defines no key aliases.

A refusal of the data policy or of a guardrail does not stop a request's own `fallbacks`: each fallback is a new attempt that goes through the same checks, so it is served only if the key may use it.

The routes for managing API keys (KEYS-07) take a management key and answer refusals in the same envelope, with `limit_source: "management_key"`:

| Status | `reason`            | When                                                                                       |
| ------ | ------------------- | ------------------------------------------------------------------------------------------ |
| 401    | `key_missing`       | No `Authorization: Bearer` header                                                          |
| 401    | `key_invalid`       | Not a management key: unknown, or an API key                                               |
| 401    | `key_disabled`      | The management key is disabled                                                             |
| 401    | `key_expired`       | The management key has expired                                                             |
| 403    | `creator_not_admin` | The member who made it is no longer an owner or admin of the organization                  |
| 403    | `not_in_plan`       | The organization's plan no longer has management keys                                      |
| 403    | `read_only`         | A read-only management key tried anything but reading                                      |
| 404    | `key_not_found`     | No such API key within the management key's reach (its organization, or its one workspace) |

A body that does not fit is a 400 naming the field; a `creator_user_id` who is not a member, or a key moved to a workspace its member does not belong to, is a 409, as OpenRouter's. A management key sent to `/api/v1/key`, `/api/v1/credits` or an inference route is refused there as an unknown API key.

## Checking a key before calling

`GET /api/v1/key` with the key itself (`Authorization: Bearer <key>`) returns its `label`, `name`, `limit`, `limit_remaining`, `limit_reset` (`daily`, `weekly`, `monthly` or null), `limit_resets_at`, `usage` (all time, and `usage_daily`, `usage_weekly`, `usage_monthly`), `expires_at` and `currency: "SAR"`. Windows are UTC calendar days, ISO weeks (from Monday) and calendar months. A refused key gets the 401s above.

## Where it is built

- The envelope: `apps/gateway/core/schemas/refusal.go` (`Refusal`, `NewRefusalError`), written by `ErrorField.MarshalJSON` (`core/schemas/bifrost.go`); `Retry-After` by `lib.ApplyRefusalHeaders` (`transports/bifrost-http/lib/responseheaders.go`); the Anthropic shape in `core/providers/anthropic/errors.go`.
- A provider's own response headers never reach the caller (`ForwardProviderResponseHeaders`, `apps/gateway/transports/bifrost-http/lib/responseheaders.go`): they name the platform's account with it (organization, project, workspace, rate limits) and its request ids. Nor does `extra_fields.provider_response_headers` or the routing key's name. A provider's error is replaced by the product's when its status says it is about the account (401, 402, 403, 429) or when the engine classes it as the account's at any status (an empty balance, a key's access to a model, the account's location; `bifrost.ClassifyFailure`).
- Credits, key limits, request types, the ledger: `apps/gateway/plugins/credits/refusals.go`. Rate limits: `apps/gateway/plugins/credits/ratelimit.go` (ADR 0022).
- Provider errors the caller is not shown: `apps/gateway/transports/bifrost-http/lib/errorsanitizer.go` (`hideProviderAccountError`).
- Keys, data policy, budgets: `apps/gateway/plugins/governance/main.go` (`refusal`, `defaultRefusal`, `unusablePermit`). The engine's own rate limits (`store.go`, `RateLimitError`, reason `rate_limited`) are not set by the product.
- The control plane: `packages/api/src/modules/v1/router.ts` and `auth.ts`.
- A new `limit_source` or `reason` is added to this page in the same change.
