# Batches (C8, 2026-12-01)

Owner's decisions (2026-12-01): OpenRouter's shape (the requests inline in JSON; no public Files API, so OpenAI's SDK `batches.create`, which needs an uploaded file, does not work, as on OpenRouter), and prompts and results kept at the provider like OpenRouter: until the customer deletes the batch or a staff-set period (30 days by default) ends, and refused when the caller's data policy forbids keeping them.

## What OpenRouter does (its docs, 2026-12-01)

- `POST /api/v1/batches` `{model, endpoint, requests: [{custom_id, body}], completion_window: "24h", metadata?}` answers 202 with the batch object; `endpoint` is one of `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1/embeddings`; one model and one endpoint per batch; up to 200 MB.
- `GET /api/v1/batches`, `GET /api/v1/batches/{id}`, `GET /api/v1/batches/{id}/results` (pages of `{id, custom_id, response: {status_code, request_id, body}, error}`, `limit` 1 to 1000, `cursor`, `has_more`, `next_cursor`), `DELETE /api/v1/batches/{id}` in a terminal status (409 before). No cancel.
- The batch object: `id, object: "batch", endpoint, model, completion_window, status (validating, in_progress, finalizing, completed, failed, expired, cancelling, cancelled), created_at, finalized_at, provider, expires_at, request_counts {total, completed, failed}, usage {prompt_tokens, completion_tokens, total_tokens, cost, is_byok}, results, error`.
- Each result body is the sync endpoint's shape; its `id` is a generation id and its `usage.cost` what that item cost. Batch price: the model's batch rate (typically half). Results and stored requests are deleted 30 days after they are written, or on delete; billing records stay.

## What the engine has (mapped 2026-12-01)

- Native routes `/v1/batches` (create, list, retrieve, cancel, results; no delete), inline `requests` uploaded as JSONL by the OpenAI provider itself; results come back inline as JSON.
- `batch_jobs` (logging plugin) and the accounting sweeper (`framework/jobaccounting`): polls every minute, prices successful rows at the batch rate (`CalculateBatchCostDetailsForUsage`; a provider-reported cost first, else the `*_batches` rate, else half the standard rate), reports once per batch to one `UsageReporter` (governance), idempotent on its markers; unpriceable jobs are never reported.
- Object ownership per virtual key (`EnforceVKObjectOwnership`, `provider_objects`): another key's batch is a 404.
- Nothing deletes provider files after a batch.

## What the reads decided (2026-12-01)

- The provider gets each item's raw body (the OpenAI provider writes `Body` into the JSONL as it is): the hold parses every item as the typed request of its endpoint, refuses any key the typed request does not carry, and writes `store: false` and the batch's model into the raw body itself, so what is bounded is what is sent.
- Endpoints a provider runs: chat, responses and embeddings on OpenAI-shaped batch providers, messages on Anthropic's; another pair is refused.
- The hold is linked before the call: the reservation carries the request id, which `batch_jobs.source_log_id` keeps, and the report names it. `Settle` charges a hold the reaper already released.
- The engine prices a batch only when every usage-bearing row prices; one model per batch with an explicit batch rate makes a partial batch rare: it releases the hold, charges nothing and alerts staff.
- An explicit batch rate is read from the price entry (`input_cost_per_token_batches`), not from the cost details, which carry the half-rate default.
- Deleting runs in the gateway, pinned to the batch's provider key as the sweeper's polls are (every provider has `BatchDelete` and `FileDelete`); the control plane asks for it on DELETE and when the keep period ends.
- A batch does not take the per-minute token limit (OpenRouter limits batches by count in progress); key limits and budgets stay held until it settles, which may be in a later window.
- Each result's `usage.cost` is left out: the ledger rounds the batch once, so item costs in SAR would not sum to it. The batch's `usage.cost` is the ledger's.

## The build

1. **The hold (credits plugin).** A batch create is billable: each inline item is made the request of its endpoint and goes through the sync checks (refusals, `store: false`, the token bound); priced at the model's batch rate with the engine's batch function, refused when the model has no explicit batch rate (the engine's half-rate guess could charge less than the provider bills) and when the caller's data policy forbids storage; the sum is held as one reservation that outlives the request (staff-set lifetime, 48 h by default), linked to the provider's batch id once the provider answers. Staff limits: requests per batch, bytes per batch, batches in progress per organization.
2. **The charge.** A reporter for the credits ledger beside governance's (the sweeper takes one: a fan-out), told the provider's job id; it charges the batch's cost at the hold's rate, idempotent on the job, even after the hold's lifetime; an unpriceable batch releases its hold, charges nothing and alerts staff (reconciliation shows the provider's bill). Failed and expired items are not charged.
3. **The public API (control plane, `modules/batches`).** `/api/v1/batches` in OpenRouter's shape, reached with the customer's key and passed to the gateway's native routes with it (the plugin holds, governance checks ownership); the batch object and results reshaped: our `batch-` id, the model as named, `usage.cost` in SAR from the ledger, each result's `id` a generation id; a `batch` table (organization, workspace, key, provider, provider batch id, model, endpoint, counts, keep-until, deleted); DELETE in a terminal status deletes the provider's input, output and error files; a job deletes them when the keep period ends; errors in the public shape.
4. **Proof.** Unit tests of the bound; the credits e2e with a mock provider serving files and batches, a short sweep interval, and the gateway restarted between create and settle; the API suite with the binary; live on staging with an OpenAI batch through the edge.
5. **Records.** `api-errors.md` ("Answers"), STATE, SPEC, MODIFICATIONS, the baseline, the after-deploy list (batch rates imported, the staff settings).

Not in this piece: a public Files API (OpenRouter's serves containers), cancel (OpenRouter has none), a webhook (`callback_url`), workspace-wide visibility of batches (the engine binds each to its key; OpenRouter shows a workspace's batches to all its keys).
