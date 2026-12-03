# OpenRouter: guardrails, custom classifiers, input and output logging, broadcast

Read from OpenRouter's public documentation on 2026-12-02. It is a design reference only: the
behaviour, the field names and the flows. Field names and values are quoted exactly; the prose is
ours. We copy no text into the product and pull no data. Each section ends with the pages it was
read from (paths under `https://openrouter.ai/docs/`). "Not stated" means the docs do not say; it is
never a guess. The last section, "Smallest useful version", is our judgement and is labelled so.

Two things could not be read in full, and are marked where they matter:

- The prompt injection page lists its regex patterns, typoglycemia words and misspelled-phrase
  shapes in page components that the markdown version leaves empty. The pattern list itself was not
  read.
- The broadcast page's "Fields Exported by Destination" tables lose their "sent" and "sent unless
  Privacy Mode" marks in markdown. Only the "not sent" cells survive.

---

## 1. Guardrails

### What it is

A guardrail is a named set of limits an organization puts on its members and API keys: a spending
cap, which models and providers may be used, data-retention rules, data regions, and content checks
on the prompt. A newer form, "Guardrail Policies", splits the same settings into three separate
policy types (budget, model and provider access, content moderation) that are assigned one by one.

### Who can use it

| Question                   | What the docs state                                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plan                       | Not stated for guardrails in general. Data-region guardrails "require a Business or Enterprise plan". Workspace budgets and key credit limits are on every plan.                           |
| Role, legacy guardrails    | On an organization account, only an organization admin creates and manages guardrails.                                                                                                     |
| Role, policies             | Organization admins manage every policy. Workspace admins create, edit, delete and assign policies in workspaces they administer. Only organization admins manage workspace-wide policies. |
| Scope where it is defined  | Per workspace. Workspace-wide policies are defined at the account ("Account > Guardrails") and cover a list of workspaces or all of them.                                                  |
| Scope where it applies     | A member, an API key, the workspace default (all traffic in the workspace), and, with policies, workspace-wide. Account-wide privacy and provider settings always apply on top.            |
| Prompt injection allowlist | Per account entity, not per guardrail. In an organization only org admins see and manage it.                                                                                               |

### Objects and fields

**Guardrail** (legacy object, `/api/v1/guardrails`)

| Field                                                                                                       | Type                 | Values, default, limit                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                                                        | uuid                 | Read-only.                                                                                                                                                          |
| `name`                                                                                                      | string               | 1 to 200 characters. A workspace default is named `Workspace <workspace-id> Default`; its name cannot be changed. A name already used in the workspace returns 409. |
| `description`                                                                                               | string or null       | Up to 1000 characters.                                                                                                                                              |
| `workspace_id`                                                                                              | uuid or null         | Places the guardrail in a workspace. It does not apply it to the workspace's traffic. `null` is an old guardrail from before workspaces.                            |
| `limit_usd`                                                                                                 | number or null       | Spending cap in USD.                                                                                                                                                |
| `reset_interval`                                                                                            | string or null       | `daily`, `weekly`, `monthly`. In a policy, `limit_usd` and `reset_interval` must be sent together or the request is a 400.                                          |
| `include_byok_in_budgets`                                                                                   | boolean              | Default `false`. When `true`, BYOK inference spend also counts.                                                                                                     |
| `allowed_models`, `ignored_models`                                                                          | string array or null | Model slugs (slug or canonical slug accepted, canonical slug returned). At least one item when sent. Empty or null allows all.                                      |
| `allowed_providers`, `ignored_providers`                                                                    | string array or null | Provider IDs. At least one item when sent.                                                                                                                          |
| `enforce_zdr_anthropic`, `enforce_zdr_openai`, `enforce_zdr_google`, `enforce_zdr_xai`, `enforce_zdr_other` | boolean or null      | Zero data retention per model group. `enforce_zdr` is deprecated and is copied into the per-group fields not sent.                                                  |
| `allow_safety_retention_google`, `allow_safety_retention_openai`, `allow_safety_retention_other`            | boolean or null      | Whether ZDR-only requests may also use "Safety Retention" endpoints. A guardrail can only be stricter than the account.                                             |
| `allow_provisional_providers`                                                                               | boolean or null      | `false` excludes providers OpenRouter has not reviewed.                                                                                                             |
| `enable_paid_model_training`, `enable_free_model_training`, `enable_free_model_publication`                 | boolean or null      | Whether endpoints that train on, or publish, prompts are allowed.                                                                                                   |
| `enforce_first_party_harness_models`                                                                        | boolean or null      | Only changes the model list coding tools ask for.                                                                                                                   |
| `allowed_data_regions`                                                                                      | array or null        | `global`, `europe`, `us`. At least one item; an empty array is rejected. `null` is unrestricted.                                                                    |
| `content_filter_builtins`                                                                                   | array or null        | Entries `{ slug, action, scan_scope? }`. See below.                                                                                                                 |
| `content_filters`                                                                                           | array or null        | Entries `{ pattern, action, label? }`. See below.                                                                                                                   |
| `created_at`, `updated_at`                                                                                  | string               | ISO 8601.                                                                                                                                                           |

**Built-in content filter entry** (`content_filter_builtins[]`)

| Field        | Values                                                                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `slug`       | `email`, `phone`, `ssn`, `credit-card`, `ip-address`, `secrets`, `person-name`, `address`, `regex-prompt-injection`                            |
| `action`     | `redact`, `block`, `flag`. The API reference says every built-in supports all three; the sensitive-info guide only describes redact and block. |
| `scan_scope` | `all_messages` (default) or `user_only`. Applies only to `regex-prompt-injection`.                                                             |
| `label`      | Read-only, set by the system (`[EMAIL]`, `[PHONE]`...). Accepted on write and ignored. Up to 100 characters.                                   |

**Custom content filter entry** (`content_filters[]`)

