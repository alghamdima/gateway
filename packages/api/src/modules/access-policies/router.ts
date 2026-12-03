import { Hono } from "hono";

import { enforceAuth, validate } from "../../middleware";
import {
  accessListsSchema,
  accessPolicySchema,
  accessPolicySubjectSchema,
} from "../../schema";
import { enforceMember } from "../workspaces/router";
import {
  assignAccessPolicy,
  createAccessPolicy,
  deleteAccessPolicy,
  listAccessPolicies,
  previewAccess,
  unassignAccessPolicy,
  updateAccessPolicy,
} from "./policies";

import type { Viewer } from "../workspaces/workspaces";
import type { User } from "@workspace/auth";

/**
 * /api/access-policies/:organizationId/:workspaceId: a workspace's model and
 * provider access policies (docs/platform/plans/governance-and-broadcast.md,
 * stage 1). The organization's owner and admins only; the module refuses a
 * member, and a workspace of another organization is not found.
 */
export const accessPoliciesRouter = new Hono<{
  Variables: { user: User; viewer: Viewer };
}>()
  .use(enforceAuth)
  .get("/:organizationId/:workspaceId", enforceMember, async (c) =>
    c.json(
      await listAccessPolicies({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        viewer: c.var.viewer,
      }),
    ),
  )
  .post(
    "/:organizationId/:workspaceId",
    enforceMember,
    validate("json", accessPolicySchema),
    async (c) =>
      c.json(
        await createAccessPolicy({
          organizationId: c.req.param("organizationId"),
          workspaceId: c.req.param("workspaceId"),
          viewer: c.var.viewer,
          fields: c.req.valid("json"),
        }),
        201,
      ),
  )
  // what a policy's lists, saved or still a draft, leave of what the organization may use
  .post(
    "/:organizationId/:workspaceId/preview",
    enforceMember,
    validate("json", accessListsSchema),
    async (c) => {
      const { allowedModels, allowedProviders } = c.req.valid("json");
      return c.json(
        await previewAccess({
          organizationId: c.req.param("organizationId"),
          workspaceId: c.req.param("workspaceId"),
          viewer: c.var.viewer,
          draft: { models: allowedModels, providers: allowedProviders },
        }),
      );
    },
  )
  .patch(
    "/:organizationId/:workspaceId/:policyId",
    enforceMember,
    validate("json", accessPolicySchema),
    async (c) =>
      c.json(
        await updateAccessPolicy({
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
      await deleteAccessPolicy({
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
      await assignAccessPolicy({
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
      await unassignAccessPolicy({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        policyId: c.req.param("policyId"),
        viewer: c.var.viewer,
        subject: c.req.valid("json"),
      });
      return c.json({ isAssigned: false });
    },
  );
