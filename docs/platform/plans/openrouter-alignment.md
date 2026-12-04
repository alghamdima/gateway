# Plan: the product behaves as OpenRouter does

Status: **group A built 2026-12-03** on branch `feat/openrouter-alignment-a`. **Group B built 2026-12-04** on branch `feat/openrouter-alignment-b`; row 6 was decided by the owner the same day and built on `chore/remove-member-budget` (see B3); reviewed by a second agent (nothing serious; its four notes are answered under "Group B"), not on staging. Groups C and D are planned here and not built.

## The rule

Owner, 2026-12-04: the product behaves as OpenRouter does. Where an older plan, decision record or SPEC row of ours says otherwise, OpenRouter's behaviour wins and our document is changed. Nothing of our own is added on top.

His own business choices stay: money in SAR and SAR in the API's fields, limit windows in the platform's time zone (Saudi time), the data policy features, guardrails for Business and Enterprise only, revenue as a top-up fee with no markup, manual publishing, per-plan rate limits.

OpenRouter is a competitor. Its public docs are the reference for behaviour. Its text is never copied into the product and its data is never pulled.

## How the rows were checked

An audit listed 20 conflicts. Each was a claim. Each was checked against OpenRouter's public docs, read 2026-12-03, and against our code on `feat/ai-gateway` at `f0a9db16`. A page is named by its path under `https://openrouter.ai/docs/`. "Pricing page" is `https://openrouter.ai/pricing`.

## The rows

### 1. A failed attempt the provider billed (documents only)

- **Ours:** not charged. `apps/gateway/plugins/credits/plugin.go:614-620`: a failed attempt is never charged, except a reply the caller stopped. Three documents still said it is charged: `SPEC.md` ROUTE-04, CHARGE-06 and CHARGE-09, and `.agents/rules/billing.md` ("one that fails after billable usage is charged for it"). `STATE.md` line 179 listed "a request cut off before its first chunk is charged nothing" as a weak spot.
- **Theirs:** `guides/features/zero-completion-insurance`: an answer that ends in an error is not charged for its tokens, even when the provider charged for the prompt.
- **Change:** the documents, in this plan's first commit. No code.

### 2. Workspace budget refused

- **Ours:** 402, both reasons (`plugins/credits/refusals.go:197`).
- **Theirs:** 403. `guides/features/workspaces/workspace-budgets` ("How It Works"): when any budget is met or exceeded the request is refused with 403. `api_reference/limits` ("Budget limits", "Handling 403 budget errors"): `limit_source` is their workspace budget, and there is no `Retry-After`, because the wait is hours or days.
- **Change:** 403 for `workspace_budget_reached` and `request_exceeds_workspace_budget`. Group A1.

### 3. Member budget refused

- **Ours:** 402, both reasons (`refusals.go:211`).
- **Theirs:** 403. A member's budget is a guardrail budget with scope `member` (`api_reference/limits`, "Budget limits"; `api_reference/errors-and-debugging`, "Budget errors").
- **Change:** 403 for `member_budget_reached` and `request_exceeds_member_budget`. Group A1. Both reasons went with `member_budget` on 2026-12-04 (B3).

### 4. Key limit refused

- **Ours:** 402 for `key_limit_reached` and `request_exceeds_key_limit` (`refusals.go:192`).
- **Theirs:** their docs say two things (see "Their docs contradict themselves", 1). Spent: 403. Not enough for the request: 402.
- **Change:** a spent limit answers 403 `key_limit_reached`. A limit with room left that does not cover the request, or smaller than the request, answers 402 `request_exceeds_key_limit`. Group A1.

### 5. The hold (group D, plan only)

- **Ours:** every paid request is held at the most it can cost, and a request whose most cannot be known is refused (`.agents/rules/billing.md`, "Holds and settlement"; `refuseUnbounded`, `refusals.go:83`). Every account, whatever its balance.
- **Theirs:** `api_reference/limits` ("In-flight spending budget"): an estimate, the input plus the output `max_tokens` allows up to a fixed cap per request (the cap when `max_tokens` is not set). It is held only for prepaid accounts whose balance is under a threshold, and for newer accounts while the mechanism is rolled out. The budget is a share of the balance up to a ceiling. A request that does not fit gets 402, with `Retry-After` when waiting helps.
- **Change:** group D, last. It changes what every limit rests on, so it gets its own plan and review before any code.

### 6. What a member budget counts

