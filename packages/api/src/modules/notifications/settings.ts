import { and, eq, sql } from "@workspace/db";
import {
  lowBalanceWatch,
  member,
  notificationRecipient,
  notificationSetting,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { CARD_ALERTS, SPEND_ALERTS } from "../../schema";
import { requireFeature } from "../plans/plans";
import { viewerIn } from "../workspaces/workspaces";
import { getNotificationDefaults } from "./defaults";
import { alertSettingOf, isBasicAlert, planAllowsAlert } from "./recipients";

import type {
  CardAlert,
  UpdateAlertInput,
  UpdateLowBalanceAlertInput,
} from "../../schema";

/**
 * An account's notification settings (docs/platform/plans/notifications.md),
 * kept by its owner and admins, as OpenRouter's Settings → Notifications.
 */

const forbidden = () =>
  new HttpException(HttpStatusCode.FORBIDDEN, { code: "error.forbidden" });

export const requireManager = async (
  organizationId: string,
  userId: string,
) => {
  const viewer = await viewerIn(organizationId, userId);
  if (!viewer?.isManager) {
    throw forbidden();
  }
  return viewer;
};

/** A current member's address, or undefined: a member who left receives nothing. */
const memberContact = async (organizationId: string, userId: string) => {
  const [row] = await db
    .select({ userId: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
    );
  return row;
};

/** The account's owner: whom the low-balance alert goes to until another member is chosen. */
export const ownerContact = async (organizationId: string) => {
  const [row] = await db
    .select({ userId: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        sql`${member.role} like '%owner%'`,
      ),
    )
    .orderBy(member.createdAt)
    .limit(1);
  return row;
};

/**
 * The low-balance alert as the account set it, with what applies: its own
 * amount or the staff's default, its chosen member or the owner.
 */
export const lowBalanceAlertOf = async (organizationId: string) => {
  const [defaults, [setting], [named]] = await Promise.all([
    getNotificationDefaults(),
    db
      .select({
        isEnabled: notificationSetting.isEnabled,
        thresholdMicroSar: notificationSetting.thresholdMicroSar,
      })
      .from(notificationSetting)
      .where(
        and(
          eq(notificationSetting.organizationId, organizationId),
          eq(notificationSetting.alert, "low_balance"),
        ),
      ),
    db
      .select({ userId: notificationRecipient.userId })
      .from(notificationRecipient)
      .where(
        and(
          eq(notificationRecipient.organizationId, organizationId),
          eq(notificationRecipient.alert, "low_balance"),
        ),
      )
      .limit(1),
  ]);
  const chosen = named
    ? await memberContact(organizationId, named.userId)
    : undefined;
  return {
    isEnabled: setting?.isEnabled ?? true,
    /** null: the staff's default applies. */
    thresholdMicroSar: setting?.thresholdMicroSar ?? null,
    defaultThresholdMicroSar: defaults.lowBalanceThresholdMicroSar,
    effectiveThresholdMicroSar:
      setting?.thresholdMicroSar ?? defaults.lowBalanceThresholdMicroSar,
    rearmMarginMicroSar: defaults.lowBalanceRearmMarginMicroSar,
    /** null: the owner. A chosen member who left counts as none. */
    recipientUserId: chosen?.userId ?? null,
    recipient: chosen ?? (await ownerContact(organizationId)) ?? null,
  };
};

/** The account's notification settings, for its owner and admins. */
export const getNotificationSettings = async (
  organizationId: string,
  userId: string,
) => {
  await requireManager(organizationId, userId);
  const [lowBalance, alerts, members] = await Promise.all([
    lowBalanceAlertOf(organizationId),
    Promise.all(
      CARD_ALERTS.map(async (alert) => ({
        alert,
        /** A limit's shares apply (and may be set) only to the spend alerts. */
        hasShares: (SPEND_ALERTS as readonly string[]).includes(alert),
        /** On every plan, or only with advanced notifications. */
        isBasic: isBasicAlert(alert),
        isAllowed: await planAllowsAlert(organizationId, alert),
        ...(await alertSettingOf(organizationId, alert)),
      })),
    ),
    db
      .select({ userId: user.id, name: user.name, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, organizationId))
      .orderBy(user.name),
  ]);
  return {
    lowBalance,
    alerts,
    members,
    defaultSharesPercent: (await getNotificationDefaults()).sharesPercent,
  };
};

/**
 * Sets one alert: on or off, whether the owner and admins receive it, and
 * the members named on top (only members of the account). Turning on an
 * advanced alert needs the plan; turning one off never does.
 */
export const setAlert = async (
  organizationId: string,
  userId: string,
  alert: CardAlert,
  input: UpdateAlertInput,
) => {
  await requireManager(organizationId, userId);
  if (input.isEnabled && !isBasicAlert(alert)) {
    await requireFeature(organizationId, "advancedNotifications");
  }
  const named = [...new Set(input.recipientUserIds)];
  // each share once, smallest first; only the spend alerts have shares
  const shares =
    input.sharesPercent && (SPEND_ALERTS as readonly string[]).includes(alert)
      ? [...new Set(input.sharesPercent)].sort((a, b) => a - b)
      : null;
  for (const id of named) {
    if (!(await memberContact(organizationId, id))) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "organization:notifications.error.notAMember",
      });
    }
  }
  await db.transaction(async (tx) => {
    await tx
      .insert(notificationSetting)
      .values({
        organizationId,
        alert,
        isEnabled: input.isEnabled,
        toAdmins: input.toAdmins,
        sharesPercent: shares,
        updatedBy: userId,
      })
      .onConflictDoUpdate({
        target: [notificationSetting.organizationId, notificationSetting.alert],
        set: {
          isEnabled: input.isEnabled,
          toAdmins: input.toAdmins,
          sharesPercent: shares,
          updatedAt: new Date(),
          updatedBy: userId,
        },
      });
    await tx
      .delete(notificationRecipient)
      .where(
        and(
          eq(notificationRecipient.organizationId, organizationId),
          eq(notificationRecipient.alert, alert),
        ),
      );
    if (named.length > 0) {
      await tx
        .insert(notificationRecipient)
        .values(named.map((id) => ({ organizationId, alert, userId: id })));
    }
  });
  return { alert, ...(await alertSettingOf(organizationId, alert)) };
};

