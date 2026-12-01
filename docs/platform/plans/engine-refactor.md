# Engine refactor: Go best practices, staged

Status: revised after the owner's review (2026-12-01). D1 to D4, D6 and D7 decided by the owner;
D5's defaults are confirmed at 4.1's pickup. Nothing below has started.

Execution order (D2): Phase 0, then Phase 4 (4.1 to 4.5) together with 3.1 and 3.2, then Phase 2
(five named files only), then 3.3 and 3.4. Phase 1 last and optional.

## Why, and why not a rewrite

The engine (`apps/gateway`) is 497,000 lines of Go in 13 workspace modules, with 929 test files and
a baseline of 10,802 passing tests (`docs/platform/gateway-baseline/results.tsv`). The comparison
with new-api (2026-12-01) and the Go skills found the same weaknesses:

- 47 files over 2,000 lines; the largest are `core/providers/anthropic/responses.go` (11,791),
  `framework/configstore/migrations.go` (11,489) and `core/bifrost.go` (9,946). Two agents edited
  `plugins/credits/plugin.go` at the same time on 2026-12-01: large, busy files make that routine.
- Old Go idioms: 4,621 `interface{}`, hand-written loops the standard library now covers.
- No lint configuration, so nothing stops a new instance of a fixed bug class.
- Bug classes found in review that a rule could prevent: an outside URL fetched without the SSRF
  guard (Gemini images, HuggingFace audio), a pooled object kept past its release (credits hold), a
  wrapped Go error sent to the client (Bedrock URL), a timing-based test that fails under load.

A rewrite from scratch would re-implement 20+ providers, streaming, the money path and the retry
engine, and would be correct only when it passes the tests the current code already passes. The
plan reaches the useful part of the same end state as small steps, each proven against the
baseline, with the engine shippable after every step (golang-refactoring: never change structure
and behaviour in the same step).

## Done before this plan (2026-12-01)

Fixes from the new-api comparison, already in `feat/ai-gateway`. They landed inside two video
commits whose titles do not name them (another agent committed the shared working tree):

| Fix                                                                                                                   | Commit   |
| --------------------------------------------------------------------------------------------------------------------- | -------- |
| Caller headers may not set `authorization`, `api-key`, `openai-organization`, `openai-project`, `x-amz-*`, `x-goog-*` | 03efb661 |
| Credits hold keeps the request's payloads, not the pooled request                                                     | 03efb661 |
| Wrapped network errors (URL, address, host) no longer sent to clients                                                 | ab1a9577 |
| Job-creating requests not retried or sent to a fallback after a timeout or 504                                        | ab1a9577 |
| Gemini image links and HuggingFace audio links fetched through the SSRF-guarded fetch                                 | ab1a9577 |
| Hold covers every turn of the gateway's tool search                                                                   | ab1a9577 |

Verified fixed elsewhere: a batch could be deleted before it was charged (free batch); fixed in
0839efc3, `deleteBatch` in `packages/api/src/modules/batches/batches.ts` answers 409 until the
ledger has the charge. Videos have no public delete route (`packages/api/src/modules/videos/router.ts`
serves only create, retrieve and content), so the same hole does not exist for videos.

## Target

- No new file over 2,000 lines; the five files named in Phase 2 split.
- Lint (D6) on every module, gating new code only (`new-from-rev`); CI fails on a new issue.
- One way to fetch an outside URL (`core/providers/utils/fetch.go`), one way to render an error to a
  client (`lib/errorsanitizer.go`), one retry and fallback policy type with table tests.
- Written rules (`apps/gateway/AGENTS.md`, `.agents/rules/billing.md`) so the next change follows them.
- The request path no slower than today (benchstat `~` on the core benchmarks).

## How a step is accepted (D4)

The owner approves phases, not PRs. Each step lands on `refactor/engine` (a branch off
`feat/ai-gateway`) when all of these pass, and its PR records the evidence:

