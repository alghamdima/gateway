import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

export type PlanComparison = InferResponseType<
  (typeof api.plans.compare)["$get"],
  200
>;
type Plan = PlanComparison["plans"][number];
type PlanId = Plan["id"];

/** A value's text: a message of `marketing:pricing.cell` and what it needs. */
export interface CellText {
  key:
    | "na"
    | "percent"
    | "feeDiscounts"
    | "models"
    | "freeModels"
    | "providers"
    | "freeProviders"
    | "custom"
    | "workspaces"
    | "dpaTerms"
    | "dpaSigned"
    | "dpaCustom"
    | "card"
    | "invoicing"
    | "byokAllowance"
    | "requestsPerDay"
    | "requestsPerMinute"
    | "requestsPerDayAndMinute"
    | "requestsPerSecond"
    | "noRateLimit"
    | "communitySupport"
    | "emailSupport"
    | "dedicatedSupport";
  params?: Record<string, string | number>;
}

/** What a cell says: included, not included, or a value. */
export type Cell =
  | { kind: "yes" }
  | { kind: "no" }
  | { kind: "text"; text: CellText };

export type RowKey =
  | "fee"
  | "models"
  | "providers"
  | "access"
  | "activity"
  | "routing"
  | "budgets"
  | "alerts"
  | "notifications"
  | "caching"
  | "managementKeys"
  | "guardrails"
  | "adminControls"
  | "dataPolicy"
  | "saudiProcessing"
  | "workspaces"
  | "dpa"
  | "sso"
  | "payment"
  | "byok"
  | "rateLimits"
  | "support";

/** Where a row's "learn more" link goes, when we have a page for it. */
export type RowLink = "models" | "providers";

export interface Row {
  key: RowKey;
  link?: RowLink;
  cells: Record<PlanId, Cell>;
}

const yes: Cell = { kind: "yes" };
const no: Cell = { kind: "no" };
const text = (key: CellText["key"], params?: CellText["params"]): Cell => ({
  kind: "text",
  text: { key, params },
});

/** The plans a row is ticked on, as OpenRouter's table places it (SPEC PLANS-05). */
const ALL: readonly PlanId[] = ["free", "standard", "business", "enterprise"];
const FROM_STANDARD: readonly PlanId[] = ["standard", "business", "enterprise"];
const FROM_BUSINESS: readonly PlanId[] = ["business", "enterprise"];
const ENTERPRISE: readonly PlanId[] = ["enterprise"];

/** A plan's fee as a percentage, as OpenRouter writes it (8%, 5.5%). */
const percent = (plan: Plan) =>
  new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(
    plan.fee.bps / 100,
  );

const format = (value: number) => new Intl.NumberFormat("en").format(value);

/**
 * The comparison table of the pricing page, row for row as OpenRouter's
 * (owner, 2026-11-29: ticks and dashes as theirs, with no "coming soon"; to be
 * checked against what is built before launch), adapted to the Saudi market:
 * processing inside Saudi Arabia instead of EU and US routing, and without
 * workload identity federation, private endpoints, managed policy enforcement
 * and contractual SLAs (an SLA is agreed in an Enterprise account's terms). The fees,
 * counts, workspace limits, rate limits, the Free plan's daily requests and the features
 * that exist (budgets, data policy) are read from what staff set.
 */
