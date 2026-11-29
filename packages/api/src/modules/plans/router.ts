import { Hono } from "hono";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth } from "../../middleware";
import { viewerIn } from "../workspaces/workspaces";
import { getAccountPlan, getPlanComparison } from "./plans";

import type { User } from "@workspace/auth";

/**
 * /api/plans/compare: the plans side by side, for anyone (the pricing page).
 * /api/plans/:organizationId: the account's own plan and what it includes, for
 * every member, so each page can show a feature as locked (SPEC B3).
 */
export const plansRouter = new Hono<{ Variables: { user: User } }>()
  // public, for the pricing page; registered before the sign-in check
  .get("/compare", async (c) => c.json(await getPlanComparison()))
  .use(enforceAuth)
  .get("/:organizationId", async (c) => {
    const organizationId = c.req.param("organizationId");
    if (!(await viewerIn(organizationId, c.var.user.id))) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }
    return c.json(await getAccountPlan(organizationId));
  });
