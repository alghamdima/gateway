import { Hono } from "hono";

import { enforceAuth, validate } from "../../middleware";
import { memberProfileQuerySchema } from "../../schema";
import { enforceMember } from "../workspaces/router";
import { getMemberProfile } from "./members";

import type { Viewer } from "../workspaces/workspaces";
import type { User } from "@workspace/auth";

/**
 * /api/members/:organizationId (SPEC C2): a member's profile; the members
 * page's figures ride on the organization's member list
 * (`GET /api/organization/:id/members`). Every member may read their own
 * profile; the owner and admins read everyone's (the module enforces both).
 * Every route answers JSON.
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
  );
