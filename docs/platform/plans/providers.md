# Provider pages (SPEC C10)

Owner, 2026-11-29: a providers page beside the models page, as OpenRouter's `/providers`, with a logo per provider, and one model offered by several providers.

## What OpenRouter shows (read in a browser, 2026-11-29)

- **List** (`/providers`, 97 providers): a card per provider with its logo, modality icons, model count, badges for training ("Trains on prompts" / "No training"), retention ("Zero retention", "N days retention", "Retains prompts") and BYOK, then headquarters, daily and monthly tokens and a terms of service link. A table view has the columns provider, trains, retention, BYOK, provisional, headquarters, terms, privacy, daily tokens, monthly tokens and models. Filters: training, retention, policies (has terms, has privacy policy), access (supports BYOK, moderation required) and headquarters. There is also a search and a Compare button.
- **Provider page** (`/provider/deepinfra`): the logo, the name, a terms link, the model count, a chart of tokens processed by day, and its models, each with author, date, context and prices.
- **BYOK badge:** a flag per provider on the platform's side (77 of 97 say yes; Particle AI says no). The docs never say in words who decides it.

## Decisions (owner, 2026-11-29)

| Decision                     | Chosen                                                                                                                                                                     | Why                                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Where logos live             | In the database, uploaded by staff on the provider's admin page                                                                                                            | File storage holds placeholder values on staging; no outside service is needed |
| What the pages show          | All of OpenRouter's list (cards and table), its filters, and a page per provider; Compare is left out                                                                      | Owner's choice                                                                 |
| Training and retention       | From the per-key record that the data policy already uses (`provider_endpoint`), the worst case over the provider's live keys; a live key with no record counts as unknown | One source of truth                                                            |
| Which providers are listed   | Those with at least one published model                                                                                                                                    | A provider with nothing published is not offered                               |
| BYOK flag                    | Stored on the profile now; shown publicly only once C7 ships                                                                                                               | The page must not advertise what we cannot do                                  |
| Moderation and "provisional" | Left out                                                                                                                                                                   | They describe OpenRouter's own arrangements, which we do not have              |

## Stages

1. **Profile and logo.** `catalog_provider` (keyed by the gateway's provider name, made on staff's first save: display name, description, headquarters as a country code, https terms and privacy links, accepts BYOK) with an append-only change table, and `catalog_provider_logo` (the bytes, kept out of list queries; PNG, WebP or SVG up to 200 KB, the type taken from the bytes, never from the client). Staff edit both on the admin providers page; audited.
2. **One model, several providers.** On a model's admin page, staff attach another provider's model to it and detach it again (it goes back to its own draft); each change is recorded in both models' history. Routing between them is C5: today a request names its provider (`provider/model`).
3. **Public API.** `GET /api/catalog/providers`, `GET /api/catalog/providers/:id` and `GET /api/catalog/providers/:id/logo` (fixed content type, `nosniff`, a sandboxing content security policy, cached by the logo's hash). Built from what the catalog list uses, so hidden and draft models never show; tokens only when traffic is public.
4. **Web.** `/providers` (cards and table, search, filters), `/providers/[id]`, a link beside Models in the menu, and provider names on the model page linked to their pages, with logos.

## Not in this piece

- Compare (owner); the BYOK badge (C7); the downgrade rule for extra workspaces (waiting on the owner).

## Progress

| Stage | Status                                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | done 2026-11-29 (migration 0065, `catalog/providers.ts`, `catalog/logo.ts`, admin `providers/profiles.tsx`)                                    |
| 2     | done 2026-11-29 (`attachCatalogEndpoint`, `detachCatalogEndpoint`; `/v1/models` lists a model once, at the price of the provider its id names) |
| 3     | done 2026-11-29 (`catalog/router.ts`; tests in `catalog/test/providers.test.ts`)                                                               |
| 4     | done 2026-11-29 (`/providers`, `/providers/[id]`, header and footer links, the model page's provider names linked with logos)                  |
