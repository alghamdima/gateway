import { sql } from "@workspace/db";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";
import { formatMicroSar } from "@workspace/shared/utils";

import { getNotificationDefaults } from "./defaults";
import { claimDeliveries } from "./delivery";
import { deliverToDestinations } from "./destinations";
import { alertSettingOf, recipientsOf } from "./recipients";

import type { Transport } from "./outbound";

/**
 * The spend alerts (docs/platform/plans/notifications.md, stage 3; ORG-09):
 * a workspace's budget, a member's budget (ours) or a key's own limit has
 * reached a share of itself, 80% and 100% unless the account chose others, as
 * OpenRouter's. Spend is counted as the credits plugin counts it when it
 * takes a hold (its window, its charges, its open holds), read only: the hold
 * path is not touched. Each share alerts once per subject and window.
 */

/** Two decimals, and as many more as a small amount needs to be read. */
const sar = (microSar: number) =>
  formatMicroSar(microSar, "en", { maximumFractionDigits: 6 });

type SpendAlert = "workspace_budget" | "member_budget" | "key_spend";
type Window = "daily" | "weekly" | "monthly" | "lifetime";

// a row of the raw queries below: a type, because the driver wants an index signature
type LimitRow = {
  organization_id: string;
  organization: string;
  slug: string;
  /** The workspace, member or key the limit is on. */
  subject_id: string;
  subject: string;
  /** The member told on top of the roles: the budget's member, the key's member. */
  member_user_id: string | null;
  window: string;
  window_start: string;
  limit_micro_sar: string;
  spent: string;
};

const WINDOW_START = sql`key_limit_window_start(b."window"::text, now() AT TIME ZONE 'UTC')`;

/** Every workspace budget with what its workspace spent in the window, open holds included (the plugin's workspaceSpendSQL). */
const workspaceRows = () =>
  db.execute<LimitRow>(sql`
    SELECT w.organization_id, o.name AS organization, o.slug, w.id AS subject_id, w.name AS subject,
           NULL::text AS member_user_id, b."window", ${WINDOW_START}::text AS window_start, b.limit_micro_sar,
           coalesce((SELECT -sum(e.amount) FROM credit_ledger_entry e
                      WHERE e.workspace_id = w.id AND e.kind = 'usage' AND e.created_at >= ${WINDOW_START}), 0)
         + coalesce((SELECT sum(r.amount) FROM credit_reservation r
                      WHERE r.workspace_id = w.id AND r.settled_at IS NULL), 0) AS spent
      FROM workspace_budget b
      JOIN workspace w ON w.id = b.workspace_id
      JOIN organization o ON o.id = w.organization_id`);

/** Every budget of a current member with what they spent in the window (the plugin's memberSpendSQL). */
const memberRows = () =>
  db.execute<LimitRow>(sql`
    SELECT b.organization_id, o.name AS organization, o.slug, b.user_id AS subject_id, u.name AS subject,
           b.user_id AS member_user_id, b."window", ${WINDOW_START}::text AS window_start, b.limit_micro_sar,
           coalesce((SELECT -sum(e.amount) FROM credit_ledger_entry e
                      WHERE e.organization_id = b.organization_id AND e.member_user_id = b.user_id
                        AND e.kind = 'usage' AND e.created_at >= ${WINDOW_START}), 0)
         + coalesce((SELECT sum(r.amount) FROM credit_reservation r
                      WHERE r.organization_id = b.organization_id AND r.member_user_id = b.user_id
                        AND r.settled_at IS NULL), 0) AS spent
      FROM member_budget b
      JOIN organization o ON o.id = b.organization_id
      JOIN member m ON m.organization_id = b.organization_id AND m.user_id = b.user_id
      JOIN "user" u ON u.id = b.user_id`);

/** Every working key with a limit of its own and what it spent in its window (the plugin's keySpendSQL). */
const keyRows = () =>
  db.execute<LimitRow>(sql`
    SELECT b.organization_id, o.name AS organization, o.slug, b.id AS subject_id, b.name AS subject,
           b.created_by AS member_user_id, coalesce(b.limit_reset, 'lifetime') AS "window",
           key_limit_window_start(b.limit_reset::text, now() AT TIME ZONE 'UTC')::text AS window_start,
           b.limit_micro_sar,
           coalesce((SELECT -sum(e.amount) FROM credit_ledger_entry e
                      WHERE e.virtual_key_id = b.virtual_key_id AND e.kind = 'usage'
                        AND e.created_at >= key_limit_window_start(b.limit_reset::text, now() AT TIME ZONE 'UTC')), 0)
         + coalesce((SELECT sum(r.amount) FROM credit_reservation r
                      WHERE r.virtual_key_id = b.virtual_key_id AND r.settled_at IS NULL), 0) AS spent
      FROM api_key b
      JOIN organization o ON o.id = b.organization_id
     WHERE b.limit_micro_sar IS NOT NULL AND b.disabled_at IS NULL
       AND (b.expires_at IS NULL OR b.expires_at > now())`);

