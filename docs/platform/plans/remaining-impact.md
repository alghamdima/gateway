# Plan: what each remaining step touches, and what is tested again (owner, 2026-11-30)

The owner asked for the rest of Part C to be planned by its effects: for each step, what it changes in what already exists or comes next, and which tests must pass again so that nothing built earlier breaks. This file is that plan. The order of the steps is still `SPEC.md` section 5; this file adds to each step what it touches and what it must prove.

**The first task of every step is to re-check its row here against the code**, since the step's own design may move an impact. An impact marked _seen_ was read in the code on 2026-11-30; one marked _expected_ is to be confirmed when the step starts.

## The shared mechanisms

Most effects run through a few mechanisms that several features already rely on. A step that touches one of them reruns the suites of every feature that relies on it.

| #   | Mechanism                                                                                                                                                            | Where                                                                         | Relied on by                                                                                      | Its suites                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Hold, charge and settle of each attempt, in SAR, at the provider's cost (ADR 0001, 0013, 0017, 0018)                                                                 | `apps/gateway/plugins/credits`                                                | balance, key limits, workspace and member budgets (C2), free models (C3), refunds, reconciliation | the credits plugin's whole Go suite with `-race`; `credits/test/*`; `model-prices.e2e`; `reconciliation/test/reconcile.test.ts` |
| M2  | Rate limits counted as a request arrives, once per request, per plan or organization (ADR 0022)                                                                      | `plugins/credits/ratelimit.go`                                                | every plan (C3), the organization's own limits                                                    | `ratelimit_test.go`; `admin/organizations/test/rate-limit.test.ts` and `rate-limit.e2e.test.ts`                                 |
| M3  | Which provider key serves a request, and the data policy pushed to each customer key (ADR 0015)                                                                      | engine key selection; `data-policy/policy.ts`                                 | data policy, provider terms per key, prices per key (ADR 0018)                                    | `data-policy/test/*` (with `policy.e2e`); `keys.e2e`; `model-prices.e2e`                                                        |
| M4  | What a customer receives of a provider: no provider header, no `provider_response_headers`, the product's own refusal for an account error                           | `lib/responseheaders.go`, `lib/errorsanitizer.go`                             | every public answer                                                                               | `provider-account.e2e`; `errorsanitizer_test.go`; `responseheaders_test.go`                                                     |
| M5  | Our limits with each provider and the refusals per key (ADR 0023)                                                                                                    | `plugins/providerlimits`                                                      | the providers pages                                                                               | `providerlimits` Go tests; `provider-account.e2e`                                                                               |
| M6  | Who a request is attributed to: the key's workspace and its creator (B2, C2)                                                                                         | `api_key.workspace_id`, `api_key.created_by`, the leaver-keys trigger and job | workspace and member budgets, activity per member, the members page                               | `members/test/*`; `workspaces/test/*`; `memberbudget_test.go`; `activity/test/*`                                                |
| M7  | Catalog records and their endpoints; a provider's models leave when it does (B1, C10)                                                                                | `catalog/models.ts`                                                           | models pages, provider pages, free models, the pricing page's counts                              | `catalog/test/*`; `providers/test/*`                                                                                            |
| M8  | The plan's switches and values (B3, C3)                                                                                                                              | `plans/plans.ts`, `requireFeature`                                            | every feature behind a plan, the pricing page                                                     | `plans/test/plans.test.ts`; `marketing/pricing/rows.ts`                                                                         |
| M9  | The public paths at the edge: only the four inference routes reach the gateway from outside, and the caller's `x-bf-*` and `x-request-id` are stripped (SPEC API-09) | today `/etc/caddy/Caddyfile` on the staging server only                       | every public route, the leak rule (M4)                                                            | none yet: a test comes with moving the file into the repo                                                                       |

## Before the steps

**E1. The edge configuration into the repo** (no open decision). **Done 2026-11-30:** `deploy/caddy/Caddyfile`, the host from `LEMRU_SITE_ADDRESS`, read by the Caddy service from the checkout (`deploy/caddy/caddy.service.d-lemru.conf`); `v1/test/edge.test.ts` pins the public paths and the stripped headers. The Caddy rules live only on the staging server; production starts from the repo (owner, 2026-11-30). Move them in with a check that the public paths are exactly the ones the product serves. Every new public route (C8) then changes this file in the same commit.

