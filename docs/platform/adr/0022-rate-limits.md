# ADR 0022: Rate limits are counted in the ledger database, per plan, when a request arrives

Status: **accepted** (owner, 2026-11-30: "build it, let me control it from the admin page, by plan, by the second and the minute").

## Context

The product is a public gateway. Until this change an account had no rate limit unless staff gave its organization one, so any account could send as fast as its balance allowed (SPEC ADMIN-13, "no row = unlimited").

The limit staff could set was the engine's own: one request window and one token window on the gateway customer (`PUT /api/governance/customers/{id}`, `rate_limit`). Two facts about it, read in the code and then measured:

- **It counts a request after it is answered** (`plugins/governance`, `BumpRateLimitUsage` from the post hook), and a check skips a window that has expired but not yet been swept. Requests in flight together are therefore all admitted. Measured against the real binary on 2026-11-30: a limit of 2 requests a minute, a provider that takes 700 ms, ten requests sent at once: **all ten answered 200**; only requests sent afterwards got 429.
- **It holds one window per kind**, so "so many a second and so many a minute" cannot both be set, and it knows nothing of plans: a limit per plan would have to be copied to every customer and kept in step by a job.

It also counts in each instance's memory, so with more than one instance (ADR 0006) a limit is enforced once per instance.

## Decision

The credits plugin counts each request against its organization's rate limits in Postgres, in one statement, before it prices or holds anything. This is the pattern of the key limit, the workspace and member budgets (ADR 0013) and the free-request count: the database is the one place every instance agrees on, and a conditional write there cannot be raced.

- **Three limits**: requests a second (the burst), requests a minute, tokens a minute. Each may be empty, which is no limit of that kind.
- **Where they come from**: the organization's plan (`plan.requests_per_second`, `requests_per_minute`, `tokens_per_minute`). Staff may give one organization limits of its own (`organization_rate_limit`), which replace all three of the plan's; an empty field there is no limit of that kind, so an Enterprise account can be left unlimited. The plugin reads both on every request, so a change applies to the next request, with nothing to push and no job.
- **Counting** (`plugins/credits/ratelimit.go`, table `rate_limit_usage`, one row an organization): a conditional upsert adds one to the second and to the minute unless a limit is already reached; it locks the row, so requests arriving at once never pass a limit. Windows are the clock's own second and minute. A request is counted once however many providers it is tried on (a mark on the request's context), whether its model is paid or free, and whether or not it is later refused for credit. Requests that call no model (listing models) are not counted.
- **Tokens** are reserved as a request is counted: the most it can use (its input, measured, and the most output it may generate), so requests arriving at once are held by the tokens the ones before them may still use. When an attempt's usage is known, paid or free, the minute it was counted in gets what it used instead of what it reserved, without holding the answer back; a minute that has ended is left as it was. Before 2026-11-30 tokens were added only once answered, so a burst of requests all passed a token limit (found by code review).
- **Refusal**: 429 with `Retry-After`, `limit_source: "rate_limit"`, reason `request_limit_reached` or `token_limit_reached`, and `limit_kind`, `limit`, `used`, `window` (`1s` or `1m`) and `resets_at`: the contract `api-errors.md` already listed. If the count cannot be read the request is refused (503), as every other ledger failure is.
- **Starting values** (migration `0069`, for staff to change at `/admin/plans`; each change is in `plan_change` and the audit log): Free 2 a second, 20 a minute, 100,000 tokens a minute; Standard 10, 600, 1,000,000; Business 50, 3,000, 4,000,000; Enterprise 100, 6,000, 10,000,000 (the paid plans were raised by migration `0070` the same day: OpenRouter sets no limit on paid models, and 300 a minute was tight beside that). Migration `0071` then removed the starting token limits: OpenRouter publishes none, so the plans start with requests a second and a minute only, and staff may still set tokens a minute on a plan or an organization. No plan starts without a limit.
- **One mechanism**: the control plane no longer sets the engine's customer rate limit (`setCustomerRateLimit` is removed from the gateway client). No environment had one set (staging, 2026-11-30: no `organization_rate_limit` row, no customer with a `rate_limit_id`), so there was nothing to carry over. The engine's rate limits on keys, teams, providers and models are untouched and unused.

## Consequences

- Every model request costs the ledger one more statement and one row lock per organization, beside the hold it already takes on the same organization's account.
- A fixed window lets up to twice the limit through across a boundary (the end of one minute and the start of the next). This is how most providers' published per-minute limits behave; the per-second limit bounds the burst.
- A plan's limit is shared by all of an account's keys. A limit per key (KEYS-09) is not built.
- The public pricing page shows each plan's requests a minute from what staff set.
- Deploy order: the database migration before the gateway, as for every table the credits plugin reads.

## Not done

- A limit per key or per workspace.
- `X-RateLimit-*` headers on successful answers, and the customer's own limits in the dashboard.
- Counting the tokens of a request before it is sent (an estimate at admission).

## Amendment, 2026-12-04 (OpenRouter alignment, row 10)

Free models have a limit of their own beside the plan's: so many requests a minute for every account (`catalog_settings.free_requests_per_minute`, 20 to start, as OpenRouter's), counted with the day's free requests on `free_request_day`, by the mechanism above. Its 429 and the day's carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (milliseconds since the Unix epoch). "`X-RateLimit-*` headers on successful answers" is no longer a thing not done: OpenRouter sends none on a successful answer, and neither do we. The plan's and the organization's own limits (`request_limit_reached`, `token_limit_reached`) still send `Retry-After` only.