| Field     | Values                                                                                                                                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pattern` | A JavaScript-flavoured regular expression, at least 1 character, up to 100,000 characters. No lookaheads, lookbehinds, backreferences or nested quantifiers such as `(a+)+`. A bad pattern is refused on create and update with an `invalid_regex_pattern` error. |
| `action`  | `redact`, `block`, `flag` in the API reference; the guide describes redact and block.                                                                                                                                                                             |
| `label`   | Optional, up to 100 characters. Used in the placeholder or the error message.                                                                                                                                                                                     |

**Built-in presets and their placeholders**

| Preset                 | Method         | Placeholder                                                 |
| ---------------------- | -------------- | ----------------------------------------------------------- |
| Email address          | Regex          | `[EMAIL]`                                                   |
| Phone number           | Regex          | `[PHONE]`                                                   |
| Social Security number | Regex          | `[SSN]`                                                     |
| Credit card number     | Regex          | `[CREDIT_CARD]`                                             |
| IP address             | Regex          | `[IP_ADDRESS]`                                              |
| API keys and secrets   | Regex          | `[SECRET:<format-id>]`, for example `[SECRET:github-token]` |
| Person name (beta)     | NLP (Presidio) | `[PERSON_NAME]`                                             |
| Address (beta)         | NLP (Presidio) | `[ADDRESS]`                                                 |
| Custom pattern         | Regex          | `[REDACTED]`                                                |
| Prompt injection       | Regex          | `[PROMPT_INJECTION]`                                        |

The secrets preset matches vendor prefixes and structures, not generic high-entropy strings. The
page lists 33 formats (AWS access key IDs, GitHub, GitLab, OpenAI, Anthropic, OpenRouter,
Google, Stripe, Slack and others), each with its own `[SECRET:<id>]` label.

**Policy** (`/api/v1/guardrails/policies/...`)

| Field                                              | Type          | Notes                                                                                                                                                                   |
| -------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                               | uuid          | A migrated policy gets a new id on its first edit.                                                                                                                      |
| `name`                                             | string        | 1 to 255 characters.                                                                                                                                                    |
| `policy_type`                                      | string        | `budget`, `moderation`, `model_availability`.                                                                                                                           |
| `workspace_id`                                     | uuid          | Required with an organization management key.                                                                                                                           |
| `config`                                           | object        | The settings of that one type, with the same names as on a guardrail. Budget: `limit_usd` (0 or more), `reset_interval`, `include_byok_in_budgets`, all three required. |
| `is_workspace_default`                             | boolean       | Default `false`. Makes it the workspace default for its type.                                                                                                           |
| `member_ids`, `api_key_hashes`                     | string arrays | Who it is assigned to. Up to 10,000 members and keys in total per create or update.                                                                                     |
| `opted_out_member_ids`, `opted_out_api_key_hashes` | string arrays | Who does not inherit the workspace default.                                                                                                                             |

Workspace-wide policy (`/account`): `name`, `policy_type`, `config`, `is_default` (covers every
workspace), `workspace_ids`, `opted_out_workspace_ids`, plus `floor_reassignment`,
`keep_previous_default_workspaces` and `released_floor_workspace_ids` for moving workspaces between
policies.

The moderation `config` schema also carries fields the guides do not explain: `armor`,
`broadcast_model_armor_flagged_requests`, `content_filter_blocks_requests`,
`content_filter_patterns`, `pii_filters`, `lakera_injection_protection_mode` (`block`, `flag`),
`model_armor_injection_protection_mode` (`block`, `flag`), `model_armor_injection_confidence_level`
(`low`, `medium`, `high`), `platform_moderated_providers`, `platform_image_moderated_providers`.

**Assignments**

| Object                  | Fields                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Key assignment          | `id`, `key_hash`, `guardrail_id`, `key_name`, `key_label`, `assigned_by`, `created_at`, plus `managed_by` (`legacy` or `policies`) and `legacy_policy_types` |
| Member assignment       | `id`, `user_id`, `organization_id`, `guardrail_id`, `assigned_by`, `created_at`, plus the same two fields                                                    |
| Policy assignment state | `policy_ids`, `workspace_default_policy_ids`, `opted_out`                                                                                                    |

**Prompt injection allowlist entry**: an exact phrase, matched case-insensitively as a substring,
no wildcards or regex. Up to 1,000 bytes (UTF-8) each, up to 200 active entries, each with an
active/inactive switch. Inactive entries do not count toward the 200. Two entries that differ only
in letter case are duplicates.

**Related key fields** (not guardrails, but part of the same spend picture): `limit` (USD),
`limit_reset` (`daily`, `weekly`, `monthly`, or unset for a lifetime cap), `include_byok_in_limit`
(default `false`).

### Behaviour, step by step

1. **A guardrail does nothing until assigned.** Creating one only defines it. It takes effect when
   it is assigned to a member or a key, or when it is the workspace default.
2. **One direct assignment each.** A member or a key holds at most one guardrail (legacy), or at
   most one policy of each type per workspace (policies). Assigning a new one replaces the old one.
3. **Keys follow their creator.** A member's guardrail covers their chat use and every key they
   created, even when the key has its own guardrail too. A key with no policy of its own follows its
   creator; if the creator leaves, it falls back to the workspace default. A workspace-owned key (no
   creator) is never looked up against a member guardrail.
4. **When it runs.** Before the provider. Budget, allowlist and data-region refusals happen "before
   any inference". Content checks scan the input only and never the model's answer. The time spent
   is reported to broadcast as `guardrails_ms`.
5. **Order of the budget checks** (limits page): guardrail budgets first (the workspace default
   against the member's combined spend, then against the key's own spend, then the member's
   guardrail, then the key's guardrail), then workspace budgets, then the key's own `limit`. The
   first one spent blocks. The spend-controls guide says the opposite order for the first two
   ("checked against workspace budgets first"); the docs disagree with themselves here.
6. **How several guardrails combine.** The stricter rule always wins:
   - Model and provider allowlists: intersection.
   - Zero data retention: on for a model group if any guardrail turns it on.
   - Safety retention: the most restrictive per model group.
   - Data regions: intersection of every guardrail that sets them. A member or key guardrail can
     only narrow what the workspace default permits.
   - Sensitive info and custom filters: union of all filters. For the same filter with different
     actions, block wins over redact.
   - Prompt injection: `block` > `redact` > `flag`. For `scan_scope` the broader scope wins: if any
     guardrail says `all_messages`, all messages are scanned.
   - Budgets: each is checked on its own; any one that is spent blocks.
7. **Budgets are per person and per key, never a shared pool.** A 50 USD a day member guardrail
   gives each assigned member their own 50 USD. A key's spend counts toward the key's budget and its
   creator's budget. A member budget is measured per workspace, so a member in two workspaces gets
   the allowance twice. To cap a whole workspace, a workspace budget is used instead.
8. **Windows.** UTC calendar periods: daily at 00:00 UTC, weekly on Monday 00:00 UTC, monthly on the
   1st at 00:00 UTC. There is no manual reset. Raising a limit does not reset the counter.
9. **Sensitive info, on a match.** Redact: the matched text is replaced by its placeholder and the
   changed request goes to the provider. Block: the request is refused with 403. It scans message
   content, tool call arguments and prompt strings. Regex presets add "negligible" latency. The two
   NLP presets add latency in proportion to the input, and if the NLP check times out the request
   goes through unblocked.
10. **Custom content filters.** Evaluated locally "against every user message".
11. **Prompt injection, on a match.** Flag: the request passes unchanged and the detection is
    recorded. Redact: matched spans become `[PROMPT_INJECTION]`. Block: 403. By default it scans the
    `text` parts of every message of every role, and tool-call argument strings. It does not scan
    file, image, audio or refusal parts, tool-call arguments sent as a JSON object, `prediction`,
    `reasoning`, `reasoning_details`, or provider-native blocks forwarded as-is. Besides the regex
    patterns it also detects scrambled letters, misspelled phrases (one edit per keyword), Base64 and
    hex encodings, Unicode look-alikes and hidden tag characters, and character-spaced text.
    Patterns target English. The docs call it a filter, "not a security boundary".
12. **Allowlist.** Allowlisted phrases are masked before detection runs, then restored. It applies
    to all three actions. It does not exempt an evasion-detector hit in the same message.
13. **False positives.** From the Logs page a detection can be marked as a false positive. This
    records feedback; it does not unblock the request.
14. **Legacy guardrails and policies together.** Existing guardrails keep working and keep their
    IDs. Each also appears as up to three policies. Guardrail writes flow into the policies; policy
    edits do not flow back. Editing a migrated policy makes a copy with a new id, and from then on
    the guardrail no longer drives that type in that workspace.

**The errors a blocked request gets** (all HTTP 403, body `{"error": {"code", "message",
"metadata"}}`):

| Cause            | `message`                                                                                                                                                                                                      | `metadata`                                                                                                                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt injection | `Request blocked: prompt injection patterns detected`                                                                                                                                                          | `{"patterns": ["ignore all previous instructions"]}`                                                                                                                                                                                                                      |
| Content filter   | `Request blocked by content filter: [LABEL]`. The label is the preset's name (`Email address`), the custom `label`, `[BLOCKED]` for a custom pattern with no label, or for NLP `Blocked PII detected: PERSON`. | Not shown                                                                                                                                                                                                                                                                 |
| Budget           | `Budget limit exceeded (weekly limit). Contact your org admin. $52.00 of $50.00 used; resets 2026-10-12T00:00:00.000Z.` (also `Org member budget limit exceeded (...)`)                                        | `limit_source` (`openrouter_guardrail_budget`, `openrouter_workspace_budget`, `openrouter_key_limit`), `scope` (`workspace_default_member`, `workspace_default_key`, `member`, `api_key`, `workspace`, `key_limit`), `limit_usd`, `spend_usd`, `resets_at`, `remedy_hint` |
| Key credit limit | A `Key limit exceeded` message                                                                                                                                                                                 | As for budget                                                                                                                                                                                                                                                             |
| Data region      | A message naming the permitted hostnames                                                                                                                                                                       | None shown                                                                                                                                                                                                                                                                |

- No `Retry-After` header is sent on a budget 403.
- On `/messages` the block is returned in Anthropic's `permission_error` envelope.
- With the request header `X-OpenRouter-Experimental-Metadata: enabled`, a content-check 403 also
  carries `openrouter_metadata` with a `pipeline` array. Each stage has `type` (`guardrail`), `name`
  (`regex_pi_detection`), `guardrail_id`, `guardrail_scope` (`api-key`), `summary` and `data`
  (`action`, `detected`, `engines`, `patterns`). Budget, allowlist and region refusals do not carry
  it.
- The typed error code for a guardrail block is `permission_denied` (403).

**BYOK.** By default only credit spend counts toward a budget. With `include_byok_in_budgets` the
BYOK inference cost also counts: the amount OpenRouter would have charged, not the provider's
invoice. The workspace budget and the key limit each have their own separate BYOK switch. Without
it, "BYOK traffic bypasses budget limits".

### What is charged

Regex prompt injection detection is "free". No charge is stated for any other guardrail feature.

### API

All under `https://openrouter.ai/api/v1`. All need a management key (Bearer). A read-only
management key may call the reads. A workspace-scoped management key reaches only its own workspace
(404 for another guardrail, 403 for another `workspace_id`). Management keys cannot call inference.

