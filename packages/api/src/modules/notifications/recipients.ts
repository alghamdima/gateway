import { and, eq, inArray, sql } from "@workspace/db";
import {
  BASIC_NOTIFICATION_ALERTS,
  member,
  notificationRecipient,
  notificationSetting,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { planAllows } from "../plans/plans";

import type { NotificationAlert } from "../../schema";

/**
 * Who an alert goes to (docs/platform/plans/notifications.md), as
 * OpenRouter's: roles rather than typed-in addresses, so the right people
 * keep receiving it as a team changes, plus members named on top.
 */

/**
 * Whether an alert is on before the account chooses. A new model is news, not
 * something the account must act on, so it starts off; the rest start on.
 */
export const ALERT_ON_BY_DEFAULT: Record<NotificationAlert, boolean> = {
  low_balance: true,
  model_deprecation: true,
  price_drop: true,
  workspace_budget: true,
  member_budget: true,
  key_spend: true,
  new_model: false,
};

export const isBasicAlert = (alert: NotificationAlert) =>
  (BASIC_NOTIFICATION_ALERTS as readonly string[]).includes(alert);

/** An advanced alert needs the plan feature; the basic ones are on every plan. */
export const planAllowsAlert = async (
  organizationId: string,
  alert: NotificationAlert,
) =>
  isBasicAlert(alert) ||
  (await planAllows(organizationId, "advancedNotifications"));

export interface AlertSetting {
  isEnabled: boolean;
  toAdmins: boolean;
  /** null: the staff's default shares. */
  sharesPercent: number[] | null;
  namedUserIds: string[];
}

/** An account's choice for one alert, or what applies before it chooses. */
export const alertSettingOf = async (
  organizationId: string,
  alert: NotificationAlert,
): Promise<AlertSetting> => {
  const [[setting], named] = await Promise.all([
    db
      .select({
        isEnabled: notificationSetting.isEnabled,
        toAdmins: notificationSetting.toAdmins,
        sharesPercent: notificationSetting.sharesPercent,
      })
      .from(notificationSetting)
      .where(
        and(
          eq(notificationSetting.organizationId, organizationId),
          eq(notificationSetting.alert, alert),
        ),
      ),
    // only current members: one who left is no longer named, so the page never sends them back
    db
      .select({ userId: notificationRecipient.userId })
      .from(notificationRecipient)
      .innerJoin(
        member,
        and(
          eq(member.organizationId, notificationRecipient.organizationId),
          eq(member.userId, notificationRecipient.userId),
        ),
      )
      .where(
        and(
          eq(notificationRecipient.organizationId, organizationId),
          eq(notificationRecipient.alert, alert),
        ),
      ),
  ]);
  return {
    isEnabled: setting?.isEnabled ?? ALERT_ON_BY_DEFAULT[alert],
    toAdmins: setting?.toAdmins ?? true,
    sharesPercent: setting?.sharesPercent ?? null,
    namedUserIds: named.map((row) => row.userId),
  };
};

export interface Recipient {
  userId: string;
  name: string;
  email: string;
}

/**
 * The people an alert reaches now: none when it is off or the plan does not
 * have it; else the owner and admins (unless the account turned that off),
 * the members named, and anyone the caller adds (a key's member, for alerts
 * about that key). Only current members: one who left receives nothing.
 */
export const recipientsOf = async (
  organizationId: string,
  alert: NotificationAlert,
  alsoUserIds: readonly string[] = [],
): Promise<Recipient[]> => {
  if (!(await planAllowsAlert(organizationId, alert))) {
    return [];
  }
  const setting = await alertSettingOf(organizationId, alert);
  if (!setting.isEnabled) {
    return [];
  }
  const chosen = [...new Set([...setting.namedUserIds, ...alsoUserIds])];
  const isManager = sql`(${member.role} like '%owner%' or ${member.role} like '%admin%')`;
  const isChosen =
    chosen.length > 0 ? inArray(member.userId, chosen) : sql`false`;
  return db
    .selectDistinct({ userId: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        setting.toAdmins ? sql`(${isManager} or ${isChosen})` : isChosen,
      ),
    );
};
