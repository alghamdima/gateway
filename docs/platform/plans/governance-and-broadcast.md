# Guardrails, content logging, broadcast and classifiers

Status: decided by the owner on 2026-12-03 ("the same as OpenRouter", Decisions below); nothing is
built yet. Where a stage below differs from the Decisions section, the Decisions section rules.

Sources: how OpenRouter's work, `research/openrouter/governance-and-broadcast-2026-12-02.md`
(its public docs, read as a design reference; no text or data of theirs enters the product); what
the engine has, the inventory of 2026-12-03 summarized below (a subagent's reading: every claim is
checked in the code again by the stage that builds on it).

## What exists today

- **Budgets** are built: a key's limit, a workspace's budget and a member's budget, enforced by the
  credits plugin (`plugins/credits/store.go`). Nothing here rebuilds them.
- **Allowlists of models and providers:** the engine's governance plugin enforces them per virtual
  key (`governance_virtual_key_provider_configs`: `AllowedModels`, `BlacklistedModels`); the control
  plane always sends `allowed_models: ["*"]` (`packages/gateway-client/src/client.ts`).
- **Content checks:** the engine keeps the hooks (`PreLLMHook`, the stream pause), the refusal with
  the product's error body (`schemas.NewRefusalError`, as `plugins/credits/refusals.go`), the
  redaction helpers (`core/schemas/redaction.go`, `rawresponsetext.go`) and the log's
  `guardrail_debug` column. There is no detector and no plugin that uses them.
- **Content logging:** the request log has the content columns and a three-state switch per virtual
  key (`DisableContentLogging`), resolved in `plugins/logging` (`resolveContentPolicy`). The product
  turns it off for everyone (`compose/config.json`, ADR 0014) and says so to customers. Content is
  not encrypted at rest.
- **Traces:** `plugins/otel` sends OTLP to a list of destinations, the same for every customer, with
  no retry and no SSRF guard. The control plane has outbound delivery for notifications with the
  SSRF fence, signing, encrypted settings and switching off after repeated failures
  (`packages/api/src/modules/notifications/outbound.ts`, `destinations.ts`).
- **Labels:** request headers and a key's metadata reach the log's `metadata`; a model-based
  classifier exists for request complexity only (`plugins/routing/llmclassify.go`).

## Stages, in order

Order by what each needs: 1 and 2 need no new promise to customers; 3 changes the privacy promise
and so waits for the owner's decision D1; 4 can run before or after 3 (it carries content only when
3 is on); 5 stands on 3's storage and on charging a call of our own.

### 1. Allowed models and providers (Size: M)

- One object, a **guardrail**, per workspace: a name, an allowlist of models and one of providers.
  Put on the workspace as its default, on a member, or on a key; one per subject.
- The stricter wins: the lists that apply to a request (workspace default, the key's member, the
  key) intersect, together with the data policy's own list.
- Enforced where the engine already does it: the control plane computes the effective list per key
  and writes it to the key's `provider_configs`, the path the data policy uses today; a change to a
  guardrail, a member's assignment or the catalog rewrites the keys it touches.
- A refused request gets 403 with `limit_source`, `reason` and `remedy_hint`, as every refusal of
  ours; `GET /api/v1/models` with a key lists only what that key may use.
- Done when: tests show the intersection for each combination, a key whose list becomes empty is
  refused with a clear reason, and a publish or unpublish in the catalog reaches the keys; checked
  on staging with a live request allowed and one refused.

**Progress (2026-12-03, branch `feat/access-policies`): built as the access policy type of the
Decisions section, with the review's fixes; not yet on staging.**

