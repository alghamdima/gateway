# Provider integration (ADR 0021)

Owner, 2026-11-29: adding providers is the heart of the product; build it as the operator's main tool, with no duplication and no tangles. Design and evidence: `adr/0021-provider-integration.md`.

## Always / Never

- **Always**: the engine says what a provider needs; prices stay in `model_price` and go out through the one push; every staff change is audited with before and after; each slice is proven on staging (and with the gateway binary for anything that charges).
- **Never**: a list of providers or of a provider's fields in TypeScript; a secret in the audit log or in a response; `allow_private_network` offered to staff; a copy of the docs' capability matrix.

## Steps

Each step ends green (lint, types, the API suite with the binary, the Go baseline for engine steps) and is committed on its own.

### 0. Two refactors with no change in behaviour

- **0a. One shared gateway fake** (`@workspace/gateway-client/testing`): every function refuses unless supplied. The seven inline fakes use it. _Proven by_: the API suite, same count.
- **0b. The `providers` module**: move accounts, keys and data terms from `modules/admin/providers`, and the profile and logo from `modules/catalog/providers.ts` (the public pages stay in `catalog`), into `modules/providers` with an index; `data-policy` and the admin router import the index. Fix the audit target of `POST /providers/accounts` (it records no name today). _Proven by_: the API suite, same count; the admin providers page on staging unchanged.

### 1. The engine says what a provider needs

- Embed `config.schema.json`; `GET /api/provider-kinds` (the key schema per provider with references resolved, the secret fields found from the engine's own masking, the base types and request types of a custom provider); the schema-and-structs test; remove `api_version` from the Azure key schema; refuse a custom name that normalises to another provider; names at most 50 characters. `MODIFICATIONS.md`, the Go baseline.
- _Proven by_: Go tests (every built-in provider has a kind; `client_secret` is secret and `region` is not; no schema keyword the form cannot draw; the drift test); with the rebuilt binary, an Ollama key created, read back, and updated with its masked value sent back unchanged; a call on staging.

### 2. Add any built-in provider, with the right key form

- Client: `listProviderKinds`, key create and update carrying a kind's config, the key's status and message.
- API: the kinds route for staff; a key's blocks checked against the kind by shape (names and types, never a reference to the gateway's own secrets) before the engine is called, the engine judging required fields and the rules between fields; the audit entry is the key before and after as the engine showed it, with the kind's secret fields blanked at any depth.
- Web: a picker of providers (search, already-added marked); the key form drawn from the kind; the engine's verdict shown on save; rename, rotate, model list and weight on a key.
- _Proven by_: API tests with the shared fake; with the binary, a key for a provider needing a config block (Ollama's `url`, no real account needed) is created and listed; on staging in a browser, on a phone and a desktop, the picker and one throwaway provider created and deleted.

### 3. A custom (OpenAI-compatible) provider, to a charged request

- Base type from the engine's list, address, the two streaming switches; the permanent-name notice. Request types stay the engine's default (all) and keyless providers are not offered (ADR 0021, decisions 2 and 3).
- A custom model's definition (mode, context, most output, modalities): the engine's custom datasheet row is where it lives; staff form on the provider's card, written through and read back, audited before and after; removed with the provider. The price check reports a priced model with no datasheet row.
- _Proven by_: an end-to-end test with the binary and a fake OpenAI-compatible upstream, through the control plane's own functions: add the provider and its key, define, price, publish, request, charge, settle; a second sync keeps the row; deleting the provider removes its definitions.

### 4. One page per provider, with readiness

- `/admin/providers/[name]`: state and what is missing (key, data terms, definitions, prices, published, profile), each with its link; keys, data terms and profile on the page; delete with its consequences. The list page shows each provider's state. The price form and filter choose a provider from the list instead of free text.
- _Proven by_: API tests for readiness; the design audit (phone light and dark, desktop); screenshots to the owner.

## Not in this work

- Editing network settings (timeouts, retries, headers, proxy), OAuth keys and workload identity beyond showing their fields; routing between providers (C5).

## Progress

| Step | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0a   | done 2026-11-29: `@workspace/gateway-client/testing`; eight inline fakes slimmed (359 lines out, 111 in); 1105 tests as before                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 0b   | done 2026-11-30: `modules/providers` (accounts, terms, profile, logo, admin router, index); `catalog` keeps the public pages; `data-policy` reads the index; creating a provider is audited under its name; 1105 tests as before                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 1    | done 2026-11-30 in the engine: `GET /api/provider-kinds` (38 providers, 8 custom bases, 64 request types), the embedded schema, the name rule on every creation path, `azure_key_config.api_version` out of the schema. Go tests and the baseline pass; on the rebuilt binary an Ollama key was created, read and updated with its mask sent back (the stored secret was kept), and the engine answered with the key's check at once. Staging gets it with the next gateway deploy (step 2).                                                                                                                                                                                                                                                |
| 2    | done 2026-11-30, on staging: the client and API (providers.e2e against the real gateway: kinds read, a key with a block taken and checked, an untouched secret kept alone and inside a block, a rotated value replaced, a reference never passed on), the picker and the schema-drawn key form (browser run on phone light, phone dark and desktop: ollama and azure added from the list, a key saved, edited and its check shown, the gateway's own refusal shown, both deleted). The audit entries on staging hold no secret and name the provider. Found and fixed on the way: a staff-typed `env.` value was resolved from the gateway's own environment; the first tap after a drawer closed was lost; a long form ran off the screen. |
| 3    | done 2026-11-30, on staging: custom-provider.e2e against the real gateway and its credits plugin, through the control plane's functions (refused as unpriced with a price and no definition, and the price check says so; defined, then listed, held, charged and settled; a second sync keeps the row; redefined and undefined; added with its stream switches and deleted with its definitions). In a browser on phone light, phone dark and desktop: a provider of our own added (protocol, address, stream switches), a name the catalog would misfile refused in the gateway's words, a model defined by name, read back and edited, the provider deleted.                                                                             |
| 4    | not started                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
