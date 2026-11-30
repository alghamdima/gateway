# Plan: management keys (C6, stage 1; KEYS-07, ORG-10)

The owner asked for management keys to work as OpenRouter's (2026-11-30: "the same as OpenRouter"). C6's other two parts, notifications (ORG-09, CAT-15) and the activity export (ACT-10), are stages 2 and 3 and get their own sections when they start. What C6 touches in what exists is in `remaining-impact.md`.

## What OpenRouter does (its documentation, read 2026-11-30)

- "Management API keys let you manage your OpenRouter account programmatically." They "cannot be used to make API calls to OpenRouter's completion endpoints."
- An organization-scoped one: "only Organization Admins can create them". A workspace-scoped one acts only on its workspace; organization admins (and that workspace's admins) create it.
- Access is read and write, read only, or custom, chosen when it is made and fixed; its expiry is "fixed when the key is created and cannot be changed afterwards".
- Through one, `GET/POST/PATCH/DELETE /api/v1/keys` lists, makes, changes (name, disabled, limit, limit reset, workspace) and deletes API keys. "Every API key lives in a workspace." Create takes an optional, nullable `creator_user_id`, "only meaningful for organization-owned keys where a specific member is creating the key"; a workspace-scoped management key "may only name a member of its own workspace". `workspace_id` "defaults to the default workspace for an organization-scoped management key, or to the management key's own workspace". Moving a key whose creator is not in the target workspace answers 409. What a key made without `creator_user_id` belongs to is not stated.
- "API usage from any organization key is billed to the organization's credit pool."

## Decisions

Where OpenRouter's documentation is silent, the row says the choice is ours.

| Decision                                                        | Chosen                                                                                                                                                                                                                                              | Why                                                                                                                               |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Who makes a management key                                      | The organization's owner and admins, scoped to the organization or to one workspace                                                                                                                                                                 | As OpenRouter; workspaces here have no admins of their own, so the organization's admins make both kinds                          |
| Access                                                          | Read and write, or read only, fixed when made                                                                                                                                                                                                       | As OpenRouter; its "custom" access has no use until there are more management endpoints                                           |
| Expiry                                                          | Chosen when made, fixed, within the platform's maximum key lifetime (ADMIN-12)                                                                                                                                                                      | As OpenRouter, and as API keys here                                                                                               |
| A key made through one: whose                                   | **The organization's**, billed to its balance, in the workspace given (the management key's own, for a workspace-scoped one), else Default. `creator_user_id` optional: when given it must be a member of that workspace                            | As OpenRouter                                                                                                                     |
| A key with no creator                                           | Counts against no member's budget and is not stopped when someone leaves; its activity shows as the organization's ("unattributed" on the members page); only the owner and admins see it in the dashboard; it records which management key made it | It is not a member's key. Its workspace's budgets and its own limit still apply                                                   |
| A key with a creator                                            | Exactly as a key that member made in the dashboard: their member budgets, stopped when they leave                                                                                                                                                   | One rule for a member's keys, however they were made                                                                              |
| The management key's own creator leaves or stops being an admin | Each use checks that its creator is still an owner or admin of the organization; otherwise it is refused                                                                                                                                            | OpenRouter does not say. Making keys is an admin's power, which should not outlast the person's role. An admin may make a new one |
| Can it call models                                              | No: it is not an API key and the gateway does not know it                                                                                                                                                                                           | As OpenRouter (ORG-10)                                                                                                            |
| Plan                                                            | A plan feature, `managementKeys`: Standard, Business and Enterprise, not Free                                                                                                                                                                       | The pricing table, as OpenRouter's                                                                                                |
| Money in answers                                                | SAR, as every public answer (ADR 0017)                                                                                                                                                                                                              | ADR 0017                                                                                                                          |

## Work

1. **Database:** `management_key` (organization, optional workspace, name, prefix, hash of the value, access, expiry, disabled, creator, last used); `api_key.created_by` may be empty, and `api_key.created_by_management_key_id` says which management key made a key; the plan feature `managementKeys` (off on Free). The credits plugin reads a key with no creator: no member budget, no member on the charge.
2. **API:** the dashboard's routes to make, list, disable and delete management keys (owner and admins); `GET/POST/PATCH/DELETE /api/v1/keys` authenticated by a management key, the money in SAR, read-only keys refused anything but reading.
3. **Dashboard:** a Management keys page for owners and admins, the value shown once, locked on a plan without it.
4. **Retests** (`remaining-impact.md`, C6): `keys/test/*` with `keys.e2e`, `members/test/*`, `workspaces/test/*`, the credits plugin suite (`memberbudget_test.go`), `data-policy/test/*`, `activity/test/*`, `plans/test/*`.
5. **New cross tests:** a key made through a management key without a creator is charged to the organization and no member, and survives a member leaving; with a creator it counts against that member's budget and stops when they leave; it gets the organization's data policy, the default limit and expiry; a management key cannot call a model; a read-only one cannot make a key; one whose creator is no longer an admin is refused.
6. **Staging check:** make a management key in the dashboard, make, list, change and delete a key with it, and send a request with the key it made.

## Where it differs from OpenRouter

- A member who leaves: OpenRouter asks for their keys to be deleted before they are removed from a workspace; here their keys are disabled when they leave (C2, owner, 2026-11-29), whether a management key made them or not.
- A key is named in the API by its id (OpenRouter's field name `hash` is kept); the stored hash of a key's value is never shown.
- No `include_byok_in_limit` (BYOK comes in C7) and no `external` users.
- `label` is the key's shown prefix, as the dashboard shows it.

## Not in this stage

The other management endpoints OpenRouter has (workspaces, budgets, members, activity, credits); a rate limit on the management API (OpenRouter: 10,000 requests a day).