const PAGE: Record<SpendAlert, (slug: string, id: string) => string> = {
  workspace_budget: (slug, id) => `/dashboard/${slug}/workspaces/${id}`,
  member_budget: (slug, id) =>
    `/dashboard/${slug}/members/${encodeURIComponent(id)}`,
  key_spend: (slug, id) => `/dashboard/${slug}/keys/${id}`,
};

const KIND = {
  workspace_budget: "workspace",
  member_budget: "member",
  key_spend: "key",
} as const;

const WINDOWS = new Set(["daily", "weekly", "monthly"]);

const checkRows = async (
  alert: SpendAlert,
  rows: Iterable<LimitRow>,
  defaultShares: number[],
  origin: string,
  transport: Transport | undefined,
) => {
  let emailed = 0;
  // one account's shares are read once, however many limits it has
  const sharesOf = new Map<string, number[]>();
  for (const row of rows) {
    const limit = Number(row.limit_micro_sar);
    const spent = Number(row.spent);
    if (limit <= 0 || spent <= 0) continue;
    let shares = sharesOf.get(row.organization_id);
    if (!shares) {
      shares =
        (await alertSettingOf(row.organization_id, alert)).sharesPercent ??
        defaultShares;
      sharesOf.set(row.organization_id, shares);
    }
    // integers only: spent / limit >= share / 100
    const crossed = shares.filter((share) => spent * 100 >= limit * share);
    if (crossed.length === 0) continue;
    const recipients = await recipientsOf(
      row.organization_id,
      alert,
      row.member_user_id ? [row.member_user_id] : [],
    );
    const share = Math.max(...crossed);
    // the limit is part of the event: a limit raised after an alert alerts again at its new shares
    const eventKeys = crossed.map(
      (crossedShare) =>
        `${row.subject_id}:${row.window}:${row.window_start}:${limit}:${crossedShare}`,
    );
    const url = new URL(
      PAGE[alert](row.slug, row.subject_id),
      origin,
    ).toString();
    const window = WINDOWS.has(row.window)
      ? (row.window as Window)
      : "lifetime";
    // Slack and webhooks take the budget alerts; a key's spend is email only (OpenRouter)
    if (alert !== "key_spend") {
      await deliverToDestinations({
        organizationId: row.organization_id,
        alert,
        // every share crossed, as the emails do: a later run never says a lower one
        eventKeys,
        transport,
        message: {
          type: alert,
          text: `The ${KIND[alert]} ${row.subject} has reached ${share}% of its ${window} limit: ${sar(spent)} of ${sar(limit)}. ${url}`,
          organization: { id: row.organization_id, name: row.organization },
          data: {
            kind: KIND[alert],
            id: row.subject_id,
            name: row.subject,
            share_percent: share,
            spent_micro_sar: spent,
            limit_micro_sar: limit,
            window,
            url,
          },
        },
      });
    }
    if (recipients.length === 0) continue;
    // each share crossed is claimed, so none alerts later; one email says the highest
    const told = new Set<string>();
    for (const eventKey of eventKeys) {
      const claimed = await claimDeliveries({
        organizationId: row.organization_id,
        alert,
        eventKey,
        userIds: recipients.map((recipient) => recipient.userId),
      });
      for (const userId of claimed) told.add(userId);
    }
    for (const recipient of recipients) {
      if (!told.has(recipient.userId)) continue;
      try {
        await sendEmail({
          to: recipient.email,
          template: EmailTemplate.SPEND_LIMIT,
          variables: {
            url,
            organization: row.organization,
            kind: KIND[alert],
            subject: row.subject,
            share,
            spent: sar(spent),
            limit: sar(limit),
            window,
          },
        });
        emailed++;
      } catch (error) {
        logger.error(error, `${alert} email failed`);
      }
    }
  }
  return emailed;
};

/** Run every few minutes through /api/internal/spend-alerts (deploy/systemd). */
export const checkSpendAlerts = async ({
  origin,
  transport,
}: {
  origin: string;
  /** How destinations are reached; replaced in tests. */
  transport?: Transport;
}) => {
  const { sharesPercent } = await getNotificationDefaults();
  const [workspaces, members, keys] = await Promise.all([
    workspaceRows(),
    memberRows(),
    keyRows(),
  ]);
  return {
    workspaces: await checkRows(
      "workspace_budget",
      workspaces,
      sharesPercent,
      origin,
      transport,
    ),
    members: await checkRows(
      "member_budget",
      members,
      sharesPercent,
      origin,
      transport,
    ),
    keys: await checkRows("key_spend", keys, sharesPercent, origin, transport),
  };
};
