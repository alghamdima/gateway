"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { InferResponseType } from "hono/client";

export type AccountPlan = InferResponseType<
  (typeof api.plans)[":organizationId"]["$get"],
  200
>;
export type PlanFeature = keyof AccountPlan["features"];

export const accountPlanQuery = (organizationId: string) =>
  queryOptions({
    queryKey: ["plans", organizationId],
    queryFn: () =>
      handle(api.plans[":organizationId"].$get)({
        param: { organizationId },
      }),
  });

/** The plan of each account the signed-in user is in: a plan is one account's (ADR 0020). */
export const myAccountPlansQuery = () =>
  queryOptions({
    queryKey: ["plans", "mine"],
    queryFn: () => handle(api.plans.$get)(),
  });

/**
 * The account's plan and what it includes (SPEC B3). While it loads, every
 * feature counts as included, so nothing flashes locked; the API refuses
 * what the plan does not include either way.
 */
export const usePlan = (organizationId: string) => {
  const plan = useQuery(accountPlanQuery(organizationId));
  return {
    plan: plan.data,
    allows: (feature: PlanFeature) => plan.data?.features[feature] ?? true,
  };
};
