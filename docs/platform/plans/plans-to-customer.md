# Plan: plans to the customer (SPEC C3)

Status: **done 2026-11-29**.

SPEC rows: PLANS-02 (fee by plan), PLANS-03 (the free plan), PLANS-04 (workspace limit by plan), PLANS-07 (upgrade from the dashboard), PLANS-08 (Enterprise terms); CAT-14 (free models) with them, since the free plan needs it.

## What exists (gateway first)

- **Plans** (B3): four fixed plans, staff-edited names, descriptions and feature switches, every account on one plan (`account_plan`), staff move accounts, all audited (`modules/plans`, migration 0051). Every account on staging is on Standard.
- **The top-up fee**: one platform default (`pricing_settings`: 5.5%, minimum SAR 3 on staging, the same as OpenRouter's Standard) and an override per organization with an expiry (ADMIN-24), resolved in one place (`pricing/fee.ts` `resolveTopupFee`); a promo code can lower it (BILL-08). Each top-up records the rate it used and where it came from.
- **Free requests**: the credits plugin takes no hold for a request whose most it can cost is 0 (`plugins/credits/plugin.go`), so a free model is served with no limit and no record in the ledger. The gateway's own rate limits count requests or tokens per key, team or customer, not per kind of model: nothing in the engine limits free-model requests per day.
- **Workspaces**: no limit on how many; the plan switch `workspaces` only allows more than Default.
- **The pricing page** (`/pricing`) shows the plans side by side from staff-set values (`GET /api/plans/compare`).

## Proposed shape

1. **Fee and workspace limit on each plan** (PLANS-02, PLANS-04): a plan gets its own top-up fee (percentage and minimum; empty means the platform default) and a workspace limit (empty means no limit), staff-set and audited at `/admin/plans`. The fee resolves as: promo code, then the organization's own override, then its plan's fee, then the platform default; each top-up records which. Creating a workspace past the plan's limit is refused with the reason; workspaces made before stay.
2. **Free models and their daily limit** (PLANS-03, CAT-14, D8): a free model is a published model whose price in force is 0. The catalog and the model page show a "Free" badge and a free filter. The credits plugin counts each account's free-model requests per UTC day and refuses past the limit with 429 and when it resets (`free_model_daily_limit`). The limit is a staff setting: 50 a day, 1,000 once the account has bought at least a staff-set amount (OpenRouter: USD 10). An account on the Free plan is refused any paid model (`plan_free_models_only`).
3. **Changing plan from the dashboard** (PLANS-07): the organization's settings show its plan, the comparison and a change button; the change is audited with who made it.
4. **Enterprise terms** (PLANS-08): staff record an Enterprise account's terms on its admin page.

## Decisions for the owner

| Question                             | Owner's answer (2026-11-29)                                                                                                                                                                                          |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting fee by plan                 | **As OpenRouter**: Standard 5.5%, Business 8%, Enterprise set per customer (the organization's own fee); the Free plan has no top-up. Minimum SAR 3 on each. Staff change them at /admin/plans                       |
| Who changes an account's plan        | **The customer**: the owner or an admin picks Free, Standard or Business in the dashboard; Enterprise is through us (contact). Every change audited                                                                  |
| Whom the free daily limit applies to | **Every account**, as OpenRouter: 50 free-model requests a day, 1,000 once the account has bought credit                                                                                                             |
| Enterprise terms                     | **Recorded now** on the organization's admin page (payment terms, support contact, SLA); invoicing later (BILL-05)                                                                                                   |
| A Free account that buys credit      | **Moves to Standard with its first top-up**, as OpenRouter, told before paying, the change audited                                                                                                                   |
| Free models cost the platform        | **An off switch and a ceiling per request** (staff-set maximum output tokens for a free request), with the daily limit; the free-models half of BILL-16. Free means staff mark the model free **and** its price is 0 |
| Switching plans to pay a lower fee   | **A staff-set wait between plan changes** (30 days to start); the move from Free with the first top-up is exempt                                                                                                     |
| Credit on a Free account             | **Any credit arriving moves it to Standard** (top-up, transfer, promo, staff), and **a move to Free is refused while it holds credit**. "Has bought credit" for the 1,000 limit counts paid top-ups net of refunds   |

## Assumptions (correct me or I proceed)

1. Starting workspace limits, staff-editable: OpenRouter's (Free 1, Standard 5, Business 1,000, Enterprise no limit). **Amended 2026-12-04:** OpenRouter's Free is 5, not 1; migration `0098` moves Free to 5, with workspaces beyond Default switched on, where staff had left the 1 (`plans/openrouter-alignment.md`, B5).
2. The credit bought that raises the free daily limit starts at SAR 37.50 (OpenRouter's USD 10), a staff setting.
3. A free-model request refused by the daily limit is a refusal, as other limits: no generation, counted apart on the activity page.

## Stages

1. Fee and workspace limit by plan (S/M).
2. Free models and the daily limit (M): the plugin's counter, race-tested; catalog badge and filter.
3. Changing plan (M).
4. Enterprise terms (S).

## What came up while building

- The workspace limit counts Default (Free 1 meant Default only; Free starts at 5 since 2026-12-04), and the wait between plan changes counts only the customer's own changes: a staff move and the move to Standard with a Free account's first credit do not.
- A zero-cost request used to be served with no limit; now a model at price 0 without the free mark is refused (`model_priced_zero`), so a mistyped price never gives a model away.
- What has been bought for the 1,000 free limit is kept on `credit_account.bought_micro_sar` by a ledger trigger (paid top-ups net of refunds), so the plugin reads one row per free request.
- Each free attempt counts, a fallback to a free model included, and a failed one is not given back.
- A free request's cost is bounded by three staff-set values together: one answer (n and best_of forced to 1), an input ceiling (8,192 estimated tokens, migration 0064) and the reply cap.
- **Changed with the owner on 2026-11-29:** free models are the providers' own, as OpenRouter's `:free` variants: a model may be marked free only when its provider charges nothing for it in the gateway's datasheet (`upstream`), so the platform never pays; the daily price job takes the mark off when a provider starts charging (`catalog/free.ts`).
- Staff mark a model free first, then set its price to 0: the other order refuses the model, and takes it off the list, in between. Models at price 0 without the mark (the moderation models on staging) are no longer listed.
- Not seen live on staging: top-ups (Stripe is off there), so the move to Standard with a first top-up and the plan fee on a quote are proved by tests only. No model is marked free on staging yet.

## Always / Never

- Always: every value staff-set and audited; every limit enforced where the money is (the credits plugin) or where the thing is made (the workspace API).
- Never in C3: subscriptions or monthly charges (no plan has a price today); invoicing (BILL-05); BYOK allowance (PLANS-06, with C7).

## Progress

| Stage                              | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Fee and workspace limit by plan | Done 2026-11-29: migration 0060 (Business 8%, the others the default; workspaces Free 1, Standard 5, Business 1,000, Enterprise none), the fee resolves organization, plan, default (a Free account pays Standard's), source `plan` recorded; the limit counted with Default under a lock; edited at /admin/plans; the pricing page shows each plan's                                                                                                                                     |
| 2. Free models and the daily limit | Done 2026-11-29: migration 0061; the credits plugin serves a zero-cost request only for a model marked free, counts it per account and UTC day in one statement (race-tested), refuses off, over the limit or through a stopping key, caps the reply; the Free plan is refused paid models; staff mark models free and set the switch and limits at /admin/catalog-settings; the catalog shows a Free badge and filter and hides free models while off; proved through the gateway binary |
| 3. Changing plan                   | proposed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4. Enterprise terms                | proposed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