- **Ours:** all the member's keys in the organization (`plugins/credits/store.go:165-172`, `memberSpendSQL` filters by organization and member). The owner chose this on 2026-11-29 "as OpenRouter" (`plans/members.md`).
- **Theirs:** per workspace. `guides/features/guardrails` ("Spend windows and workspace scope"): a member budget is measured per workspace; a member with keys in several workspaces gets the allowance once in each.
- **Change:** group B3. The budget policies already are this, and `member_budget` was a second thing theirs does not have: the owner had it removed on 2026-12-04.

### 7. `GET /api/v1/credits`

- **Ours:** any API key of the organization (`packages/api/src/modules/v1/router.ts:320`).
- **Theirs:** a management key. `api/api-reference/credits/get-remaining-credits`: 401 without credentials, 403 "only management keys" for any other key. `guides/overview/auth/management-api-keys`: credits need an organization-scoped management key, a workspace-scoped one gets 403; a read-only key may read.
- **Change:** group A3.

### 8. Workspaces per plan

- **Ours:** Free 1, Standard 5, Business 1,000, Enterprise no limit (`packages/db/migrations/0060_plan_fee_and_workspaces.sql:16`). Staff change it at `/admin/plans`.
- **Theirs:** pricing page, "Workspace limit": Free 5, Standard 5, Business 1,000, Enterprise custom.
- **Change:** group B5, built: migration `0098` sets Free to 5 where staff have not changed it. Standard and Business already match.

### 9. Free models with a balance below zero

- **Ours:** served. A free request takes no hold and reads no balance (`plugins/credits/free.go`, `allowFree`; `countFreeSQL`, `store.go:782`).
- **Theirs:** `api_reference/limits` ("Credit limits", 1): an account with a negative balance may get 402, free models included, until it is above zero again.
- **Change:** group B1, built.

### 10. Free models: requests a minute

