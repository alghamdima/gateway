import { inArray } from "@workspace/db";
import { staffAlertState } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";

import { listProviderLimits } from "../providers/limits";
import { getNotificationDefaults } from "./defaults";

import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * Alerts for staff about our own accounts with the providers (ADR 0023's
 * "not built"; docs/platform/plans/notifications.md, stage 5): a limit of
 * ours nearly used up, and a provider refusing our account (its balance or
 * spend cap, a refused key, no access). Read from what the gateway observed,
 * the same figures /admin/providers shows. Each condition is told once, and
 * again only after it has been over: staff_alert_state remembers which.
 */

/** A provider's own rate limit answering 429 is everyday traffic; these three mean our account needs someone. */
const REFUSALS_FOR_STAFF = new Set(["quota", "credential", "access"]);

const REFUSAL_WORDS: Record<string, string> = {
  quota: "its balance or spend cap is used up",
  credential: "it refuses our key",
  access: "our account has no access",
};

const number = (value: number) => value.toLocaleString("en");

interface Condition {
  key: string;
  line: string;
}

/** What needs staff now, from the gateway's latest readings. */
const conditionsNow = async (percent: number, gateway?: GatewayClient) => {
  const { keys } = await listProviderLimits(gateway);
  const conditions: Condition[] = [];
  for (const key of keys) {
    const name = key.keyName || key.keyId;
    for (const model of key.models) {
      for (const limit of model.limits) {
        if (
          limit.limit === null ||
          limit.remaining === null ||
          limit.limit <= 0
        ) {
          continue;
        }
        // integers only: remaining / limit <= percent / 100
        if (limit.remaining * 100 <= limit.limit * percent) {
          conditions.push({
            key: `limit:${key.provider}:${key.keyId}:${model.model}:${limit.name}`,
            line: `${key.provider}, key ${name}: ${limit.name} for ${model.model} at ${Math.floor(
              (limit.remaining * 100) / limit.limit,
            )}% left (${number(limit.remaining)} of ${number(limit.limit)})`,
          });
        }
      }
    }
    for (const refusal of key.refusals) {
      if (REFUSALS_FOR_STAFF.has(refusal.class) && refusal.inWindow > 0) {
        conditions.push({
          key: `refusal:${key.provider}:${key.keyId}:${refusal.class}`,
          line: `${key.provider}, key ${name}: ${REFUSAL_WORDS[refusal.class] ?? refusal.class} (${number(refusal.inWindow)} refused in the last hour)`,
        });
      }
    }
  }
  return conditions;
};

/** Run every five minutes through /api/internal/provider-alerts (deploy/systemd). */
export const checkProviderAlerts = async ({
  origin,
  gateway,
}: {
  origin: string;
  gateway?: GatewayClient;
}) => {
  const { staffAlertEmails, providerLimitAlertPercent } =
    await getNotificationDefaults();
  const now = await conditionsNow(providerLimitAlertPercent, gateway);
  const told = new Set(
    (await db.select({ key: staffAlertState.key }).from(staffAlertState)).map(
      (row) => row.key,
    ),
  );
  const active = new Set(now.map((condition) => condition.key));

  // over: forgotten, so it is told again if it comes back
  const over = [...told].filter((key) => !active.has(key));
  if (over.length > 0) {
    await db.delete(staffAlertState).where(inArray(staffAlertState.key, over));
  }

  // new: remembered before the email leaves, so two runs at once tell once
  const fresh = now.filter((condition) => !told.has(condition.key));
  const claimed =
    fresh.length === 0
      ? []
      : await db
          .insert(staffAlertState)
          .values(fresh.map((condition) => ({ key: condition.key })))
          .onConflictDoNothing()
          .returning({ key: staffAlertState.key });
  const claimedKeys = new Set(claimed.map((row) => row.key));
  const lines = fresh
    .filter((condition) => claimedKeys.has(condition.key))
    .map((condition) => condition.line);

  let emailed = 0;
  if (lines.length > 0) {
    if (staffAlertEmails.length === 0) {
      logger.warn(
        "No staff are named for alerts (/admin/notification-defaults): no one was emailed",
      );
    }
    for (const to of staffAlertEmails) {
      try {
        await sendEmail({
          to,
          template: EmailTemplate.PROVIDER_ALERT,
          variables: {
            url: new URL("/admin/providers", origin).toString(),
            lines,
          },
        });
        emailed++;
      } catch (error) {
        logger.error(error, "provider alert email failed");
      }
    }
  }
  return {
    active: now.length,
    fresh: lines.length,
    over: over.length,
    emailed,
  };
};
