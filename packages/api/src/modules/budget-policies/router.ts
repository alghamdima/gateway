import { Hono } from "hono";

import { enforceAuth, validate } from "../../middleware";
import { accessPolicySubjectSchema, budgetPolicySchema } from "../../schema";
import { enforceMember } from "../workspaces/router";
import {
  assignBudgetPolicy,
  createBudgetPolicy,
  deleteBudgetPolicy,
  listBudgetPolicies,
  unassignBudgetPolicy,
  updateBudgetPolicy,
} from "./policies";

import type { Viewer } from "../workspaces/workspaces";
import type { User } from "@workspace/auth";

/**
 * /api/budget-policies/:organizationId/:workspaceId: a workspace's budget
 * policies (docs/platform/plans/governance-and-broadcast.md, stage 2), in the
 * shape of its access policies' routes. The organization's owner and admins
 * only; the module refuses a member, and a workspace of another organization
 * is not found.
 */
export const budgetPoliciesRouter = new Hono<{
  Variables: { user: User; viewer: Viewer };
}>()
  .use(enforceAuth)
  .get("/:organizationId/:workspaceId", enforceMember, async (c) =>
    c.json(
      await listBudgetPolicies({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        viewer: c.var.viewer,
      }),
    ),
  )
  .post(
    "/:organizationId/:workspaceId",
    enforceMember,
    validate("json", budgetPolicySchema),
    async (c) =>
      c.json(
        await createBudgetPolicy({
          organizationId: c.req.param("organizationId"),
          workspaceId: c.req.param("workspaceId"),
          viewer: c.var.viewer,
          fields: c.req.valid("json"),
        }),
        201,
      ),
  )
  .patch(
    "/:organizationId/:workspaceId/:policyId",
    enforceMember,
    validate("json", budgetPolicySchema),
    async (c) =>
      c.json(
        await updateBudgetPolicy({
          organizationId: c.req.param("organizationId"),
          workspaceId: c.req.param("workspaceId"),
          policyId: c.req.param("policyId"),
          viewer: c.var.viewer,
          fields: c.req.valid("json"),
        }),
      ),
  )
  .delete(
    "/:organizationId/:workspaceId/:policyId",
    enforceMember,
    async (c) => {
      await deleteBudgetPolicy({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        policyId: c.req.param("policyId"),
        viewer: c.var.viewer,
      });
      return c.json({ isDeleted: true });
    },
  )
  .post(
    "/:organizationId/:workspaceId/:policyId/assignments",
    enforceMember,
    validate("json", accessPolicySubjectSchema),
    async (c) => {
      await assignBudgetPolicy({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        policyId: c.req.param("policyId"),
        viewer: c.var.viewer,
        subject: c.req.valid("json"),
      });
      return c.json({ isAssigned: true });
    },
  )
  .post(
    "/:organizationId/:workspaceId/:policyId/assignments/remove",
    enforceMember,
    validate("json", accessPolicySubjectSchema),
    async (c) => {
      await unassignBudgetPolicy({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        policyId: c.req.param("policyId"),
        viewer: c.var.viewer,
        subject: c.req.valid("json"),
      });
      return c.json({ isAssigned: false });
    },
  );
