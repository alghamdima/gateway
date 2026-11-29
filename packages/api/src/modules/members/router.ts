import { Hono } from "hono";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth, validate } from "../../middleware";
import {
  memberBudgetSchema,
  memberProfileQuerySchema,
  removeMemberBudgetSchema,
} from "../../schema";
import { enforceMember } from "../workspaces/router";
import {
  getMemberProfile,
  removeMemberBudget,
  setMemberBudget,
} from "./members";

import type { Viewer } from "../workspaces/workspaces";
import type { User } from "@workspace/auth";

/**
 * /api/members/:organizationId (SPEC C2): a member's profile and member
 * budgets; the members page's figures ride on the organization's member list
 * (`GET /api/organization/:id/members`). Every member may read their own
 * profile; the owner and admins read everyone's and set budgets (the module
 * enforces both). Every route answers JSON.
 */
export const membersRouter = new Hono<{
  Variables: { user: User; viewer: Viewer };
}>()
  .use(enforceAuth)
  .get(
    "/:organizationId/:userId",
    enforceMember,
    validate("query", memberProfileQuerySchema),
    async (c) =>
      c.json(
        await getMemberProfile({
          organizationId: c.req.param("organizationId"),
          userId: c.req.param("userId"),
          viewer: c.var.viewer,
          days: Number(c.req.valid("query").days),
        }),
      ),
  )
  .put(
    "/:organizationId/:userId/budgets",
    enforceMember,
    validate("json", memberBudgetSchema),
    async (c) => {
      await setMemberBudget({
        organizationId: c.req.param("organizationId"),
        userId: c.req.param("userId"),
        viewer: c.var.viewer,
        ...c.req.valid("json"),
      });
      return c.json({ isSet: true });
    },
  )
  .delete(
    "/:organizationId/:userId/budgets/:window",
    enforceMember,
    async (c) => {
      const parsed = removeMemberBudgetSchema.safeParse({
        window: c.req.param("window"),
      });
      if (!parsed.success) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.notFound",
        });
      }
      const { window } = parsed.data;
      await removeMemberBudget({
        organizationId: c.req.param("organizationId"),
        userId: c.req.param("userId"),
        viewer: c.var.viewer,
        window,
      });
      return c.json({ isRemoved: true });
    },
  );
