# Plan: workspaces, member roles, and who made each request (SPEC B2)

Status: **approved 2026-11-29**, building.

What it is for: the foundation the organization features stand on (C2 members and their usage, C3 plans, guardrails per workspace), with workspace budgets built in now (owner, 2026-11-29). The BYOK-only switch and guardrails of a workspace come later.

## What the gateway already does (gateway first)

- **A team** belongs to a customer, owns virtual keys, and can hold budgets and a rate limit (`framework/configstore/tables/team.go`). A key owned by a team still reaches its organization: governance stamps the team's customer on the request (`StampVirtualKeyScope`, `plugins/governance/store.go`), which is how the credits plugin finds who pays. **A workspace is a team**; nothing is rebuilt.
- **The request log** records the team of every request (`team_id`, `framework/logstore`).
- **What it does not have**: the member who made a request (a key is ours, not a user's, in the gateway), a workspace's slug, description or members, or any notion of roles. Those are the control plane's.
- **Our client** (`packages/gateway-client`) has no team calls yet; the gateway's routes exist (`/api/governance/teams`), and a key can be created under, or moved to, a team.

## What exists in the control plane

- Roles: Better Auth's owner, admin and member (`packages/auth/src/rbac/roles.ts`). A member today can read keys only, cannot create one, and sees every key; activity is open to anyone with `billing: read`.
- A key records who made it (`api_key.created_by`) and its gateway key (`virtual_key_id`); each charge records the gateway key (`credit_ledger_entry.virtual_key_id`). So the member behind a request is the key's creator, found through the key.

## Proposed shape

1. **Workspace** (`workspace` table): organization, name, slug (lowercase letters, numbers, hyphens; unique in the organization), optional description, its gateway team, created and updated by. Every organization and personal account has a **Default** workspace, made by the migration (and with every new account); its gateway team is made on first use, as the gateway customer is today. A workspace's history in `workspace_change`.
2. **Members of a workspace** (`workspace_member`): organization members only; whoever creates it is added. A personal account's workspaces hold its owner and show no members list.
3. **Keys in a workspace**: every key belongs to one workspace (`api_key.workspace_id`). A new key is made under the workspace's gateway team. Existing keys move to their organization's Default workspace (a job, idempotent, since the gateway holds the keys). Moving a key to another workspace moves its gateway key to that team.
4. **Roles (ORG-02)**: **Admin** (and the owner, who cannot be removed): members, billing, settings, every workspace, every key, all activity. **Member**: creates keys in the workspaces they belong to, sees only their own keys and their own activity.
5. **Who made each request**: each hold and charge records the workspace the key was in at that moment (the credits plugin reads it from the key's row), so moving a key later does not rewrite history; the member is the key's creator. Activity can then be filtered by workspace and by member.

## Decisions (owner, 2026-11-29)

| Decision                         | Chosen                                                                                                                   | Why                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal accounts                | **Have workspaces too**, without a members list                                                                          | As OpenRouter; one structure for both                                                                                                        |
| What a member may reach          | **Only the workspaces they belong to**; every member is added to Default                                                 | Gives a workspace's members and budgets a meaning                                                                                            |
| Workspace budgets                | **Built now, in B2**                                                                                                     | The owner wants them with the foundation                                                                                                     |
| Where a budget is enforced       | **The credits plugin**, in SAR, as the key's spending limit is (`plugins/credits/store.go`)                              | The gateway's team budgets are USD and not used for money (ADR 0017); a hold has to check every limit in the same transaction as the balance |
| How a charge knows its workspace | **From the key's row** (`api_key.workspace_id`), read with the key's limit, and stored on the hold and the entry         | No new context needed from the gateway; moving a key later does not rewrite history                                                          |
| Who made a request               | **The key's creator** (`api_key.created_by`), who never changes                                                          | Already recorded                                                                                                                             |
| Budget windows                   | Daily, weekly, monthly (the key limit's UTC windows, migration 0040) and lifetime; several per workspace, each must hold | As OpenRouter; "include BYOK spend" waits for BYOK                                                                                           |

## Stages

1. **Tables** (M): `workspace`, `workspace_member`, `workspace_budget`, `workspace_change`; `api_key.workspace_id`; `workspace_id` on `credit_reservation` and `credit_ledger_entry`. The migration gives every organization and personal account a Default workspace, its members (every member of the organization), and puts every key in it. The gateway team is made by the API (it is the gateway's), so `workspace.gateway_team_id` is filled on first use.
2. **Workspaces in the API and the gateway** (M): our client gains teams; create, rename, delete a workspace (its team), members, budgets; a new key is made under its workspace's team; a key can move; a per-minute job makes missing teams and moves keys still under the customer, so existing keys reach their workspace's team.
3. **Budgets in the credits plugin** (M): the hold reads the key's workspace and its budgets, locks the workspace, counts its spend in each window and its open holds, and refuses with 402 (403 since 2026-12-03, as OpenRouter's; `plans/openrouter-alignment.md`) `workspace_budget_reached` (source `workspace_budget`, with limit, spent and reset); holds and entries record the workspace. Race-tested like the key limit.
4. **Roles** (M): Admin (and owner) and Member as above; the keys list and the activity filtered to a member's own; activity filtered by workspace and member for admins.
5. **Pages** (M): workspaces list, create, settings, members, budgets; the workspace picker on a new key and the keys list; filters on activity.

Each stage ends green and on staging.

## Always / Never

- Always: one owner per value; every change audited; nothing that works today stops (existing keys keep working while and after they move).
- Never in B2: the BYOK-only switch, guardrails per workspace, member budgets, verified domains, seat caps (each is its own feature on this foundation).

## Progress

| Stage              | Status                                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Tables          | Done 2026-11-29: migration 0050 (Default workspace per account, members, every key placed; triggers keep Default's members in step with the organization's)                         |
| 2. API and gateway | Done 2026-11-29: `/api/workspaces`, keys made under their workspace's team, `/api/internal/workspace-teams` moves existing keys                                                     |
| 3. Budgets         | Done 2026-11-29: the credits plugin refuses `workspace_budget_reached` / `request_exceeds_workspace_budget`; race-tested                                                            |
| 4. Roles           | Done 2026-11-29: a member manages and sees only their own keys and activity; activity filtered by workspace and member (the engine's summary takes `virtual_key_ids` and `team_id`) |
| 5. Pages           | Done 2026-11-29: workspaces list and page (budgets, members, settings, history, delete), workspace on the new-key form, the keys list and the key page, activity filters            |

History before the deploy carries no workspace: older ledger entries and log rows have none, so a workspace's activity starts at the deploy.

## Amendment, 2026-12-04 (OpenRouter alignment, row 15)

Budgets are on every plan, and a workspace's limits must fall strictly as the window narrows (lifetime above monthly above weekly above daily, among those set): a save that breaks the order is refused with 400. Budgets saved before the rule stay and keep being enforced; the next save of one must fit (`plans/openrouter-alignment.md`, B4).