1. `scripts/test.sh <module>` for every module touched, against the baseline.
2. For anything touching `core` or `plugins/credits`: the credits plugin tests with the database
   and a fresh binary (`CREDITS_TEST_DATABASE_URL=... CREDITS_E2E_BINARY=... go test -count=1 -race ./...`).
3. The API suite with a fresh binary (`GATEWAY_E2E_BINARY=... pnpm -F @workspace/api exec vitest run`, 0 skipped).
4. Lint, once D6 is approved.
5. An independent review by the advisor or a reviewer agent that did not write the step; a
   behavioural step also gets the golang-security and golang-safety pass.

At the end of each phase the owner gets a short Arabic summary: what changed, what was proven (the
commands and their results), and what is left. His approval of that summary merges the phase into
`feat/ai-gateway`.

## Phases

Each step is structural or behavioural, never both. Each step adds its `MODIFICATIONS.md` row (one
row per sweep, naming the directories) and prunes the baseline when tests are removed
(`scripts/prune-baseline.py`, rows sorted with `LC_ALL=C`); `STATE.md` is updated per phase.

### Phase 0: safety net and rules (no engine code changes)

Verified when: benchmarks and coverage recorded; rules approved; lint in CI if D6 is approved.

#### Step 0.1: lint configuration, new issues only (Size: S)

- Acceptance: `apps/gateway/.golangci.yml` with govet, staticcheck, errcheck, ineffassign, unused,
  bodyclose, noctx; `new-from-rev` set to the step's base commit, so only new code is gated; a CI
  job in `.github/workflows/gateway.yml`; a local command through Docker.
- Verification: `golangci-lint run ./...` in each module, zero new issues.
- Files: `apps/gateway/.golangci.yml`, `.github/workflows/gateway.yml`, `apps/gateway/AGENTS.md` (the command).
- Blocked by: none (D6 approved).

#### Step 0.2: benchmark and coverage baselines (Size: S)

- Acceptance: `apps/gateway/bench/baseline.txt` from the core request-path benchmarks (`-count=10`);
  coverage of the five Phase 2 files' packages, written to this plan's appendix.
- Verification: `go test -run '^$' -bench . -count=10 ./core/ > bench/baseline.txt`.
- Blocked by: none.

#### Step 0.3: written rules (Size: S)

- Acceptance: a "Go code" section in `apps/gateway/AGENTS.md` (modern idioms in new code, optional
  request fields are pointers with `omitempty`, no new file over 2,000 lines, outside URLs only
  through `fetch.go`, client errors only through the sanitizer, no pooled object kept past its
  release, no timing-based tests); `.agents/rules/billing.md` gathering the money invariants now
  spread over `AGENTS.md`, `STATE.md` and the ADRs, with the files whose change requires reading it.
- Verification: the owner approves the two texts (sent in Arabic summary with the English text).
- Blocked by: none.

#### Step 0.4: timing-based tests (Size: M)

- Acceptance: tests that assert on wall-clock sleeps listed (first:
  `TestListAllModelsIncludesEveryPageOfASlowLargeProvider`, which failed on 2026-12-01 under load on
  unchanged code); each rewritten to a controllable clock or a synchronisation point, one commit per package.
- Verification: each rewritten test passes `go test -count=20` on a loaded machine.
- Blocked by: none.

### Phase A: live money and security fixes (behavioural, one step each)

Phase 4's fixes and Phase 3's first two steps run here, before any split (D2). Each is its own
behavioural step with its own tests and review.

