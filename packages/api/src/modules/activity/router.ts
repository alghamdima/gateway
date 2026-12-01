import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth, validate } from "../../middleware";
import { viewerIn } from "../workspaces/workspaces";
import { EXPORT_GROUPS, EXPORT_PERIODS, exportActivityCsv } from "./export";
import { getGeneration, listRecentRequests } from "./generations";
import { getActivity } from "./queries";

import type { ActivityScope } from "./scope";
import type { User } from "@workspace/auth";

/** Admins may narrow to one member or one workspace; a member always sees only their own keys. */
const scopeQuery = {
  member: z.string().min(1).max(64).optional(),
  workspace: z.string().min(1).max(64).optional(),
};

const activityQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  ...scopeQuery,
});

const exportQuerySchema = z.object({
  period: z.enum(EXPORT_PERIODS).default("month"),
  groupBy: z.enum(EXPORT_GROUPS).default("model"),
  ...scopeQuery,
});

const recentQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  before: z.iso.datetime().optional(),
  ...scopeQuery,
});

/** The caller as a member of the organization, and whose activity they may see (SPEC B2, ORG-02). */
const enforceMember = createMiddleware<{
  Variables: { user: User; scope: ActivityScope };
}>(async (c, next) => {
  const viewer = await viewerIn(
    c.req.param("organizationId") ?? "",
    c.var.user.id,
  );
  if (!viewer) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
  const member = c.req.query("member");
  const workspace = c.req.query("workspace");
  c.set(
    "scope",
    viewer.isManager
      ? { createdBy: member, workspaceId: workspace }
      : { createdBy: viewer.userId, workspaceId: workspace },
  );
  await next();
});

/**
 * /api/activity/:organizationId. Every member of the organization; the owner
 * and admins see everything and may narrow it to a member or a workspace, a
 * member sees only what their own keys did (SPEC B2, ORG-02).
 */
export const activityRouter = new Hono<{
  Variables: { user: User; scope: ActivityScope };
}>()
  .use(enforceAuth)
  .get(
    "/:organizationId",
    enforceMember,
    validate("query", activityQuerySchema),
    async (c) =>
      c.json(
        await getActivity({
          organizationId: c.req.param("organizationId"),
          days: c.req.valid("query").days,
          scope: c.var.scope,
        }),
      ),
  )
  // the export (ACT-10): as OpenRouter's, for the owner and admins only
  .get(
    "/:organizationId/export",
    validate("query", exportQuerySchema),
    async (c) => {
      const organizationId = c.req.param("organizationId");
      const viewer = await viewerIn(organizationId, c.var.user.id);
      if (!viewer?.isManager) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.forbidden",
        });
      }
      const { period, groupBy, member, workspace } = c.req.valid("query");
      const csv = await exportActivityCsv({
        organizationId,
        period,
        groupBy,
        scope: { createdBy: member, workspaceId: workspace },
      });
      const day = new Date().toISOString().slice(0, 10);
      return c.body(csv, 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="activity-${period}-by-${groupBy}-${day}.csv"`,
        "Cache-Control": "no-store",
      });
    },
  )
  .get(
    "/:organizationId/requests",
    enforceMember,
    validate("query", recentQuerySchema),
    async (c) => {
      const { limit, before } = c.req.valid("query");
      return c.json(
        await listRecentRequests({
          organizationId: c.req.param("organizationId"),
          limit,
          before: before ? new Date(before) : undefined,
          scope: c.var.scope,
        }),
      );
    },
  )
  .get("/:organizationId/requests/:id", enforceMember, async (c) => {
    const generation = await getGeneration(
      c.req.param("organizationId"),
      c.req.param("id"),
      undefined,
      c.var.scope,
    );
    if (!generation) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.notFound",
      });
    }
    return c.json(generation);
  });
