import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { InferRequestType, InferResponseType } from "hono/client";

const KEY = "access-policies";

type WorkspaceRoute =
  (typeof api)["access-policies"][":organizationId"][":workspaceId"];
type PolicyRoute = WorkspaceRoute[":policyId"];

export type AccessPolicy = InferResponseType<
  WorkspaceRoute["$get"],
  200
>["policies"][number];
export type AccessPolicyFields = InferRequestType<
  WorkspaceRoute["$post"]
>["json"];
export type AccessLists = InferRequestType<
  WorkspaceRoute["preview"]["$post"]
>["json"];
export type AccessPolicySubject = InferRequestType<
  PolicyRoute["assignments"]["$post"]
>["json"];

interface InWorkspace {
  organizationId: string;
  workspaceId: string;
}

const route = api["access-policies"][":organizationId"][":workspaceId"];

const queries = {
  list: (param: InWorkspace) =>
    queryOptions({
      queryKey: [KEY, param],
      queryFn: () => handle(route.$get)({ param }),
    }),
  /** What the lists leave of what the organization may use; with no list, everything to choose from. */
  preview: (param: InWorkspace, json: AccessLists) =>
    queryOptions({
      queryKey: [KEY, param, "preview", json],
      queryFn: () => handle(route.preview.$post)({ param, json }),
    }),
};

const mutations = {
  create: mutationOptions({
    mutationKey: [KEY, "create"],
    mutationFn: ({
      organizationId,
      workspaceId,
      ...json
    }: AccessPolicyFields & InWorkspace) =>
      handle(route.$post)({ param: { organizationId, workspaceId }, json }),
  }),
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    mutationFn: ({
      organizationId,
      workspaceId,
      policyId,
      ...json
    }: AccessPolicyFields & InWorkspace & { policyId: string }) =>
      handle(route[":policyId"].$patch)({
        param: { organizationId, workspaceId, policyId },
        json,
      }),
  }),
  delete: mutationOptions({
    mutationKey: [KEY, "delete"],
    mutationFn: (param: InWorkspace & { policyId: string }) =>
      handle(route[":policyId"].$delete)({ param }),
  }),
  assign: mutationOptions({
    mutationKey: [KEY, "assign"],
    mutationFn: ({
      subject,
      ...param
    }: InWorkspace & { policyId: string; subject: AccessPolicySubject }) =>
      handle(route[":policyId"].assignments.$post)({ param, json: subject }),
  }),
  unassign: mutationOptions({
    mutationKey: [KEY, "unassign"],
    mutationFn: ({
      subject,
      ...param
    }: InWorkspace & { policyId: string; subject: AccessPolicySubject }) =>
      handle(route[":policyId"].assignments.remove.$post)({
        param,
        json: subject,
      }),
  }),
};

export const accessPolicies = { queries, mutations };
