# AGENTS.md

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root — prefer `apps/web/node_modules/next/dist/docs/` or the workspace hoist) before writing any Next.js code. Heed deprecation notices.

This block is written for Next.js 16.4. Verify patterns against bundled docs when upgrading.

<!-- END:nextjs-agent-rules -->

Guide for AI agents working on the Lemru monorepo.

**Start here:** `docs/platform/STATE.md` says what the product is, where everything lives, what is done, what is next and what waits on the owner. Read it before anything else, and update it when you finish a piece of work, so the next agent does not have to read the whole repository.

## Agent rules

**DO:**

- Read existing files before editing; understand imports and structure first
- Keep diffs minimal and scoped to the request
- Use `pnpm --filter <pkg>` for package-specific commands
- Use `pnpm with-env` for commands needing environment variables
- Add dependencies via `pnpm add -F <pkg>` in the appropriate package
- Follow existing code style, naming, and file layout
- Use explicit types; prefer `interface` over `type` for objects
- Use Zod for validation
- Check `packages/*` for shared helpers before duplicating logic
- Import from package entry points (`@workspace/ui-web`, not deep paths)

**Gateway first:** `apps/gateway` (Bifrost) is the engine; TurboStarter is the SaaS shell around it. Before writing any gateway, money, usage, limit, logging or provider logic:

1. Search `apps/gateway` (core, framework, plugins, transports) for an existing feature and read it.
2. State what you found, with file paths, or that you found nothing and where you looked.
3. Use or configure it. Write our own code only for what it does not do, and say why.

Findings from reviews or subagents are claims: verify them in the code before building on them.

**One product:** the gateway and the control plane are one product. A product-level change (a language added or removed, the brand, a feature taken out) is made in both in the same piece of work, so no difference is left between them.

**Our own product (owner, 2026-11-25):** we do not stay dependent on the gateway's upstream; the owner's team develops the whole product, and `apps/gateway` is edited directly. Every change to a file that came from upstream is listed in `apps/gateway/MODIFICATIONS.md` (the Apache licence requires it); `LICENSE`, `THIRD_PARTY_NOTICES.md` and `UPSTREAM` stay. One frontend only: `apps/web` (customer dashboard and admin); the gateway's own UI is being removed (`docs/platform/PLAN.md`, "Gateway UI removal"). The repo keeps only what the product needs: a folder that nothing builds, runs or tests is deleted.

**Switched off is not removed (owner, 2026-11-26):** the credits plugin charges text (chat, responses, text completions, embeddings) image generation and edits, text to speech, speech to text, rerank, batches and video generation (since 2026-12-01, `plugins/credits/images.go`, `speech.go`, `transcription.go`, `rerank.go`, `batch.go`, `video.go`) and refuses every other request type with a 403 (`classify` in `apps/gateway/plugins/credits/plugin.go`), because their cost cannot be bounded before the call yet. The speech, transcription and image streams, image variations, video edits and remixes, realtime and files are part of the product and will be switched on one by one. Their code, routes, schemas and tests in the engine stay: do not delete them as unused. The features taken out for good are listed in `apps/gateway/MODIFICATIONS.md` ("Features outside the product").

**Removing leaves no trace (owner, 2026-11-28):** a removal or cleanup, in the engine or the control plane, is done only when all of this is: (1) every name it goes by is mapped first (files, types, routes, tables, config keys, context keys, headers); (2) its own files are deleted, and its wiring in shared files (routes, store interface and implementation, the `config.json` section and `transports/config.schema.json`, public route lists in the auth middleware); (3) its migrations are removed so a new database never creates it, older migrations no longer name it, and a new migration drops its tables and columns from existing databases; (4) its tests are deleted, with the mock methods, fixtures and cleanup lines other tests kept for it, and a test that covered something still alive is pointed at what remains; (5) leftovers are swept with tools, not by eye: files and folders by name, empty folders, Go files with no declarations, `deadcode ./bifrost-http`, `staticcheck -checks U1000` per module, packages the server binary does not link, unused lines in `go.work`, `go.mod` and `go.sum`, comments and docs that still name it; (6) it is recorded in `apps/gateway/MODIFICATIONS.md`, the test baseline is pruned (`apps/gateway/scripts/prune-baseline.py`) and `docs/platform/STATE.md` is updated; (7) it is proven: tests of every module touched, the API suite with a fresh gateway binary, and on staging the removed routes answer 404, the tables are gone, and a request and the jobs still work.

