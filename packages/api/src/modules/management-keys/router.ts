import { Hono } from "hono";

import { enforceAuth, validate } from "../../middleware";
import {
  createManagementKeySchema,
  updateManagementKeySchema,
} from "../../schema";
import {
  createManagementKey,
  deleteManagementKey,
  listManagementKeys,
  setManagementKeyDisabled,
} from "./management-keys";

import type { User } from "@workspace/auth";

/**
 * /api/management-keys/:organizationId (KEYS-07): the organization's owner
 * and admins make, list, stop and delete its management keys. The value is
 * returned once, by the create.
 */
export const managementKeysRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth)
  .get("/:organizationId", async (c) =>
    c.json(
      await listManagementKeys(c.req.param("organizationId"), c.var.user.id),
    ),
  )
  .post(
    "/:organizationId",
    validate("json", createManagementKeySchema),
    async (c) =>
      c.json(
        await createManagementKey({
          organizationId: c.req.param("organizationId"),
          userId: c.var.user.id,
          ...c.req.valid("json"),
        }),
        201,
      ),
  )
  .patch(
    "/:organizationId/:id",
    validate("json", updateManagementKeySchema),
    async (c) =>
      c.json(
        await setManagementKeyDisabled(
          c.req.param("organizationId"),
          c.var.user.id,
          c.req.param("id"),
          c.req.valid("json").disabled,
        ),
      ),
  )
  .delete("/:organizationId/:id", async (c) => {
    await deleteManagementKey(
      c.req.param("organizationId"),
      c.var.user.id,
      c.req.param("id"),
    );
    return c.json({ isDeleted: true });
  });
