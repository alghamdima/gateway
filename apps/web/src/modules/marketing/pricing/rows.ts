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
    | "fee"
    | "feeOnRequest"
    | "noPurchase"
    | "listPrice"
    | "models"
    | "providers"
    | "freeModels"
    | "freeProviders"
    | "addOn"
    | "moreWorkspaces"
    | "upToWorkspaces"
    | "defaultOnly"
    | "invoicing"
    | "card"
    | "dailyLimit"
    | "higherLimits"
    | "providerLimits"
    | "dedicatedSupport"
    | "contactForm";
  params?: Record<string, string | number>;
}

/** What a cell says: included, not, a value, or planned but not built yet. */
export type Cell =
  | { kind: "yes" }
  | { kind: "no" }
  | { kind: "text"; text: CellText }
  | { kind: "soon"; text?: CellText };

export type RowKey =
  | "fee"
  | "inference"
  | "models"
  | "providers"
  | "api"
  | "chat"
  | "activity"
  | "routing"
  | "budgets"
  | "notifications"
  | "caching"
  | "managementKeys"
  | "roles"
  | "dataPolicy"
  | "regions"
  | "identityFederation"
  | "privateEndpoints"
  | "workspaces"
  | "dpa"
  | "managedPolicy"
  | "sso"
  | "sla"
  | "payment"
  | "byok"
  | "rateLimits"
  | "support";

export interface Row {
  key: RowKey;
  cells: Record<PlanId, Cell>;
}

const yes: Cell = { kind: "yes" };
const no: Cell = { kind: "no" };
const soon = (key?: CellText["key"]): Cell =>
  key ? { kind: "soon", text: { key } } : { kind: "soon" };
const text = (key: CellText["key"], params?: CellText["params"]): Cell => ({
  kind: "text",
  text: { key, params },
});
const isFree = (plan: Plan) => plan.id === "free";
const isEnterprise = (plan: Plan) => plan.id === "enterprise";

/** Where the spec places a feature not built yet (SPEC PLANS-05, as OpenRouter's table). */
const FROM_STANDARD: readonly PlanId[] = ["standard", "business", "enterprise"];
const FROM_BUSINESS: readonly PlanId[] = ["business", "enterprise"];
const ENTERPRISE: readonly PlanId[] = ["enterprise"];

/**
 * The comparison table of the pricing page (PLANS-07; owner, 2026-11-29: the
 * rows of OpenRouter's page). A row for something built reads what staff set
 * (each plan's features, the fee, what is on offer); a row for something not
 * built yet says so, on the plans the spec gives it, so the page promises
 * nothing the product does not do. `formatFee` writes a plan's fee
 * (PLANS-02: each plan has its own, or the platform default).
 */
export const comparisonRows = (
  data: PlanComparison,
  formatFee: (fee: Plan["fee"]) => string,
): Row[] => {
  const every = (cell: Cell | ((plan: Plan) => Cell)) =>
    Object.fromEntries(
      data.plans.map((plan) => [
        plan.id,
        typeof cell === "function" ? cell(plan) : cell,
      ]),
    ) as Record<PlanId, Cell>;
  const planned = (on: readonly PlanId[], key?: CellText["key"]) =>
    every((plan) => (on.includes(plan.id) ? soon(key) : no));
  const feature = (
    name: keyof Plan["features"],
    included: Cell = yes,
    excluded: Cell = no,
  ) => every((plan) => (plan.features[name] ? included : excluded));
  // no count while the gateway cannot be asked: "included" rather than a wrong number
  const count = (key: "models" | "providers") => {
    const value = data.offered?.[key];
    return value === undefined ? yes : text(key, { count: value });
  };

  return [
    {
      key: "fee",
      cells: every((plan) =>
        isFree(plan)
          ? text("noPurchase")
          : isEnterprise(plan)
            ? text("feeOnRequest", { fee: formatFee(plan.fee) })
            : text("fee", { fee: formatFee(plan.fee) }),
      ),
    },
    { key: "inference", cells: every(text("listPrice")) },
    {
      key: "models",
      cells: every((plan) =>
        isFree(plan) ? soon("freeModels") : count("models"),
      ),
    },
    {
      key: "providers",
      cells: every((plan) =>
        isFree(plan) ? soon("freeProviders") : count("providers"),
      ),
    },
    { key: "api", cells: every(yes) },
    { key: "chat", cells: every(soon()) },
    { key: "activity", cells: every(yes) },
    { key: "routing", cells: planned(FROM_STANDARD) },
    {
      key: "budgets",
      cells: every((plan) =>
        plan.features.workspaceBudgets ||
        plan.features.memberBudgets ||
        plan.features.keyLimits
          ? yes
          : no,
      ),
    },
    { key: "notifications", cells: planned(FROM_BUSINESS) },
    { key: "caching", cells: every(yes) },
    { key: "managementKeys", cells: planned(FROM_STANDARD) },
    { key: "roles", cells: every(yes) },
    { key: "dataPolicy", cells: feature("dataPolicy") },
    { key: "regions", cells: feature("dataPolicy") },
    { key: "identityFederation", cells: planned(FROM_BUSINESS) },
    { key: "privateEndpoints", cells: planned(ENTERPRISE, "addOn") },
    {
      key: "workspaces",
      // the plan's limit counts Default (PLANS-04)
      cells: every((plan) =>
        !plan.features.workspaces || plan.maxWorkspaces === 1
          ? text("defaultOnly")
          : plan.maxWorkspaces === null
            ? text("moreWorkspaces")
            : text("upToWorkspaces", { count: plan.maxWorkspaces }),
      ),
    },
    { key: "dpa", cells: every(soon()) },
    { key: "managedPolicy", cells: planned(ENTERPRISE) },
    { key: "sso", cells: planned(ENTERPRISE) },
    { key: "sla", cells: planned(ENTERPRISE) },
    {
      key: "payment",
      cells: every((plan) =>
        isFree(plan)
          ? no
          : isEnterprise(plan)
            ? soon("invoicing")
            : text("card"),
      ),
    },
    { key: "byok", cells: planned(FROM_STANDARD) },
    {
      key: "rateLimits",
      cells: every((plan) =>
        isFree(plan)
          ? soon("dailyLimit")
          : isEnterprise(plan)
            ? text("higherLimits")
            : text("providerLimits"),
      ),
    },
    {
      key: "support",
      cells: every((plan) =>
        isEnterprise(plan) ? soon("dedicatedSupport") : text("contactForm"),
      ),
    },
  ];
};