**Learn from LiteLLM:** when fixing a weakness in the gateway, look first at how LiteLLM (github.com/BerriAI/litellm) solved it. Take the idea, not the code, and never from its `enterprise/` directory, which is under a commercial licence.

**Modular monolith:** follow the project's shape. A feature is a module with its own folder and a narrow surface: `packages/api/src/modules/<feature>` (router, logic, tests), `apps/web/src/modules/<feature>` (UI), schema in `packages/db/src/schema`, and in the gateway a plugin under `apps/gateway/plugins/<name>`. No feature reaches into another module's internals.

**DON'T:**

- Commit, push, or modify git state unless explicitly asked
- Run destructive commands (`reset --hard`, force-push) without permission
- Invent ad-hoc scripts; use repo commands from the table below
- Reformat unrelated code or make drive-by changes
- Delete or rewrite unrelated code
- Use `any` or unsafe type casts
- Use enums (prefer maps/objects)
- Use classes (prefer functions)

## Where to look first

| Task                  | Start here                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Where things stand    | `docs/platform/STATE.md`, then `PLAN.md` and `adr/`                                                                       |
| What to build next    | `docs/platform/SPEC.md` (features, status, done-when, build order, open decisions)                                        |
| A product feature     | `packages/api/src/modules/<feature>` (keys, management-keys, credits, activity, data-policy, pricing, reconciliation, v1) |
| Admin (staff) feature | `packages/api/src/modules/admin/<feature>` and `apps/web/src/modules/admin/<feature>`                                     |
| Access of staff roles | `packages/api/src/modules/admin/access.ts` (a route with no rule is refused)                                              |
| An upstream provider  | `packages/api/src/modules/providers` (accounts, keys, data terms, profile; ADR 0021), read through its index              |
| Talking to the engine | `packages/gateway-client/src/client.ts`                                                                                   |
| Engine behaviour      | `apps/gateway` (core, framework, transports, plugins/credits)                                                             |
| Auth logic            | `packages/auth/` → then app-specific usage                                                                                |
| Database schema       | `packages/db/src/schema/`                                                                                                 |
| UI components         | `packages/ui/web/`                                                                                                        |
| Payments              | `packages/billing/{shared,web}/`, top-ups in `modules/credits`                                                            |
| Translations          | `packages/i18n/src/translations/` (English only for now)                                                                  |
| Email templates       | `packages/email/src/templates/`                                                                                           |
| Web pages             | `apps/web/src/app/[locale]/`                                                                                              |

## Project structure

```
apps/
  web/         Next.js App Router (src/app/[locale]/{(marketing),auth,dashboard,admin}). The only frontend
  gateway/     The engine, in Go (ours; started from Bifrost, see apps/gateway/MODIFICATIONS.md). Not a pnpm
               package: own Go modules (go.work), no UI. Read apps/gateway/AGENTS.md before editing it

packages/
  api/         @workspace/api       Hono modules: the product's features, admin, auth, billing, organization
  gateway-client/  @workspace/gateway-client   TypeScript client for the engine's management API
  auth/        @workspace/auth      Better Auth server + web client (src/client/web.ts), staff roles
  billing/     @workspace/billing   Shared + web (Stripe; the Saudi gateway will be a provider module beside it)
  db/          @workspace/db        Drizzle schema, migrations, scripts
  email/       @workspace/email     React Email templates + providers
  i18n/        @workspace/i18n      Translations + server/client utils
  shared/      @workspace/shared    Constants, schema, logger, hooks, utils
  storage/     @workspace/storage   S3 storage providers
  cms/         @workspace/cms       MDX content (legal)
  analytics/   @workspace/analytics[-web]   PostHog only
  monitoring/  @workspace/monitoring[-web]
  ui/          @workspace/ui[-web]

tooling/       oxfmt, oxlint, typescript, vitest, github, scripts
```

## Commands