- Data (migration `0092`): `access_policy` (a workspace's; a null list allows all),
  `access_policy_assignment` (one per subject: the workspace, a member of it, a key; gone with its
  policy or subject, and a trigger writes the history row when a member or a key goes),
  `access_policy_change` (append-only), `access_policy_sync` (whether the workspace's keys carry
  its policies, as the data policy's version pair) and the plan feature `guardrails`.
- The rule is one pure function, `packages/api/src/modules/access-policies/rule.ts`: `listsFor`
  intersects the workspace default's, the maker's and the key's own; `accessForKey` narrows what
  the data policy allows (`accessFor`) by them. A key nobody made, or whose maker left the
  organization or was taken out of the workspace, falls back to the workspace default and its own,
  as the reference does.
- Enforced by the engine's own allowlist. The data policy's sync (`data-policy/policy.ts`,
  `pushAccessToKeys`) computes each key's access and is the only writer, one push at a time per
  organization (`withAccessLock`: a Postgres advisory lock held by a transaction on a few
  connections kept apart from the pool the work uses, `lockDb`, so any number of pushes at once
  cannot starve each other; tried and not waited for), and a key is made under the same lock. A provider config carries `allowed_models`
  with the provider's own model names (the engine matches the bare name:
  `framework/modelcatalog/models.go`, `explicitListAllows`; nothing rewrites it for OpenAI,
  Anthropic, Gemini or a custom provider). A provider the lists leave nothing of stays on the key
  with every model blacklisted: nothing new starts on it, and what the key made there before can
  be read back (a batch's status, results and cancel, a video's status and content, a file).
- What re-syncs: a policy edited or deleted, an assignment added or removed, a member taken out of
  the workspace or leaving the organization, a key moved or enabled again, a provider's model
  attached to or detached from a catalog model, a provider or provider key added or removed. A new
  key is made under its policies. Publishing or hiding a model needs no push: a list names every
  endpoint of its models and the credits plugin serves published ones only. A push the gateway did
  not take is answered 503 (a policy change, a key move) or counted in the answer (an endpoint
  attach or detach, a provider change), and the `/api/internal/data-policy` job finishes it.
- The refusal is 403 `limit_source: "guardrail"`, `reason: "model_not_allowed"` or
  `provider_not_allowed` (`plugins/governance/utils.go`, `guardrailRefusal`;
  `docs/platform/api-errors.md`). The data policy's own refusals are unchanged.
- Batches: an inline batch runs the model its request names, which the governance plugin checks
  for the request and for each line (`plugins/governance/main.go`, the batch pass of `PreLLMHook`)
  and the credits plugin checks again line by line before the hold (`plugins/credits/batch.go`,
  `batchBoundOf`). A batch read from an uploaded file is refused by the credits plugin for every
  key, with or without a guardrail, so no line of it is ever unchecked.
- `GET /api/v1/models`, `/api/v1/videos/models` and `/api/v1/audio/speech/models` with a key list
  only what the key may use. The API is `/api/access-policies/:organizationId/:workspaceId` (owner
  and admins; this product has no workspace admin role), with a preview of what a policy leaves
  under the data policy. The page is a workspace's Guardrails (`apps/web/src/modules/guardrails`),
  audited on a phone (light and dark) and at 1280px on a private copy of the site.
- Plan (owner, 2026-12-03): making, changing and assigning need `guardrails` (Business and
  Enterprise). An account that leaves the plan keeps what it assigned enforced and can take it off
  or delete it.
- Under a model list or an excluded provider, a request that names no model is refused whatever
  its type (a video remix or edit, a file upload, a container, a completion sent as `provider/`),
  except reading back existing work and the model listing.
- A provider or provider key added or removed only marks; the job pushes, so the change reaches the
  keys within its five minutes. In between a removed provider cannot serve (the gateway no longer
  has it), and an added one is not yet reachable by keys whose list names their providers. A
  detach is pushed at once and reported.
- **Open:** Reading back is not opened for a provider the
  data policy removed. Management keys have no routes for policies (they have none for workspaces
  or the data policy either). Not yet checked on staging with a live request.

### Budget policies (the Decisions' second policy type; built before the content policies)

**Progress (2026-12-03, branch `feat/budget-policies`): built; not yet on staging.**

- Data (migration `0093`): `budget_policy` (a workspace's: a name, a limit in micro-SAR, 0 to the
  key limit's ceiling, and `reset_interval` daily, weekly or monthly), `budget_policy_assignment`
  (one per subject, as an access policy's), `budget_policy_change` (append-only; a trigger writes
  the row when a member or a key goes), and the function `budget_policies_of_key(virtual key id)`:
  the budgets that apply to a key, each with its `scope`, limit, interval, what is spent against
  it and when it resets. The gateway's role is granted only the columns the function reads.
- The rule is that one function. A budget is never a pool: the workspace default gives the key's
  member (its creator, while a member of the workspace) a count of their own
  (`workspace_default_member`) and the key a count of its own (`workspace_default_key`); a member's
  policy counts that member (`member`), a key's policy the key (`key`). A member's count is what
  their keys spent in that workspace, a key's count what the key spent in that workspace (what it
  spent before it was moved in is not counted); so a key's spend counts on the key and on its creator. A key
  nobody made, or whose creator left the organization or was taken out of the workspace, has the
  default as a key and its own only. Spend is the usage charged in the window plus open holds, as
  a key's limit counts it; the windows are the key limit's, cut in the platform's time zone.
- Enforced in the credits plugin's hold (`plugins/credits/store.go`, `Reserve`), for every request
  type, since all take their hold there. The one read of the key says whether a policy applies
  (`keyLimitSQL`, one probe of the assignments' index): a key under none holds exactly as before,
  with no other statement. A key under one takes its key lock and its member's lock (the advisory
  locks the key limit and the member budgets already use, in the same order: key, workspace,
  member), reads the budgets under them, checks each on its own (`spent + hold > limit` refuses)
  and holds in the same transaction, so two requests cannot both pass a budget that fits one. The
  key's own limit, the workspace's budgets and the member's own budgets are checked as before,
  first; nothing is compiled into them. A policy that cannot be read refuses (503), and so does a
  gateway run before the migration.
- The refusal is 403 `limit_source: "guardrail_budget"`, `reason: "guardrail_budget_reached"` or
  `request_exceeds_guardrail_budget`, with `scope`, `limit`, `spent`, `remaining`, `required`,
  `limit_reset` and `resets_at` in SAR (`plugins/credits/refusals.go`, `guardrailBudgetRefusal`;
  `docs/platform/api-errors.md`); the budget with the least room left is the one named. No
  `Retry-After`, as our other budget refusals and as OpenRouter's.
- Raising a limit does not reset the count (nothing is stored but the limit); there is no reset
  by hand. A change is in force for the next request: nothing is pushed to the gateway.
- `GET /api/v1/key` lists them in `budgets` (`scope`, `limit`, `spent`, `remaining`, `limit_reset`,
  `resets_at`), read through the same function.
- The API is `/api/budget-policies/:organizationId/:workspaceId`, the access policies' routes
  without the preview (`packages/api/src/modules/budget-policies`); owner and admins; making,
  changing and assigning need `guardrails`, taking off and deleting do not. A member taken out of
  the workspace and a key moved out of it lose their assignment, with its history. The page is
  the Budget section of a workspace's Guardrails.
- Where ours differs from the reference, knowingly: SAR, not USD; windows in the platform's time
  zone, not UTC; the HTTP status is 403 as theirs (our older budget refusals too, since 2026-12-03); our
  own budgets and the key's limit are checked before the policies (their docs give two orders);
  BYOK spend is not counted (`include_byok_in_budgets`: the product has no BYOK); `GET /api/v1/key`
  has no `effective_budget`; no opt-out of the default per member or key, and no workspace-wide
  policies at the account.
- **Open:** not on staging; the Budget section has not been opened in a browser. Management keys
  have no routes for policies. Free requests take no hold and so count against no budget, a limit of zero included.

### 2. Sensitive information on the way in (Size: L)

- A new engine plugin, `plugins/guardrails` (the engine has the hooks and helpers, no detector).
  It reads the guardrail of a request's key from the control plane's database, as the credits plugin
  reads budgets.
- Checks the input only, before the provider, as OpenRouter's: built-in patterns for secrets (API
  keys and credentials of the common formats) and the customer's own regular expressions, each with
  an action: **redact** (the match is replaced before the provider sees it) or **block** (403).
  Block beats redact when several match.
