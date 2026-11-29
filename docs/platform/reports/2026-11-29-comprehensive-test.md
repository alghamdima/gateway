# Comprehensive test, 2026-11-29 (after Part B)

Asked for by the owner before Part C. Run on `feat/ai-gateway` and on staging (`uat.lemru.tech`).

## What was run

| Check                                                              | Result                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API suite with a fresh gateway binary                              | 1005 of 1005 pass, 0 skipped (the long-standing `v1` 503 failure is fixed, see below)                                                                                                                                                                  |
| `@workspace/shared`, `auth`, `gateway-client`                      | 68, 42, 15 pass                                                                                                                                                                                                                                        |
| Credits plugin, real Postgres, race detector, gateway binary       | pass                                                                                                                                                                                                                                                   |
| Every engine module against the baseline (`scripts/test.sh`)       | no regressions; two timing-sensitive tests passed on their own rerun                                                                                                                                                                                   |
| Format, lint, typecheck (forced)                                   | clean                                                                                                                                                                                                                                                  |
| Staging services, migrations, jobs                                 | all up; 52 of 52 migrations applied; every job's latest run succeeded (the failures in the last day were all during web restarts)                                                                                                                      |
| A new customer from scratch, in the browser                        | sign up, confirm by email, welcome wizard (organization, an invitation, starter key), dashboard; request on a zero balance refused 402; staff credit adjustment (ledger and audit log); the request then reaches the provider                          |
| Invitations                                                        | member invited from the wizard signs up from the email and accepts; admin invited from the members page with the Admin role                                                                                                                            |
| Every customer page as owner, admin and member (desktop and phone) | all pass after the fixes below                                                                                                                                                                                                                         |
| Every staff page (26, with detail pages) and a phone sample        | all pass                                                                                                                                                                                                                                               |
| Public pages, and all 86 model pages                               | all pass after the fixes below                                                                                                                                                                                                                         |
| Access                                                             | no account reaches another organization's keys, workspaces, activity, credits, data policy or plan (403); a customer reaches no staff route (403); signed out every protected route is 401; the database, gateway and Mailpit listen on 127.0.0.1 only |

## Found and fixed

1. **41 of 86 model pages answered 404**: every model whose id has a dot (`gpt-4.1`, `gpt-6.2-sol`). The proxy's matcher skipped any path with a dot, so the locale never applied. It now skips only real file extensions (`apps/web/src/proxy.ts`).
2. **Every dashboard page failed hydration on phones** (React error 418, the page rebuilt on the client): the sidebar streams in after its provider has hydrated and took `isMobile` from it. It now reads the breakpoint itself (`packages/ui/web/src/components/sidebar.tsx`).
3. **A member opening the credits page saw empty boxes forever** (B2 took billing from members; the page still loaded and the API refused). The page now says who manages credits, and the home page's first step asks a member to ask an admin (`modules/credits/can-see-credits.ts`).
4. **Deleting an organization left its workspace teams in the gateway** (B2): deleting the customer only detaches them. `removeOrganizationFromGateway` now deletes them, proved by the end-to-end test against the binary.
5. **Apple, Google and GitHub sign-in buttons showed without being configured**, and Google One Tap loaded with no client id. Buttons now come from `NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS` (none by default); One Tap starts only with its client id.
6. **"Not a member" answered 401 on some routes and 403 on others**: Better Auth's own refusal is now our 403 everywhere (`enforceOrganizationPermission`).
7. **The `v1` 503 test failed on any machine whose `.env.local` names a gateway**: it now switches the gateway off itself.
8. An unused admin path (`customers.customer`) with no page behind it was removed.

## Waiting on the owner

- **No request can succeed on staging**: the platform's OpenAI account has no credit (`insufficient_quota`); every request passes our checks and is refused by OpenAI. Top up the OpenAI account, or connect another provider, to see a full charge end to end.
- **Top-ups are switched off on staging** (`/admin/payments`), so the Stripe path was not exercised; test credit went in as a staff adjustment.
- **The sign-in page's side image is the template's** (the Golden Gate bridge): a brand choice.
- Web restarts drop the jobs that run in that second (seen in the job log): harmless on staging; production needs restarts without downtime.
