import { Hono } from "hono";

import { validate } from "../../middleware";
import { updateNotificationDefaultsSchema } from "../../schema";
import {
  getNotificationDefaults,
  getNotificationDefaultsChanges,
  updateNotificationDefaults,
} from "./defaults";

import type { AuditChange } from "../admin/access-middleware";
import type { User } from "@workspace/auth";

/**
 * The staff's notification defaults (ADMIN-14), under
 * /api/admin/notification-defaults behind enforceAdmin; access rules in
 * admin/access.ts. Each change sets auditChange, so the audit log keeps
 * before and after, as notification_defaults_change does.
 */
export const notificationDefaultsAdminRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange };
}>()
  .get("/", async (c) => c.json(await getNotificationDefaults()))
  .get("/changes", async (c) => c.json(await getNotificationDefaultsChanges()))
  .put("/", validate("json", updateNotificationDefaultsSchema), async (c) => {
    const { defaults, before, after } = await updateNotificationDefaults({
      ...c.req.valid("json"),
      staffId: c.var.user.id,
    });
    c.set("auditChange", { before, after });
    return c.json(defaults);
  });
