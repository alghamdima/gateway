# OpenRouter: routing between providers and what happens on a failure

Read from OpenRouter's documentation on 2026-12-02 (provider-routing, api-reference/errors,
guides/providers/traffic-routing, guides/routing/model-fallbacks, guides/overview/auth/byok). The
provider-routing page was read in part. Quotations are the docs' words. This is the reference for
the engine refactor's 4.1 and 4.2, built with the routing work (`plans/engine-refactor.md`, D5).

## What OpenRouter does

- **Choosing a provider.** "Each request picks an endpoint at random, weighted by these shares."
  The shares come from effective price, time to first token, reliability, 429s and speed, measured
  over the last minutes (percentiles on "a rolling 5-minute window").
- **A failed attempt goes elsewhere, not to the same provider.** "If it fails, the retry is picked
  the same way from the endpoints that are left." No number of retries is documented.
- **A failing provider gets no traffic until it recovers.** "A provider whose errors or 429s are far
  worse than the model's other providers gets no traffic until it recovers"; a burst of 429s
  "briefly lowers your share". No fixed duration is documented.
- **Fallbacks are on by default** (`allow_fallbacks: true`). "By default, any error can trigger the
  use of a fallback model, including: context length validation errors; moderation flags for
  filtered models; rate-limiting; downtime."
- **BYOK.** "When a key fails (e.g. rate limit or error), OpenRouter falls through to the next
  matching key"; when all fail it uses the shared endpoints, unless the customer switched that off.
- **Errors.** `{"error": {"code", "message", "metadata"}}`; 429 rate limited, 502 the model is down
  or answered badly, 503 no provider meets the routing requirements; 429 and 503 "may include" a
  `Retry-After` header.

## What others default to (for comparison)

- LiteLLM: 2 retries; a deployment is cooled down for 5 seconds after a 429, at once after 401, 402,
  404 or 408, and when more than half of at least 5 requests in a minute fail.
- new-api: 0 retries; a channel is disabled on configured statuses and keywords and tested again
  every 10 minutes when the test is switched on.

## What we build (owner, 2026-12-02), with the routing work

- A failed attempt moves to another key of the provider, then to another provider; the same key is
  not sent the request again, except once for a transient server error. The bound is the keys and
  providers available, so there is no retry count for staff to set.
- A key that answers 429 is passed over for the time in `Retry-After`, or 5 seconds without one.
- A key the provider refuses for good (revoked, out of credit) gets no traffic until it works again:
  one real request tries it every 5 minutes (a staff setting), and staff are told
  (`/api/internal/provider-alerts` already reports these refusals from `plugins/providerlimits`).

Why not now: on 2026-12-02 every provider on staging has one key, so neither rule can be seen
working or tested there, and the change sits in the engine's retry loop. Today the engine already
moves past a revoked key (401) inside one request; only the 429 case stays on the same key.
