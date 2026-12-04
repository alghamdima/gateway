import { inArray, lt, sql } from "@workspace/db";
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
  const { keys, windowMinutes } = await listProviderLimits(gateway);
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
  // a provider answering without saying what it used: the gateway counted the tokens and
  // charged by its count (E2); staff should know which provider and model, to ask or to stop it
  const uncounted = await db.execute<{
    provider: string;
    model: string;
    answers: string;
  }>(sql`
    SELECT coalesce(metadata->>'provider', '') AS provider, coalesce(metadata->>'model', '') AS model, count(*) AS answers
      FROM credit_ledger_entry
     WHERE kind = 'usage' AND created_at >= now() - make_interval(mins => ${windowMinutes})
       AND metadata @> '{"usage_counted_by_gateway": true}'
     GROUP BY 1, 2`);
  for (const row of uncounted) {
    conditions.push({
      key: `usage:${row.provider}:${row.model}`,
      line: `${row.provider}, ${row.model}: ${number(Number(row.answers))} answers in the last hour came without usage; the gateway counted their tokens and charged by its count`,
    });
  }
  return { conditions, windowMinutes };
};

/**
 * Tells the staff named for alerts which prices followed their providers by
 * themselves (ADR 0018, amendment 2026-12-02): one message per run, one line
 * per model. Returns how many addresses took it.
 */
export const tellStaffPriceChanges = async ({
  origin,
  lines,
}: {
  origin: string;
  lines: string[];
}) => {
  const { staffAlertEmails } = await getNotificationDefaults();
  if (staffAlertEmails.length === 0) {
    logger.warn(
      "No staff are named for alerts (/admin/notification-defaults): no one was told of the price changes",
    );
  }
  let emailed = 0;
  for (const to of staffAlertEmails) {
    try {
      await sendEmail({
        to,
        template: EmailTemplate.PROVIDER_PRICE_CHANGES,
        variables: {
          url: new URL("/admin/model-prices", origin).toString(),
          lines,
        },
      });
      emailed++;
    } catch (error) {
      logger.error(error, "provider price changes email failed");
    }
  }
  return emailed;
};

/** Run every five minutes through /api/internal/provider-alerts (deploy/systemd). */
export const checkProviderAlerts = async ({
  origin,
  gateway,
  now = new Date(),
}: {
  origin: string;
  gateway?: GatewayClient;
  now?: Date;
}) => {
  const { staffAlertEmails, providerLimitAlertPercent } =
    await getNotificationDefaults();
  const { conditions, windowMinutes } = await conditionsNow(
    providerLimitAlertPercent,
    gateway,
  );
  const active = new Set(conditions.map((condition) => condition.key));

  // still there: seen now, so it is not forgotten
  if (active.size > 0) {
    await db
      .update(staffAlertState)
      .set({ lastSeenAt: now })
      .where(inArray(staffAlertState.key, [...active]));
  }
  // forgotten only once unseen for the gateway's whole window: a limit that dips and
  // recovers each minute, or readings lost to a gateway restart, do not tell it again
  const over = await db
    .delete(staffAlertState)
    .where(
      lt(
        staffAlertState.lastSeenAt,
        new Date(now.getTime() - windowMinutes * 60_000),
      ),
    )
    .returning({ key: staffAlertState.key });

  // with no one to tell, nothing is remembered: it is told once someone is named
  if (staffAlertEmails.length === 0) {
    if (conditions.length > 0) {
      logger.warn(
        "No staff are named for alerts (/admin/notification-defaults): no one was emailed",
      );
    }
    return {
      active: conditions.length,
      fresh: 0,
      over: over.length,
      emailed: 0,
    };
  }

  // new: remembered before the email leaves, so two runs at once tell once
  const claimed =
    conditions.length === 0
      ? []
      : await db
          .insert(staffAlertState)
          .values(
            conditions.map((condition) => ({
              key: condition.key,
              notifiedAt: now,
              lastSeenAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({ key: staffAlertState.key });
  const claimedKeys = new Set(claimed.map((row) => row.key));
  const lines = conditions
    .filter((condition) => claimedKeys.has(condition.key))
    .map((condition) => condition.line);

  let emailed = 0;
  if (lines.length > 0) {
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
    // no address took it: let it go, so the next run tries again
    if (emailed === 0) {
      await db
        .delete(staffAlertState)
        .where(inArray(staffAlertState.key, [...claimedKeys]));
    }
  }
  return {
    active: conditions.length,
    fresh: emailed > 0 ? lines.length : 0,
    over: over.length,
    emailed,
  };
};
