# Plan: plans foundation (SPEC B3)

SPEC B3: the plan an account is on, set by staff and audited, and the one place a feature asks "is this in the account's plan" (PLANS-01, PLANS-05). What a plan costs, the free plan's own rules, the workspace limit, the pricing page and upgrading are C3 (PLANS-02 to PLANS-04, PLANS-07, PLANS-08).

## What the gateway already does (gateway first)

Nothing about plans: the engine knows customers, teams and keys, with budgets and rate limits, not commercial tiers. Plans are the control plane's. The features switched today are all set through the control plane's API (data policy, workspaces, workspace budgets, key limits), so the switch sits in the API. A switch for a feature the engine enforces on each request (routing, prompt caching) will be read by the credits plugin from the same tables when that feature is built.

## Decisions (owner, 2026-11-29)

| Decision                      | Chosen                                                                                                                                                                                             | Why                                                                                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The plan an account starts on | **Standard for every account**, existing and new                                                                                                                                                   | Nothing changes for customers; when C3 builds the free plan, a new account will start on Free and move to Standard at its first top-up, as OpenRouter does |
| What each plan includes       | **As OpenRouter**, editable by staff: Free has no data policy, no workspace budgets, no key limits of its own and no workspaces beyond Default; Standard, Business and Enterprise have all of them | Nobody is on Free yet, so nothing is taken from anyone                                                                                                     |
| Who defines the plans         | **Four fixed plans** (Free, Standard, Business, Enterprise); staff edit each one's name, description and features, and which plan new accounts start on                                            | Simple; no rules needed for deleting a plan that accounts are on                                                                                           |
| Comprehensive test            | **Right after B3**, before Part C                                                                                                                                                                  | Owner                                                                                                                                                      |

## Rules

- A plan's features are switches named in code (`PLAN_FEATURES`); only features that exist get one, and a feature built later adds its switch with its test.
- A feature outside the plan is refused in the API with 403 `organization:plans.error.notInPlan` naming the feature, and shown in the UI as locked with the plans that include it.
- Only setting or tightening is refused. Removing what the account set while on a richer plan is always allowed, and what it set keeps working, so a customer is never stuck and no limit silently disappears: an open data policy can always be saved, a workspace budget can always be removed, a key limit can always be removed, a workspace can always be deleted.
- A key made without a limit of its own still gets the platform's default limit (ADMIN-12) on every plan.
- Every change (a plan's contents, the starting plan, an account's plan) is in `plan_change` (append-only) and in the staff audit log with before and after.

## Stages

1. **Tables** (S): `plan` (the four rows, name, description, sort order, `is_default`), `plan_feature` (plan, feature, enabled), `account_plan` (organization → plan, set by, note), `plan_change`. A trigger puts every new organization on the starting plan; the migration puts every existing one on Standard. Grants: none for the gateway yet.
2. **API** (M): `modules/plans`: `getAccountPlan`, `planAllows`, `requireFeature`; `GET /api/plans/:organizationId` for the account's own plan; admin: list and edit plans, set the starting plan, move an account (`pricing` and `organizations` permissions); the four switches wired into data policy, workspace creation, workspace budgets and key limits, each with a test.
3. **Pages** (M): `/admin/plans` (the four plans, their features, the starting plan, history); the plan card on an organization's admin page; the account's plan on its credits page; locked features shown as such (data policy, new workspace, budgets, key limit fields).

Each stage ends green and on staging.

## Always / Never

- Always: one owner per value; every change audited; nothing a customer has set stops working.
- Never in B3: prices or fees by plan, the free plan's request limit and free models, a workspace limit, a pricing page, self-serve upgrades, Enterprise terms (C3).

## Progress

| Stage     | Status |
| --------- | ------ |
| 1. Tables |        |
| 2. API    |        |
| 3. Pages  |        |

## Pricing page (owner, 2026-11-29)

The owner asked for OpenRouter's pricing page now: the four plans side by side, OpenRouter's comparison rows and questions (`/pricing`, `GET /api/plans/compare`). Every value is read from what staff set (plan names, descriptions and features, the top-up fee, the credit expiry and refund window, the models and providers on offer); rows for features not built yet are marked "coming soon" on the plans SPEC PLANS-05 gives them, and become real values as each is built (`apps/web/src/modules/marketing/pricing/rows.ts`). The paid plans' buttons go to sign-up or the contact page: changing plan from the dashboard comes with the fee per plan in C3.

## Amendment, 2026-12-04 (OpenRouter alignment, rows 8 and 15)

Two of Free's starting exclusions were not OpenRouter's and are gone (`plans/openrouter-alignment.md`, B4 and B5). Budgets on a workspace are on every plan: the feature `workspaceBudgets` is removed (migration `0097`). Free has workspaces, five with Default (migration `0098`); the feature `workspaces` stays a switch staff hold, on for every plan to start.
