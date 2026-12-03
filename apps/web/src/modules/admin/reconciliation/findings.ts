/**
 * What a reconciliation run found, as stored in `reconciliation_run.findings`
 * (packages/api/src/modules/reconciliation/reconcile.ts). Every part is optional: a run keeps the
 * shape of the day it ran, and older runs lack the parts added since.
 */
export interface Findings {
  organizations?: {
    organizationId: string;
    gatewayCostUsd: number;
    ledgerCostUsd: number;
    differenceUsd: number;
  }[];
  unattributed?: { customerId: string; costUsd: number }[];
  reapedHolds?: {
    organizationId: string;
    holds: number;
    heldMicroSar: number;
  }[];
  /** Provider cost of failed attempts, never charged (SPEC D7): what the platform carried. */
  carried?: { organizationId: string; attempts: number; costUsd: number }[];
  /** Attempts that cost more than their hold: the hold's bound missed something. */
  overHold?: {
    organizationId: string;
    requestType: string;
    provider: string;
    model: string;
    attempts: number;
    heldMicroSar: number;
    costMicroSar: number;
    chargedMicroSar: number;
  }[];
  /** The ledger's own invariants (reconciliation/invariants.ts). */
  ledger?: {
    balances?: { organizationId: string; balance: number; ledgerSum: number }[];
    held?: { organizationId: string; held: number; openHolds: number }[];
    grantsWithoutLot?: { organizationId: string; entryId: string }[];
    lots?: {
      organizationId: string;
      lotsRemaining: number;
      expected: number;
    }[];
    transfers?: {
      transferId: string;
      amountMicroSar: number;
      out: number;
      in: number;
    }[];
  };
  error?: string;
}

interface Formatters {
  /** A USD amount. */
  usd: (value: number) => string;
  /** A micro-SAR amount. */
  sar: (microSar: number) => string;
}

/**
 * Every kind of finding the run holds, each as a table of readable rows; a kind with none is left
 * out. A section's name and its columns are texts under `admin:reconciliation`.
 */
export const sectionsOf = (findings: Findings, { usd, sar }: Formatters) => {
  const ledger = findings.ledger ?? {};
  const sections = [
    {
      key: "organizations",
      columns: ["organization", "gatewayCost", "ledgerCost", "difference"],
      rows: (findings.organizations ?? []).map((row) => [
        row.organizationId,
        usd(row.gatewayCostUsd),
        usd(row.ledgerCostUsd),
        usd(row.differenceUsd),
      ]),
    },
    {
      key: "unattributed",
      columns: ["customer", "cost"],
      rows: (findings.unattributed ?? []).map((row) => [
        row.customerId,
        usd(row.costUsd),
      ]),
    },
    {
      key: "reapedHolds",
      columns: ["organization", "holds", "held"],
      rows: (findings.reapedHolds ?? []).map((row) => [
        row.organizationId,
        String(row.holds),
        sar(row.heldMicroSar),
      ]),
    },
    {
      key: "carried",
      columns: ["organization", "attempts", "cost"],
      rows: (findings.carried ?? []).map((row) => [
        row.organizationId,
        String(row.attempts),
        usd(row.costUsd),
      ]),
    },
    {
      key: "overHold",
      columns: [
        "organization",
        "request",
        "attempts",
        "held",
        "cost",
        "charged",
      ],
      rows: (findings.overHold ?? []).map((row) => [
        row.organizationId,
        [row.requestType, row.provider, row.model].filter(Boolean).join(" · "),
        String(row.attempts),
        sar(row.heldMicroSar),
        sar(row.costMicroSar),
        sar(row.chargedMicroSar),
      ]),
    },
    {
      key: "balances",
      columns: ["organization", "balance", "ledgerSum"],
      rows: (ledger.balances ?? []).map((row) => [
        row.organizationId,
        sar(row.balance),
        sar(row.ledgerSum),
      ]),
    },
    {
      key: "heldCache",
      columns: ["organization", "held", "openHolds"],
      rows: (ledger.held ?? []).map((row) => [
        row.organizationId,
        sar(row.held),
        sar(row.openHolds),
      ]),
    },
    {
      key: "grantsWithoutLot",
      columns: ["organization", "entry"],
      rows: (ledger.grantsWithoutLot ?? []).map((row) => [
        row.organizationId,
        row.entryId,
      ]),
    },
    {
      key: "lots",
      columns: ["organization", "lotsRemaining", "expected"],
      rows: (ledger.lots ?? []).map((row) => [
        row.organizationId,
        sar(row.lotsRemaining),
        sar(row.expected),
      ]),
    },
    {
      key: "transfers",
      columns: ["transfer", "amount", "out", "in"],
      rows: (ledger.transfers ?? []).map((row) => [
        row.transferId,
        sar(row.amountMicroSar),
        sar(row.out),
        sar(row.in),
      ]),
    },
  ] as const;
  return sections.filter((section) => section.rows.length > 0);
};

/** How many ledger invariants the run found broken, of every kind. */
export const ledgerFindings = ({ ledger = {} }: Findings) =>
  (ledger.balances?.length ?? 0) +
  (ledger.held?.length ?? 0) +
  (ledger.grantsWithoutLot?.length ?? 0) +
  (ledger.lots?.length ?? 0) +
  (ledger.transfers?.length ?? 0);
