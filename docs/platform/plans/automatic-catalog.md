# The catalog fills itself from the providers

Status: decided by the owner on 2026-12-02; steps 1 and 2 are done (Progress, below).

## What the owner decided

- A model's name, description, dates and prices come **from its provider**, automatically. Nothing
  is pulled from OpenRouter: it is a competitor, and we may have providers it does not (its pages
  stay a design reference only).
- **Publishing a model stays a manual staff action.** Everything before it is automatic.
- A provider's **price change on a published model is applied automatically**, and staff are told
  (it was a suggestion waiting for staff: until approved we charged the old price while the
  provider billed the new one; revenue is the top-up fee only, so a raised price was our loss).
- A model's **name and description follow the provider** after publishing too, unless staff edited
  them: a staff edit stays.

## What exists today (read in the code, 2026-12-02)

- The engine caches each provider's list-models answer (`framework/modelcatalog`, `mc.live`) and its
  model record carries the provider's display name, description, creation time and shutdown date
  (`core/schemas/models.go`: `Name`, `Description`, `Created`, `ShutdownDate`). Anthropic sends a
  display name and a creation time; Google a display name and a description; OpenAI an id and a
  creation time only.
- The list the control plane reads, `GET /api/models/details`
  (`transports/bifrost-http/handlers/providers.go`, `ModelDetailsResponse`), passes the id, the
  creation time and the costs, not the name, the description or the shutdown date.
- `/api/internal/model-prices`, every minute, makes a draft catalog record for each model the
  gateway newly lists (`packages/api/src/modules/catalog/models.ts`), named by the provider's raw id,
  with no description and no price.
- A new model's price arrives only when staff press **Import current prices**
  (`modules/model-prices/import.ts`, which adds prices only for models that have none).
- A price change at the provider becomes a suggestion staff approve
  (`modules/model-prices/suggestions.ts`, ADR 0018).
- The catalog already has the pattern "follows the provider until staff edit": modalities
  (`catalog_model.modalities_by_staff`).

## Steps

Each step is one piece of work with its tests, reviewed by an agent that did not write it; the
money step (4) follows `.agents/rules/billing.md`.

### 1. The engine passes on what the provider says (Size: S)

- `ModelDetailsResponse` gains `display_name`, `description` and `shutdown_date`, read from the
  cached list-models answers the way `created` is (`GetModelCreatedTimes`).
- Done when: the staging gateway's `/api/models/details` carries Anthropic's and Google's display
  names and Google's descriptions; a Go test covers a provider that sends them and one that does not.
- Files: `framework/modelcatalog` (the live store and its reader), `handlers/providers.go`,
  `MODIFICATIONS.md`, the baseline.

### 2. A draft is born with its name, description and dates (Size: M)

- The gateway client reads the three new fields. A draft's name is "<Provider>: <display name>"
  (the provider's name from `catalog_provider`); without a display name (OpenAI) it is made from
  the id by one tested function (`gpt-6.2-sol` to "GPT-6.2 Sol"). Its description is the
  provider's, its release day the provider's creation time, its retirement day the shutdown date.
- `catalog_model` gains `name_by_staff` and `description_by_staff` (migration with a down script),
  set when staff save a different value, as `modalities_by_staff` is.
- The same job keeps name, description and retirement day in step with the provider for every
  record staff have not edited, published ones included; each change is written to the model's
  history as the system's.
- Done when: tests cover a new draft from each kind of provider, a staff edit that is kept, and a
  provider rename that is followed.

### 3. The 34 published models take their providers' names (Size: S)

- On 2026-12-02 their names were set by hand from OpenRouter's list, before the owner's rule. After
  step 2 they are reset to follow the provider (`name_by_staff` false); the one-sentence
  descriptions written that day stay as staff's, since Anthropic and OpenAI send none.
- Done when: the site's list shows provider-sourced names and no record's name came from OpenRouter.

### 4. Prices arrive and change by themselves (Size: M, money)

- A new model's price is imported when its draft is made (the existing import, run by the job).
- A provider's price change on a model is applied at once as a new price version (the append-only
  table stays), pushed to the gateway, written to the audit log as the system's, and staff are told
  through the existing notifications; the suggestion table keeps the record of what changed.
- ADR 0018 is amended: staff no longer approve a provider's price; they still may set a price of
  their own for a model or a key, which a provider's change does not overwrite.
- Done when: tests show a new model priced without staff, a provider's rise and a fall applied and
  announced, and a staff-set price left alone; the API suite and the credits plugin tests pass.

### 5. What stays manual, and says so (Size: S)

- Publishing; and the staff figures the hold needs for a model the provider prices by tokens where
  the price list does not bound it (an image's tokens, a transcription's tokens a minute), because
  they are measured, not reported. The admin model page names what a draft still needs before it
  can be published.

## Always / Never

- Always: the provider is the source; a staff edit wins over the provider; every automatic change is
  in the model's history or the audit log; publishing is a person's act.
- Never: data from OpenRouter in the product; a price written without a price version; a provider's
  change overwriting a staff-set name, description or price.

## Progress

| Step                                     | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Engine passes on the provider's facts  | done (2026-12-02, `c8e73d41`), on staging: of 256 listed models, Anthropic gives a display name for 13 of 18 ("Claude Fable 5.2"), Google a name and a description for 67 of 71 ("Nano Banana 2.1"), OpenAI neither for its 154; no provider sent a shutdown date that day. Many of Google's descriptions only repeat the name ("Gemini 4 Neon"): step 2 leaves out a description that says no more than the name. A model the provider did not list (an allowlist or alias entry) gets a name the engine made from its id ("Gpt 4 Turbo"): step 2 treats it as no name                                                                                                                                                                                                                                                                                                     |
| 2 Drafts born complete, and kept in step | done (2026-12-02): migration 0091 (`name_by_staff`, `description_by_staff`; every description written before it is staff's). `modules/catalog/naming.ts` makes the name ("<Provider>: <display name>", from the id when the provider sent none) and drops a description that only repeats the name. A draft is born with name, description, release day and retirement day; `syncFactsFromGateway`, in the every-minute job, keeps name and description as the provider says for every record staff did not write, and gives a record with no retirement day the provider's; each change is in the model's history as the system's. A model its provider says nothing about (its list not read yet) is left as it is. Staff hand a name or description back with `nameFromProvider`, `descriptionFromProvider` on the update route; the admin page has no button for it yet |
| 3 The 34 published models                | not started                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4 Prices by themselves                   | not started                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 5 What stays manual                      | not started                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