- Runs before the credits plugin's hold, so a blocked request holds and charges nothing. A regular
  expression is compiled with Go's RE2 (linear time), with a bound on its length and count.
- The log records that a guardrail acted and which rule, never the matched text.
- Fails closed: a guardrail that cannot be read refuses the request.
- Done when: table tests per pattern with true and false cases, a blocked request is neither held
  nor charged (credits e2e), a redacted one reaches the provider without the match (engine test
  with a fake provider), stream and non-stream alike.
- Later: the personal-data presets (emails, phones, cards; names need a model), prompt-injection
  patterns with their allowlist, the `flag` action, checks on the output.

### 3. Keeping prompts and completions, by the customer's choice (Size: L; needs D1)

- A switch per workspace, off by default, changed only by an organization admin in the dashboard,
  with a second factor; audited.
- When on, the engine stores the content of that workspace's requests (the per-key switch that
  exists, set by the control plane for the workspace's keys). Encrypted at rest with a key the
  database does not hold (the engine has no such encryption: it is built here, and nothing is
  stored before it is).
- A fixed keep period, a staff setting (30 days proposed), after which the existing log cleaner
  removes it; "Delete now" for a workspace removes what is stored at once.
- Read in the request's detail: an admin reads all, a member their own; every read is audited.
- The public texts change in the same piece of work: the promise becomes "never stored unless you
  turn it on", on the data policy page, the model pages and the legal pages.
- Done when: with the switch off nothing is stored (test on the database, not the API); with it on
  the stored bytes are not readable without the key; a member cannot read another's; the period and
  the delete are proven on staging.

