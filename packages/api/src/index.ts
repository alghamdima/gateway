import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger as loggerMiddleware } from "hono/logger";

import { auth } from "@workspace/auth/server";
import { logger } from "@workspace/shared/logger";
import { matchesPattern } from "@workspace/shared/utils";

import { refuseImpersonatedWrites } from "./impersonation";
import { csrfGuard } from "./lib/csrf";
import { localize, delay } from "./middleware";
import { accessPoliciesRouter } from "./modules/access-policies/router";
import { activityRouter } from "./modules/activity/router";
import { adminRouter } from "./modules/admin/router";
import { authRouter } from "./modules/auth/router";
import { billingRouter } from "./modules/billing/router";
import { budgetPoliciesRouter } from "./modules/budget-policies/router";
import { catalogRouter } from "./modules/catalog/router";
import { creditsRouter } from "./modules/credits/router";
import { dataPolicyRouter } from "./modules/data-policy/router";
import { keysRouter } from "./modules/keys/router";
import { managementKeysRouter } from "./modules/management-keys/router";
import { membersRouter } from "./modules/members/router";
import { notificationsRouter } from "./modules/notifications/router";
import { onboardingRouter } from "./modules/onboarding/router";
import { organizationRouter } from "./modules/organization/router";
import { plansRouter } from "./modules/plans/router";
import { promoCodesRouter } from "./modules/promo-codes/router";
import { internalRouter } from "./modules/reconciliation/router";
import { siteRouter } from "./modules/site/router";
import { userRouter } from "./modules/user/router";
import { v1Router } from "./modules/v1/router";
import { workspacesRouter } from "./modules/workspaces/router";
import { monitor } from "./monitor";
import { onError } from "./utils/on-error";

const appRouter = new Hono()
  .basePath("/api")
  .use(
    csrfGuard((origin, requestUrl) =>
      [...auth.options.trustedOrigins, new URL(requestUrl).origin].some(
        (trustedOrigin) => matchesPattern(origin, trustedOrigin),
      ),
    ),
  )
  .use(
    cors({
      origin: "*",
      allowHeaders: ["Content-Type", "Authorization", "X-Api-Key"],
      maxAge: 3600,
      credentials: true,
    }),
  )
  .use(loggerMiddleware((...args) => logger.info(...args)))
  .use(refuseImpersonatedWrites)
  .use(delay)
  .use(localize)
  .use(monitor.middleware)
  .route("/status", monitor.routes)
  .route("/access-policies", accessPoliciesRouter)
  .route("/budget-policies", budgetPoliciesRouter)
  .route("/activity", activityRouter)
  .route("/admin", adminRouter)
  .route("/auth", authRouter)
  .route("/billing", billingRouter)
  .route("/credits", creditsRouter)
  .route("/data-policy", dataPolicyRouter)
  .route("/internal", internalRouter)
  .route("/keys", keysRouter)
  .route("/notifications", notificationsRouter)
  .route("/management-keys", managementKeysRouter)
  .route("/onboarding", onboardingRouter)
  .route("/organizations", organizationRouter)
  .route("/workspaces", workspacesRouter)
  .route("/members", membersRouter)
  .route("/plans", plansRouter)
  .route("/catalog", catalogRouter)
  .route("/promo-codes", promoCodesRouter)
  .route("/site", siteRouter)
  .route("/user", userRouter)
  .route("/v1", v1Router)
  .onError(onError);

type AppRouter = typeof appRouter;

export type { AppRouter };
export { appRouter };
