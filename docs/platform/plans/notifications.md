# Plan: notifications (C6, stage 2; ORG-09, CAT-15, BILL-09, ADMIN-14)

The owner wants this built as OpenRouter has it (2026-11-30). What C6 touches in what exists is in `remaining-impact.md`. Stage 1 (management keys) is `management-keys.md`; stage 3 is the activity export.

## What OpenRouter does (its documentation, read 2026-11-30)

From `docs/guides/features/notifications`, `workspaces/workspace-budgets` and the FAQ:

- Settings → Notifications: "Each account chooses which alerts are on, what triggers them, and who receives them." "Any alert can be changed or switched off later."
- **Basic, on every plan, by email:**
  - low balance: "the credit balance drops below a chosen amount", $100 by default; "a balance hovering near the line does not re-alert — it has to rise clearly above the amount first";
  - model deprecation: "a model in recent use is scheduled to be retired"; the alert "names the model, when it goes, and what to move to";
  - model price drop: "a model endpoint in recent use lowers its input or output price", "collected into a daily digest, ordered by how much of your traffic each endpoint carries".
- **Advanced, on Business and Enterprise:**
  - workspace budget limit: "a workspace hits a share of its budget";
  - API key spend limit: "an API key hits a share of its spend limit", set on the key's own page, email only;
  - new model available: "a new model is added".

  The thresholds default to 80% and 100% and "can be changed, removed, or added".

- **Recipients:** "Alerts go to roles rather than typed-in addresses, so the right people keep receiving them as a team changes": org admins (the whole organization), workspace admins (their workspaces, for budget alerts), and the key owner (alerts about that key). Specific people may be named, but "only people in the OpenRouter organization can be named". "The Low balance alert is different: it concerns the account as a whole and goes to one chosen email address."
- **Channels:** email for every alert. Slack and a custom webhook are on Business and Enterprise, for the workspace budget, deprecation, price drop and new model alerts. "If a destination keeps failing, OpenRouter stops sending to it and shows it as disabled."
- **The model list:** `expiration_date`, "the date after which the model may be removed", a date or null (its OpenAPI spec, read 2026-11-30).
- **Not stated:** how far ahead deprecations are announced, what happens on the date, what "recent use" is, alerts for guardrails, top-ups or security.

## Decisions