| Method and path                                                                                              | Purpose, main fields                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /guardrails`                                                                                            | List. Query `workspace_id`, `offset`, `limit` (default 50, max 100). Returns `{ data, total_count }`.                                                                                                                                             |
| `POST /guardrails`                                                                                           | Create. Body as the Guardrail table. 201.                                                                                                                                                                                                         |
| `GET /guardrails/{id}`                                                                                       | Read one.                                                                                                                                                                                                                                         |
| `PATCH /guardrails/{id}`                                                                                     | Update the fields sent; list fields are replaced whole. Also how the workspace default is set. 409 on a name conflict.                                                                                                                            |
| `DELETE /guardrails/{id}`                                                                                    | Returns `{ deleted: true }`.                                                                                                                                                                                                                      |
| `GET /guardrails/assignments/keys`, `GET /guardrails/assignments/members`                                    | All assignments.                                                                                                                                                                                                                                  |
| `GET /guardrails/{id}/assignments/keys`, `.../members`                                                       | Assignments of one guardrail.                                                                                                                                                                                                                     |
| `POST /guardrails/{id}/assignments/keys`                                                                     | Body `key_hashes` (1 to 500). Returns `assigned_count`. An unknown hash refuses the whole batch with 400.                                                                                                                                         |
| `POST /guardrails/{id}/assignments/keys/remove`                                                              | Body `key_hashes`. Returns `unassigned_count`.                                                                                                                                                                                                    |
| `POST /guardrails/{id}/assignments/members`, `.../members/remove`                                            | Body `member_user_ids` (1 to 500). Organization-scoped management key only; a workspace-scoped key gets 403.                                                                                                                                      |
| `GET`, `POST /guardrails/policies/account`; `PUT`, `DELETE /guardrails/policies/account/{id}`                | Workspace-wide policies.                                                                                                                                                                                                                          |
| `GET`, `POST /guardrails/policies/{budget\|moderation\|model-availability}`; `GET`, `PUT`, `DELETE .../{id}` | Workspace policies. `PUT` replaces `name` and `config`; send both `member_ids` and `api_key_hashes` to replace assignments, or neither to keep them.                                                                                              |
| `GET`, `PUT /guardrails/policies/assignments/members/{member_id}`, `.../api-keys/{key_hash}`                 | One subject, one type. `PUT` body: `workspace_id`, `policy_type`, `policy_id`, `assigned`, `expected_assignment`. 409 if the stored state changed since it was read. The `GET` needs write access, because reading creates the assignment record. |
| `GET /key`                                                                                                   | With an inference key: `budgets[]` and `effective_budget`, each with `scope`, `guardrail_id`, `budget_id`, `limit_usd`, `spend_usd`, `remaining_usd`, `reset_interval`, `resets_at`, `include_byok`.                                              |
| `GET /models/user`                                                                                           | The model list after the caller's guardrails and privacy settings.                                                                                                                                                                                |

A Terraform provider manages the same objects (`openrouter_guardrail`,
`openrouter_guardrail_policy_budget` and others).

### Dashboard screens

- **Workspace > Guardrails** (`/workspaces/default/guardrails`): "New Guardrail"; per guardrail the
  sections Budget (with the **Include BYOK spend** switch), model allowlist, provider allowlist,
  Zero Data Retention, Safety Retention (**ZDR only** or **Allow Safety Retention**), data regions,
  **Security** (prompt injection), **Sensitive Info** (presets each with Redact or Block, **Enable
  all** / **Disable all**, presets that use NLP carry an **Adds latency** label, custom patterns),
  and **Members** and **API Keys** sections to assign it. With policies, an **Assignments** tab
  picks a policy per member and key.
- **Eligibility preview**: on a guardrail, the providers and models left after combining it with
  the account settings.
- **Test Preview** in the guardrail editor: try the filters before saving.
- **Account > Guardrails** (`/workspaces/guardrails`): workspace-wide policies and the workspaces
  each covers.
- **Settings > Privacy**: account-wide data policies and provider restrictions, and the prompt
  injection allowlist (**Add pattern**, pencil to edit, a switch per pattern, trash to delete, a
  live character counter).
- **Logs**: a shield icon on a row with a guardrail event; a popover with **Mark as false
  positive**; in the detail view, checkboxes per pattern or entity type and **Submit**; an **Add to
  allowlist** banner for regex detections (a picker with **Select all** when several matched).
- **Key dialog**: **Owner** (member or **Workspace**), **Key limit** with **Credit limit**, reset
  interval, and **Include BYOK usage in limit**.

### Privacy statements

- Detections are "recorded for observability (metrics + analytics events)". False-positive feedback
  is "recorded for future detection improvements".
- NLP detection uses Presidio. Where it runs is not stated.
- Nothing else is stated about what a guardrail stores.

### Not stated in the docs

- Which plan guardrails need (only data regions are tied to a plan).
- How guardrails interact with streaming. All documented checks are on the input before the
  provider; no output or mid-stream check is described.
- How guardrails interact with prompt caching or response caching.
- Whether a redacted request is logged, or broadcast, in its redacted or original form.
- How long detection events are kept, and who can read them beyond the Logs page.
- The latency numbers, the NLP timeout, and the languages the NLP presets support.
- Whether the `flag` action on sensitive-info presets and custom filters is offered in the
  dashboard (the API schema allows it; the guide does not describe it).
- What a 403 for a model or provider allowlist looks like (only "also produce 403").
- How spend in flight is counted against a budget (a request that crosses the limit).
- Any limit on the number of guardrails, policies or filters per guardrail.
- The meaning of the undocumented moderation `config` fields listed above.
- The exact prompt injection patterns (not in the markdown we could read).

Sources: guides/features/guardrails, guides/features/guardrails/policies,
guides/features/guardrails/policies-migration, guides/features/guardrails/sensitive-info,
guides/features/guardrails/secret-formats, guides/features/guardrails/prompt-injection,
guides/features/guardrails/prompt-injection/allowlist, guides/best-practices/spend-controls,
guides/best-practices/capping-shared-agent-keys, api_reference/errors-and-debugging,
api_reference/limits, guides/overview/auth/management-api-keys, api/api-reference/guardrails/_,
api/api-reference/guardrail-policies/_.

---

## 2. Custom classifiers

### What it is

A classifier is a taxonomy the customer defines (up to eight dimensions, each with a set of values)
plus a model the customer picks; that model tags every finished generation in a workspace. The tags
show in the logs and can be grouped and filtered in the activity view and the analytics API.

### Who can use it

| Question          | What the docs state                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan              | Not stated.                                                                                                                                                                              |
| Create and manage | Workspace admins and org admins. Members cannot.                                                                                                                                         |
| See the tags      | On organization accounts only org admins see tags on log rows and in the generation detail. A workspace admin who is not an org admin can manage a classifier but does not see its tags. |
| Scope             | One workspace. "Each workspace has its own independent classifier."                                                                                                                      |

### Objects and fields

The docs give no schema. What they name:

| Thing         | What is stated                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Classifier    | Has a UUID, a model, a classification prompt, dimensions, a sampling rate, and an active state ("Save and activate").    |
| Dimension     | A name in snake_case (pattern `^[a-zA-Z_][a-zA-Z0-9_]{0,63}$`) and a set of declared values. Up to eight per classifier. |
| Sampling rate | Optional. A share of the workspace's requests. Range and default not stated.                                             |
| Model         | Any model the customer chooses; fast, cheap models with a large context window are recommended at setup.                 |
| Tag           | A dimension-to-value pair written on the generation record.                                                              |

Presets (starting points, each with a tuned prompt and dimensions):

| Preset                         | Dimensions and values                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| Department                     | Engineering, Sales, Marketing, Legal, HR, Finance, Operations                        |
| Audience                       | Internal, Client-facing, Regulator, Public                                           |
| Engineering work               | Feature development, Bug fixing, Documentation, Refactoring, Code review, and others |
| Agent complexity               | `difficulty_tier` (7 levels) and `task_family` (10 categories)                       |
| Capitalizable software expense | Needs the customer's own description of which projects qualify                       |

### Behaviour, step by step

1. The request finishes and the answer returns to the caller. Classification adds no latency.
2. A classification job is queued with a serialized copy of the **prompt** (the input). The
   transcript is one user message with labelled lines: `SYSTEM:`, `TOOLS:` (tool names only, not
   their schemas), `USER:`, `ASSISTANT:`, `TOOL_CALL <name>:`, `TOOL_RESULT:`.
3. Each turn is cut to 5,000 characters; a cut turn ends in `...[truncated]`.
4. The classifier model is called with that transcript, the classification prompt, and a
   structured-output schema that limits the answer to the declared dimensions and values.
5. The tags are written to the generation record and appear in the logs.
6. On failure (timeout, model error, invalid output, or a prompt longer than the classifier model's
   context) no tags are written. The original request is never affected. No retry is described.
7. A generation skipped by the sampling rate never gets tags. Recent generations may not have tags
   yet.

It never blocks, redacts or changes a request. It is a tagging feature only.

### What is charged

Classifier tokens are billed like any other generation, against the workspace's credits. They are
billed to the admin user who configured the classifier, not to an API key. The customer controls
the cost by the choice of model and the sampling rate.

### API

There are no endpoints to create or edit a classifier in the API reference. Reading tags:

| Method and path                                 | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/analytics/query` (management key) | `classifier_dimensions`: `classifier_id` (uuid, required), `dimension_names` (up to 2; each becomes a column; with none, columns are `clf_dimension_name` and `clf_dimension_value`), `include_nulls` (default `false`). `classifier_filters`: `classifier_id`, `filters` (1 to 10), each `{ field, operator, value }` with `operator` one of `eq`, `neq`, `in`, `not_in`. Both must name the same classifier. Combined with the usual `metrics`, `dimensions`, `filters`, `granularity`, `time_range`, `limit`. |
| `GET /api/v1/generation`                        | The rest of a generation's metadata, by `generation_id`.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The classifier's id is found in the dashboard: clicking a dimension badge opens Activity Explore
with a `dimension` query parameter of the form `clf::<classifier_id>::<dimension_name>`.

