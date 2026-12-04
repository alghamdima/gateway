import { Hono } from "hono";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth, validate } from "../../middleware";
import { changeOwnPlanSchema } from "../../schema";
import { viewerIn } from "../workspaces/workspaces";
import {
  changeOwnPlan,
  getAccountPlan,
  getPlanComparison,
  listPlansOfUser,
} from "./plans";

import type { User } from "@workspace/auth";

/**
 * /api/plans/compare: the plans side by side, for anyone (the pricing page).
 * /api/plans: the plan of each account the signed-in user is in.
 * /api/plans/:organizationId: the account's own plan and what it includes, for
 * every member, so each page can show a feature as locked (SPEC B3); POST:
 * the owner or an admin changes it (SPEC C3).
 */
export const plansRouter = new Hono<{ Variables: { user: User } }>()
  // public, for the pricing page; registered before the sign-in check
  .get("/compare", async (c) => c.json(await getPlanComparison()))
  .use(enforceAuth)
  // the plan of each of the user's own accounts: a plan is per account (ADR 0020)
  .get("/", async (c) => c.json(await listPlansOfUser(c.var.user.id)))
  .get("/:organizationId", async (c) => {
    const organizationId = c.req.param("organizationId");
    if (!(await viewerIn(organizationId, c.var.user.id))) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }
    return c.json(await getAccountPlan(organizationId));
  })
  // the owner or an admin changes the account's plan (SPEC C3, PLANS-07)
  .post(
    "/:organizationId",
    validate("json", changeOwnPlanSchema),
    async (c) => {
      const organizationId = c.req.param("organizationId");
      const viewer = await viewerIn(organizationId, c.var.user.id);
      if (!viewer) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.forbidden",
        });
      }
      const { after } = await changeOwnPlan({
        organizationId,
        planId: c.req.valid("json").planId,
        viewer,
      });
      return c.json({ planId: after.planId });
    },
  );
