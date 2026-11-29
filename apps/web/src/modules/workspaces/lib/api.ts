import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { InferRequestType, InferResponseType } from "hono/client";

const KEY = "workspaces";

type WorkspacesRoute = (typeof api.workspaces)[":organizationId"];
type WorkspaceRoute = WorkspacesRoute[":workspaceId"];

export type WorkspaceListRow = InferResponseType<
  WorkspacesRoute["$get"],
  200
>[number];
export type WorkspaceDetail = InferResponseType<WorkspaceRoute["$get"], 200>;
export type WorkspaceFields = InferRequestType<
  WorkspacesRoute["$post"]
>["json"];
export type WorkspaceBudgetInput = InferRequestType<
  WorkspaceRoute["budgets"]["$put"]
>["json"];

const queries = {
  /** The workspaces the viewer may reach: every one for admins, their own for a member. */
  list: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId],
      queryFn: () =>
        handle(api.workspaces[":organizationId"].$get)({
          param: { organizationId },
        }),
    }),
  detail: (organizationId: string, workspaceId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "detail", workspaceId],
      queryFn: () =>
        handle(api.workspaces[":organizationId"][":workspaceId"].$get)({
          param: { organizationId, workspaceId },
        }),
    }),
};

interface InWorkspace {
  organizationId: string;
  workspaceId: string;
}

const mutations = {
  create: mutationOptions({
    mutationKey: [KEY, "create"],
    mutationFn: ({
      organizationId,
      ...json
    }: WorkspaceFields & { organizationId: string }) =>
      handle(api.workspaces[":organizationId"].$post)({
        param: { organizationId },
        json,
      }),
  }),
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    mutationFn: ({
      organizationId,
      workspaceId,
      ...json
    }: WorkspaceFields & InWorkspace) =>
      handle(api.workspaces[":organizationId"][":workspaceId"].$patch)({
        param: { organizationId, workspaceId },
        json,
      }),
  }),
  delete: mutationOptions({
    mutationKey: [KEY, "delete"],
    mutationFn: (param: InWorkspace) =>
      handle(api.workspaces[":organizationId"][":workspaceId"].$delete)({
        param,
      }),
  }),
  addMember: mutationOptions({
    mutationKey: [KEY, "add-member"],
    mutationFn: ({
      organizationId,
      workspaceId,
      userId,
    }: InWorkspace & { userId: string }) =>
      handle(api.workspaces[":organizationId"][":workspaceId"].members.$post)({
        param: { organizationId, workspaceId },
        json: { userId },
      }),
  }),
  removeMember: mutationOptions({
    mutationKey: [KEY, "remove-member"],
    mutationFn: (param: InWorkspace & { userId: string }) =>
      handle(
        api.workspaces[":organizationId"][":workspaceId"].members[":userId"]
          .$delete,
      )({ param }),
  }),
  setBudget: mutationOptions({
    mutationKey: [KEY, "set-budget"],
    mutationFn: ({
      organizationId,
      workspaceId,
      ...json
    }: WorkspaceBudgetInput & InWorkspace) =>
      handle(api.workspaces[":organizationId"][":workspaceId"].budgets.$put)({
        param: { organizationId, workspaceId },
        json,
      }),
  }),
  removeBudget: mutationOptions({
    mutationKey: [KEY, "remove-budget"],
    mutationFn: (param: InWorkspace & { window: string }) =>
      handle(
        api.workspaces[":organizationId"][":workspaceId"].budgets[":window"]
          .$delete,
      )({ param }),
  }),
  moveKey: mutationOptions({
    mutationKey: [KEY, "move-key"],
    mutationFn: ({
      organizationId,
      keyId,
      workspaceId,
    }: {
      organizationId: string;
      keyId: string;
      workspaceId: string;
    }) =>
      handle(api.workspaces[":organizationId"].keys[":keyId"].move.$post)({
        param: { organizationId, keyId },
        json: { workspaceId },
      }),
  }),
};

export const workspaces = { queries, mutations } as const;