Deleting a workspace "disables its classifiers".

### Dashboard screens

- **Workspace > Classifiers** (`/workspaces/default/classifiers`): **Create classifier**; pick a
  preset or build from scratch; choose the model; optionally a sampling rate; save and activate.
  Dimension badges link to Activity Explore.
- **Logs**: a tag icon on classified rows, with a tooltip summary. The generation detail has a
  **Classifications** section with every dimension and value.
- **Activity / Activity Explore**: roll-ups grouped or filtered by a classifier dimension.

### Privacy statements

- The classifier model receives the serialized prompt, so the prompt goes to whichever provider
  serves that model.
- Separately, and for everyone, OpenRouter samples "a small number of prompts" for its own
  anonymous categorization, done by a model with zero data retention and not tied to the account
  unless the account opted in to OpenRouter's use of inputs and outputs. This is not the customer's
  classifier.

### Not stated in the docs

- Plan; any limit on values per dimension or on the prompt length; the sampling rate's range.
- Whether a workspace may have more than one classifier at a time. One sentence says each workspace
  has its own classifier (singular); other sentences speak of classifiers.
- Whether the completion is ever classified (the docs only describe the prompt).
- Whether a classifier call follows the workspace's guardrails, routing and privacy settings, and
  whether BYOK applies to it.