**E1b. The jobs' schedule into the repo** (found 2026-11-30, done the same day): the systemd timers and the job runner lived only on the staging server. They are now `deploy/systemd`, installed with `install.sh`; `reconciliation/test/schedule.test.ts` checks that every internal job has exactly one timer.

**E2. A provider that reports no usage is charged nothing** (done 2026-11-30: as OpenRouter counts tokens itself, the gateway counts the prompt and the answer's text with the engine's tokenizer for the model, charges by that count, puts it on the answer, and marks the charge `usage_counted_by_gateway` with its tokenizer; the gateway's own log records the same cost, so reconciliation agrees) (_seen_ in `plugins/credits/plugin.go`: no usage gives a cost of 0). Custom providers (ADR 0021) and new request types (C8) make it likelier. Decide and build what the plugin does then (charge the hold, refuse the provider, or alert staff), with a test, before C8.

## The steps

### C6. Management keys, notifications, the activity export

| Touches           | How                                                                                                                                                                                                                                                                                                         | Kind     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M6 attribution    | Decided 2026-11-30 (owner: as OpenRouter): a key made through a management key is its maker's unless the call names another member, or sends `creator_user_id: null` for the organization's own key, which counts against no member's budget and is not stopped when someone leaves (`management-keys.md`). | seen     |
| M3 data policy    | A key made through the API must get the organization's data policy as a key made in the dashboard does.                                                                                                                                                                                                     | expected |
| Keys lifecycle    | Expiry, the maximum lifetime job, the default limit (ADMIN-12) apply to keys made through the API.                                                                                                                                                                                                          | expected |
| M8 plans          | Management keys and advanced notifications are plan features in the pricing table (Standard and up; Business and up).                                                                                                                                                                                       | seen     |
| Low-balance email | Exists (`credits/low-balance.ts`); organization notifications (ORG-09) extend it to admins, model alerts (CAT-15) add price and deprecation mail.                                                                                                                                                           | seen     |
| M5, ADR 0022/0023 | Their "not built" lists: an alert when a provider limit nears or a refusal appears, an alert when a budget is reached. Placed here.                                                                                                                                                                         | seen     |
| Activity export   | A member exports only their own rows, as the activity page shows them (C2).                                                                                                                                                                                                                                 | expected |

- **Rerun:** `keys/test/*` (with `keys.e2e`), `members/test/*`, `workspaces/test/*`, `memberbudget_test.go`, `data-policy/test/*`, `activity/test/*`, `credits/test/low-balance.test.ts`, `plans/test/plans.test.ts`.
- **New cross tests:** a key made with a management key is charged to the right member's budget, is disabled when that member leaves, and has the organization's data policy; a member's export holds no one else's rows; a management key cannot call a model (ORG-10).
- **Staging check:** make, list and delete a key with a management key; receive a low-balance mail at an admin's address.

### C7. BYOK, and SSO for Enterprise

BYOK reverses several rules built for our own keys. Each reversal is a test.

| Touches                    | How                                                                                                                                                                                                                | Kind     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| M3 key selection           | A customer's key serves only its own organization, never another account (BYOK-01); BYOK-only mode (BYOK-03, the workspace switch of ORG-14) never falls back to our keys; priority and fallback groups (BYOK-02). | expected |
| M1 charging                | The provider's cost is the customer's: only the BYOK fee above the plan's allowance is charged (BYOK-04, PLANS-06). Holds, free models and the zero-completion rule change for these requests.                     | expected |
| M6 and C2 budgets          | **Decision:** whether a workspace or member budget counts BYOK use (the fee only, or the list-price value of the inference).                                                                                       | expected |
| M4 errors                  | An account error from the customer's own key (its balance, its key) is theirs to read: the sanitizer hides it only for our keys.                                                                                   | expected |
| M5 our limits              | Customer keys stay out of "our limits with the providers".                                                                                                                                                         | expected |
| C10 provider pages, M3     | Customer keys stay out of the providers' worst-case data terms; BYOK endpoints carry the terms the customer declares (BYOK-05).                                                                                    | expected |
| ADR 0021 readiness, prices | Customer keys are not provider keys of ours: out of readiness and of our price table.                                                                                                                              | expected |
| C1 model page              | Errors from customers' keys stay out of the public error rates and uptime.                                                                                                                                         | expected |
| M2 rate limits             | Whether BYOK requests count against the plan's rate limit (they load the gateway either way).                                                                                                                      | expected |
| M8, C3                     | The allowance per plan; Free has no BYOK (pricing table).                                                                                                                                                          | seen     |
| SSO                        | Personal accounts (ADR 0020), the owned-organization limit, invitations, credit transfers' fresh two-factor code (an SSO member may have none), leaver keys on deprovisioning.                                     | expected |

- **Rerun:** the credits plugin suite with `-race`, `credits/test/*`, `model-prices.e2e`, `reconciliation`, `data-policy/test/*`, `keys.e2e`, `members/test/*`, `workspaces/test/*`, `provider-account.e2e`, `providerlimits` tests, `catalog/test/providers.test.ts`, `catalog/test/model-page.test.ts`, `plans/test/*`, `rate-limit.e2e`; for SSO `credits/test/transfer.test.ts`, `onboarding/test/*`, the personal-account and member tests.
- **New cross tests:** organization A's key never serves organization B; BYOK-only never reaches our key; a BYOK request against a member budget and a workspace budget; the customer reads its own key's balance error, never ours; customer keys absent from our limits, provider terms and public error rates; an SSO member's transfer and leaving.
- **Staging check:** a request through a customer's own key, its fee in the ledger, and our limits view unchanged.

### C8. Request types, one at a time

**Images done 2026-12-01** (generation only; edits, variations and the image stream stay refused). `POST /api/v1/images/generations`, and OpenRouter's `POST /api/v1/images` rewritten to it at the edge. The hold is priced by the engine (`modelcatalog.CalculateImageCostForUsage`) at the dearest size and quality the request leaves open, times n (1 to 10); a model the provider prices by tokens needs a staff-set most tokens per image on its endpoint (`catalog_model_endpoint.image_output_tokens_max`, the admin model page), or its images are refused. Charged at the model's per-image price, or by the tokens the provider reports where the row has no per-image price (the engine charged that output nothing before: fixed in `computeImageOutputCost`); an answer without usage from a token-only model is charged the most tokens of each image delivered and marked counted by the gateway, and staff are told (E2's alert). Images come back inline (`b64_json`); `response_format: url` is refused, as OpenRouter returns no URL when it cannot store images. The ledger records the images, their size and quality. A refused hold speaks of fewer images or a lower quality. A request that leaves `n` out is sent for one image (Imagen makes four by default). Images delivered without their output tokens from a token-only model are charged the most tokens of each, also when the prompt was reported. The model list and the plugin share one rule for an image model priced by tokens (its image token rate, or its text output rate where it has none). An independent review (2026-12-01) found these three; also: the charge is not capped at the hold, so a wrong staff ceiling lets a balance go below zero, and the hold was the worst case whatever quality was asked; since 2026-12-01 staff set three figures (low, medium, any other quality), measured on staging at 3840x2160 (gpt-image-2, 2.5, 2.6: low up to 1,559 tokens, medium up to 3,336, high, xhigh and max up to 13,342) and set to 2,500, 5,000 and 20,000. `input_images` (image-to-image) is refused with the edits. A token-priced image model with no ceiling is not listed on `/api/v1/models`. The hold is the model's worst case even for a low-quality request, so a small balance or key limit may refuse a cheap image. OpenAI publishes the most tokens of one image only for models before gpt-image-2 (6,240: high, 1024x1536); for gpt-image-2 and later staff must judge it. Not done: images inside a chat answer (`modalities`), a URL to images we store, image streaming and edits, OpenRouter-only fields (`resolution`, `input_references`, `provider`: refused by name), the model page's statistics for images (tokens and throughput mean little there) and the activity page's image column.

| Touches            | How                                                                                                                                          | Kind     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M9 edge            | Each type opened to customers is a new public path at the edge (E1 first).                                                                   | seen     |
| M4 leak            | `provider-account.e2e` covers chat only; each new route gets the same test (headers, body, account errors).                                  | seen     |
| M1 charging        | Each type by its native unit (characters, images, seconds, searches; CHARGE-10); the hold's estimate per type; E2 for answers without usage. | seen     |
| M2 rate limits     | The token limit counts tokens; an image or a second of audio has none. Requests still count.                                                 | seen     |
| C2 budgets         | Holds and budget windows; batch settles hours later, in another window.                                                                      | expected |
| C1, C10 statistics | Tokens and throughput mean nothing for images: the model page shows the unit of the type.                                                    | expected |
| M7, C3             | The catalog's price unit and modalities; free models per type; the pricing page's rows.                                                      | expected |
| M5                 | Providers' limit headers per type (images per minute).                                                                                       | expected |

- **Rerun per type:** the credits plugin suite, `model-prices.e2e`, `keys.e2e`, `policy.e2e`, `rate-limit.e2e`, `provider-account.e2e`, `activity/test/*`, `catalog/test/model-page.test.ts`, `memberbudget_test.go`.
- **New cross tests per type:** charged by its unit through the binary; against a key limit, a workspace budget and a member budget; the leak test on its route; its public path at the edge.
- **Staging check:** one paid request of the type, its charge in SAR in the ledger.

### C9. Blog, Arabic, the Saudi payment gateway, the rename

| Touches         | How                                                                                                                                                                                                                       | Kind     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Payment gateway | Top-ups, refunds (ADR 0019, through the provider's strategy), webhooks, chargebacks (D6), reconciliation's invariants, the plan's fee (C3), the Free-to-Standard move on the first credit, promo codes, credit transfers. | seen     |
| Arabic          | Every page's design gate in right-to-left; emails; numbers and SAR; the API's refusal messages stay in English (a decision to confirm).                                                                                   | expected |
| Blog            | The marketing site and a staff role; little else.                                                                                                                                                                         | expected |
| Rename          | Brand texts, emails, the domain, metadata.                                                                                                                                                                                | expected |

- **Rerun:** `credits/test/*` (top-up, refund, clawback, lots, transfer), `payments/test/*`, `reconciliation`, `plans/test/*`, `promo-codes/test/*`, `pricing/test/*`; for Arabic the design audit on every page.
- **New cross tests:** a top-up through the new gateway moves a Free account to Standard and carries the plan's fee; its refund and a chargeback leave reconciliation clean.
- **Staging check:** a test top-up and its refund end to end.

### C5. Routing between providers and regions (waits on a second provider account)

| Touches       | How                                                                                                                                         | Kind     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M1 holds      | A request that may be served by several endpoints holds the most the dearest can cost; each attempt is charged at its own provider's price. | expected |
| M2, M5        | "Counted once per request" (rate limit) and "each attempt once" (refusals), so far proven with fakes, under real fallbacks.                 | seen     |
| M3, regions   | Only endpoints the data policy allows; processing inside Saudi Arabia from each key's region terms.                                         | expected |
| M7            | One model, several endpoints (B1's mapping); a provider leaving releases only its endpoint.                                                 | seen     |
| C1 statistics | Per endpoint, so the model page can show each.                                                                                              | seen     |
| C7 BYOK       | Priority and fallback groups route between the customer's keys and ours.                                                                    | expected |

- **Rerun:** `policy.e2e`, `model-prices.e2e`, the credits plugin suite (fallback tests), `rate-limit.e2e`, `providerlimits` tests, `activity/test/*`, `catalog/test/*`, `provider-account.e2e`.
- **New cross tests:** a fallback to a second provider charged at its price, counted once in the rate limit, its refusal counted once; a policy that allows one region never reaches the other.
- **Staging check:** a model served by two providers, the first refused, the second answering.

### C4. Playground, Try and Compare

| Touches         | How                                                                                                                                               | Kind     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M6 attribution  | **Decision:** whose key a playground request uses: a key per member made for it, or one the member picks. It sets member attribution and budgets. | expected |
| M2 rate limits  | Compare sends several requests at once, against the per-second limit.                                                                             | expected |
| M3, free models | Only models the data policy allows (PLAY-02); free models' daily limit applies.                                                                   | expected |
| ADR 0014        | Nothing of a conversation is stored on our side.                                                                                                  | seen     |

- **Rerun:** `keys.e2e`, `members/test/*`, `memberbudget_test.go`, `rate-limit.e2e`, `policy.e2e`, `credits/test/*`.
- **New cross tests:** a playground request charged to the member and their workspace; Compare against a per-second limit of one.
- **Staging check:** a chat and a compare of two models, each in the activity.

## After every step

- The pricing page's ticks are checked against what is built, and the rows the step completes are changed in the same commit.
- `STATE.md`, `SPEC.md` and `MODIFICATIONS.md` are brought up to date; new Go tests get their baseline rows.

## Order (owner, 2026-11-30)

The owner took the recommendation: **C6, then C8, then C5, then C7, then C9 and C4.** Request types (C8) and routing (C5) change the charging and the key selection that BYOK (C7) builds on, so BYOK is built once against every type and against real routing. C5 waits on a second provider account: if it is not there when C8 ends, C9 goes before it, and C7 still waits for C5. E2 (a provider that reports no usage) is done before C8.
