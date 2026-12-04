import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";

import { getNotificationDefaults } from "../notifications/defaults";
import { previousDay, reconcile } from "./reconcile";

import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * Reconciles the UTC day before `now` and, when it finds something or cannot
 * run, emails the staff named for alerts at /admin/notification-defaults
 * (step 10.1, ADMIN-14). Run once a day by
 * whatever scheduler the deployment has, through POST /api/internal/reconciliation.
 */
export const runDailyReconciliation = async ({
  now = new Date(),
  origin,
  gateway,
}: {
  now?: Date;
  /** The site's origin, for the link in the alert. */
  origin: string;
  gateway?: GatewayClient;
}) => {
  const period = previousDay(now);
  const result = await reconcile(period, gateway);
  const day = period.from.toISOString().slice(0, 10);

  if (result.status === "ok") {
    logger.info(`Reconciliation ${day}: gateway and ledger agree`);
    return { ...result, alerted: false };
  }
  logger.error(`Reconciliation ${day}: ${result.status}`, result.findings);
  const { staffAlertEmails } = await getNotificationDefaults();
  if (staffAlertEmails.length === 0) {
    logger.warn(
      "No staff are named for alerts (/admin/notification-defaults): no one was emailed",
    );
    return { ...result, alerted: false };
  }
  const variables = {
    url: new URL("/admin/reconciliation", origin).toString(),
    period: day,
    status: result.status,
    organizations: result.findings.organizations.length,
    reapedHolds: result.findings.reapedHolds.reduce(
      (sum, r) => sum + r.holds,
      0,
    ),
    unattributed: result.findings.unattributed.length,
    overHold: result.findings.overHold.reduce((sum, o) => sum + o.attempts, 0),
  };
  // each address on its own: one that fails does not stop the others
  for (const to of staffAlertEmails) {
    try {
      await sendEmail({
        to,
        template: EmailTemplate.RECONCILIATION_ALERT,
        variables,
      });
    } catch (error) {
      logger.error(error, "reconciliation alert email failed");
    }
  }
  return { ...result, alerted: true };
};
