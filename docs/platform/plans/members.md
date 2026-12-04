# Plan: member budgets, the members page and a member's profile (SPEC C2)

Status: **done 2026-11-29**. **Amended 2026-12-04:** the member budgets of stage 2 are removed (owner; migration `0099`; `plans/openrouter-alignment.md`, B3). OpenRouter has no budget per member across an organization: its member budget is a guardrail budget of one workspace, which the budget policies are (`plans/governance-and-broadcast.md`). Everything below about `member_budget`, `memberBudgets` and the `member_budget` refusal is history; the member on each charge, the members page and the profile stay.

SPEC rows: ORG-15 (budgets per member; per workspace was built in B2), ORG-06 (members page), ORG-07 (member profile).

## What exists (gateway first)

- **Workspace budgets** (B2): `workspace_budget`, enforced by the credits plugin at hold time under a per-workspace advisory lock, after the key's own limit (`plugins/credits/store.go`). Windows daily, weekly, monthly (in the platform's time zone, Saudi time to start: `key_limit_window_start`, migration `0068`) and lifetime; several per workspace, each must hold. Refusal 402 `workspace_budget_reached` (403 since 2026-12-03, as OpenRouter's; `plans/openrouter-alignment.md`).
- **The engine has no member budget**: a gateway key belongs to a team and a customer, never a user. The member behind a request is the control plane's: the key's creator (`api_key.created_by`).
- **A member's spend today** is found through the keys they made (`modules/activity/scope.ts`, `keysMadeBy`). A key is deleted outright (`api_key` row removed), so **a deleted key's spend drops out of its member's history**: the SPEC's "kept for good" does not hold today.
- **Members page**: the template's table (name, email, role, joined) from Better Auth.
- **Model access per layer**: only the organization's data policy exists (regions, providers, zero retention, no training; `modules/data-policy`). A workspace or a member has no model restriction yet (guardrails per workspace are a later feature, B2 "Never").

## Proposed shape

1. **The member on each charge** (expand): `member_user_id` on `credit_reservation` and `credit_ledger_entry`, written by the credits plugin from the key's `created_by` at hold time, as `workspace_id` is. History no longer depends on the key still existing. A migration fills existing entries from the keys that still exist; entries of keys already deleted stay without a member (said on the page). Activity's member scope moves to the column.
2. **Member budgets** (`member_budget`: organization, user, window, limit in micro-SAR; audited in `member_budget_change` with before and after): the credits plugin checks them after the key limit and the workspace budgets, under a per-member lock, same windows and rules. Refusal 402 (403 since 2026-12-03, as OpenRouter's; `plans/openrouter-alignment.md`) `member_budget_reached` / `request_exceeds_member_budget` (source `member_budget`), in `api-errors.md`.
3. **Members page** (ORG-06): role, keys count, workspaces count, spend (from the column), search, role filter, sort.
4. **Member profile** (ORG-07): usage chart (tokens, spend, requests), top models, their keys, their workspaces, their budgets, and model access per layer.

## Decisions for the owner

| Question                              | Owner's answer (2026-11-29)                                                                                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A member budget covers                | **All the member's keys in the organization**, every workspace (as OpenRouter). **Not as OpenRouter** (found 2026-12-04): theirs is per workspace, which the budget policies of 2026-12-03 already are; what becomes of this budget waits on the owner (`plans/openrouter-alignment.md`, B3) |
| Who sets it, on whom                  | **The owner and admins, on any member**, themselves and the owner included; a member sees their own                                                                                                                                                                                          |
| Model access per layer on the profile | **The organization's layer now**; workspace and member layers come with guardrails                                                                                                                                                                                                           |
| Spend on the members page             | **Last 30 days by default, with 7, 30, 90 days or all time**; credits only, BYOK with C7                                                                                                                                                                                                     |

## Assumptions (correct me or I proceed)

1. A member who leaves keeps their history (the charges keep `member_user_id`). **Changed with the owner on 2026-11-29**: the keys they made in the organization are disabled, by any way of leaving, as OpenRouter deactivates a departed member's keys; an admin may enable one again, and their budgets stay so it is still capped (migration 0059).
2. A personal account has no members page and no member budget (its keys have their own limits).
3. Only the owner and admins set member budgets; a member sees their own.

## Stages

1. Charges record their member (M): migration, credits plugin, activity scope, backfill. Verified: plugin DB tests with the binary and race detector; API suite with the binary.
2. Member budgets (M): table, API (audited), plugin check and refusal, race test. Verified as stage 1, plus a live refusal on staging.
3. Members page (M). Verified: API tests, browser on staging.
4. Member profile (M). Verified: API tests, browser on staging.

## What came up while building

- Member budgets are a plan feature (`memberBudgets`), on exactly where workspace budgets are: every business value is staff's (SPEC rule 6). Not asked up front; staff change it at /admin/plans.
- The gateway says which keys serve each model only when the request names keys. With an open policy the control plane named none, so every model's key list was empty: the model access count called every model unavailable, and the catalog list's region, zero retention and no training filters (stage 9 of the model page) matched nothing on staging. Fixed at the source: the model list always names every provider key (`v1/models.ts`), and the catalog test's fake gateway now answers as the gateway does, so this cannot return unnoticed.
- The ledger is append-only, so charges written before migration 0056 were not given a member: they stay attributed through their key while it exists, and a member budget counts from 0056 on.

## Always / Never

- Always: every limit in SAR, audited, enforced in the credits plugin at hold time.
- Never in C2: BYOK spend (BYOK is C7), workspace or member model restrictions unless the owner asks (guardrails), seat caps.

## Progress

| Stage                        | Status   |
| ---------------------------- | -------- |
| 1. The member on each charge | proposed |
| 2. Member budgets            | proposed |
| 3. Members page              | proposed |
| 4. Member profile            | proposed |
