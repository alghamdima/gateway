import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { MEMBER_PROFILE_DAYS } from "@workspace/api/schema";
import type { InferRequestType, InferResponseType } from "hono/client";

const KEY = "members";

type MemberRoute = (typeof api.members)[":organizationId"][":userId"];

export type MemberProfile = InferResponseType<MemberRoute["$get"], 200>;
export type MemberBudgetInput = InferRequestType<
  MemberRoute["budgets"]["$put"]
>["json"];

interface OfMember {
  organizationId: string;
  userId: string;
}

const queries = {
  /** A member's profile: usage over `days`, keys, workspaces, budgets and model access. */
  profile: ({
    organizationId,
    userId,
    days,
  }: OfMember & { days: (typeof MEMBER_PROFILE_DAYS)[number] }) =>
    queryOptions({
      queryKey: [KEY, organizationId, userId, days],
      queryFn: () =>
        handle(api.members[":organizationId"][":userId"].$get)({
          param: { organizationId, userId },
          query: { days },
        }),
    }),
};

const mutations = {
  setBudget: mutationOptions({
    mutationKey: [KEY, "budget", "set"],
    mutationFn: ({
      organizationId,
      userId,
      ...json
    }: MemberBudgetInput & OfMember) =>
      handle(api.members[":organizationId"][":userId"].budgets.$put)({
        param: { organizationId, userId },
        json,
      }),
  }),
  removeBudget: mutationOptions({
    mutationKey: [KEY, "budget", "remove"],
    mutationFn: ({
      organizationId,
      userId,
      window,
    }: OfMember & { window: MemberBudgetInput["window"] }) =>
      handle(
        api.members[":organizationId"][":userId"].budgets[":window"].$delete,
      )({
        param: { organizationId, userId, window },
      }),
  }),
};

export const members = { queries, mutations, KEY };
