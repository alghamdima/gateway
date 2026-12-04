import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

import {
  GatewayError,
  GatewayNotConfiguredError,
} from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth, validate } from "../../middleware";
import {
  moveKeySchema,
  workspaceBudgetSchema,
  workspaceFieldsSchema,
  workspaceMemberSchema,
} from "../../schema";
import {
  addWorkspaceMember,
  createWorkspace,
  deleteWorkspace,
  getWorkspace,
  listWorkspaces,
  moveKeyToWorkspace,
  removeWorkspaceBudget,
  removeWorkspaceMember,
  setWorkspaceBudget,
  updateWorkspace,
  viewerIn,
} from "./workspaces";

import type { Viewer } from "./workspaces";
import type { User } from "@workspace/auth";
import type { WorkspaceBudgetWindow } from "@workspace/db/schema";

/** The caller as a member of the organization in the path; 403 for anyone else. */
export const enforceMember = createMiddleware<{
  Variables: { user: User; viewer: Viewer };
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
  c.set("viewer", viewer);
  await next();
});

/** A gateway that is down or not configured is the server's problem, not the caller's. */
const gatewayUnavailable = (error: unknown): never => {
  if (
    error instanceof GatewayNotConfiguredError ||
    error instanceof GatewayError
  ) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "error.general",
    });
  }
  throw error;
};

const isWindow = (value: string): value is WorkspaceBudgetWindow =>
  ["daily", "weekly", "monthly", "lifetime"].includes(value);

/**
 * /api/workspaces/:organizationId (SPEC B2, ORG-14). Every member may list
 * and read the workspaces they belong to; the owner and admins see and
 * manage every workspace (the module enforces both).
 */
export const workspacesRouter = new Hono<{
  Variables: { user: User; viewer: Viewer };
}>()
  .use(enforceAuth)
  .get("/:organizationId", enforceMember, async (c) =>
    c.json(await listWorkspaces(c.req.param("organizationId"), c.var.viewer)),
  )
  .post(
    "/:organizationId",
    enforceMember,
    validate("json", workspaceFieldsSchema),
    async (c) =>
      c.json(
        await createWorkspace({
          organizationId: c.req.param("organizationId"),
          viewer: c.var.viewer,
          ...c.req.valid("json"),
        }),
        201,
      ),
  )
  .get("/:organizationId/:workspaceId", enforceMember, async (c) =>
    c.json(
      await getWorkspace(
        c.req.param("organizationId"),
        c.req.param("workspaceId"),
        c.var.viewer,
      ),
    ),
  )
  .patch(
    "/:organizationId/:workspaceId",
    enforceMember,
    validate("json", workspaceFieldsSchema),
    async (c) =>
      c.json(
        await updateWorkspace({
          organizationId: c.req.param("organizationId"),
          workspaceId: c.req.param("workspaceId"),
          viewer: c.var.viewer,
          ...c.req.valid("json"),
        }),
      ),
  )
  .delete("/:organizationId/:workspaceId", enforceMember, async (c) => {
    await deleteWorkspace({
      organizationId: c.req.param("organizationId"),
      workspaceId: c.req.param("workspaceId"),
      viewer: c.var.viewer,
    }).catch(gatewayUnavailable);
    return c.json({ isDeleted: true });
  })
  .post(
    "/:organizationId/:workspaceId/members",
    enforceMember,
    validate("json", workspaceMemberSchema),
    async (c) => {
      await addWorkspaceMember({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        memberUserId: c.req.valid("json").userId,
        viewer: c.var.viewer,
      });
      return c.json({ isMember: true });
    },
  )
  .delete(
    "/:organizationId/:workspaceId/members/:userId",
    enforceMember,
    async (c) => {
      await removeWorkspaceMember({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        memberUserId: c.req.param("userId"),
        viewer: c.var.viewer,
      });
      return c.json({ isMember: false });
    },
  )
  .put(
    "/:organizationId/:workspaceId/budgets",
    enforceMember,
    validate("json", workspaceBudgetSchema),
    async (c) => {
      const budget = c.req.valid("json");
      await setWorkspaceBudget({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        viewer: c.var.viewer,
        ...budget,
      });
      return c.json(budget);
    },
  )
  .delete(
    "/:organizationId/:workspaceId/budgets/:window",
    enforceMember,
    async (c) => {
      const window = c.req.param("window");
      if (!isWindow(window)) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.notFound",
        });
      }
      await removeWorkspaceBudget({
        organizationId: c.req.param("organizationId"),
        workspaceId: c.req.param("workspaceId"),
        window,
        viewer: c.var.viewer,
      });
      return c.json({ window, isRemoved: true });
    },
  )
  // moving one key: under the keys a member may reach (own keys, own workspaces)
  .post(
    "/:organizationId/keys/:keyId/move",
    enforceMember,
    validate("json", moveKeySchema),
    async (c) => {
      await moveKeyToWorkspace({
        organizationId: c.req.param("organizationId"),
        keyId: c.req.param("keyId"),
        workspaceId: c.req.valid("json").workspaceId,
        viewer: c.var.viewer,
      }).catch(gatewayUnavailable);
      // a JSON answer, as every route here: the web client reads each one as JSON
      return c.json({ workspaceId: c.req.valid("json").workspaceId });
    },
  );