- **Ours:** a daily count only (`free.go`, `freeDailyLimitRefusal`); no `X-RateLimit-*` header anywhere.
- **Theirs:** `api_reference/limits` ("Rate limits", 1): 20 requests a minute on free models for every account, beside the daily 50 or 1,000. Their 429 for a free-model limit carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`. A successful answer carries none.
- **Change:** group B2, built.

### 11. What a member sees in activity

- **Ours:** only what their own keys did (`packages/api/src/modules/activity/router.ts:57-59`).
- **Theirs:** `guides/features/workspaces` (the question "What can my workspace members see"): the metadata of every request in the workspaces they belong to, other members' included; prompt and response content only for their own. The export is ours for owner and admins already (`activity/router.ts:86-93`); their docs do not say who may export (`guides/features/activity`, "Exporting"), so that part of the audit's row is not shown by their docs and ours stays.
- **Change:** group C. One open point for the owner: see "Their docs contradict themselves", 3.

### 12. Who reads a batch or a video

- **Ours:** only the key that made it (`packages/api/src/modules/batches/batches.ts:296` and `:371`; `videos/videos.ts:268`).
- **Theirs:** `batch-quickstart` (list section): every API key of a workspace sees the same batches. A key whose maker left the organization, or is limited to their own activity, sees only its maker's. `api_reference/videos` (errors): 404 for a job from a workspace the key is not of.
- **Change:** group C.

### 13. Cancelling a batch

- **Ours:** none (`packages/api/src/modules/batches/router.ts`: create, list, get, results, delete).
- **Theirs:** `POST /api/v1/batches/{id}/cancel` (`api/api-reference/batch/cancel-a-batch`), for OpenAI and Google Vertex batches, switched on one organization at a time; 403 where it is not (`guides/features/batch-api`).
- **Change:** group C. The engine has a batch cancel request type already; the credits plugin lets it through without a hold (`plugin.go:289`).

### 14. `GET /api/v1/key`

- **Ours:** label, name, limit, remaining, reset, usage, the budget policies, expiry (`packages/api/src/modules/v1/queries.ts:38`).
- **Theirs:** `api_reference/limits` ("Checking your limits") and `api/api-reference/api-keys/get-current-api-key`: also `budgets` with every budget that applies (guardrail, workspace, the key's own limit), `effective_budget`, `free_model_daily_requests`, `is_free_tier`, `is_management_key`, the key's creator, organization and workspace.
- **Change:** group A4. The fields left out are listed under A4.

### 15. Workspace budgets

- **Ours:** one per window already (`workspace_budget_window_unique`, `packages/db/src/schema/workspaces.ts:160`), so "several per workspace" was not a difference. Two differences are real: budgets are a plan feature (`workspaces/workspaces.ts:600`, `requireFeature(..., "workspaceBudgets")`), and any amounts are taken.
- **Theirs:** `guides/features/workspaces/workspace-budgets`: on every plan; the limits must fall strictly as the window narrows (lifetime above monthly above weekly above daily, among those set).
- **Change:** group B4, built: every plan, and the ordering rule on save.

### 16. A workspace admin

- **Ours:** none. `workspace_member` has no role (`packages/db/src/schema/workspaces.ts:87`); the organization's owner and admins manage every workspace.
- **Theirs:** `guides/features/workspaces` ("Roles"): a workspace admin manages members and settings of their workspace, with a member's read access.
- **Change:** group C.

### 17. The keys of a member who left

- **Ours:** disabled (`packages/api/src/modules/keys/leavers.ts`, the trigger of migration 0059, the every-minute job).
- **Theirs:** `guides/features/guardrails/policies`: a key follows its maker's policy; when the maker leaves the organization the key falls back to the workspace's default. Keys are deactivated only by SCIM (`guides/features/sso`, "User Deactivation and Deletion").
- **Change:** group C. The owner decided: as OpenRouter.

### 18. A disabled key (document only)

- **Ours:** 401 `key_disabled` (`api-errors.md`; governance plugin). ADR 0004 said 403.
- **Theirs:** `api_reference/errors-and-debugging` ("Error codes"): 401 covers a disabled key.
- **Change:** ADR 0004 gets a dated amendment, in this plan's first commit.

### 19. An unknown model

- **Ours:** 400 `model_not_offered` (`plugins/credits/offered.go:229`).
- **Theirs:** 404. `api_reference/errors-and-debugging` ("Typed error codes", request validation): the model does not exist, 404, typed `not_found`. `api/api-reference/chat/create-a-chat-completion` lists 404. Their docs do not say what a deprecated model answers.
- **Change:** group A2. The reason stays `model_not_offered`: their name, `not_found`, is a value of `error_type`, a field our contract does not have.

### 20. Content logging (document only)

- **Ours:** decided earlier as theirs: off by default, a workspace may switch it on (`plans/governance-and-broadcast.md`). ADR 0014 still said customers can never turn it on.
- **Theirs:** `guides/features/input-output-logging`: off by default, switched on per workspace by an admin.
- **Change:** ADR 0014 gets a dated amendment, in this plan's first commit.

### Limit windows (documents only)

The owner chose the platform's time zone, Saudi time to start (`platform_time_zone()`, migration 0068). SPEC section 2 and KEYS-02, ADR 0013 and `plans/members.md` still said UTC. Corrected in this plan's first commit. This is one of the owner's kept choices: theirs are UTC.

## Checked, no conflict

- **Row 15, "several budgets per workspace".** Ours is one per window, as theirs. The row stays for the plan feature and the ordering rule.
- **Row 11, "only organization admins export".** Their docs do not say who may export. Ours stays.
- **Retry-After.** Theirs: none on a 403 budget refusal; on a 402 only when requests in flight fill the budget. Ours already sends it only for `balance_held_by_requests_in_flight`. Nothing to change.
- **What counts the old statuses.** The endpoint statistics, the provider alerts and the activity's refusal list read `limit_source` or the attempt trail, never the status (`framework/logstore/endpointstats.go`, `plugins/providerlimits/plugin.go`, `packages/api/src/modules/activity/queries.ts`). The dashboard, `packages/gateway-client` and the emails branch on no refusal status. So A1 changes tests and documents only, outside the plugin.

## Their docs contradict themselves

For the owner. Each is read as the API reference reads.

1. **A key's limit: 402 or 403.** `api_reference/limits` puts "per-key credit caps" under credit limits (402) and says, under "Handling 402 errors", that their key-limit source means the key's limit is exhausted. The same page, under "Budget limits", and `api_reference/errors-and-debugging` ("Budget errors") say the key's own limit, once spent, is 403 with the same source. `guides/best-practices/capping-shared-agent-keys` says 403. Taken: spent is 403; a limit that does not cover the request is 402.
2. **The plan that may assign workspace roles.** `guides/features/workspaces` says "Pro or Enterprise". The pricing page has no Pro plan. Group C asks the owner which plans.
3. **What a member sees.** `guides/features/workspaces` says a member sees every request's metadata in their workspaces. `batch-quickstart` speaks of "a member who is limited to their own activity in that workspace", a setting no other page describes. Group C builds the first and asks the owner about the second.
4. **A key that is not a management key, on a route that needs one.** `guides/overview/auth/management-api-keys` ("Errors") says 401. `api/api-reference/credits/get-remaining-credits` says 403. Taken for `/api/v1/credits`: 403. Our `/api/v1/keys` still answers 401 to an API key, as the guide; for the owner.
5. **Workspace budgets on the Free plan.** `guides/features/workspaces/workspace-budgets` says workspace budgets are available on every plan. The pricing page's table has "Budgets & Spend Controls" at No for Free. Taken: the feature's own page, the more specific statement (the pricing row is a bundle that also holds guardrail budgets and key limits). Built in B4.

## Group A: errors and the API (built 2026-12-03)

Deploy: no migration. The gateway carries A1, A2 and the late-settlement fix; the web app carries A3, A4 and the deletion. Either may go first. Before staging: the independent review and the security review the owner's steps ask for (money and keys), then a live request for each new status.

### A1. Refusal statuses

| `reason`                             | Before | After | `Retry-After` | Their page                                                                                  |
| ------------------------------------ | ------ | ----- | ------------- | ------------------------------------------------------------------------------------------- |
| `insufficient_balance`               | 402    | 402   | no            | `api_reference/limits`, "Credit limits" (the balance)                                       |
| `request_exceeds_balance`            | 402    | 402   | no            | `api_reference/limits`, "In-flight spending budget" (one request larger than the whole)     |
| `balance_held_by_requests_in_flight` | 402    | 402   | yes           | the same section (requests in flight fill it); `errors-and-debugging`, "Retry-After header" |
| `key_limit_reached` (spent)          | 402    | 403   | no            | `api_reference/limits`, "Budget limits" 3; `errors-and-debugging`, "Budget errors"          |
| `request_exceeds_key_limit`          | 402    | 402   | no            | `api_reference/limits`, "Credit limits" 2 and "Handling 402 errors"                         |
| `workspace_budget_reached`           | 402    | 403   | no            | `guides/features/workspaces/workspace-budgets`; `api_reference/limits`, "Budget limits" 2   |
| `request_exceeds_workspace_budget`   | 402    | 403   | no            | the same: their docs have no 402 for a workspace budget                                     |
| `member_budget_reached`              | 402    | 403   | no            | `api_reference/limits`, "Budget limits" 1 (a guardrail budget, scope `member`)              |
| `request_exceeds_member_budget`      | 402    | 403   | no            | the same: their docs have no 402 for a guardrail budget                                     |
| `guardrail_budget_reached`           | 403    | 403   | no            | `api_reference/limits`, "Handling 403 budget errors"                                        |
| `request_exceeds_guardrail_budget`   | 403    | 403   | no            | the same                                                                                    |

Two readings to know:

- Their 402 names three sources only: the balance, the in-flight budget and the key's limit. A workspace or guardrail budget is 403 in every passage. So a request larger than a whole budget is 403 here, and only a request larger than the key's whole limit keeps 402.
- A key's limit has three cases (corrected 2026-12-04 after the review). Spent, open holds counted: 403 `key_limit_reached`, their "the key's own limit once it is spent". Room left, but less than this request can cost: 402 `request_exceeds_key_limit`, their credit cap that does not cover the request. The request larger than the whole limit: 402 `request_exceeds_key_limit`. So each reason has one status; `required` against `remaining` and `limit` tells the two 402 cases apart, and the message says which. The budgets make no such distinction in their docs ("met or exceeded" is 403), so they stay 403 in every case.

Done when: the Go tests assert each status with its body; the credits e2e and the API suite pass with a fresh binary; `api-errors.md` has the table.

### A2. An unknown model answers 404

A model that is unknown, not published yet, hidden or retired answers 404 with our envelope, `limit_source: "credits"`, `reason: "model_not_offered"`. It is decided in two places, which answer the same: `refuseNotOffered` (`plugins/credits/offered.go`), which every request type the plugin charges passes, streamed or not, a batch at its submit; and the engine's `modelNotOfferedError` (`core/utils.go`) for a provider it has no configuration for, streamed or not, and for a model named without a provider that no provider is found for (it answered 400 "could not auto resolve a provider"). On `/anthropic/v1/messages` it is Anthropic's `not_found_error` with the same metadata. A chain the gateway inferred is not tried after it, as when it was a 400; a chain the caller or a routing rule named still is. The governance plugin answers it too (2026-12-04, found live on staging: `openai/not-a-model` was answered 403 `data_policy` `model_not_allowed` to a key whose policy forbids nothing): when the key's access narrows no model of the provider, a model its gate does not find is one the catalog does not know there, so it is not offered, never a policy refusal (`DecisionModelNotOffered`, `plugins/governance/resolver.go`). A model a guardrail's list lacks, and a provider the data policy took off the key, keep their 403. Every path gives `type: "model_not_offered"` (the credits plugin's was `credits_model_not_offered`), so the answer does not say which check made it. A batch names one model for all its lines, so it is refused whole at submit, as theirs (`batch-quickstart`: 404 at submit when nothing serves the model). The control plane's own model routes already answered 404 (`/api/v1/models/{author}/{slug}/endpoints`, `/api/v1/audio/speech/models/{author}/{slug}`: `reason: "model_not_found"`), and the model page shows the app's not-found page.

Done when: a Go test asserts the 404 and its body, and the e2e that asks for an unpublished model gets 404.

### A3. `GET /api/v1/credits` takes a management key

| Caller                                          | Status | `reason`                      |
| ----------------------------------------------- | ------ | ----------------------------- |
| No `Authorization` header                       | 401    | `key_missing`                 |
| An unknown key                                  | 401    | `key_invalid`                 |
| A management key, organization-wide, any access | 200    |                               |
| A management key of one workspace               | 403    | `organization_key_needed`     |
| A valid API key                                 | 403    | `management_key_required`     |
| A disabled or expired key, of either kind       | 401    | `key_disabled`, `key_expired` |

The answer keeps their shape, `{data: {total_credits, total_usage}}`, in SAR, with `currency`. Nothing of ours called the route with an API key: the dashboard reads the ledger directly.

Done when: a test asserts each row with its body.

### A4. `GET /api/v1/key` in their shape

Added, in their names, SAR for USD:

- `budgets`: every budget enforced for the key, in the order the credits plugin checks them: the key's own limit (`key_limit`), each budget of its workspace (`workspace`, with `budget_id`), each budget of its member, then the budget policies (`workspace_default_member`, `workspace_default_key`, `member`, `api_key`). Each has `scope`, `budget_id`, `limit_sar`, `spend_sar`, `remaining_sar`, `reset_interval`, `resets_at`. `remaining_sar` is the limit minus the spend and may be negative, as theirs.
- `effective_budget`: the one that blocks first. When one is spent, the first spent in that order (among a workspace's, the broadest window). Otherwise the one with the least left. `null` when the key has none.
- `free_model_daily_requests`: `used`, `limit`, `remaining`, for today in the platform's time zone.
- `is_free_tier`: the account has bought no credit.
- `is_management_key` and `is_provisioning_key`: `false`. A management key is still refused on this route.
- `creator_user_id`, `organization_id`, `workspace_id`.

A budget policy on the key itself is now scope `api_key`, their name, in this answer and in the `guardrail_budget` refusal (it was `key`).

A member's own budget (`member_budget`) had no scope of its own in their list and was shown with scope `member` and its `budget_id`. It was removed on 2026-12-04 (B3): scope `member` is a budget policy on the member, with no `budget_id`.

Left out, because we cannot answer them truthfully from what exists:

- `guardrail_id` on a budget: `budget_policies_of_key`, the one definition of which policies apply, does not return the policy's id. It needs a migration.
- `byok_usage` and its three windows: the product has no customer provider keys yet (C7). `include_byok_in_limit` and each budget's `include_byok` are answered, always `false`, since their schema requires them and it is true.
- `allowed_data_regions`: ours is the data policy, which has no such list per key.
- `rate_limit`: deprecated in theirs.
- A management key calling `/api/v1/key` (theirs answers with `is_management_key: true`).

Kept from before, not in theirs: `name`, `limit_resets_at`, `currency`, `disabled`, `created_at`.

Not changed: a budget refusal's metadata keeps our names (`limit`, `spent`, `remaining`, `required`, `limit_reset`, `currency`); theirs are `limit_usd`, `spend_usd`. For the owner.

Done when: a test asserts the whole body for a key with a limit and two workspace budgets (`v1.test`), and the budget policies with the effective one (`budget-policies` test).

### A5. Two money leftovers of the last review

1. **A late settlement after the account is closed writes nothing.** `settleSQL` (`plugins/credits/store.go`) inserted the usage entry without looking at the account, so an attempt settled after `credit_account` was deleted left an entry after the `closure` one, and the ledger no longer summed to zero. The entry is now written only where the account's row exists, read through the statement's own update of it.
2. **`removeOrganizationFromGateway` is told what to remove.** It read the keys, teams and customer through a second connection, outside the deleting transaction, and saw them only for that reason. The ids are read before the delete, in the transaction, and passed in (`packages/auth/src/lib/credit.ts`).

Done when: a Go test settles after closure and finds no entry and no error; a test runs the real function against the fake gateway.

## Group B: money and limits (built 2026-12-04)

Rows 9, 10, 15 and 8 are built, one commit each. Row 6 stopped for the owner, who decided it the same day: it is built as a removal (B3). Their pages were read again on 2026-12-04.

Deploy: migrations `0096`, `0097` and `0098` **before** the gateway, and the web app straight after them. The credits plugin reads `catalog_settings.free_requests_per_minute` and `free_request_day.minute_start` and `minute_requests` in the statement that counts a free request, and refuses every free request (503) while it cannot. Between `0097` and the new web app, the old one refuses every budget save and fails a save at `/admin/plans` (it still writes the removed feature), so the two go together.

### B1. A free model with the balance below zero (row 9)

Theirs (`api_reference/limits`, "Credit limits", 1; the pricing page's FAQ says the same): an account whose balance is negative gets 402, free models included, until it adds credit.

Ours: 402, type `insufficient_credits`, `limit_source: "credits"`, `reason: "insufficient_balance"` (their one source and their `payment_required` meaning for a balance without credit), `remedy_hint` "Add credits to clear the balance below zero. Free models work again then.", and the amounts of every credits refusal (`balance`, below zero; `held`; `available` 0; `required` 0, since a free request needs none). No `Retry-After`. Zero is not below zero: a free model works at zero, and for an organization with no account yet. The balance is read in the statement that counts the free request (`countFreeSQL`, `plugins/credits/store.go`), so a refused request is not counted. A paid request is as before.

Not locked: the balance is read without the account's row lock, as a free request takes no hold, so a free request arriving in the instant a charge takes the balance below zero may still be served.

### B2. Free requests a minute, and the headers (row 10)

Theirs (`api_reference/limits`, "Rate limits", 1 and "Handling 429 errors"): 20 requests a minute on free models whatever the account has bought, beside the day's 50 or 1,000. A 429 of theirs for a free-model limit, the minute's or the day's, carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` "describing the limit that was hit"; a successful answer carries none. The page gives the unit of `X-RateLimit-Reset` once, for the key-management limit: milliseconds since the Unix epoch. Taken for the free-model limits too, the header being the same.

