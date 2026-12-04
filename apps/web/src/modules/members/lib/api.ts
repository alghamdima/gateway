import { queryOptions } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { MEMBER_PROFILE_DAYS } from "@workspace/api/schema";
import type { InferResponseType } from "hono/client";

const KEY = "members";

type MemberRoute = (typeof api.members)[":organizationId"][":userId"];

export type MemberProfile = InferResponseType<MemberRoute["$get"], 200>;

interface OfMember {
  organizationId: string;
  userId: string;
}

const queries = {
  /** A member's profile: usage over `days`, keys, workspaces and model access. */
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

export const members = { queries, KEY };