export const comparisonRows = (data: PlanComparison): Row[] => {
  const every = (cell: (plan: Plan) => Cell) =>
    Object.fromEntries(
      data.plans.map((plan) => [plan.id, cell(plan)]),
    ) as Record<PlanId, Cell>;
  const ticked = (on: readonly PlanId[]) =>
    every((plan) => (on.includes(plan.id) ? yes : no));
  const offered = data.offered;
  // no count while the gateway cannot be asked: a tick rather than a wrong number
  const count = (
    key: "models" | "freeModels" | "providers" | "freeProviders",
  ): Cell => (offered ? text(key, { count: offered[key] }) : yes);

  return [
    {
      key: "fee",
      cells: every((plan) => {
        switch (plan.id) {
          case "free":
            return text("na");
          case "enterprise":
            return text("feeDiscounts");
          default:
            return text("percent", { percent: percent(plan) });
        }
      }),
    },
    {
      key: "models",
      link: "models",
      cells: every((plan) =>
        plan.id === "free" ? count("freeModels") : count("models"),
      ),
    },
    {
      key: "providers",
      link: "providers",
      cells: every((plan) =>
        plan.id === "free" ? count("freeProviders") : count("providers"),
      ),
    },
    { key: "access", cells: ticked(ALL) },
    { key: "activity", cells: ticked(ALL) },
    { key: "routing", cells: ticked(FROM_STANDARD) },
    {
      key: "budgets",
      cells: every((plan) =>
        // a workspace's budgets are on every plan; the row is the spend controls a plan adds
        plan.features.memberBudgets || plan.features.keyLimits ? yes : no,
      ),
    },
    // the basic alerts are on every plan (ORG-09, as OpenRouter's)
    { key: "alerts", cells: ticked(ALL) },
    {
      key: "notifications",
      cells: every((plan) => (plan.features.advancedNotifications ? yes : no)),
    },
    { key: "caching", cells: ticked(FROM_STANDARD) },
    {
      key: "managementKeys",
      cells: every((plan) => (plan.features.managementKeys ? yes : no)),
    },
    {
      key: "guardrails",
      cells: every((plan) => (plan.features.guardrails ? yes : no)),
    },
    { key: "adminControls", cells: ticked(FROM_STANDARD) },
    {
      key: "dataPolicy",
      cells: every((plan) => (plan.features.dataPolicy ? yes : no)),
    },
    // processing inside Saudi Arabia, in place of OpenRouter's EU and US rows (owner, 2026-11-29)
    { key: "saudiProcessing", cells: ticked(FROM_BUSINESS) },
    {
      key: "workspaces",
      // the plan's limit, Default included (PLANS-04); none set reads as custom
      cells: every((plan) =>
        plan.maxWorkspaces === null
          ? text("custom")
          : text("workspaces", {
              count: new Intl.NumberFormat("en").format(plan.maxWorkspaces),
            }),
      ),
    },
    {
      key: "dpa",
      cells: every((plan) => {
        switch (plan.id) {
          case "business":
            return text("dpaSigned");
          case "enterprise":
            return text("dpaCustom");
          default:
            return text("dpaTerms");
        }
      }),
    },
    { key: "sso", cells: ticked(ENTERPRISE) },
    {
      key: "payment",
      cells: every((plan) => {
        switch (plan.id) {
          case "free":
            return no;
          case "enterprise":
            return text("invoicing");
          default:
            return text("card");
        }
      }),
    },
    {
      key: "byok",
      cells: every((plan) => {
        switch (plan.id) {
          case "free":
            return no;
          case "enterprise":
            return text("custom");
          default:
            return text("byokAllowance");
        }
      }),
    },
    {
      key: "rateLimits",
      cells: every((plan) => {
        const { requestsPerSecond, requestsPerMinute } = plan.rateLimits;
        const perMinute =
          requestsPerMinute === null ? null : format(requestsPerMinute);
        if (plan.id === "free") {
          // the Free plan also has its day's requests
          return perMinute === null
            ? text("requestsPerDay", { count: data.freeDailyRequests })
            : text("requestsPerDayAndMinute", {
                count: data.freeDailyRequests,
                perMinute,
              });
        }
        if (perMinute !== null) {
          return text("requestsPerMinute", { perMinute });
        }
        return requestsPerSecond === null
          ? text("noRateLimit")
          : text("requestsPerSecond", { perSecond: format(requestsPerSecond) });
      }),
    },
    {
      key: "support",
      cells: every((plan) => {
        switch (plan.id) {
          case "free":
            return text("communitySupport");
          case "enterprise":
            return text("dedicatedSupport");
          default:
            return text("emailSupport");
        }
      }),
    },
  ];
};
