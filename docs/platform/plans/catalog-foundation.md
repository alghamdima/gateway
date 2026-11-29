# Plan: the catalog foundation (SPEC B1)

Status: **built 2026-11-28**: stages 1 to 4 on staging.

What it is for: every catalog feature after it (the model page C1, routing across providers C5, the catalog list) reads one record per model and one list of the endpoints that serve it. Built now so those features add rows and screens, not new structure.

## What the gateway already does (gateway first)

- **Which providers serve a model**: `ModelCatalog.GetProvidersForModel` (`framework/modelcatalog/models.go`) matches by base model name across providers, with the OpenRouter, Vertex, Groq and Bedrock cross-provider cases.
- **Serving one model from several providers**: `GovernancePlugin.LoadBalanceProvider` (`plugins/governance/main.go`) picks a weighted provider among those the request may reach and falls back to the next. Routing across providers (C5) configures this; it is not rebuilt.
- **Which models a provider key serves**: the key's `models` allowlist (`core/schemas/account.go`, `Key.Models`). Not used for publication: a model off every key's list is also dropped from `/api/models/details`, so new models could no longer be found, and `unfiltered=true` adds the whole datasheet (hundreds of models the account may not serve).
- **Refusing what we do not offer**: the credits plugin (ours) already refuses a request it cannot price, and reads staff settings from the control plane database every 30 seconds, refusing while it cannot (`plugins/credits/rates.go`).
- **What it does not have**: a display name, description, modalities, release date or price unit for a model served by its own provider (checked in stage 1 of `plans/model-page.md`), and any notion of a model being published.

## Decisions

| Decision                                                | Chosen                                                                                                                                                                                                          | Why                                                                                                                                                         |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A new model the gateway lists, before staff describe it | **Hidden until a staff member publishes it** (owner, 2026-11-28)                                                                                                                                                | The catalog shows only models staff have reviewed                                                                                                           |
| What "hidden" means                                     | **Not usable, not only unlisted**                                                                                                                                                                               | The gateway prices a model from its datasheet without a price of ours, so a model only left out of the list would still answer to anyone who knows its name |
| How it is enforced                                      | **The credits plugin reads the published (provider, model) pairs** from the control plane database, as it reads the exchange rate, and refuses any other; while it cannot read them it refuses, as for the rate | Fail-closed by default, no push to keep in step, and the keys stay open so new models are still found                                                       |
| Models already on offer when this ships                 | **Published by the migration**: every model with a provider-wide price of ours in force, which is what `/api/v1/models` offers today                                                                            | Nothing a customer uses disappears, not even between two deploys                                                                                            |
| A provider key on an endpoint                           | **Not in B1**                                                                                                                                                                                                   | The plugin decides per (provider, model); an endpoint per key comes with regions and tiers (stage 6 of `plans/model-page.md`), designed then                |
| Public model id                                         | Unchanged (`provider/model` today, which for a first-party provider is also the maker's id). A record holds its own id, so a model served by another provider later keeps the maker's id (`meta-llama/...`)     | No customer request changes                                                                                                                                 |

## Stages

### 1. Tables and migration (S)

- `catalog_model`: the canonical id, maker, display name, description, input and output modalities, release date, price unit (tokens, characters, seconds, items), status (`draft`, `published`, `hidden`), timestamps. Checks against typos on every bounded field.
- `catalog_model_endpoint`: which gateway (provider, model name) pairs serve a catalog model. One row per model today; built for several.
- `catalog_model_change`: append-only history (who, when, before, after), as every staff-edited table.
- Migration with its down script; it publishes every model with a provider-wide price of ours in force, one endpoint each.

Verified when: the migration applies on a fresh and an existing database; the tables refuse a value outside their checks (tests).

### 2. Publication enforced in the gateway (M)

- The credits plugin loads the published pairs every 30 seconds and refuses a request for any other (`credits_model_not_offered`), and refuses every billable request until its first load, as it does for the rate.
- A model the gateway lists that has no record gets a `draft` record (the "new models" list in the admin), by the existing per-minute job (`/api/internal/model-prices`).
- `/api/v1/models` lists published models only.

Verified when: on staging, a draft model is refused and absent from `/api/v1/models`, publishing it makes it answer within 30 seconds, hiding it refuses it again.

### 3. Admin page (M)

`/admin/catalog`: new models to review, published and hidden models, each with its record form and history. Permission `catalog` for staff roles.

Verified when: staff can describe, publish and hide a model in a browser; each change is in its history.

### 4. Public API reads the record (S)

`/api/v1/models` and the gateway-facing details take name, description, modalities, release date and price unit from the record, the gateway's value where the record leaves one empty (CAT-10).

Verified when: the API suite covers both; staging returns the record's values.

## Always / Never

- Always: one owner per value; every staff edit audited; nothing a customer uses today disappears.
- Never in B1: the model page (C1), routing configuration across providers (C5), the catalog list screen.
