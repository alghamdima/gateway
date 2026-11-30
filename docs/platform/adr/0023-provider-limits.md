# ADR 0023: Staff see our limits with each provider, from what the providers say, kept in the gateway's memory

Status: **accepted** (owner, 2026-11-30: "build it, professionally").

## Context

The platform calls each provider with its own account: one OpenAI organization, one Anthropic organization, and so on. Every customer's request counts against that one account's rate limits (RPM, TPM and their kin) and its monthly spend cap, which the providers set by tier (read from their documentation on 2026-11-30: OpenAI's Build tier is 5,000 requests and 1,000,000 tokens a minute with a $500 monthly cap; Anthropic's Start tier 4,000 requests, 2,000,000 input and 400,000 output tokens a minute, also $500). When the account reaches one, every customer is refused at once.

Several providers say where the account stands in the headers of each answer: OpenAI (captured on staging: `x-ratelimit-{limit,remaining,reset}-{requests,tokens}`, with resets such as `12ms`), and by their documentation Anthropic (`anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}`, resets as times), Groq, Cerebras and others in the `x-ratelimit-*` form. DeepSeek limits concurrency and says nothing per answer; Gemini shows its limits only in its console. No provider reports the spend cap or the balance in an answer.

Until 2026-11-30 the gateway forwarded these headers to customers and kept nothing of them. The forwarding was removed the same day (a customer receives nothing of our account); this decision is about keeping them for staff.

Two facts shaped the design. A limit that refills continuously (OpenAI resets in milliseconds) reads almost full on any one answer, so the latest reading alone cannot warn. And the retry loop rotates keys and retries on a 429 before any plugin sees the request's outcome, so the refusals are in each try's record (the attempt trail, with the engine's failure class), not in the final error.

## Decision

A built-in gateway plugin, `provider-limits` (`transports/bifrost-http/providerlimits`), always on, reads at the end of every attempt (its answer, its error, or a stream's final chunk):

- **the limits the provider reported**, parsed from the two header forms by pattern, per provider, key and model (OpenAI's limits differ per model). It keeps the latest reading, when it was read, when each limit refills, and per minute for the last hour the lowest remaining each limit was seen at. An answer with headers but no limit marks the provider as one that does not report them. A reset it cannot read is kept as sent.
- **the refusals each try met**, from the attempt trail by the engine's failure class: rate limit, quota (an empty balance or a reached spend cap: this is how a spend cap shows, since no header reports it), credential, and access (model access, location). Each attempt's tries are counted once: a fallback that a plugin refuses before any provider is called finds the previous attempt's tries and skips them. The product's own refusals (credits, its rate limits) never reach a provider and are not counted.

It keeps them in memory, bounded (2,000 readings), and changes nothing in a request or an answer. `GET /api/provider-limits` (management API) returns them with each key's configured name. The control plane reads it live (`modules/providers/limits.ts`, `GET /api/admin/providers/limits`, providers read permission), and the admin shows it on the providers page and on each provider's page, read again every 15 seconds: per key, its refusals in the window; per model, what is left of each limit, the lowest it came to in the window and when, and when it refills.

Facts only: no warning threshold is set, since where to warn is a business choice; a limit at zero that has not refilled is marked used up, and refusals are counted with their last time.

## Consequences

- Nothing is written to a database per request. With one gateway instance (ADR 0006) the view sees every request; after a restart it is empty until the next answers. With several instances each would show what it saw.
- A provider that reports no limits shows as such, and its account is watched only through its refusals. Anthropic's header form, taken from its documentation, was confirmed live on staging on 2026-11-30 (requests, tokens, input and output tokens, each with its limit and what is left).
- The spend cap is not shown as a figure. Staff see it reached as quota refusals; raising it, and buying credit early to climb the providers' tiers, are done at each provider.

## Not done

- ~~An alert when a limit is near or a refusal appears.~~ Built 2026-11-30: `/api/internal/provider-alerts` emails the staff named at `/admin/notification-defaults` (`plans/notifications.md`, stage 5).
- History beyond an hour, and the view across several gateway instances.