| Task               | Command                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Install deps       | `pnpm install`                                                                                                              |
| Dev (all/specific) | `pnpm dev` / `pnpm --filter <app> dev`                                                                                      |
| Build              | `pnpm build` / `pnpm --filter <app> build`                                                                                  |
| Lint/Format        | `pnpm lint` / `pnpm format`                                                                                                 |
| Fix lint/format    | `pnpm lint:fix` / `pnpm format:fix`                                                                                         |
| Test               | `pnpm test`                                                                                                                 |
| Clean              | `pnpm clean`                                                                                                                |
| Gateway            | `pnpm gateway:up` (Docker build + run, `localhost:8080`)                                                                    |
| Gateway build/test | `pnpm gateway:build` (image) / `gateway:test` (Go, native)                                                                  |
| Gateway dev/verify | `pnpm gateway:dev` (from source) / `gateway:verify` (rename)                                                                |
| Checks before push | `node --run format && node --run lint && node --run typecheck`, then the tests and the web build (`docs/platform/STATE.md`) |
| Services           | `pnpm services:setup` / `services:start` / `services:stop`                                                                  |
| DB migrate         | `pnpm with-env pnpm -F @workspace/db db:migrate`                                                                            |
| DB generate        | `pnpm with-env pnpm -F @workspace/db db:generate`                                                                           |
| DB studio          | `pnpm with-env pnpm -F @workspace/db db:studio`                                                                             |

Environment: create `.env.local` at repo root with `DATABASE_URL`, `PRODUCT_NAME`, `URL`, `DEFAULT_LOCALE`.

## How every piece of work is done (owner, 2026-12-03)

Every change or addition, a new feature or a request to check something, goes through the same steps, and none is skipped for a small change:

1. **Check** what exists in the code first, and say what you found.
2. **Build or fix**; a fix starts with a test that fails without it.
3. **Independent review** by an agent that did not write it, asked how the change can fail or allow more than it should; a security review as well for money, permissions and keys.
4. **Correct** what the review finds, and review again when the correction is not trivial.
5. **Deploy** to staging.
6. **Live test** on staging: a real request or a real screen, not the test suite.
7. **Report** to the owner, saying what was verified live and what was not.

A feature OpenRouter has is built as its docs state it (`docs/platform/research/openrouter/`), with nothing added of our own; where its docs are silent, take the plain safe default and tell the owner in one line. Tests create their own `test_*` database: `DATABASE_URL` in `.env.local` on the server is staging's, and a test that writes to it is a bug.

## Before you push (lessons from 2026-11-27)

- Run the API tests **with the gateway binary**, or the end-to-end tests are skipped and breaks hide (it happened: `keys.e2e` expected USD after the SAR ledger). Build it with `(cd apps/gateway/transports && go build -o <scratch>/gateway-e2e ./bifrost-http)` (Go 1.27.4 toolchain), then `GATEWAY_E2E_BINARY=<scratch>/gateway-e2e env -u SKIP_ENV_VALIDATION pnpm with-env pnpm -F @workspace/api exec vitest run`: expect 0 skipped.
- `providers.e2e` and `custom-provider.e2e` reach outside: the gateway resolves the address of a provider of our own (`https://example.com`) before it saves it, and tries a new key against its provider (Cloudflare, Databricks) at once. They need public DNS and an outbound connection.
- Money changes start by reading `.agents/rules/billing.md` (the money rules and the files they cover), and also run the credits plugin tests with the binary and the race detector: `cd apps/gateway/plugins/credits && CREDITS_TEST_DATABASE_URL=... CREDITS_E2E_BINARY=<scratch>/gateway-e2e go test -count=1 -race ./...`, and `bash apps/gateway/scripts/test.sh <module>` for every Go module touched.
- Database work follows the skills in `.agents/skills/` (`postgresql-table-design`, `drizzle-best-practices`, `supabase-postgres-best-practices`, `database-designer`) and the repo's conventions: micro-SAR `bigint`, named checks with "ceiling against a typo" constants, append-only ledger and change tables, a down script per migration, migrations generated with the repo command.
- Money is in **SAR** (micro-SAR in the ledger, ADR 0017); provider costs are USD, converted once per attempt at the effective rate (official rate x bank spread, both admin settings), stored on every entry. Revenue is the top-up fee only; requests have no markup.
- No business value is hard-coded (SPEC rule 6): anything staff may change lives in admin, in the database, audited with before and after.
- Postgres stops when a cloud container restarts: `service postgresql start` before the database tests.

## After a deploy (operations nobody may forget)

