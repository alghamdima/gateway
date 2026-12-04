import { eq, sql } from "@workspace/db";
import { creditAccount, lowBalanceWatch } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";
import { formatMicroSar } from "@workspace/shared/utils";

import { claimDeliveries } from "./delivery";
import { lowBalanceAlertOf } from "./settings";

/**
 * The low-balance alert (BILL-09; docs/platform/plans/notifications.md), as
 * OpenRouter's: when what an account can spend drops below its amount, one
 * email to the one member it chose (the owner by default). A balance
 * hovering near the line does not alert again: it must first come back above
 * the amount by the staff's margin. Run hourly through
 * /api/internal/low-balance (deploy/systemd).
 */

const sar = (microSar: number) =>
  formatMicroSar(microSar, "en", { maximumFractionDigits: 6 });

// a row of the raw query below: a type, because the driver wants an index signature
type Candidate = {
  organization_id: string;
  name: string;
  slug: string;
  available: string;
  watched: boolean;
};

export const checkLowBalances = async ({
  origin,
  now = new Date(),
}: {
  origin: string;
  now?: Date;
}) => {
  // accounts that have had credit at least once (a new one sits at zero and
  // is not "running low") and have not turned the alert off
  const candidates = [
    ...(await db.execute<Candidate>(sql`
      SELECT o.id AS organization_id, o.name, o.slug,
             (a.balance - a.held) AS available,
             (w.organization_id IS NOT NULL) AS watched
        FROM credit_account a
        JOIN organization o ON o.id = a.organization_id
        LEFT JOIN low_balance_watch w ON w.organization_id = a.organization_id
       WHERE NOT EXISTS (
               SELECT 1 FROM notification_setting s
                WHERE s.organization_id = a.organization_id
                  AND s.alert = 'low_balance' AND NOT s.is_enabled)
         AND EXISTS (
               SELECT 1 FROM credit_ledger_entry e
                WHERE e.organization_id = a.organization_id AND e.amount > 0)`)),
  ];

  let emailed = 0;
  let cleared = 0;
  for (const org of candidates) {
    const available = Number(org.available);
    const alert = await lowBalanceAlertOf(org.organization_id);
    const threshold = alert.effectiveThresholdMicroSar;

    if (org.watched) {
      // back clearly above the line: the next dip alerts again
      if (available >= threshold + alert.rearmMarginMicroSar) {
        await db
          .delete(lowBalanceWatch)
          .where(eq(lowBalanceWatch.organizationId, org.organization_id));
        cleared++;
      }
      continue;
    }
    if (available >= threshold) {
      continue;
    }

    // the watch first, so a failure while emailing does not send twice next hour;
    // a run at the same moment that already started this dip wins
    const [started] = await db
      .insert(lowBalanceWatch)
      .values({ organizationId: org.organization_id, notifiedAt: now })
      .onConflictDoNothing()
      .returning({ notifiedAt: lowBalanceWatch.notifiedAt });
    if (!started || !alert.recipient) {
      continue;
    }
    const claimed = await claimDeliveries({
      organizationId: org.organization_id,
      alert: "low_balance",
      eventKey: `dip:${started.notifiedAt.toISOString()}`,
      userIds: [alert.recipient.userId],
    });
    if (!claimed.has(alert.recipient.userId)) {
      continue;
    }
    try {
      await sendEmail({
        to: alert.recipient.email,
        template: EmailTemplate.LOW_BALANCE,
        variables: {
          url: new URL(`/dashboard/${org.slug}/credits`, origin).toString(),
          organization: org.name,
          available: sar(available),
          threshold: sar(threshold),
        },
      });
      emailed++;
    } catch (error) {
      logger.error(
        error,
        `low-balance email for ${org.organization_id} failed`,
      );
    }
  }
  return { checked: candidates.length, emailed, cleared };
};

/**
 * Whether an account is below its low-balance amount now, for the banner in
 * the app (BILL-09). A turned-off alert shows no banner either.
 */
export const lowBalanceStatus = async (organizationId: string) => {
  // as the job: an account that never had credit is not running low
  const [account] = await db
    .select({
      available: sql<string>`${creditAccount.balance} - ${creditAccount.held}`,
      hadCredit: sql<boolean>`exists (select 1 from credit_ledger_entry e
        where e.organization_id = ${organizationId} and e.amount > 0)`,
    })
    .from(creditAccount)
    .where(eq(creditAccount.organizationId, organizationId));
  const alert = await lowBalanceAlertOf(organizationId);
  const available = Number(account?.available ?? 0);
  return {
    isLow:
      account?.hadCredit === true &&
      alert.isEnabled &&
      available < alert.effectiveThresholdMicroSar,
    availableMicroSar: available,
    thresholdMicroSar: alert.effectiveThresholdMicroSar,
  };
};