### 4. Broadcast: traces to the customer's own tools (Size: L)

- Up to five destinations per workspace, of two kinds that cover the rest: a **webhook** and an
  **OpenTelemetry collector**, both OTLP over HTTP as JSON with the `gen_ai.*` attributes. Per
  destination: URL, headers (encrypted), on or off, a sampling rate, a filter by key, and privacy
  mode (no content). A destination is saved only when its test delivery succeeds.
- Sent after the request, from the control plane: a job reads the finished requests of workspaces
  that have a destination and delivers them through the notifications module's outbound code (SSRF
  fence, signing, retries, switching off after repeated failures). The engine is not changed and
  the customer's request never waits. Delay: up to the job's interval (one minute proposed).
- Carries what the log has: model, provider, tokens, cost, timings, status, key, member, and the
  caller's `user` and `session_id`; content only when stage 3 is on for the workspace and the
  destination is not in privacy mode.
- Done when: a test collector receives a trace of a streamed, a failed and a retried request with
  exact attributes; a private address is refused; a dead destination is switched off and its owner
  told; nothing is sent twice after a restart.
- Later: named vendors (Langfuse, Datadog: thin layers over the same trace), S3, metrics.

### 5. Custom classifiers (Size: M; after 3)

- One classifier per workspace: a prompt, up to eight dimensions with fixed values, a model, a
  sampling rate. It runs after the request, on the prompt only (cut to a bound), with structured
  output; it never blocks and adds no latency.
- The call is a request of the workspace like any other: charged to it, under its guardrails and
  data policy, and shown in its activity marked as a classifier's.
- The tags are stored on the request and shown in its detail; filters in the activity come later.
- Done when: a tagged request shows its tags, a classifier that fails leaves the request untouched,
  and its cost is on the ledger as a usage entry of the workspace.

## Decisions (owner, 2026-12-03): the same as OpenRouter, in everything

The owner's answer to the four questions asked: "do as OpenRouter does". So:

- **Storing prompts and completions:** as theirs. Nothing is stored by default; a switch per
  workspace, off by default, that only an organization admin changes in the dashboard (a management
  key cannot), narrowed by included and excluded keys; content read in the request's detail and by
  `GET /api/v1/generation/content`; an admin reads all, a member their own. Kept for the request
  log's own period (90 days today, their "minimum of 3 months"). Where their docs are silent or weak
  we choose the safer: encrypted before it is stored, and a delete action in the dashboard (theirs is
  an email to support). The public promise is reworded as theirs: no prompt or completion is stored
  unless the customer turns this on.
- **Guardrails:** as theirs, in the newer shape (three policy types, so nothing has to be migrated
  later): a **budget** policy (a limit with a daily, weekly or monthly window; each member and each
  key has its own count, never a pool), a **model and provider access** policy (allowlists) and a
  **content** policy (sensitive information presets and custom patterns with redact or block,
  prompt injection with flag, redact or block). A policy does nothing until assigned: to the
  workspace as its default, to a member, or to a key, one of each type per subject. A key follows
  its creator's policies as well as its own. The stricter always wins: allowlists intersect, block
  beats redact beats flag, every budget is checked on its own. Content checks read the input only,
  before the provider. A refusal is a 403 in our error shape with their fields (`limit_source`,
  `scope`, limit, spend, `resets_at` for a budget; the rule's label for content).
- **Plans:** guardrails are for the Business and Enterprise plans only (owner, 2026-12-03, in place
  of "not held back by plan"): the plan feature `guardrails`, staff-set at `/admin/plans`. An account
  that leaves the plan keeps its assigned policies enforced. Logging and broadcast are not held
  back by plan.
- **Broadcast** and **classifiers:** as described in the stages; from the control plane (ours to
  choose: their docs do not say where it runs, only that it is after the request, from a queue).
- **Order:** 1 access policies, 2 budget policies (on the budgets that exist), 3 content policies
  (the engine plugin), 4 broadcast, 5 content logging, 6 classifiers.

## Always / Never

- Always: the stricter rule wins; a check that cannot be read refuses; every setting change is
  audited with before and after; staff-changeable values live in admin.
- Never: matched text, a secret or stored content in a log line, an error or an email; content
  stored before it is encrypted; a customer's request waiting on a delivery to their tools.

## Amendment, 2026-12-04

The member's own budget this plan names beside the key's limit and the workspace's budget (`member_budget`) is removed (owner; migration `0099`; `plans/openrouter-alignment.md`, B3). A budget policy on a member, or the workspace default as it counts each member, is the member budget. The member's advisory lock stays for them.