- Admin, model prices: nothing to press. A new model is priced by the every-minute job, and a provider's price change is applied by the daily job, which emails the staff named at `/admin/notification-defaults` (ADR 0018, amendment 2026-12-02); a rate the provider does not send (a video model's per-second rate) is kept and named in that email, for staff to derive again. **Import current prices** stays as a manual repair.
- Deploy order when the catalog, workspaces or members change (B1, B2, C2): apply the database migrations **before** the gateway, since the credits plugin refuses every request while it cannot read `catalog_model_endpoint`, `api_key.workspace_id`, `workspace_budget`, `api_key.created_by`, `account_plan`, `catalog_settings`'s free-model columns, `catalog_model_endpoint`'s image token columns (`image_output_tokens_max`, `_low`, `_medium`, `image_input_tokens_max`) speech figures (`speech_output_tokens_per_1k_chars`, `speech_seconds_per_1k_chars`), transcription figures (`transcription_audio_tokens_per_minute`, `transcription_output_tokens_per_minute`) and `catalog_settings.transcription_min_bytes_per_second`, the batch holds and settings (`credit_reservation.batch_request_id`, `catalog_settings.batch_hold_hours`, `batch_max_requests`, `video_hold_hours`, `catalog_model_endpoint.video_durations`, `video_sizes`; C8, with their grants), `budget_policy_assignment` and what a budget policy's hold reads (`budget_policy`, `workspace_member`, `api_key.id`, the function `budget_policies_of_key`; migration `0093`), `free_request_day` with its minute's count (`minute_start`, `minute_requests`) and `catalog_settings.free_requests_per_minute` (migration `0096`, 2026-12-04: without them every free request is refused), or the rate limits (`plan`'s three limit columns, `organization_rate_limit`, `rate_limit_usage`; ADR 0022). New models wait in `/admin/catalog` as drafts until staff publish them.
- Budget policies (guardrails, migration `0093`): apply the database migration **before** the gateway: the credits plugin refuses every request while it cannot read `budget_policy_assignment` (it asks, in its one read of a key, whether a budget policy applies), and a hold under a policy reads `budget_policy`, `workspace_member`, `api_key.id` and the function `budget_policies_of_key`. Then the gateway, then the web app. No job and no timer: a policy is in force for the next request. To take the feature out, deploy the earlier gateway first, then run `packages/db/migrations/down/0093_budget_policies.sql`.
- Access policies (guardrails stage 1, migration `0092`): deploy in this order: the database migration, then the gateway image rebuilt from this version (its governance plugin answers a guardrail's refusal and lets a key read back work at an excluded provider; the gateway reads no new table), then the web app. Making a key and every push of the data policy read `access_policy_assignment`, so the web app never runs before the migration; a key narrowed before the new gateway runs is still refused, only under the data policy's name. The existing `/api/internal/data-policy` job also finishes access policy pushes; no new timer. Guardrails are a plan feature (Business and Enterprise as migrated; staff change it at `/admin/plans`). To take the feature out, follow the steps at the top of `packages/db/migrations/down/0092_access_policies.sql`.
- Migration 0095 (the ledger closes when an account is deleted) goes in **before** the app that comes with it: that app no longer refuses to delete an account with credit left, and without the trigger the deletion would leave its ledger entries open.
- Schedule the internal jobs (`sh deploy/systemd/install.sh` installs every timer from the checkout; a new job gets its timer there): `/api/internal/model-prices` every minute (prices each new model, pushes prices to the gateway, repairs drift, and makes a draft catalog record for each model the gateway newly lists), `/api/internal/model-price-suggestions` daily (applies what the providers changed in their prices when models.dev agrees, and tells staff; the control plane needs an outbound connection to `https://models.dev`, or nothing is applied and staff are told so), `/api/internal/credit-expiry` hourly, `/api/internal/key-lifetime` hourly (finishes key expiry cuts after the maximum key lifetime is shortened), `/api/internal/batch-retention` hourly (deletes at the provider what batches past their keep period left there; C8), `/api/internal/endpoint-stats` every 5 minutes (copies each endpoint's hours from the gateway's log into the catalog's statistics), `/api/internal/workspace-teams` every minute (makes each workspace's gateway team and moves keys still under the organization's customer into it; B2), `/api/internal/leaver-keys` every minute (disables in the gateway the keys of members who left their organization; C2), `/api/internal/low-balance` hourly, `/api/internal/model-alerts` hourly (a model in recent use scheduled to be retired, and new models), `/api/internal/price-drops` daily (the digest of price drops), `/api/internal/spend-alerts` every five minutes (budgets and key limits reaching a share of themselves), `/api/internal/provider-alerts` every five minutes (tells staff about our limits and refusals with providers; name the staff at `/admin/notification-defaults` after a deploy, or no one is emailed), and the existing reconciliation job daily. `URL` must name the site's public address: the jobs call the app on localhost, and links in their emails come from it.
- **Removing the member budget (2026-12-04, migration `0099`): the gateway FIRST, then the web app, then the migration LAST.** The opposite of every other deploy. A gateway from before this change reads `member_budget` in the statement every hold starts with; if `0099` drops the table while that gateway still runs, it refuses every paid request (503) until it is replaced. Nothing in the migration can check which gateway is running. The new gateway works with the table still there. The web app from before reads the table too (the member's profile, `/api/v1/key`, the spend alerts job), so it is replaced before the migration runs.
- OpenRouter alignment, group B (2026-12-04): migrations `0096` to `0098` go before the gateway, and the web app straight after `0097`: until then the old one refuses every workspace budget save and fails a save at `/admin/plans`, since it still writes the plan feature `0097` removed. `0098` gives Free five workspaces only where it still held 1.
- Image models (C8): before publishing an image model the provider prices by tokens (OpenAI's gpt-image models), staff set its most tokens per image on the admin model page, for low, medium and any other quality (measured on staging 2026-12-01 at 3840x2160: low up to 1,559, medium up to 3,336, high, xhigh and max up to 13,342); until then its images are refused and it is not listed on `/api/v1/models`.
- Image edits (C8): a model that prices input images by tokens needs the most tokens of one reference image (admin model page, measured on staging 2026-12-01: up to 1,508 at 4K for gpt-image-2, 2.5 and 2.6; set to 2,500), or its edits are refused.
- Batches (C8, `docs/platform/plans/batches.md`): a model is batched only at an explicit batch rate (`input_cost_per_token_batches`, from **Import current prices**); every provider key the control plane writes may run batches (`use_for_batch_api`), and a key added before 2026-12-01 is saved once on the admin providers page to take it. The hourly `/api/internal/batch-retention` job deletes at the provider the prompts and results of batches past `catalog_settings.batch_keep_days`.
- Video models (C8, `docs/platform/plans/videos.md`): before publishing a video model, staff set its durations and sizes on the admin model page (the provider's documented options, only sizes its price row covers; the first of each is the default); until then its videos are refused and it is not on `/api/v1/videos/models`. Videos are made by Gemini Omni (`core/providers/gemini/omnivideo.go`; OpenAI's and Veo's video APIs are shut). A model that bills video by tokens (Omni) also needs, in its price, the per-second rate of each resolution it is offered at, for the hold: Google's tokens a second times its video token rate (720p: 5,792 x 12 USD/M = 0.069504).
- Speech models (C8): a model priced per character needs nothing. A model the provider prices by its output audio is held for the model's most output where the price list knows it (Gemini's TTS models: 16,384 tokens), and needs nothing either; one whose most output is not known needs staff's most output per 1,000 characters on the admin model page, from measured speech, and until then its speech is refused. A model that reports no usage outside a stream (OpenAI's gpt-4o-mini-tts) stays hidden: its answers would be charged the most.
- Transcription models (C8): a model priced by the second of audio needs nothing per model; the fewest bytes a second of audio can take (catalog settings, 750 by default) bounds every file. Before publishing one the provider prices by tokens, staff set its most tokens per minute of audio on the admin model page.
- Stripe webhook: send `checkout.session.completed`, `charge.refunded`, `refund.updated` and `refund.failed`; set `STRIPE_*` (live) and, for test mode, `STRIPE_TEST_*` secrets; confirm the Stripe account accepts SAR.
- Legal terms must state the 365-day credit expiry and the 24-hour refund rule before launch.
- Open every admin screen once on the production build (pricing, payments, model prices, promo codes, an organization's fee card) and the customer credits page: none has been checked in a browser yet.

## Code conventions

- TypeScript: functional, declarative; no classes
- Naming: `isLoading`, `hasError`, `handleClick`
- File layout: exported component → subcomponents → helpers → types
- Error handling: guard clauses, early returns
- JSX: declarative, minimal curly braces
- Commits: Conventional Commits

## App-specific

**Web:** RSC by default; `use client` only when needed; `Suspense` for client components; `nuqs` for URL state; `@workspace/ui-web`. Next.js 16.4: `proxy.ts` (not middleware); error boundaries use `retry` (not `reset`); TypeScript 7 via project-local `tsc`; locale via `next/root-params` (`~/lib/i18n`).

## Troubleshooting

| Issue            | Fix                                          |
| ---------------- | -------------------------------------------- |
| Version mismatch | Check `package.json#packageManager`          |
| Services refused | `pnpm services:start`, verify Docker running |
| Env not loaded   | Create `.env` at root; use `pnpm with-env`   |
| Module issues    | `pnpm clean && pnpm install`                 |
