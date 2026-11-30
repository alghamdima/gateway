import { Hono } from "hono";
import * as z from "zod";

import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import {
  MODEL_ALERTS,
  updateAlertSchema,
  updateLowBalanceAlertSchema,
} from "../../schema";
import { lowBalanceStatus } from "./low-balance";
import {
  getNotificationSettings,
  setAlert,
  setLowBalanceAlert,
} from "./settings";

import type { User } from "@workspace/auth";

/**
 * /api/notifications/:organizationId (docs/platform/plans/notifications.md):
 * the account's owner and admins read and change its alerts; anyone who sees
 * its credits sees the low-balance banner.
 */
export const notificationsRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth)
  .get("/:organizationId", async (c) =>
    c.json(
      await getNotificationSettings(
        c.req.param("organizationId"),
        c.var.user.id,
      ),
    ),
  )
  .put(
    "/:organizationId/low-balance",
    validate("json", updateLowBalanceAlertSchema),
    async (c) =>
      c.json(
        await setLowBalanceAlert(
          c.req.param("organizationId"),
          c.var.user.id,
          c.req.valid("json"),
        ),
      ),
  )
  .put(
    "/:organizationId/alerts/:alert",
    validate(
      "param",
      z.object({ organizationId: z.string(), alert: z.enum(MODEL_ALERTS) }),
    ),
    validate("json", updateAlertSchema),
    async (c) =>
      c.json(
        await setAlert(
          c.req.valid("param").organizationId,
          c.var.user.id,
          c.req.valid("param").alert,
          c.req.valid("json"),
        ),
      ),
  )
  .get(
    "/:organizationId/low-balance/status",
    async (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("organizationId"),
        permissions: { billing: ["read"] },
      })(c, next),
    async (c) => c.json(await lowBalanceStatus(c.req.param("organizationId"))),
  );