Ours: `catalog_settings.free_requests_per_minute` (migration `0096`, starts at 20, 1 to 10,000), set by staff on `/admin/catalog-settings` beside the day's limits, each change in `catalog_settings_change` and the audit log. The minute is the clock's own, counted on the day's row (`free_request_day.minute_start`, `minute_requests`) the way `rate_limit_usage` counts its minute, in the statement that counts the day: a request refused by either limit is counted in neither, and requests at once never pass either. Midnight in the platform's time zone is also a minute's start, so the new day's row gives nothing extra. The refusal is 429, type `credits_free_models`, `limit_source: "credits"`, `reason: "free_model_minute_limit"`, with `limit`, `used`, `window: "1m"`, `resets_at` and `Retry-After` (ours, as on every refusal a wait fixes; theirs sends it only when providers gave a hint). Both free-model 429s, the minute's and the day's, carry the three headers: the limit, 0 left, and the window's end in milliseconds since the epoch. With both limits reached the day is named: it resets last.

A streamed request refused this way gets the same plain 429 with the same headers: the refusal is made before any provider is called, so no stream has started. Once a stream has started its status and headers are sent, and nothing of this is checked after that.

How the headers reach the caller: a plugin's refusal carries a `Refusal` (`core/schemas/refusal.go`), and the transport writes its headers in one place, `lib.ApplyRefusalHeaders`, which both the OpenAI and the Anthropic routes call; `Retry-After` already went that way. `Refusal.RateLimit` is the addition. The edge removes only `X-Bifrost-*`.