| Step | Fix                                                                                                                                                                                                                                                                                                                                       | Owner of the work            | Blocked by |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------- |
| 4.1  | Retry budget per provider set by staff in admin (control plane, gateway-client, gateway); a 429 on one key moves to the next key; `Retry-After` respected                                                                                                                                                                                 | refactor                     | D5         |
| 4.2  | Keys benched after a credential or quota failure and probed back (idea from new-api's channel auto-disable), from `plugins/providerlimits` data                                                                                                                                                                                           | refactor                     | D5, 4.1    |
| 4.3  | Anthropic cache writes (1.25x and 2x input) counted in the hold                                                                                                                                                                                                                                                                           | refactor                     | none       |
| 4.4  | A batch or video create's fallback cannot name its own hold: `credit_reservation.batch_request_id` has a unique index (migration 0087) and the fallback reuses the primary's request id, so `MarkJob` fails and the request is refused instead of falling back                                                                            | **batches and videos agent** | none       |
| 4.5  | A retried stream after a startup error that already settled the hold is charged                                                                                                                                                                                                                                                           | refactor                     | none       |
| 3.1  | Every URL taken from a request or an answer is fetched through `fetch.go`. A provider's own client calls only its own API (20 providers construct one; that is allowed). The step audits every `SetRequestURI`/`http.NewRequest` whose URL does not come from the provider's base URL, moves each to `fetch.go`, and adds a test per move | refactor                     | none       |
| 3.2  | Every error a client reads goes through `SanitizeBifrostErrorForClient`: an audit of the handlers, integrations and stream writers that marshal a `BifrostError` or its fields directly; each path moved with a test                                                                                                                      | refactor                     | none       |

Verified when: every row's tests pass under the acceptance gate above; the owner gets one Arabic
summary for the phase.

### Phase 2: split the five busiest files (structural, same package, no API change)

Verified when: the five files are split; baseline and benchstat unchanged.

Declarations move between files of the same package only: no exported name changes, no caller
changes, gopls-verified. One file per step, sequential:

| Step | File                                            | Lines  | Split into (by concern)                                                                                        |
| ---- | ----------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------- |
| 2.1  | `core/bifrost.go`                               | 9,946  | queue and workers, request entry points, retry loop, fallbacks, key selection, streams, plugin pipeline, pools |
| 2.2  | `plugins/credits/plugin.go`                     | ~1,000 | hold (PreHook), settle (PostHook); only if it is over 2,000 lines after Phase A                                |
| 2.3  | `transports/bifrost-http/handlers/inference.go` | 5,134  | one file per API family                                                                                        |
| 2.4  | `transports/bifrost-http/lib/config.go`         | 7,104  | load, merge, validate, providers, governance                                                                   |
| 2.5  | `core/providers/utils/utils.go`                 | 5,682  | headers, errors, request helpers, decoding (the most edited of the remaining files)                            |

The other 42 files over 2,000 lines are not split: the cost is high and the gain small. They are
split only if a later change has to restructure one anyway.

- Acceptance per step: no declaration changed, only moved; benchstat `~` for 2.1 and 2.5. Lint
  reports moved lines as new (it works by line): the step shows the move adds no issue by running
  the lint on the package with the filter off (`--new-from-rev=`) before and after the split and
  showing the same issues, or fixes the moved issues in a commit of its own first.
- Verification: the acceptance gate, plus `benchstat bench/baseline.txt new.txt`.
- Blocked by: Phase A.

### Phase 3 (rest): after the splits

| Step | Change                                                                                                                                                  | S/B           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 3.3  | Retry and fallback decision extracted from `executeRequestWithRetries` into a `retryPolicy` type with table tests (the same decisions as after Phase A) | S             |
| 3.4  | Pooled objects: an audit of every `sync.Pool` user for references kept past release; each finding fixed as its own behavioural step with a test         | B per finding |

- Blocked by: 2.1 (3.3 and 3.4 work in the split `core` files).

### Phase 1: modernisation (last and optional)

`go fix` modernizers touch thousands of lines with no customer-visible gain. Two ways to use them,
neither scheduled:

- On a file already being changed for another reason, in a separate structural commit before the change.
- Optionally, as module sweeps after everything above, if the owner asks for it.

Fixers allowed: `any`, `rangeint`, `minmax`, `slicescontains`, `slicessort`, `mapsloop`,
`stringscut`, `stringscutprefix`, `stringsseq`, `forvar`, `waitgroupgo`, `errorsastype`,
`reflecttypefor`, `testingcontext`, `plusbuild`. **Never `omitzero`** (it changes JSON output);
`stringsbuilder` and `newexpr` only by hand.

## Decision log

| Decision                                | Chosen option                                                                                                                                      | Why                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| D1 Rewrite or staged refactor           | staged (owner, 2026-12-01)                                                                                                                         | same end state, shippable after every step, proven by the existing tests                                             |
| D2 Order                                | Phase 0; Phase A (4.1 to 4.5 with 3.1 and 3.2); Phase 2 limited to five files; 3.3 and 3.4; Phase 1 last and optional (owner, 2026-12-01, revised) | the security and money bugs are live; splitting 42 more files and the sweeps cost much and give the customer nothing |
| D3 Other agents during a sweep or split | pause engine work in that module while it runs (owner, 2026-12-01)                                                                                 | a split or sweep touches the whole file or module                                                                    |
| D4 Review                               | automated checks plus an independent agent review per step; the owner approves each phase from an Arabic summary (owner, 2026-12-01, revised)      | the owner is not a Go reviewer; the evidence is what he approves                                                     |
| D5 Retry and key benching values        | staff-set in admin; proposed defaults 2 retries and a 5-minute bench; confirmed at 4.1's pickup                                                    | SPEC rule 6: no business value hard-coded                                                                            |
| D6 golangci-lint (new tool)             | yes (owner, 2026-12-01): CI through the official Action, locally through Docker, nothing in `go.mod`                                               | see below                                                                                                            |
| D7 Priority against the product items   | Phase 0 and Phase A now; Phases 2 and 3 after the product items (the audio models page, then routing and BYOK) (owner, 2026-12-01)                 | the fixes close live bugs; the structural work would collide with product work in the same files                     |

**D6, golangci-lint.** What it is: a Go linter runner (open source, GPL-3.0 tool, run as a binary;
it is not linked into the engine). It runs the checks listed in Step 0.1 together. Where it runs: in
CI through the official GitHub Action, and locally through its Docker image
(`docker run --rm -v "$PWD":/src -w /src golangci/golangci-lint golangci-lint run ./...`). It adds
nothing to any `go.mod` or `go.sum`, and nothing to the shipped binary. Without it, Step 0.1 falls
back to `go vet` and `staticcheck` only, which the CI already runs in part.

**D7, priority.** Phase 0 and Phase A now, and Phases 2 and 3 after the product items (the audio
models page on the site, then routing and BYOK); or all of it in parallel with them. Recommended:
Phase 0 and Phase A now, the structural work after the product items.

## Not yet specified

- 4.1: the admin screen and the gateway-client change for the retry budget are designed at its pickup.
- 3.1 and 3.2: how many paths the audits find is unknown until they run (fog).
- 3.4: how many pool findings there are is unknown until the audit (fog).
- Fewer modules (13 today) and `slog`: not planned.

## Always / Never

- Always: one concern per step; the acceptance gate after every step; `MODIFICATIONS.md` per step
  and `STATE.md` per phase; baseline rows sorted with `LC_ALL=C`; the deploy order in `AGENTS.md`
  for anything that changes the database; no business value hard-coded; reports to the owner in Arabic.
- Never: a structural and a behavioural change in one step; `omitzero` or any change to JSON output
  in a mechanical step; moving a type across packages without a type alias; a split or sweep while
  another agent edits the same module; copying code from new-api (AGPL-3.0), ideas only; a new tool
  or dependency without the owner's yes.

## Progress

| Phase                                             | Status                                                                 |
| ------------------------------------------------- | ---------------------------------------------------------------------- |
| 0 Safety net and rules                            | not started; scheduled now (D7)                                        |
| A Money and security fixes (4.1 to 4.5, 3.1, 3.2) | not started; scheduled now (D7); 4.4 with the batches and videos agent |
| 2 Five file splits                                | after the product items (D7)                                           |
| 3 Rest (3.3, 3.4)                                 | after the product items (D7)                                           |
| 1 Modernisation                                   | optional, not scheduled                                                |