- Whether the classifier's own generations appear in the logs, are themselves classified, or are
  broadcast.
- Whether tags are sent to broadcast destinations.
- Retries, the timeout, and what happens to tags when a classifier is edited or deleted.
- Whether old generations can be classified after the fact.
- How long tags are kept.

Sources: guides/features/classifiers, guides/privacy/data-collection,
api/api-reference/analytics/query-analytics-data, api/api-reference/workspaces/delete-a-workspace.

---

## 3. Input and output logging

### What it is

A switch, per workspace, that makes OpenRouter keep the full prompt and completion of each request
so the customer can read them on the Logs page. Without it only metadata is kept. It is in beta.

### Who can use it

| Question                | What the docs state                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan                    | Not stated.                                                                                                                                                                                                                           |
| Turn it on              | For organizations, only admins see and change the setting.                                                                                                                                                                            |
| Scope                   | The workspace's Observability settings; then narrowed by API key.                                                                                                                                                                     |
| Read the stored content | Org admins: every request in the organization. Other members, workspace admins included: only requests attributed to them (their own app use and keys they created, whoever uses the key). Requests with no creator: org admins only. |

### Objects and fields

Workspace settings (from the workspace API schema):

| Field                                 | Type                  | Notes                                                                                           |
| ------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| `is_observability_io_logging_enabled` | boolean               | The switch. Off by default.                                                                     |
| `io_logging_api_key_ids`              | integer array or null | Keys to log. `null` means all keys.                                                             |
| `io_logging_sampling_rate`            | number                | 0.0001 to 1; 1 logs every request. Only in the API schema; the guide does not mention sampling. |
| `is_data_discount_logging_enabled`    | boolean               | A different setting: lets OpenRouter use the data, for a 1% discount.                           |

Dashboard-only settings: **Included API Keys** (none selected means all), **Excluded API Keys**
(exclusion wins), and a lock so members cannot change the filters.

Stored content (`GET /api/v1/generation/content`):

| Field    | Shape                                                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input`  | `{ "prompt": string }` or `{ "messages": [...] }`                                                                                                                               |
| `output` | `{ "completion": string or null, "reasoning": string or null }`                                                                                                                 |
| `error`  | `null` on success; otherwise `message`, `status`, `provider_name`, `raw`, and `previous_errors[]` (`code`, `message`, `provider_name`, `raw`) for each failed attempt before it |

Metadata kept for every request, logging on or off: tokens, latency, model, provider, cost, finish
reason, streaming flag, attempts, API key, data region.

### Behaviour, step by step

1. With the switch on, the prompt and completion of each matching request are stored. Only
   generations made after the switch was turned on have content.
2. The key filters decide which requests match. Excluded keys win over included keys.
3. The content is read on the Logs page, in the generation detail (**Prompt** and **Completion**
   tabs), or through the API.
4. Requests through `eu.openrouter.ai` or `us.openrouter.ai` are not logged; they work normally and
   logging is skipped.
5. It does not block or change any request.

### What is charged

Nothing. "No discount", and no fee is mentioned. The separate "data discount" setting gives 1% off
all model usage in exchange for letting OpenRouter use the data.

### API

| Method and path                                  | Notes                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/generation?id=`                     | Metadata: model, provider, tokens, cost, latency, finish reason.                                                                                                                                                                                                                                  |
| `GET /api/v1/generation/content?id=`             | The stored prompt, completion and error. `id` matches `^gen-[0-9A-Za-z-]+$`, up to 128 characters. Needs logging to have been on when the generation was made. Which kind of key may call it is not stated on its page.                                                                           |
| `PATCH /api/v1/workspaces/{id}` (management key) | Carries the four fields above, but `is_observability_io_logging_enabled`, `io_logging_api_key_ids`, `io_logging_sampling_rate` and `is_data_discount_logging_enabled` are read-only for management keys: any value other than the stored one returns 403. They are changed in the dashboard only. |

### Dashboard screens

- **Observability settings** (`/workspaces/default/observability`, also reached as Settings >
  Observability): the **Input & Output Logging** switch; the **API Keys Filter** section with
  **Included API Keys** and **Excluded API Keys**; the admin lock.
- **Logs** (`/logs`): tabs **Generations** (date, model, final provider, generation ID, status,
  attempts, API key, latency; organizations also see **Org Member**), **Upstream Requests**,
  **Sessions**, **Videos**, **Batches**. A filter bar (user, model, provider, status, region, API
  key, modality, generation ID) kept in the URL, and a request histogram.
- **Generation detail sheet**: **Overview**, **Provider Responses** (a waterfall of attempts),
  **Usage** (cost breakdown), **Prompt**, **Completion**, **Raw JSON**; open in the Chatroom or
  replay in the Playground.

### Privacy statements

- **Where**: "an isolated Google Cloud Storage project with separate access controls", encrypted at
  rest with Google's default encryption (AES-256).
- **How long**: kept "for a minimum of 3 months", and possibly longer at OpenRouter's discretion,
  unless the customer asks for deletion. Account owners ask for deletion by email to support.
- **Use**: OpenRouter does not access or use this data for training, analytics or anything else.
- **Default**: OpenRouter stores no prompts or responses unless the customer opts in to this, or to
  OpenRouter's use of inputs and outputs, or the content is flagged as potential CSAM. All traffic,
  ZDR included, is screened for CSAM in flight.
- **Metadata** is always stored, without prompt or response content.

### Not stated in the docs

- Plan.
- An upper bound on retention, and any self-service delete or retention setting.
- Whether multimodal content (images, audio, files) is stored, and any size limit.
- Whether streamed, cancelled and failed requests are stored differently (the content endpoint does
  return an `error`, so failures are stored).
- Whether the stored prompt is the original or the guardrail-redacted one.
- Whether BYOK requests are logged differently.
- Which kind of key may read `/generation/content`, and whether a member's key can read content of
  requests not attributed to them.
- How long metadata is kept.
- Whether turning the switch off deletes what was stored.

