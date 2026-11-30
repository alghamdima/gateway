import { Hono } from "hono";
import * as z from "zod";

import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import {
  CARD_ALERTS,
  createDestinationSchema,
  updateDestinationSchema,
  updateAlertSchema,
  updateLowBalanceAlertSchema,
} from "../../schema";
import {
  createDestination,
  deleteDestination,
  listDestinations,
  testDestination,
  updateDestination,
} from "./destinations";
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
      z.object({ organizationId: z.string(), alert: z.enum(CARD_ALERTS) }),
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
  // Slack and webhook destinations (stage 4): the address and secret never come back
  .get("/:organizationId/destinations", async (c) =>
    c.json(
      await listDestinations(c.req.param("organizationId"), c.var.user.id),
    ),
  )
  .post(
    "/:organizationId/destinations",
    validate("json", createDestinationSchema),
    async (c) =>
      c.json(
        await createDestination(
          c.req.param("organizationId"),
          c.var.user.id,
          c.req.valid("json"),
        ),
        201,
      ),
  )
  .patch(
    "/:organizationId/destinations/:id",
    validate("json", updateDestinationSchema),
    async (c) =>
      c.json(
        await updateDestination(
          c.req.param("organizationId"),
          c.var.user.id,
          c.req.param("id"),
          c.req.valid("json"),
        ),
      ),
  )
  .post("/:organizationId/destinations/:id/test", async (c) =>
    c.json(
      await testDestination(
        c.req.param("organizationId"),
        c.var.user.id,
        c.req.param("id"),
      ),
    ),
  )
  .delete("/:organizationId/destinations/:id", async (c) => {
    await deleteDestination(
      c.req.param("organizationId"),
      c.var.user.id,
      c.req.param("id"),
    );
    return c.json({ isDeleted: true });
  })
  .get(
    "/:organizationId/low-balance/status",
    async (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("organizationId"),
        permissions: { billing: ["read"] },
      })(c, next),
    async (c) => c.json(await lowBalanceStatus(c.req.param("organizationId"))),
  );
