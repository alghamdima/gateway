# Money rules (read before changing the money path)

The rules every change to the money path keeps. They are gathered here from the root `AGENTS.md`,
`docs/platform/STATE.md` and the ADRs named in each line; when this file and an ADR disagree, the
ADR and the code are right: fix this file.

## When to read this file

Before a change to any of these:

- `apps/gateway/plugins/credits/**` (holds, settlement, bounds, rates, free requests, rate limits,
  batches, videos, images, speech, transcription, rerank).
- `apps/gateway/framework/jobaccounting/**` (batch and video settlement) and
  `apps/gateway/transports/bifrost-http/server/batchaccounting.go`.
- `apps/gateway/framework/modelcatalog/pricing.go`, `framework/modelcatalog/datasheet/cost.go` and
  `datasheet/videopricing.go` (how a usage is priced).
- `apps/gateway/core/streamusage/**`, and any provider code that fills `Usage` or `BilledUsage`.
- Anything that adds a request type, or changes which request types `classify` in
  `plugins/credits/plugin.go` allows.
- `packages/api/src/modules/{credits,payments,pricing,model-prices,promo-codes,reconciliation,batches,videos,plans,catalog,keys,workspaces,members,budget-policies}`.
- `packages/db/src/schema/{credits,pricing,model-prices,payments,promo-codes,plans,limits,keys,batches,catalog,workspaces,budget-policies}.ts`
  and any migration that touches their tables (the plugin reads `catalog_model_endpoint`,
  `catalog_settings`, `workspace_budget`, `budget_policy`,
  `budget_policy_assignment`, `workspace_member`, among others) or the function
  `budget_policies_of_key` (migration 0093).

## The unit and the conversion (ADR 0017)

- Every amount the ledger and the settings hold is `bigint` micro-SAR (1 SAR = 1,000,000). Never a
  float, never a decimal string, never USD in a ledger column.
- Provider costs are USD. They are converted **once per attempt** at the effective rate
  `ceil(official x (10,000 + spread) / 10,000)`, with exact rational arithmetic on the float's value
  (`money.go`), never float multiplication.
- The **hold rounds up**; the **charge rounds half up**, at the rate stored on the hold, whatever
  staff set meanwhile (`ceilMicroSAR` and `toMicroSAR`, `money.go`). A charge that rounds to zero
  writes no entry.
- Each usage entry stores the official rate, the spread, the effective rate and `cost_micro_usd`.
- Revenue is the top-up fee only: a request is charged its provider's cost, no markup (ADR 0010 amendment).

## Holds and settlement (ADR 0001, 0009, 0013)

- **Fail closed.** No organization, no price, no bound, or the ledger unreachable: refuse. A gateway
  that cannot account for a request does not serve it. A plugin that cannot be configured refuses
  every request; it never serves for free.
- **Request types are an allowlist** (`classify`). A new type is refused until it has a bound of its
  own, a price and tests.
- **The hold is the most the attempt can cost**: the measured input, the most output the request or
  the model allows, times every completion (`n`, `best_of`), every turn the gateway runs itself
  (tool search: `toolsearch.MaxTurns`), every image, second or character the request can produce.
  If the most cannot be known, the request is refused (`refuseUnbounded`), not guessed.
