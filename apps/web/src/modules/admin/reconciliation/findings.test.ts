import { describe, expect, it } from "vitest";

import { ledgerFindings, sectionsOf } from "./findings";

const format = {
  usd: (value: number) => "$" + value.toFixed(6),
  sar: (microSar: number) => "SAR " + String(microSar / 1_000_000),
};

describe("what a reconciliation run found, as rows", () => {
  it("shows an organization's gateway cost, ledger cost and difference, and a ledger invariant", () => {
    // the run stored for 2026-12-01 on staging
    const findings = {
      ledger: {
        held: [],
        lots: [],
        balances: [{ balance: 0, ledgerSum: 10_000_000, organizationId: "b" }],
        transfers: [],
        grantsWithoutLot: [],
      },
      carried: [],
      reapedHolds: [],
      unattributed: [],
      organizations: [
        {
          differenceUsd: 0.20851155999999937,
          ledgerCostUsd: 3.880266,
          gatewayCostUsd: 4.08877756,
          organizationId: "a",
        },
      ],
    };
    expect(sectionsOf(findings, format)).toEqual([
      {
        key: "organizations",
        columns: ["organization", "gatewayCost", "ledgerCost", "difference"],
        rows: [["a", "$4.088778", "$3.880266", "$0.208512"]],
      },
      {
        key: "balances",
        columns: ["organization", "balance", "ledgerSum"],
        rows: [["b", "SAR 0", "SAR 10"]],
      },
    ]);
    expect(ledgerFindings(findings)).toBe(1);
  });

  it("reads a run stored before a kind of finding existed", () => {
    const old = { ledger: { balances: [] }, organizations: [] };
    expect(sectionsOf(old, format)).toEqual([]);
    expect(ledgerFindings(old)).toBe(0);
    expect(sectionsOf({}, format)).toEqual([]);
  });

  it("shows a charge above its hold with its request and amounts", () => {
    expect(
      sectionsOf(
        {
          overHold: [
            {
              organizationId: "a",
              requestType: "chat_completion",
              provider: "anthropic",
              model: "claude-x",
              attempts: 2,
              heldMicroSar: 2716,
              costMicroSar: 6135,
              chargedMicroSar: 6135,
            },
          ],
        },
        format,
      )[0]?.rows,
    ).toEqual([
      [
        "a",
        "chat_completion · anthropic · claude-x",
        "2",
        "SAR 0.002716",
        "SAR 0.006135",
        "SAR 0.006135",
      ],
    ]);
  });
});