Known: the window is fixed, so up to twice the limit passes across a minute's boundary, as every limit of ADR 0022.

### B3. A member's budget per workspace (row 6): `member_budget` removed

Found on reading the code: the product has two things, and theirs has one.

- **The budget policies** (guardrails, 2026-12-03, `budget_policy`, `budget_policies_of_key`, migration `0093`) already are their member budget: a budget assigned to a member, or to every member through the workspace's default, belongs to one workspace and counts what the member's keys spent in that workspace (`e.workspace_id = b.workspace_id` in the function), daily, weekly or monthly, refused 403 with `scope: "member"`. Their page: a member budget is a guardrail budget, measured per workspace.
- **`member_budget`** (C2, 2026-11-29, migration `0057`) is older and different: one cap per member and window for the whole organization, lifetime included, set on the member's profile under the organization, counted across every workspace (`memberSpendSQL`), a plan feature of its own (`memberBudgets`, on from Standard) where guardrails are Business and Enterprise. Their product has nothing like it: their page says no single budget caps one person across the organization.

So making `member_budget` per workspace would build a second per-workspace member budget beside the one that exists. The two options:

1. **Remove `member_budget`** (the repository's removal rule). Touches: the table and `member_budget_change` (a migration that drops them, and their triggers; `0057`, `0058`, `0059`, `0073`, `0074`, `0077` and `0092` name them or the feature); the plan feature `memberBudgets` (schema, seeds, `/admin/plans`, the pricing row, texts); in the plugin `keyLimitSQL`'s two member arrays, `memberBudgetsSQL`, `memberSpendSQL`, the member lock where no policy needs it, `MemberBudgetReached`, `memberBudgetRefusal`, `LimitSourceMemberBudget`, `memberbudget_test.go`; `modules/members` (the budget routes and their tests), the member profile's budget card, `/api/v1/key`'s member rows, the `member_budget` alert in `modules/notifications` (`spend-alerts.ts`, `recipients.ts`, its setting and email), `api-errors.md`, SPEC ORG-15, `plans/members.md`. Consequence: Standard loses per-member caps (guardrails are Business and up), unless the owner moves budget policies to Standard.
2. **Keep it and make it per workspace.** `member_budget` gets `workspace_id` (unique per workspace, member and window); each existing row becomes one row in every workspace the member belongs to, with the same limit, so no allowance shrinks and none grows in any one workspace (the member's total across workspaces can grow, as theirs); `memberSpendSQL` and the reads filter by the key's workspace; the profile's card and the API take a workspace; the refusal gains `scope`; `/api/v1/key` and the alert read per workspace. Consequence: two per-workspace member budgets stay side by side, one of them not in their product.

Staging has no `member_budget` row and no budget policy (read 2026-12-04), so neither option carries data there.

**Decided (owner, 2026-12-04): option 1.** The budget policies are the member budget, as OpenRouter's, and nothing of ours stays on top. Built on `chore/remove-member-budget` by the repository's removal rule:

- **Removed.** The tables `member_budget` and `member_budget_change` with their triggers and the plugin's grant; the plan feature `memberBudgets` (its rows, its toggle at `/admin/plans`, its lock and texts; the pricing page's "Budgets & Spend Controls" row now reads key limits); in the credits plugin the two member arrays of the key read, `memberBudgetsSQL`, `memberSpendSQL`, `memberShortfall`, the outcome `MemberBudgetReached`, the refusal with `member_budget_reached` and `request_exceeds_member_budget`, the limit source `member_budget`, the type `credits_member_budget`; `PUT /api/members/:organizationId/:userId/budgets` and `DELETE .../budgets/:window`, their schemas and the profile's `budgets` and `budgetHistory`; the profile's budget card; the member rows (scope `member` with a `budget_id`) of `GET /api/v1/key`; the alert `member_budget` (its card, its settings, recipients and deliveries, its place among a destination's alerts, the `member` kind of the spend email).
- **Kept, and why.** `member_user_id` on holds and charges and the per-member activity: the budget policies and the members page count by it. The member's advisory lock (`memberLockSQL`): a hold under a budget policy takes it. `budget_policies_of_key` and its scopes `member` and `workspace_default_member`: they are the member budget now. The leaver-keys trigger and job, member roles, the members page and profile. The spend email and its job, for workspace budgets and key limits. The key's member told about the key's own limit.
- **Migrations.** `0057` and `0058` make nothing on a new database (as `0025` after its table was removed); `0059` no longer drops a trigger that is never made; the feature and alert lists of `0073`, `0074`, `0077`, `0092` and `0097` no longer name them. `0099` takes them out of an existing database: each plan's value of the feature goes to `plan_change`, then the feature rows, the alert's settings, recipients and deliveries, the two tables and their functions go, and the four check constraints are narrowed. Its down script makes the tables again, empty. On staging (read 2026-12-04): 0 budgets, 8 rows of budget history, which go with their table, 4 feature rows, no alert rows.
- **Deploy: the gateway first, then `0099` with the web app.** The old gateway reads `member_budget` at every hold and refuses every paid request once the table is gone; the migration cannot check which gateway runs (root `AGENTS.md`).
- **To prove on staging after the deploy.** `PUT /api/members/<org>/<user>/budgets` and `DELETE /api/members/<org>/<user>/budgets/daily` answer 404; `select to_regclass('public.member_budget'), to_regclass('public.member_budget_change')` gives two nulls; `select count(*) from plan_feature where feature = 'memberBudgets'` and `select count(*) from notification_setting where alert = 'member_budget'` give 0; `select has_table_privilege('gateway_ledger', 'workspace_budget', 'select')` is still true; a paid request through a member's key answers 200 and its ledger entry has `member_user_id`; `/api/internal/spend-alerts` answers `{workspaces, keys}`; a member's profile page opens without a budget card.

### B4. Workspace budgets on every plan, and the ordering rule (row 15)

Theirs contradict themselves (see "Their docs contradict themselves", 5). Taken: `guides/features/workspaces/workspace-budgets`, on every plan.

Ours: the plan feature `workspaceBudgets` is removed (migration `0097`: each plan's value is kept in `plan_change`, the rows go, the feature list no longer takes the name; a new database gets the rows from `0051` and loses them here). Its check in `setWorkspaceBudget`, its lock on the workspace page and its texts are gone; the pricing page's "Budgets & Spend Controls" row now reads the spend controls a plan adds (member budgets, key limits), so Free still shows none there, as their table. Older migrations still name the feature: `0058` copies it to seed `memberBudgets`, so they are left as applied.

The ordering rule (their "Ordering Rule": strictly decreasing as the interval narrows, among those set; 400 on save): `requireBudgetOrder` checks the budget being saved against the workspace's others, under a lock on the workspace's row, and refuses with 400 `budgetNotBelowLonger` or `budgetNotAboveShorter`. Budgets saved before the rule that break it stay and keep being enforced by the plugin; the next save of one of them must fit, and removing one always works.

### B5. Workspaces per plan (row 8)

Theirs (pricing page, "Workspace limit", and its FAQ): Free 5, Pay as you go 5, Business 1,000, Enterprise custom.

Ours: migration `0098` moves Free from 1 to 5 and switches its workspaces beyond Default on (the plan feature `workspaces`, off on Free since `0051`: without it the number means nothing), only where Free still holds the starting 1; a number staff changed is kept with their switch. Before and after are in `plan_change`. Standard (5) and Business (1,000) already start at theirs; Enterprise has no limit until staff set one, and the pricing page prints "Custom". The page prints every number from the database. It cannot tell a 1 staff typed from the 1 the seed left. On staging (read 2026-12-04) Free is 1 and moves; Business is 10, staff's, and stays.

### The second agent's notes

1. The day's 429 carries the headers too: meant, their page names both free-model limits. `api-errors.md` says so.
2. The window between `0097` and the web app: in "Deploy" above.
3. The deploy list in the root `AGENTS.md` and `STATE.md`: added.
4. The budget save locked the workspace's row for update, which made a key creation wait: it is `FOR NO KEY UPDATE` now.

## Group C: access and visibility

Rows 11, 12, 13, 16, 17. In this order: 12 (batches and videos per workspace), 11 (activity per workspace), 17 (a leaver's keys fall back to the workspace default; the trigger, the job and its timer are removed with no trace), 13 (batch cancel), 16 (workspace admin).

Done when: each has tests for who may and who may not, a security review, and the owner's answers to contradictions 2 and 3.

## Group D: the hold

Row 5, last. Its own plan first: which accounts are held, the estimate and its cap, what the key limit and budgets are checked against when there is no hold, and what stops a balance from going far below zero. Reviewed for money before any code.

Done when: that plan is approved by the owner.
