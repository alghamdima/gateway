# ADR 0021: Provider integration: the engine says what a provider needs, one module owns what we say about it

Status: **accepted** (owner, 2026-11-29). Plan: `plans/provider-integration.md`.

## Context

Adding an upstream provider is the heart of the product, and today it is the weakest part of the admin (owner, 2026-11-29).

What the code does today (verified in the code and on staging, 2026-11-29):

- **The engine supports 38 built-in providers** (`StandardProviders`, `apps/gateway/core/schemas/bifrost.go`) and custom providers on eight base types (`SupportedBaseProviders`). Nothing in its management API says which exist or what each needs: that knowledge is in Go and in `transports/config.schema.json`, which the binary does not carry.
- **The admin form is free text**: a provider name typed by hand, a key that is a name and a value. Ten providers need more than a value (Azure, Vertex, Bedrock, Bedrock Mantle, SageMaker, Databricks, Cloudflare, vLLM, Ollama, SGL) and cannot be added at all. A key cannot be renamed, rotated or limited to models.
- **A custom provider's base type is fixed to `openai`** in the web form, with no choice of request types and no keyless option.
- **A custom provider's models can never be charged.** Proved with the real gateway binary: the request is refused `credits_unpriced_model`; our price push reports success and no drift, and the request is still refused. The credits plugin needs a pricing row for the pair (`GetPricingEntryForModel`), and a custom provider has none in the datasheet.
- **A custom name can corrupt another provider's catalog.** `normalizeProvider` matches by substring: a custom provider named `zz-cohere-x` had its model row stored under `cohere` (proved with the binary). The engine accepts such names.
- **We have no provider registry.** A provider's name is free text in seven tables (`provider_endpoint`, `catalog_provider`, `catalog_model_endpoint`, `model_price`, `model_price_suggestion`, `model_price_push`, `organization_data_policy.allowed_providers`) and is typed by hand on three screens.
- **One provider is edited in five places**: keys, profile and data terms in three cards of one page, prices on another page, models on a third. Nothing says what is missing before a model can be served.
- **Module tangles**: the admin providers router reaches into the catalog module for profiles; the data-policy module reaches into the admin module for the key list. Seven test files each carry their own full fake of the gateway client.
- **Nested secrets would be logged.** The audit rule blanks only a top-level `value`; key configs nest secrets (`client_secret`, `secret_key`, `auth_credentials`).

## Decision

1. **The engine is the only source of what a provider is and needs.** A new management route, `GET /api/provider-kinds` (beside `/api/providers`, so no provider name can collide with it), answers: every built-in provider, and the base types a custom provider may use. For each provider: whether a key's value may be empty, the schema of the key blocks it accepts, and which of those fields are secret.
   - **The key schema** is the provider's own part of `config.schema.json` (now embedded in the binary), with references resolved: nested blocks, lists and choices stay as they are, because a flat field list cannot carry them. The OAuth and Anthropic workload-identity blocks are included only for the providers the engine's own rules accept them on (`ProviderSupportsOAuthKeyConfig`, `ProviderSupportsAnthropicWorkloadIdentity`). A Go test fails on a schema keyword the form does not draw, and on a difference between the schema and the Go key structs (one today: `azure_key_config.api_version`, removed from Go, still in the schema; fixed with this work).
   - **A field is secret when the engine masks it in its own answers.** The list is found by filling a key with marker values and running the same masking that serves `GET /api/providers/{provider}/keys`: no hand-kept list, and it cannot fall behind. (The Go type does not say it: a region or an address is a `SecretVar` too, and the engine shows those.)
   - **Required fields and cross-field rules stay the engine's.** Its handlers already refuse a key without them, with a message naming the field; the page shows that message. The control plane checks only the shape of what staff typed (the names and types the schema gives, at any depth), because that is what keeps a typed value a value and not an object the engine could read as a reference. It judges nothing else: no JSON Schema library, no second judge.
   - The control plane holds no list of providers and no per-provider form: it draws the form from the answer, so a provider the engine gains appears by itself.
2. **A capability matrix is not copied.** Which request types a provider serves is only in engine code. Each model's own mode (chat, embedding, image, speech) already says it, per model, in the datasheet. For a custom provider staff state the request types (`allowed_requests`), which the engine enforces.
3. **Custom providers are first-class.** Staff choose the base type from the engine's list, give the address, the request types, keyless or not, and the two streaming quirks. The engine refuses a custom name that `normalizeProvider` would file under another provider (fixed at the source, with a test), and names are at most 50 characters (the pricing table's column).
4. **A custom model gets a definition, and its price stays where prices are.** For a model the datasheet does not know, staff state what the datasheet would have said: its mode, context, the most it can output, its input and output modalities. That is pushed as the engine's custom datasheet row (`is_custom`), with no cost in it. Prices stay in `model_price` and go out through the one push (ADR 0018). Proved with the binary: the definition plus our price gives a listed, held, charged and settled request, and a second sync keeps the row. The price check reports `not_in_catalog` for a priced model with no row, so a price that charges nothing is never silent again.
5. **One module owns what we say about a provider**: `packages/api/src/modules/providers` (accounts and keys in the engine, data terms, the catalog profile and logo, custom model definitions, readiness). The admin router composes it; `data-policy`, `catalog` and `model-prices` read it through its index, never its files. The admin module keeps only access rules.
6. **One page per provider**, `/admin/providers/[name]`, with what is missing before its models can be served (readiness): a working key, data terms recorded, models defined, priced, published, a profile. The list page shows each provider's state. Prices and models stay on their own pages, opened filtered by the provider.
7. **A key is verified when it is saved.** The engine has no dry run: it saves the key, then lists the provider's models with it, and returns `list_models_failed` with the provider's message. The page shows that result at once and offers to remove the key. No dry-run route is added.
8. **Secrets**: the engine's list of secret fields drives both the form (password inputs, never shown again; an unchanged mask sent back keeps the stored secret) and the audit redaction, at any depth. `allow_private_network` is never offered: a staff-typed address is always checked by the engine as a public one. **A staff-typed value is never a reference**: the engine reads a value starting `env.` or `vault.` as one of its own environment variables or vault entries, which with a staff-chosen address would send a gateway secret outside. The control plane refuses those prefixes in every provider and key value (done for the key value on 2026-11-30, when it was found live), and does not show the schema's "can use env. prefix" hints.
9. **A provider's name is permanent and public.** Customers send `name/model`, and the engine refuses a change of base type. The form says so before saving. Deleting a provider shows what goes with it (keys, data terms) and what stays as history (prices, published models become unserved), and asks for the name to be typed.
10. **One shared fake of the gateway client** for tests (`@workspace/gateway-client/testing`): every function refuses unless a test supplies it. A change to the client no longer touches ten files.

## Consequences

- An engine change (ours, listed in `MODIFICATIONS.md`): the kinds route, the embedded schema, the name rule. New code goes in new files, so merges from upstream stay small.
- Editing a provider's network settings (timeouts, retries, headers, proxy) is not in this work: the engine's `PUT` replaces the whole block, so it needs its own read-change-write form. Defaults are kept.
- OAuth keys and workload identity are shown as the schema describes them but are not tested by us until a provider needs them.

## Alternatives refused

- **A list of providers and their fields in the control plane**: a second copy of what the engine knows, wrong the day the engine changes.
- **Building the field list from Go structs by reflection alone**: no descriptions and no "required"; the schema has both and is already what the engine's handlers mirror.
- **Putting prices in the custom datasheet row**: a second price path beside ADR 0018, and a price staff cannot see in our table.
