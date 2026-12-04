import { notificationDelivery } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { NotificationAlert } from "../../schema";

/**
 * Claims the right to alert these people about one event: a row per
 * recipient, written before any email leaves, so a job that runs again (or
 * twice at once) finds the row and sends nothing twice. Returns those not
 * alerted before.
 */
export const claimDeliveries = async ({
  organizationId,
  alert,
  eventKey,
  userIds,
}: {
  organizationId: string;
  alert: NotificationAlert;
  eventKey: string;
  userIds: readonly string[];
}): Promise<Set<string>> => {
  if (userIds.length === 0) {
    return new Set();
  }
  const claimed = await db
    .insert(notificationDelivery)
    .values(
      [...new Set(userIds)].map((userId) => ({
        organizationId,
        alert,
        eventKey,
        userId,
      })),
    )
    .onConflictDoNothing()
    .returning({ userId: notificationDelivery.userId });
  return new Set(claimed.map((row) => row.userId));
};
