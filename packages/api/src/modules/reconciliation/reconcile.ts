import { and, desc, eq, gte, lt, sql } from "@workspace/db";
import {
  creditLedgerEntry,
  gatewayCustomer,
  reconciliationRun,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";

import { getNotificationDefaults } from "../notifications/defaults";
import { checkLedgerInvariants, hasLedgerFindings } from "./invariants";

import type { LedgerInvariantFindings } from "./invariants";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The daily check that the gateway and the ledger agree (step 10.1 in
 * docs/platform/PLAN.md). For one UTC day it compares, per organization, the
 * provider cost the gateway logged with the provider cost the ledger
 * recorded on each usage entry, cost_micro_usd: both in USD (ADR 0005), so
 * neither the USD to SAR rate nor its changes can make them
 * differ (ADR 0017). It also lists charges lost because a
 * hold was reaped without a settlement, and charges above their hold. A request that starts before
 * midnight and settles after it is logged on one day and charged on the
 * next, so a small difference on a busy organization can be that.
 */

const DAY_MS = 86_400_000;
/**
 * Differences under the staff's tolerances are rounding: an absolute one in
 * micro-USD and one relative to the larger side, in parts per million
 * (ADMIN-14; /admin/notification-defaults).
 */
const tolerances = async () => {
  const defaults = await getNotificationDefaults();
  return {
    usd: defaults.reconciliationToleranceMicroUsd / 1_000_000,
    ratio: defaults.reconciliationToleranceRatioPpm / 1_000_000,
  };
};
/**
 * Each entry's cost_micro_usd is rounded half up to the micro-USD, so the
 * ledger's sum may be off the gateway's by up to half a micro-USD per entry.
 */
const ROUNDING_PER_ENTRY_USD = 0.0000005;

export interface OrganizationDifference {
  organizationId: string;
  gatewayCostUsd: number;
  ledgerCostUsd: number;
  differenceUsd: number;
}

/** micro-USD to USD. */
const MICRO_USD = 1_000_000;

export interface ReapedHolds {
  organizationId: string;
  holds: number;
  heldMicroSar: number;
}

/**
 * Attempts that cost more than their hold, per organization, request type,
 * provider and model. Every limit is checked against the hold, so its bound
 * missed something the provider billed (.agents/rules/billing.md). A charged
 * one is charged in full and its entry marked charged_over_hold by the
 * gateway; a failed one is not charged (SPEC D7), writes no entry, and is
 * found by its hold's uncharged cost: its request type is "failed attempt"
 * and its provider and model are not known here.
 */
export interface OverHold {
  organizationId: string;
  requestType: string;
  provider: string;
  model: string;
  attempts: number;
  heldMicroSar: number;
  /** What the provider billed, at each hold's rate. */
  costMicroSar: number;
  chargedMicroSar: number;
}

export interface ReconciliationFindings {
  organizations: OrganizationDifference[];
  /** Gateway cost no organization owns: "unassigned", or a customer we do not map. */
  unattributed: { customerId: string; costUsd: number }[];
  reapedHolds: ReapedHolds[];
  /**
   * What providers billed for attempts that were not charged (SPEC D7: a
   * failed attempt never is), per organization: the cost the platform carried.
   * Counted on the ledger's side, since the gateway logs it too.
   */
  carried: { organizationId: string; attempts: number; costUsd: number }[];
  overHold: OverHold[];
  checkedOrganizations: number;
  /** The ledger's own invariants: balance and held caches, grants and their lots (ADR 0019). */
  ledger: LedgerInvariantFindings;
  error?: string;
}

export type ReconciliationStatus = "ok" | "mismatch" | "error";

/** The UTC day before `now`. */
export const previousDay = (now: Date) => {
  const to = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  return { from: new Date(to.getTime() - DAY_MS), to };
};

export const reconcile = async (
  { from, to }: { from: Date; to: Date },
  gateway: GatewayClient = getGateway(),
): Promise<{
  id: string;
  status: ReconciliationStatus;
  findings: ReconciliationFindings;
}> => {
  let findings: ReconciliationFindings;
  let status: ReconciliationStatus;
  try {
    findings = await compare({ from, to }, gateway);
    status =
      findings.organizations.length > 0 ||
      findings.unattributed.length > 0 ||
      findings.reapedHolds.length > 0 ||
      findings.overHold.length > 0 ||
      hasLedgerFindings(findings.ledger)
        ? "mismatch"
        : "ok";
  } catch (error) {
    logger.error(error, "reconciliation could not read its sources");
    findings = {
      organizations: [],
      unattributed: [],
      reapedHolds: [],
      carried: [],
      overHold: [],
      checkedOrganizations: 0,
      ledger: {
        balances: [],
        held: [],
        grantsWithoutLot: [],
        lots: [],
        transfers: [],
      },
      error: error instanceof Error ? error.message : String(error),
    };
    status = "error";
  }

  const [run] = await db
    .insert(reconciliationRun)
    .values({
      periodStart: from,
      periodEnd: to,
      status,
      findings: { ...findings },
    })
    .returning({ id: reconciliationRun.id });
  if (!run) {
    throw new Error("reconciliation_run insert returned no row");
  }
  return { id: run.id, status, findings };
};

const compare = async (
  { from, to }: { from: Date; to: Date },
  gateway: GatewayClient,
): Promise<ReconciliationFindings> => {
  const inWindow = and(
    gte(creditLedgerEntry.createdAt, from),
    lt(creditLedgerEntry.createdAt, to),
  );
  const [
    gatewayCosts,
    customers,
    ledgerCosts,
    reaped,
    carriedCosts,
    overHold,
    ledger,
  ] = await Promise.all([
    gateway.getCustomerCosts(from, to),
    db
      .select({
        organizationId: gatewayCustomer.organizationId,
        customerId: gatewayCustomer.customerId,
      })
      .from(gatewayCustomer),
    db
      .select({
        organizationId: creditLedgerEntry.organizationId,
        costMicroUsd: sql<string>`coalesce(sum(${creditLedgerEntry.costMicroUsd}), 0)`,
        entries: sql<string>`count(*)`,
      })
      .from(creditLedgerEntry)
      .where(and(eq(creditLedgerEntry.kind, "usage"), inWindow))
      .groupBy(creditLedgerEntry.organizationId),
    // a hold closed after its expiry was released by the reaper; with no usage
    // entry for it, the attempt's charge never reached the ledger
    db.execute<{ organization_id: string; holds: string; held: string }>(sql`
      SELECT r.organization_id, count(*) AS holds, sum(r.amount) AS held
        FROM credit_reservation r
       WHERE r.settled_at >= ${from.toISOString()}::timestamp
         AND r.settled_at < ${to.toISOString()}::timestamp
         AND r.settled_at >= r.expires_at
         -- a refund's hold (credit_reservation refund:<request>) charges nothing
         AND r.id NOT LIKE 'refund:%'
         AND NOT EXISTS (
           SELECT 1 FROM credit_ledger_entry e WHERE e.idempotency_key = 'usage:' || r.id
         )
       GROUP BY r.organization_id`),
    // attempts settled without a charge although the provider billed (SPEC D7)
    db.execute<{
      organization_id: string;
      attempts: string;
      cost: string;
    }>(sql`
      SELECT r.organization_id, count(*) AS attempts, sum(r.uncharged_cost_micro_usd) AS cost
        FROM credit_reservation r
       WHERE r.settled_at >= ${from.toISOString()}::timestamp
         AND r.settled_at < ${to.toISOString()}::timestamp
         AND r.uncharged_cost_micro_usd IS NOT NULL
       GROUP BY r.organization_id`),
    // attempts that cost more than their hold: the entries the gateway marked, and
    // the failed attempts whose uncharged cost, at the hold's rate, is above the hold
    db.execute<{
      organization_id: string;
      request_type: string;
      provider: string;
      model: string;
      attempts: string;
      held: string;
      cost: string;
      charged: string;
    }>(sql`
      SELECT organization_id,
             coalesce(metadata->>'request_type', '') AS request_type,
             coalesce(metadata->>'provider', '') AS provider,
             coalesce(metadata->>'model', '') AS model,
             count(*) AS attempts,
             sum((metadata->>'held')::bigint) AS held,
             sum(-amount) AS cost,
             sum(-amount) AS charged
        FROM credit_ledger_entry
       WHERE kind = 'usage'
         AND created_at >= ${from.toISOString()}::timestamp
         AND created_at < ${to.toISOString()}::timestamp
         AND metadata @> '{"charged_over_hold": true}'
       GROUP BY 1, 2, 3, 4
      UNION ALL
      SELECT r.organization_id, 'failed attempt', '', '', count(*), sum(r.amount),
             sum(round(r.uncharged_cost_micro_usd::numeric * r.effective_usd_to_sar_rate_e6 / 1000000)), 0
        FROM credit_reservation r
       WHERE r.settled_at >= ${from.toISOString()}::timestamp
         AND r.settled_at < ${to.toISOString()}::timestamp
         AND round(r.uncharged_cost_micro_usd::numeric * r.effective_usd_to_sar_rate_e6 / 1000000) > r.amount
       GROUP BY 1
       ORDER BY 1, 2, 3, 4`),
    checkLedgerInvariants(),
  ]);

  const tolerance = await tolerances();
  const organizationOf = new Map(
    customers.map((c) => [c.customerId, c.organizationId]),
  );
  const gatewayByOrganization = new Map<string, number>();
  const unattributed: ReconciliationFindings["unattributed"] = [];
  for (const row of gatewayCosts) {
    const organizationId = organizationOf.get(row.customerId);
    if (organizationId) {
      gatewayByOrganization.set(organizationId, row.costUsd);
    } else if (row.costUsd > tolerance.usd) {
      unattributed.push({ customerId: row.customerId, costUsd: row.costUsd });
    }
  }
  const carried = [...carriedCosts].map((row) => ({
    organizationId: row.organization_id,
    attempts: Number(row.attempts),
    costUsd: Number(row.cost) / MICRO_USD,
  }));
  const ledgerByOrganization = new Map(
    ledgerCosts.map((row) => [
      row.organizationId,
      {
        costUsd: Number(row.costMicroUsd) / MICRO_USD,
        entries: Number(row.entries),
      },
    ]),
  );
  // the provider cost of an uncharged attempt is on its hold, not on an entry
  for (const row of carried) {
    const current = ledgerByOrganization.get(row.organizationId) ?? {
      costUsd: 0,
      entries: 0,
    };
    ledgerByOrganization.set(row.organizationId, {
      costUsd: current.costUsd + row.costUsd,
      entries: current.entries + row.attempts,
    });
  }

  const organizationIds = new Set([
    ...gatewayByOrganization.keys(),
    ...ledgerByOrganization.keys(),
  ]);
  const organizations: OrganizationDifference[] = [];
  for (const organizationId of organizationIds) {
    const gatewayCostUsd = gatewayByOrganization.get(organizationId) ?? 0;
    const ledger = ledgerByOrganization.get(organizationId);
    const ledgerCostUsd = ledger?.costUsd ?? 0;
    const differenceUsd = gatewayCostUsd - ledgerCostUsd;
    const allowed = Math.max(
      tolerance.usd,
      ROUNDING_PER_ENTRY_USD * (ledger?.entries ?? 0),
      tolerance.ratio * Math.max(gatewayCostUsd, ledgerCostUsd),
    );
    if (Math.abs(differenceUsd) > allowed) {
      organizations.push({
        organizationId,
        gatewayCostUsd,
        ledgerCostUsd,
        differenceUsd,
      });
    }
  }
  organizations.sort(
    (a, b) => Math.abs(b.differenceUsd) - Math.abs(a.differenceUsd),
  );

  return {
    organizations,
    unattributed,
    reapedHolds: [...reaped].map((row) => ({
      organizationId: row.organization_id,
      holds: Number(row.holds),
      heldMicroSar: Number(row.held),
    })),
    carried,
    overHold: [...overHold].map((row) => ({
      organizationId: row.organization_id,
      requestType: row.request_type,
      provider: row.provider,
      model: row.model,
      attempts: Number(row.attempts),
      heldMicroSar: Number(row.held),
      costMicroSar: Number(row.cost),
      chargedMicroSar: Number(row.charged),
    })),
    checkedOrganizations: organizationIds.size,
    ledger,
  };
};

export const listReconciliationRuns = async (limit = 30) =>
  db
    .select()
    .from(reconciliationRun)
    .orderBy(
      desc(reconciliationRun.periodStart),
      desc(reconciliationRun.createdAt),
    )
    .limit(limit);
