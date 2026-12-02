# The catalog fills itself from the providers

Status: decided by the owner on 2026-12-02; steps 1 to 5 are done (Progress, below).

## What the owner decided

- A model's name, description, dates and prices come **from its provider**, automatically. Nothing
  is pulled from OpenRouter: it is a competitor, and we may have providers it does not (its pages
  stay a design reference only).
- **Publishing a model stays a manual staff action.** Everything before it is automatic.
- A provider's **price change on a model is applied automatically**, and staff are told
  (it was a suggestion waiting for staff: until approved we charged the old price while the
  provider billed the new one; revenue is the top-up fee only, so a raised price was our loss).
  Staff do not hold a price against the provider: the provider's rates are written over the price
  in force whatever its source, and a rate the provider does not send is kept.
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
- A provider's price change on a model is applied as a new price version (the append-only table
  stays) for every provider-wide price, whatever its source, pushed to the gateway, written as the
  system's in the price table and the suggestion table, and staff are told through the existing
  notifications; the suggestion table keeps the record of what changed.
- The new version is the price in force with the provider's rates written over it: a rate the
  provider does not send (a staff's per-second video rate) is kept, and the message to staff names it.
- ADR 0018 is amended: staff no longer approve a provider's price and do not hold a price against
  the provider. A provider key's own price is not touched.
- Done when: tests show a new model priced without staff, a provider's rise and a fall applied and
  announced, a staff-set price taking the provider's rates and keeping its extra rate, and a key's
  price left alone; the API suite passes.

### 5. What stays manual, and says so (Size: S)

- Publishing; and the staff figures the hold needs for a model the provider prices by tokens where
  the price list does not bound it (an image's tokens, a transcription's tokens a minute), because
  they are measured, not reported. The admin model page names what a draft still needs before it
  can be published.

## Always / Never

- Always: the provider is the source; a staff edit of a name or description wins over the provider;
  the provider's price always applies; every automatic change is in the model's history, the price
  table or the audit log; publishing is a person's act.
- Never: data from OpenRouter in the product; a price written without a price version; a provider's
  change overwriting a staff-set name or description; a rate the provider does not send dropped
  from a price.

## Progress

| Step                                     | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Engine passes on the provider's facts  | done (2026-12-02, `c8e73d41`), on staging: of 256 listed models, Anthropic gives a display name for 13 of 18 ("Claude Fable 5.2"), Google a name and a description for 67 of 71 ("Nano Banana 2.1"), OpenAI neither for its 154; no provider sent a shutdown date that day. Many of Google's descriptions only repeat the name ("Gemini 4 Neon"): step 2 leaves out a description that says no more than the name. A model the provider did not list (an allowlist or alias entry) gets a name the engine made from its id ("Gpt 4 Turbo"): step 2 treats it as no name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2 Drafts born complete, and kept in step | done (2026-12-02): migration 0091 (`name_by_staff`, `description_by_staff`; every description written before it is staff's). `modules/catalog/naming.ts` makes the name ("<Provider>: <display name>", from the id when the provider sent none) and drops a description that only repeats the name. A draft is born with name, description, release day and retirement day; `syncFactsFromGateway`, in the every-minute job, keeps name and description as the provider says for every record staff did not write, and gives a record with no retirement day the provider's; each change is in the model's history as the system's. A model its provider says nothing about (its list not read yet) is left as it is. Staff hand a name or description back with `nameFromProvider`, `descriptionFromProvider` on the update route; on the admin model page each of the two fields says whether it follows the provider, and a field staff edited has "Use the provider's" (2026-12-02)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 3 The 34 published models                | done on staging (2026-12-02): every published model's name now comes from its provider ("Google: Nano Banana 2.1", "Anthropic: Claude Fable 5.2"; OpenAI's are made from the id, "OpenAI: GPT-6.2 Sol"), none from OpenRouter, and none is staff's. The providers' own display names were set first in their profiles (OpenAI, Anthropic, Google: they read "openai", "anthropic", "gemini"). Descriptions: one model takes its provider's (gemini-embedding-2, the only real description Google sends among them); the other 33 keep the sentence written that day, as staff's, since their providers send none or only repeat the name. Left with a raw id as the name: 49 hidden OpenAI models OpenAI no longer lists, and the test provider's drafts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4 Prices by themselves                   | done in code (2026-12-02), not deployed; no migration. The every-minute job imports the price of each offered model that has none (`importFromGateway`, as `system`) and pushes it in the same run. The daily job applies every pending suggestion through `approveSuggestion` as `system` (`applyProviderChanges`), whatever the source of the price in force, pushes it and emails the staff at `/admin/notification-defaults` once per run (template `provider-price-changes`: token rates in USD per million, other rates by name, kept rates by name). A proposal is the price in force with the provider's rates written over it (`withProviderRates`), so a rate the provider does not send is kept and never raises a suggestion. A key's own price is not touched. The first daily run after a deploy applies every suggestion then pending: suggestions made before this step are rebuilt by the sync first, so none drops a rate. ADR 0018, amendment Review fixes (`421cbdca`): a failing import does not stop the every-minute push; a pending change is not applied once the price list has no rates for the model; a paid rate the list turns to 0 waits for staff, who are told each day. On staging (2026-12-02): the minute job priced the one unpriced model (kimchi ergo-1.0); the daily job, run by hand, superseded 79 stale suggestions and applied one (openai gpt-5.6-sol, input 4 to 5 and output 20 to 30 USD per million tokens); the two Omni video prices kept their per-second rates; no email went out because no staff are named at `/admin/notification-defaults`. A second source (2026-12-02, in code, not deployed): the price list is the gateway's datasheet (`https://getbifrost.ai/datasheet`), a third party derived from LiteLLM's price file, so a change is applied by itself only when models.dev (`second-source.ts`) lists the model and agrees on input, output and the cache rates it carries; otherwise it waits for staff, who are told each day with the reason, and when models.dev cannot be read nothing is applied in that run. The control plane needs an outbound connection to models.dev |
| 5 What stays manual                      | done in code (2026-12-02), not deployed; no migration. `modules/catalog/offer.ts` holds the one set of rules for what an endpoint needs before the credits plugin serves it (`whatEndpointNeeds`): the public lists (`v1/models.ts`, `v1/audio-models.ts`, `v1/video-models.ts`) list an endpoint only when it needs nothing, and the admin model route returns the same answer for the model as `missing` (`whatModelNeeds`: nothing once one endpoint needs nothing), shown as a notice at the top of the admin model page, one line per item. Codes: `endpoint`, `not_served`, `price`, `zero_price`, `image_tokens`, `speech_output`, `transcription_tokens`, `video_provider`, `video_options`, `video_second_rate`. Publishing is not blocked. Not named: the tokens of one reference image (edits are refused without it, the model is still listed), and the transcription figures of a model priced by tokens alone (Gemini's), which is a chat model until staff set the first one. Changed on the way: a model that makes video is a video model with or without its durations, so without them it is on no list (it was on `/api/v1/models` when it had a token price)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