- **Every limit rests on that hold.** The charge is what the provider billed, whatever was held
  (`settleSQL` has no cap, and must not get one: no markup, no discount), while the balance, key
  limits, budgets and budget policies are checked against the hold. So a bound that misses
  something the provider bills lets a request past limits it should not pass. What a provider adds
  to the input without the request showing it is part of the bound: the system prompt Anthropic
  puts before a request with tools (`toolUsePromptTokens`, `bounds.go`; staging 2026-12-01: held
  2,716 micro-SAR, charged 6,135). Such an allowance is held and never charged: an answer without
  usage is charged for the input as measured (`tokenBound`'s `allowance`, `countMissingUsage`).
- **The hold is our best upper bound from the providers' documented figures**, each named with its
  page and the date read beside the figure. It is never a reason to refuse an image or a document
  (owner, 2026-12-03, as OpenRouter: the cost is estimated up front, the charge is the actual cost,
  the balance may end below zero, and then every hold is refused until credit is added:
  `reserveSQL`'s `balance - held >= $3`, `store.go`). A charge above its hold is reported to staff
  (the safety net below).
  - An image inside a request is held, per image (`imagetokens.go`): the most its model's provider
    documents (OpenAI by model and by the request's `detail`, up to 36,001 tokens at `auto` and
    `original` on its current models and 48,169 on gpt-4o-mini; Claude 4,784; Gemini 3 and 4
    2,240); for a model of those families the page does not size, the family's largest documented
    figure (OpenAI: the gpt-6-astra row; Gemini: 2,240), which is not the model's own; for any
    other model, 2,000. The family is the model's name or the provider serving it. The measured
    input counts every image at 2,000, as before the figures: that is what a free request's input
    is capped by and what an answer without usage is charged for; the rest of a model's figure is
    an allowance, held and never charged (a hold may be padded, a charge may not), and no part
    of the tokens the rate limit reserves.
  - A document inside a request (a PDF) is held by its bytes, as text is. A provider may bill each
    page as an image as well: not bounded, see `docs/platform/STATE.md`.
  - A prompt whose bytes, at a token a byte, could be above a price tier whose rates are dearer is
    held at that tier's rates, the whole of it, a batch's requests too (`tierCost`,
    `priceTiers`). Only a `data:image/` URL on an image part of a message is taken out of that
    text, an image being the tokens it is held for; nothing under `tools` ever is. The measure stays at `input_bytes_per_token`.
- **The safety net changes no charge.** An attempt that cost more than its hold is logged at error
  level and its settlement marked `charged_over_hold` (`markOverHold`, `settle.go`), by what the
  provider billed, charged or not. The daily reconciliation lists them per organization, request
  type, provider and model (`overHold`: the marked entries, read through their own index, migration
  `0094`, and failed attempts whose uncharged cost is above their hold), shows them at
  `/admin/reconciliation` and emails staff. Each one is a bound to fix, not a charge to correct.
- **One hold per attempt.** Each fallback takes its own hold; the retry loop inside one attempt does
  not take another.
- **Settlement is idempotent** on `usage:<reservation id>`; it charges a hold the reaper already
  released, unless the account was closed since (its organization deleted): the entry is written
  only under the account's row lock (`settleSQL`'s `live`), so nothing lands after a `closure`. An attempt that fails is never charged, even when the provider billed tokens before it
  failed (owner 2026-11-29, as OpenRouter): it releases its hold and writes no entry, and the
  provider's cost is kept on the hold (`uncharged_cost_micro_usd`) for reconciliation. A reply the
  caller stopped is not a failure: what was received (`BilledUsage`) is charged.
- **Key limits and workspace budgets** count usage entries plus open holds, under per-key and
  per-workspace advisory locks (ADR 0013). A member has no budget outside the budget policies
  (the organization-wide one was removed on 2026-12-04, migration 0099).
- **Budget policies** (guardrails, `docs/platform/plans/governance-and-broadcast.md`): never a
  pool, and never compiled into a key's limit. Which apply to a key and what
  each has spent is one definition, the database's `budget_policies_of_key`; the hold reads it
  under the key's and the member's advisory locks (taken in the order key, workspace, member) and
  checks each budget on its own before it holds, in the same transaction. A key under no policy
  must keep paying no statement for them. A limit that is raised does not reset the count.
- **Jobs (batches, videos)** keep their hold, named by the request id (`MarkJob`), until the job's
  accounting reports what ran; the job is charged what it cost at the hold's rate. A batch cannot be
  deleted before it is charged (409, commit 0839efc3).

## Rate limits (ADR 0022)

- `plugins/credits/ratelimit.go` counts a request in `rate_limit_usage` once, before anything is
  priced or held, paid or free; its tokens are reserved at the most it can use and corrected when the
  usage is known.
- A refusal is 429 with `Retry-After` and the contract in `docs/platform/api-errors.md`; a count that
  cannot be read refuses the request (503), it never lets it through.

## Free requests (SPEC C3; `docs/platform/plans/openrouter-alignment.md`, B1 and B2)

- A free request takes no hold and writes no entry. One statement decides it (`countFreeSQL`,
  `store.go`): the switch, the key, the balance, the input ceiling, the day's limit and the minute's,
  and it counts the request only when all of them pass, so a refused request is counted nowhere.
- A balance below zero refuses free models too, 402 `insufficient_balance` (as OpenRouter). Zero,
  or no account yet, is not below zero.
- The minute's limit is for every account (`catalog_settings.free_requests_per_minute`, staff-set),
  counted on the day's row as `rate_limit_usage` counts a minute. Its 429 and the day's name the
  limit in `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (milliseconds
  since the epoch); no other answer carries them.

## Credit lots, expiry and refunds (ADR 0019)

- Every grant (top-up, promo credit, positive staff adjustment) is a `credit_lot`, written in the same
  transaction as its ledger entry by `applyEntryIn`, the only path a grant takes.
- A lot is immutable (trigger); the expiry job may set its `expired_at` once.
- What is left of a lot is not stored: it is worked out from the ledger (`attributeLots`,
  `packages/api/src/modules/credits/lots.ts`). Refunds (`refund.ts`), expiry (`expiry.ts`), promo
  clawback (`clawback.ts`) and transfers (`transfer.ts`) follow ADR 0019's attribution rule.

## The ledger and the database

- Append-only: `credit_ledger_entry` and the change tables are never updated or deleted; a
  correction is a new entry.
- An account with credit left can be deleted, after a warning that names the amount (ADR 0020,
  owner 2026-12-04), and its ledger closes: the trigger `credit_account_close_trigger` (migration
  0095), before the row is deleted and in the same transaction, sums the organization's entries
  under the row's lock and appends one `closure` entry for minus that sum, keyed
  `closure:<organization id>` (credit left is forfeited, a debt written off), so the entries that
  stay sum to zero. It names no lot: the attribution spends what was left of the lots by it, as by
  any debit. A second closure of one organization fails on the key. It is the one rule for every
  path (owner, staff, a user's own deletion, any cascade); no code writes a closure entry.
- An account with a request in flight (a held amount or an open hold) is not deleted: the same
  trigger raises SQLSTATE 23001, which every path answers as 409 (`isRequestInFlight`).
- Every path deletes one way, `deleteOrganizationEverywhere` (`packages/auth/src/lib/credit.ts`):
  what the organization has in the gateway is read first, under a lock on its row, then the
  database delete, then the gateway, in one transaction. A refusal has touched nothing; a
  gateway failure takes the delete back. The owner's hook and a user's deletion (the personal
  account, before anything of the user is deleted) call it; Better Auth's own delete then finds
  nothing left.
- A `closure` is not a refund, a purchase, a grant or revenue: nothing that sums by kind counts it.
- Named check constraints, with a "ceiling against a typo" constant where a value has a sane maximum.
- A down script per migration; migrations generated with the repository command.
- Deploy order: the migrations before the gateway, because the plugin refuses every request while it
  cannot read a column it needs (root `AGENTS.md`, "After a deploy").
- No business value is hard-coded (SPEC rule 6): a value staff may change lives in admin, in the
  database, audited with before and after.

## How a money change is proven

1. `cd apps/gateway/plugins/credits && CREDITS_TEST_DATABASE_URL=... CREDITS_E2E_BINARY=<fresh binary> go test -count=1 -race ./...`
2. `bash apps/gateway/scripts/test.sh <module>` for every Go module touched.
3. The API suite with a fresh gateway binary, 0 skipped (root `AGENTS.md`, "Before you push").
4. A test that shows the money: the amount held, the amount charged, or the refusal, with exact numbers.