/** A new amount or address starts a new watch: the next dip below it alerts. */
export const setLowBalanceAlert = async (
  organizationId: string,
  userId: string,
  input: UpdateLowBalanceAlertInput,
) => {
  await requireManager(organizationId, userId);
  if (
    input.recipientUserId !== null &&
    !(await memberContact(organizationId, input.recipientUserId))
  ) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "organization:notifications.error.notAMember",
    });
  }
  const before = await lowBalanceAlertOf(organizationId);
  const isNewWatch =
    before.thresholdMicroSar !== input.thresholdMicroSar ||
    before.recipientUserId !== input.recipientUserId;
  await db.transaction(async (tx) => {
    await tx
      .insert(notificationSetting)
      .values({
        organizationId,
        alert: "low_balance",
        isEnabled: input.isEnabled,
        thresholdMicroSar: input.thresholdMicroSar,
        updatedBy: userId,
      })
      .onConflictDoUpdate({
        target: [notificationSetting.organizationId, notificationSetting.alert],
        set: {
          isEnabled: input.isEnabled,
          thresholdMicroSar: input.thresholdMicroSar,
          updatedAt: new Date(),
          updatedBy: userId,
        },
      });
    await tx
      .delete(notificationRecipient)
      .where(
        and(
          eq(notificationRecipient.organizationId, organizationId),
          eq(notificationRecipient.alert, "low_balance"),
        ),
      );
    if (input.recipientUserId !== null) {
      await tx.insert(notificationRecipient).values({
        organizationId,
        alert: "low_balance",
        userId: input.recipientUserId,
      });
    }
    // saving the same, or switching off and on, does not tell the same dip again
    if (isNewWatch) {
      await tx
        .delete(lowBalanceWatch)
        .where(eq(lowBalanceWatch.organizationId, organizationId));
    }
  });
  return lowBalanceAlertOf(organizationId);
};
