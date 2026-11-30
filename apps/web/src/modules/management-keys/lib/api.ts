import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { InferRequestType, InferResponseType } from "hono/client";

const KEY = "management-keys";

type Route = (typeof api)["management-keys"][":organizationId"];

export type ManagementKeyRow = InferResponseType<Route["$get"], 200>[number];

const queries = {
  list: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId],
      queryFn: () =>
        handle(api["management-keys"][":organizationId"].$get)({
          param: { organizationId },
        }),
    }),
};

const mutations = {
  create: mutationOptions({
    mutationKey: [KEY, "create"],
    mutationFn: ({
      organizationId,
      ...json
    }: InferRequestType<Route["$post"]>["json"] & { organizationId: string }) =>
      handle(api["management-keys"][":organizationId"].$post)({
        param: { organizationId },
        json,
      }),
  }),
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    mutationFn: ({
      organizationId,
      id,
      disabled,
    }: {
      organizationId: string;
      id: string;
      disabled: boolean;
    }) =>
      handle(api["management-keys"][":organizationId"][":id"].$patch)({
        param: { organizationId, id },
        json: { disabled },
      }),
  }),
  delete: mutationOptions({
    mutationKey: [KEY, "delete"],
    mutationFn: (param: { organizationId: string; id: string }) =>
      handle(api["management-keys"][":organizationId"][":id"].$delete)({
        param,
      }),
  }),
};

export const managementKeys = { queries, mutations } as const;
