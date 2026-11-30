import { desc, eq } from "@workspace/db";
import {
  notificationDefaults,
  notificationDefaultsChange,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { UpdateNotificationDefaultsInput } from "../../schema";

/**
 * The staff's notification defaults (ADMIN-14): what an account starts from
 * before it chooses. One row, made by migration 0074; each change recorded
 * with before and after.
 */

const ROW_ID = 1;

const columns = {
  lowBalanceThresholdMicroSar: notificationDefaults.lowBalanceThresholdMicroSar,
  lowBalanceRearmMarginMicroSar:
    notificationDefaults.lowBalanceRearmMarginMicroSar,
  recentUseDays: notificationDefaults.recentUseDays,
  sharesPercent: notificationDefaults.sharesPercent,
  destinationMaxFailures: notificationDefaults.destinationMaxFailures,
  staffAlertEmails: notificationDefaults.staffAlertEmails,
  reconciliationToleranceMicroUsd:
    notificationDefaults.reconciliationToleranceMicroUsd,
  reconciliationToleranceRatioPpm:
    notificationDefaults.reconciliationToleranceRatioPpm,
  providerLimitAlertPercent: notificationDefaults.providerLimitAlertPercent,
};

export type NotificationDefaults = UpdateNotificationDefaultsInput;

export const getNotificationDefaults =
  async (): Promise<NotificationDefaults> => {
    const [row] = await db
      .select(columns)
      .from(notificationDefaults)
      .where(eq(notificationDefaults.id, ROW_ID));
    if (!row) {
      throw new Error(
        "notification_defaults has no row: run the database migrations",
      );
    }
    return row;
  };

/** Saves the defaults and records the change, in one transaction. */
export const updateNotificationDefaults = async ({
  staffId,
  ...input
}: NotificationDefaults & { staffId: string }) =>
  db.transaction(async (tx) => {
    const [before] = await tx
      .select(columns)
      .from(notificationDefaults)
      .where(eq(notificationDefaults.id, ROW_ID))
      .for("update");
    if (!before) {
      throw new Error(
        "notification_defaults has no row: run the database migrations",
      );
    }
    const after: NotificationDefaults = {
      ...input,
      // each share once, smallest first, whatever staff typed
      sharesPercent: [...new Set(input.sharesPercent)].sort((a, b) => a - b),
      // each address once, as typed apart from its case
      staffAlertEmails: [
        ...new Set(input.staffAlertEmails.map((email) => email.toLowerCase())),
      ],
    };
    await tx
      .update(notificationDefaults)
      .set({ ...after, updatedAt: new Date(), updatedBy: staffId })
      .where(eq(notificationDefaults.id, ROW_ID));
    await tx.insert(notificationDefaultsChange).values({
      before: { ...before },
      after: { ...after },
      changedBy: staffId,
    });
    return { defaults: after, before, after };
  });

/** The latest changes, newest first, with who made each. */
export const getNotificationDefaultsChanges = async (limit = 50) =>
  db
    .select({
      id: notificationDefaultsChange.id,
      before: notificationDefaultsChange.before,
      after: notificationDefaultsChange.after,
      changedAt: notificationDefaultsChange.changedAt,
      changedBy: notificationDefaultsChange.changedBy,
      changedByName: user.name,
      changedByEmail: user.email,
    })
    .from(notificationDefaultsChange)
    .leftJoin(user, eq(user.id, notificationDefaultsChange.changedBy))
    .orderBy(desc(notificationDefaultsChange.changedAt))
    .limit(limit);