Sources: guides/features/input-output-logging, guides/features/logs,
guides/privacy/data-collection, api/api-reference/generations/*,
api/api-reference/workspaces/update-a-workspace.

---

## 4. Broadcast

### What it is

Broadcast sends a trace of every request in a workspace to observability tools the customer
configures, with no change to the customer's code. Each destination has its own credentials, key
filter, sampling rate and privacy mode.

### Who can use it

| Question | What the docs state                                                                                                                                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan     | Not stated. mTLS client certificates are "available on request" through the account team.                                                                                                                                                      |
| Role     | On an organization account, only an organization admin edits broadcast settings.                                                                                                                                                               |
| Scope    | The workspace. A destination receives only its own workspace's requests. Up to 5 enabled destinations per workspace across all types; disabled ones do not count. A destination can be narrowed to API keys. Personal accounts can use it too. |

### Objects and fields

**Workspace switch**: `is_observability_broadcast_enabled` (boolean; "Enable Broadcast").

**Destination** (`/api/v1/observability/destinations`)

| Field                                      | Type                 | Default, limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                       | uuid                 | Read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `type`                                     | string               | `arize`, `braintrust`, `clickhouse`, `datadog`, `grafana`, `langfuse`, `langsmith`, `newrelic`, `opik`, `otel-collector`, `posthog`, `ramp`, `s3`, `sentry`, `snowflake`, `weave`, `webhook`. Only "stable" types are accepted by the API.                                                                                                                                                                                                                                                                           |
| `name`                                     | string               | Required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `config`                                   | object               | Depends on `type`; see the next table. Credentials come back masked (`sk-l...AbCd`).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `enabled`                                  | boolean              | `true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `privacy_mode`                             | boolean              | `false`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sampling_rate`                            | number               | 0.0001 to 1. Example value 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `api_key_hashes`                           | string array or null | `null` means all keys. At least one when sent. Each must be a key in the destination's workspace, or 400.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `filter_rules`                             | object or null       | `{ enabled (default true), groups: [{ logic: "and" \| "or" (default "and"), rules: [{ field, operator, value }] }] }`. `field`: `model`, `provider`, `session_id`, `user_id`, `api_key_name`, `finish_reason`, `input`, `output`, `total_cost`, `total_tokens`, `prompt_tokens`, `completion_tokens`. `operator`: `equals`, `not_equals`, `contains`, `not_contains`, `regex`, `starts_with`, `ends_with`, `gt`, `lt`, `gte`, `lte`, `exists`, `not_exists`. Only in the API schema; the guide does not describe it. |
| `regions`                                  | array                | `global`, `europe`, `us` (`eu` accepted as `europe`). Default `["global"]`. A request served in a region goes only to destinations that list it.                                                                                                                                                                                                                                                                                                                                                                     |
| `broadcast_generation_cost`                | boolean              | `false`. Adds billing fields.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `broadcast_generation_identity`            | boolean              | `false`. Adds who made the request. Cannot be turned on when the org admin has locked privacy settings.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `broadcast_generation_request_context`     | boolean              | `false`. Adds how the request asked to be routed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `broadcast_generation_cost_allocation`     | boolean              | `false`. Beta. Adds cost split by token kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `workspace_id`, `created_at`, `updated_at` |                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Settings per destination**

| Destination             | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Webhook                 | `url` (required), `method` (`POST` default, or `PUT`), `headers` (JSON object of strings). With mTLS enabled for the organization: client certificate, private key (unencrypted PEM), optional server CA certificates.                                                                                                                                                                                                                                                                     |
| OpenTelemetry Collector | `endpoint` (required, usually ends in `/v1/traces`), `headers`, `shouldSendMetrics` (default `false`), `metricsEndpoint` (required while metrics are on). Same mTLS section.                                                                                                                                                                                                                                                                                                               |
| S3 / S3-compatible      | `provider` (`aws`, `cloudflare_r2`, `gcs`, `other`), `authMode` (`access_keys` default, or `iam_role`, AWS only), `bucketName` (required), `region`, `endpoint` (all providers except AWS), `accessKeyId`, secret access key, optional session token, `roleArn`, `externalId` (read-only, generated on save), `prefix` (default `openrouter-traces`), `pathTemplate` (default `{prefix}/{date}`; variables `{prefix}`, `{date}`, `{year}`, `{month}`, `{day}`, `{apiKeyName}`), `headers`. |
| Langfuse                | `secretKey`, `publicKey` (both required), `baseUrl` (default `https://us.cloud.langfuse.com`), `headers`.                                                                                                                                                                                                                                                                                                                                                                                  |
| Datadog                 | `apiKey`, `mlApp` (both required), `url` (default `https://api.datadoghq.com`), `headers`.                                                                                                                                                                                                                                                                                                                                                                                                 |

Others, by name only: Arize AX, Braintrust, ClickHouse, Comet Opik, Elastic Observability, Google
BigQuery (beta), Grafana Cloud, Hugging Face Storage Buckets, LangSmith, New Relic, PostHog,
Raindrop (beta), Ramp, Sentry, Snowflake, Vantage (beta), W&B Weave.

**What the caller can add to a request**

| Field                                      | Limit                                             | Effect                                                                 |
| ------------------------------------------ | ------------------------------------------------- | ---------------------------------------------------------------------- |
| `user`                                     | 128 characters                                    | End-user id on the trace (`userId`, `user.id`).                        |
| `session_id`, or header `x-session-id`     | 256 characters                                    | Groups requests (`sessionId`, `session.id`).                           |
| `trace` (any JSON object)                  | 16 keys                                           | Custom metadata, passed to every destination.                          |
| Header `x-openrouter-trace-<key>: <value>` | 16 keys; values over 1,024 characters are dropped | Sets `trace.<key>`; the key is lowercased, hyphens become underscores. |
| Header `x-openrouter-trace: {json}`        | 16,384 characters, 16 keys                        | A JSON object merged into `trace`. A malformed one is ignored.         |

Order when a key is set twice: body `trace`, then the per-key header, then the JSON header.
Special `trace` keys: `trace_id`, `trace_name`, `span_name`, `generation_name`, `parent_span_id`;
Langfuse also reads `environment` and `release`.

### The trace format

**Shape.** One trace per request. A trace has top-level fields and an `observations[]` array. The
root observation is of type `GENERATION`; provider attempts and timing are `SPAN` observations.
Trace fields: `id`, `name`, `userId`, `sessionId`, `apiKeyName`, `entityId`, `organizationId`,
`creatorUserId`, `timestamp`, `input`, `output`, `metadata`, `tags`, `version`. Observation fields:
`id`, `parentObservationId`, `name`, `type`, `startTime`, `endTime`, `routerLatencyMs`, `timeline`,
`routerTiming`, `input`, `output`, `model`, `modelParameters`, `providerName`, `providerSlug`,
`promptTokens`, `completionTokens`, `totalTokens`, `promptTokensDetails` (`cachedTokens`,
`cacheWriteTokens`, `cacheCreation.ephemeral_5m_input_tokens`,
`cacheCreation.ephemeral_1h_input_tokens`, `audioTokens`, `videoTokens`),
`completionTokensDetails` (`reasoningTokens`, `imageTokens`), `inputCost`, `outputCost`,
`totalCost`, `inputUnitPrice`, `outputUnitPrice`, `level`, `statusCode`, `statusMessage`,
`finishReason`, `normalizedFinishReason`, `metadata`.

**Content.** The input messages and the model output, with multimodal content stripped. The output
also carries `rawRequest`: the request body without the input messages. Not every destination
stores every field.

**OpenTelemetry.** The Webhook and OTel Collector destinations send OTLP over HTTP with JSON
encoding: a `resourceSpans` array, resource attribute `service.name` = `openrouter`, and
`scopeSpans[].spans[]` with `traceId`, `spanId`, `parentSpanId`, `name` (for example `chat`),
`startTimeUnixNano`, `endTimeUnixNano`, `attributes`. The docs say standard GenAI semantic
conventions (`gen_ai.*`) are used. Attribute names the docs show:

| Group           | Attribute names                                                                                                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model           | `gen_ai.request.model`, `gen_ai.provider.name`, `gen_ai.operation.name`, `gen_ai.request.*` (the sampling parameters: `temperature`, `top_p`, `top_k`, `frequency_penalty`, `presence_penalty`, `repetition_penalty`, `min_p`, `top_a`, `seed`, `max_completion_tokens`, `max_tokens`, `stop_sequences`) |
| Tokens          | `gen_ai.usage.prompt_tokens`, `gen_ai.usage.completion_tokens`, `gen_ai.usage.input_tokens.cache_write`, `gen_ai.usage.input_tokens.cache_write_5m`, `gen_ai.usage.input_tokens.cache_write_1h`, other `gen_ai.usage.input_tokens.*` and `gen_ai.usage.output_tokens.*` breakdowns                       |
| Cost            | `gen_ai.usage.total_cost`, `gen_ai.usage.input_cost`, `gen_ai.usage.output_cost`                                                                                                                                                                                                                         |
| Content         | `gen_ai.prompt`, `gen_ai.completion`, `span.input`, `span.output` (on the generation span only; Langfuse gets `langfuse.observation.input` and `langfuse.observation.output`)                                                                                                                            |
| Identity        | `user.id`, `session.id`                                                                                                                                                                                                                                                                                  |
| Custom metadata | `trace.metadata.<key>`                                                                                                                                                                                                                                                                                   |
| Timing          | `openrouter.router_timing.<field>` (seen as `trace.metadata.openrouter.router_timing.<field>` on the webhook's root span), `openrouter.router_latency_ms` (older, to be removed), `openrouter.provider_time_to_first_token_ms`, `openrouter.inter_token_latency_ms`                                      |
| Opt-in metadata | `span.metadata.openrouter_generation.*`, `trace.metadata.openrouter_generation.*`, `span.metadata.openrouter_cost_allocation.*`                                                                                                                                                                          |
| Truncation      | `<key>.truncated` (boolean) and a span event `openrouter.trace_truncated`                                                                                                                                                                                                                                |

Router timing fields (whole milliseconds, root generation only, a value not measured is left out,
never sent as 0): `router_ms`, `provider_ms`, `provider_failed_ms`, `client_wait_ms`,
`guardrails_ms`, `tools_ms`, `routing_models_ms`, `media_ms`, `attempt_count`. Sent for chat
completions, responses, messages and completions; not yet for embeddings, rerank, image, video,
audio or batch.

**Trace ids.** `trace_id` and `parent_span_id` are used as given when they are well-formed OTel ids
(32 and 16 lowercase hex characters); any other value is hashed with SHA-256. The W3C `traceparent`
header is not read. Without `trace_id` the generation's own id is used.

**Large values** (OTel-based destinations only): a value over 10,000,000 characters is shortened,
not dropped, with an `openrouter_truncated` marker (`omitted_items`, `omitted_keys`, or `reason`:
`too_large`, `unserializable`).

**OTLP metrics** (OTel Collector, optional): one set of data points per generation, delta
temporality: `gen_ai.client.token.usage`, `gen_ai.client.operation.duration`,
`gen_ai.server.time_to_first_token`, `gen_ai.server.time_per_output_token`,
`openrouter.router.duration`, `openrouter.router.phase.duration`, `openrouter.router.attempts`,
`openrouter.provider.time_to_first_token`, `openrouter.server.time_to_first_content_token`,
`openrouter.token.usage`, `openrouter.requests`, `openrouter.cost`,
`openrouter.upstream_inference_cost`. Attributes on every point: `gen_ai.operation.name`,
`gen_ai.request.model`, `gen_ai.provider.name`, `openrouter.api_key.name`, and on failures
`error.type`, `http.response.status_code`, `openrouter.error.ownership` (`openrouter`, `provider`,
`client`, `shared`, `undeterminable`).

**S3.** One JSON file per trace, named `{traceId}-{timestamp}.json`, under the path template; a
batch export writes `batch-{timestamp}.json` with a `traces` array. In test and batch files
`{apiKeyName}` becomes `unknown`.

**Opt-in metadata** (the four switches; all in `metadata.openrouter_generation` except cost
allocation):

| Switch                 | Examples of what it adds                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cost                   | `usage`, `usage_upstream`, `is_byok`, `byok_usage_inference`, `cache_write_tokens`, `native_server_tool_use`, `usage_is_estimated`, `routed_service_tier`, `billed_service_tier`, `cancelled`, `upstream_id`, `endpoint_region`, `tokens_prompt`, `tokens_completion`, `model`, `api_type`, `upstream_raw_response_usage` |
| Identity               | `workspace_id`, `api_key_id`, `api_key.label`, `api_key.creator_user_id`, `external_user`, `app_id`, `origin`, `http_referer`, `user_agent`, `sdk_client`                                                                                                                                                                 |
| Request context        | `request_id`, `parent_generation_id`, `spawned_by`, `provider_preferences`, `requested_models`, `preset_id`, `plugins`, `response_format_type`, `tool_choice`, `tool_count`, `router`, `requested_service_tier`, `data_region` (`global`, `europe`, `us`), `streamed`, `reasoning`                                        |
| Cost allocation (beta) | `metadata.openrouter_cost_allocation`: `cost_status` (`reconciled`, `unreconciled`, `null_price`, `row_error`, `no_billed_cost`, `no_sku_items`), token counts and costs by kind, `platform_cost`, `is_byok`                                                                                                              |

### Behaviour, step by step

1. **When.** After the request completes, asynchronously. It adds no latency to the answer.
   Broadcast waits up to 10 seconds for the client to finish reading the response; after that the
   trace is sent without router timing.
2. **Which destinations.** Every enabled destination in the request's workspace, if the request's
   key passes that destination's key filter and the request is sampled in.
3. **Key filter.** No keys selected: all keys and chat requests. Selected keys: only those.
   Excluded keys are never sent, even if also included.
4. **Sampling.** Per destination; 1.0 sends all, 0.5 about half. It is deterministic: with a
   `session_id`, all traces of a session are in or out together. Different destinations may keep
   different sessions.
5. **Privacy mode.** Per destination. Removed: the input messages, the output choices (with
   `rawRequest`), and error text (`statusMessage` and every field of `metadata.openrouter_error`
   except `code` and `shadow`). Raw provider usage becomes `null` with
   `upstream_raw_response_usage_suppression_reason` = `privacy_mode`. Kept: tokens, costs, timing,
   model, model parameters (including `stop`, which is caller text), custom metadata, the opt-in
   metadata, the error level and status code. OTLP metrics are unchanged by it.
6. **Failed and blocked requests are traced too.** A request blocked by a guardrail before reaching
   a provider has a trace with `attempt_count` 0. Each provider attempt, failed ones included, is
   its own span. `requested_models` is exported for requests that fail before a generation.
7. **Delivery and retries.** Traces go "through a queue that retries failed deliveries". Metrics
   are sent only after their trace is accepted, once, and are not retried. With an mTLS certificate
   the trace is sent from queue workers "with a single delivery attempt", queued messages are
   limited to 5 MB, and redirects to another origin are not followed. The webhook guide advises the
   customer to build their own retry for failed deliveries.
8. **Streaming.** The trace is built after the stream ends. `streamed` records it. Time to first
   token and inter-token latency need a streamed provider response.
9. **BYOK.** Traced like any request. `is_byok` and `byok_usage_inference` (a reference cost, not a
   charge) come with the Cost switch; `totalCost` is OpenRouter's charge.
10. **Caching.** Cache read and write token counts are on every trace
    (`promptTokensDetails.cachedTokens`, `cacheWriteTokens`).

**Testing a destination.** **Test Connection** in the destination form; "the configuration only
saves if the test passes".

| Destination    | What the test does                                                                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook        | Sends an empty OTLP payload with the header `X-Test-Connection: true`. A 2xx passes; a 400 is also accepted.                                                                                                                              |
| OTel Collector | The same for traces; with metrics on, also one `openrouter.connection_test` data point, and the test fails if the metrics endpoint refuses it.                                                                                            |
| S3             | Writes `.openrouter-connection-test.json` under the path template's prefix. With an IAM role the first save runs no test, because the External ID is generated on save. Failures show as `Destination rejected the request (status 403)`. |
| With mTLS      | **Test Connection** and **Send Trace** do not contact the endpoint; they only check the certificate and key. The first real delivery is the real test.                                                                                    |

After the test, the guides say to make one real request and look for its trace.

### What is charged

Nothing is stated. No fee for broadcast, per trace or per destination, appears in the docs.

### API

All need a management key. A workspace-scoped key reaches only its own workspace. A read-only key
may list and read.

| Method and path                                  | Notes                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `GET /api/v1/observability/destinations`         | Query `workspace_id`, `offset`, `limit`. Only stable destination types are listed.          |
| `POST /api/v1/observability/destinations`        | Required: `type`, `name`, `config`. 201. 400 when a sixth enabled destination is asked for. |
| `GET /api/v1/observability/destinations/{id}`    |                                                                                             |
| `PATCH /api/v1/observability/destinations/{id}`  | Only the fields sent change. Enabling one while 5 are enabled returns 400.                  |
| `DELETE /api/v1/observability/destinations/{id}` | A soft delete.                                                                              |
| `PATCH /api/v1/workspaces/{id}`                  | `is_observability_broadcast_enabled`.                                                       |

No endpoint for testing a destination, and no field for excluded keys, appears in the API
reference. Deleting a workspace disables its broadcast destinations.

### Dashboard screens

- **Settings > Observability** (`/settings/observability`): the **Enable Broadcast** switch; a list
  of destination types, each with an edit icon.
- **Destination form**: the type's credential fields; API key selection (included and excluded);
  sampling rate; a **Privacy** section with the **Privacy Mode** checkbox; **Additional generation
  metadata** with four switches (Cost, Identity, Request context, Cost allocation); **Test
  Connection**; **Send Trace**; for S3 with an IAM role, a **Set up your AWS role** panel with the
  policies filled in and **Download template**; for mTLS, a certificate section showing the expiry
  date, a warning within 30 days of expiry, and **Replace** and **Remove**.

### Privacy statements

- Destination credentials are "encrypted before being stored and are only decrypted when sending
  traces". After saving, a certificate and key are never shown again.
- Multimodal content is always stripped from traces.
- Privacy mode is per destination, so one destination can get full traces and another none of the
  content.
- Encrypted reasoning is never exported.
- Once sent, the data lives on the customer's platform.

### Not stated in the docs

- Plan, and any price.
- How many times a failed delivery is retried, the backoff, how long a trace is kept in the queue,
  and whether delivery is at-least-once (duplicates) or may drop.
- Any delivery log, failure alert or automatic disabling of a failing destination.
- Batch size and timing for destinations that batch, and the request timeout.
- Whether the webhook is signed (only customer-set static headers are described).
- Ordering of traces.
- Which exact GenAI semantic-convention version is followed, and the full list of span attributes.
- Whether a trace carries the original or the guardrail-redacted prompt, and whether classifier
  tags are included.
- Filtering by member or by model in the dashboard (the API's `filter_rules` suggests more than the
  guide describes).
- The default sampling rate when the field is omitted.
- Which destinations strip which fields under privacy mode (lost in the markdown tables).

Sources: guides/features/broadcast, guides/features/broadcast/webhook,
guides/features/broadcast/otel-collector, guides/features/broadcast/s3,
guides/features/broadcast/langfuse, guides/features/broadcast/datadog,
api/api-reference/observability/*, api/api-reference/workspaces/update-a-workspace,
guides/overview/auth/management-api-keys.

---

## Smallest useful version

This section is our judgement, not something the docs say.

### Guardrails

The real feature is "a named set of limits, assigned to a member or a key, where the stricter rule
wins". The smallest version that is still that:

- One object with a budget (`limit_usd`, `reset_interval` of daily, weekly or monthly, UTC
  calendar windows), a model allowlist and a provider allowlist.
- Three places to put it: the workspace default, a member, a key. One per subject.
- The combining rules: allowlists intersect, every budget is checked on its own, per person and per
  key, never pooled.
- The 403 with `limit_source`, `scope`, `limit_usd`, `spend_usd`, `resets_at`, and the budgets a key
  can read about itself before it is blocked.
- Of the content checks, the one with the clearest value and the lowest risk: the secrets preset
  and custom regex filters, with redact and block, on the input only.

For later: the split into three policy types and workspace-wide policies (start with the split
model if we build it at all, so there is nothing to migrate); zero data retention and data regions
(they depend on provider data terms we already model); the PII presets, above all the NLP ones;
prompt injection detection with its evasion detectors and allowlist; the `flag` action; false
positive reporting; the eligibility preview; Terraform.

### Custom classifiers

The smallest real version: one classifier per workspace, with a prompt, a few dimensions with fixed
values, a model, and a sampling rate; run after the request, on the prompt only, with structured
output; tags stored on the generation and shown in its detail; charged as a normal generation to the
workspace. One preset (department) is enough to start.

For later: more presets, grouping and filtering in the activity view and the analytics API, several
classifiers per workspace. Before building, the open questions above need our own answers: who is
charged, whether the classifier call obeys the workspace's own guardrails and data policy, and who
may see the tags.

### Input and output logging

The smallest real version: a switch per workspace, off by default; when on, the prompt and
completion are stored encrypted, apart from metadata; shown in the generation detail; readable by
organization admins for everything and by a member for their own requests; with a stated retention
period and a way to delete.

For later: include and exclude lists of keys, the admin lock, a sampling rate, the content API
endpoint. Unlike OpenRouter we should state a fixed retention period and a delete action from day
one, since their open-ended retention is the weakest part of the design.

### Broadcast

The smallest real version: the workspace switch, and two destination types that cover almost
everything else: a webhook and an OpenTelemetry collector, both sending OTLP over HTTP as JSON with
`gen_ai.*` attributes. Per destination: URL, headers (stored encrypted), enabled, privacy mode,
sampling rate, a key filter, and a connection test that must pass before saving. Sent after the
request from a queue with retries. The caller's `user`, `session_id` and `trace` object carried
through.

For later: the named vendors (Langfuse and Datadog first, both thin layers over the same trace),
S3, OTLP metrics, the four opt-in metadata switches, `filter_rules`, mTLS, regions, router timing.
Per the repo's "gateway first" rule, what the engine already has for logging and telemetry must be
read before any of this is designed; this research did not look at the engine.