| Decision                                | Chosen                                                                                                                                                                                                                                                                                                                                                                                          | Why                                                                                                           |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Where the settings live                 | A Notifications page per account (organization or personal account), for its owner and admins                                                                                                                                                                                                                                                                                                   | As OpenRouter: "each account"                                                                                 |
| The six alerts                          | Low balance, model deprecation and price drop on every plan; workspace budget, key spend limit and new model on a plan feature `advancedNotifications` (Business and Enterprise as seeded)                                                                                                                                                                                                      | As OpenRouter; the pricing row reads the plan                                                                 |
| Recipients                              | Roles: the organization's owner and admins, and the key's member for key alerts; plus named members of the organization. Workspaces here have no admins of their own, so budget alerts go to the organization's owner and admins. A named member who leaves stops receiving                                                                                                                     | As OpenRouter, adapted to our roles                                                                           |
| Low balance                             | Exists; moves onto the page. One chosen address, as OpenRouter's, picked from the account's members (the owner to start), so no one outside the account can be sent mail. The default threshold becomes a staff setting in SAR (ADMIN-14), not a constant; it re-arms only once the balance is back above the threshold by a staff-set margin. The in-app banner BILL-09 promises comes with it | As OpenRouter ("clearly above"); our addition: the address is a member's; no business value hard-coded        |
| Budget and key thresholds               | Shares of the limit, 80% and 100% by default, changeable per account; counted as the credits plugin counts them (its window and spend, open holds included), and each crossing alerts once per subject, window and share                                                                                                                                                                        | As OpenRouter                                                                                                 |
| Member budgets (ours, not OpenRouter's) | An alert like the workspace budget's, on `advancedNotifications`: the member and the organization's owner and admins, at the same shares (owner, 2026-11-30)                                                                                                                                                                                                                                    | Member budgets are our addition (C2)                                                                          |
| Model deprecation                       | Staff set a retirement date and a replacement (a published model) on a catalog model; `expiration_date` on `/api/v1/models` and the model page. The alert goes once per model and date to accounts that used the model in the recent-use window, so a changed date sends again. On the date nothing happens by itself: staff unpublish the model by hand (owner, 2026-11-30)                    | OpenRouter names the model, the date and the replacement, and does not say what happens on the date           |
| Price drop                              | A daily digest of lowered input or output prices of endpoints the account used, ordered by its traffic on each; compared in the provider's USD price as the model page shows it, never in SAR, so a change of the exchange rate or the bank spread is not a price drop                                                                                                                          | As OpenRouter                                                                                                 |
| New model                               | Models staff published since the last run, in one email per account per run; models the account's data policy excludes are left out                                                                                                                                                                                                                                                             | As OpenRouter; twenty models published together are one email                                                 |
| "Recent use"                            | A staff setting, in days (30 to start)                                                                                                                                                                                                                                                                                                                                                          | OpenRouter does not say; no business value hard-coded                                                         |
| Slack and webhook                       | On `advancedNotifications`, for the four alerts OpenRouter allows; a destination that keeps failing is switched off and shown so. Built as its own stage, with the same outbound checks as provider addresses (no private networks)                                                                                                                                                             | As OpenRouter; a URL the customer types is a request we send, so it gets the server-side request checks first |
| Language                                | English emails, as every email today; Arabic comes with C9                                                                                                                                                                                                                                                                                                                                      | C9                                                                                                            |

## Stages

0. **The jobs' schedule into the repo.** Done 2026-11-30 (`remaining-impact.md`, E1b): every new job of this plan gets its timer in `deploy/systemd`.
1. **Settings and low balance.** Done 2026-11-30. The `notification_setting` and recipient tables, the plan feature, the staff defaults (ADMIN-14: low-balance default and margin, recent-use days, default shares). A Notifications page with the six alerts, the advanced ones locked below Business. Low balance moves onto it, with its address, the margin and the banner; the card it leaves on the credits page goes by the removal checklist. ADMIN-14's other two values, the reconciliation alert's recipient and its tolerances, move from the environment and constants into the same staff page, each change audited.
2. **Model alerts.** Done 2026-11-30. A retirement date and a replacement on `catalog_model` (staff, audited in `catalog_model_change`; shown on the model page and in `/api/v1/models` as OpenRouter's `expiration_date`), the deprecation email, the daily price-drop digest from `model_price` history, the new-model email on publish. Each sent once per account and event, recorded so a retried job never sends twice.
3. **Budget and key alerts.** Done 2026-11-30. The shares of workspace budgets, member budgets and a key's own limit, checked by a job against what the credits plugin counts (no change to the hold path); a key's page has its own switch.
4. **Slack and webhook.** Done 2026-11-30. Destinations per account, a signed JSON body for webhooks, switching off after repeated failures. The sender is a new outbound path from the API, so it gets its own checks: the address resolved and pinned to a public IP, no redirects, a timeout and a size cap. A Slack URL and a signing secret are secrets: never shown back or logged. Any new dependency is asked first.
5. **Staff alerts.** Done 2026-11-30, with ADMIN-14's reconciliation recipient and tolerances. From ADR 0022 and 0023's "not built": a provider limit near its end, refusals from a provider for our account, to the staff the admin names.

Every send goes through one delivery table with a unique key per alert, recipient and event, written before the email leaves, so a retried job never sends twice.

## What it touches, and what is tested again

| Touches                                      | How                                                                               | Rerun                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Low-balance email (`credits/low-balance.ts`) | Recipients, the margin, the staff default                                         | `credits/test/low-balance.test.ts`                                             |
| Plans (M8)                                   | A new plan feature; the pricing row from data                                     | `plans/test/*`                                                                 |
| Catalog (M7)                                 | Retirement date and replacement on a model; `expiration_date` on `/api/v1/models` | `catalog/test/*`, `v1/test/*`                                                  |
| Model prices                                 | Read only: the history of approved prices                                         | `model-prices.e2e`                                                             |
| Budgets and key limits (C2, M1)              | Read only: what the plugin counts, never the hold path                            | `memberbudget_test.go`, `keylimit_test.go`, `workspaces/test/*`, `keys/test/*` |
| Members and attribution (M6)                 | The key's member receives key alerts; a member who left receives nothing          | `members/test/*`                                                               |
| Management keys                              | None                                                                              |                                                                                |

New cross tests: one per alert, that it fires once at its crossing and not again until it re-arms, goes only to the people it should (never a member who left, never another organization), stays silent when switched off or below the plan, and that a retried job sends nothing twice.

## The plan page (owner, 2026-11-30)

Whatever only Business and Enterprise get is named on the pricing page in the same change. The page has two rows: the basic alerts, ticked on every plan, and "Advanced notifications", ticked from the plan's `advancedNotifications`, whose label lists what is built so far (workspace, member and key spending alerts, new model alerts, Slack and webhook delivery).

## Notes from building

- "Recent use" is read from charges, which name the provider and model: a request to a free model charges nothing and does not count.
- Before the account chooses, low balance, retirement and price drops are on and new models is off (news, not something to act on). OpenRouter does not state its defaults.
- The key alert is set once per account on the Notifications page, for every key with a limit (owner, 2026-11-30: one switch is enough). OpenRouter sets it on each key's own page.
- When several shares are crossed between two runs, one email says the highest; the lower ones are marked told.
- A job that never ran starts its watch at its first run, so history from before it is not announced.

## Code review (2026-11-30)

A review of the whole module found ten faults; all are fixed, each with a test:

- a named member who left blocked saving the card (only current members are read now);
- a provider problem could go untold when no staff were named or every email failed (nothing is remembered then);
- one slow destination could hold up the job (a deadline on the whole request; destinations are sent to at once);
- a limit raised after an alert did not alert again at its new shares (the limit is part of the event);
- a destination could get "80%" after "100%" when holds settled for less (every crossed share is claimed);
- a provider limit that dipped and recovered each minute re-alerted staff every few runs (a condition is forgotten only after the gateway's whole window);
- a fault of ours (an unreadable secret) switched customers' destinations off (it is not counted, and its claim is released); failures are counted in the database;
- a run that failed midway could leave accounts never told of a new model or a price drop (each item is claimed on its own, and one account's failure stops no other);
- a price approved to take effect just before a run, or a model published in a transaction that committed late, could be missed (each job looks back ten minutes; per-item claims keep that from telling twice);
- saving the low-balance setting unchanged re-sent the low-balance email (only a new amount or address starts a new watch).

## Not in this stage

Customer alerts for guardrails or security events, an in-app notification centre.

## Amendment, 2026-12-04

The member budget alert ("ours, not OpenRouter's") is removed with the member budget itself (migration `0099`; `plans/openrouter-alignment.md`, B3). The spend alerts are the workspace budget's and the key limit's.
