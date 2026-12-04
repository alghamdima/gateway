import { and, eq, inArray, sql } from "@workspace/db";
import {
  accessPolicy,
  accessPolicyAssignment,
  accessPolicySync,
  catalogModelEndpoint,
  member,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { listsFor } from "./rule";

import type { AccessLists, CatalogEndpoint, KeyPolicies } from "./rule";

/**
 * The access policies in force, read for the one place that writes a key's
 * access to the gateway (data-policy/policy.ts), and the mark that says a
 * workspace's keys may no longer carry what its policies imply.
 */

type Writer = Pick<typeof db, "insert" | "update">;

/** What decides which policies apply to a key. */
export interface KeyRow {
  id: string;
  workspaceId: string;
  createdBy: string | null;
}

/**
 * The policies that apply to each key, by key id. Empty when no policy is
 * assigned in the keys' workspaces: then nothing here restricts them.
 */
export const policiesOfKeys = async (
  organizationId: string,
  keys: KeyRow[],
): Promise<Map<string, KeyPolicies>> => {
  const workspaceIds = [...new Set(keys.map((key) => key.workspaceId))];
  const assigned = workspaceIds.length
    ? await db
        .select({
          workspaceId: accessPolicyAssignment.workspaceId,
          memberUserId: accessPolicyAssignment.memberUserId,
          keyId: accessPolicyAssignment.keyId,
          models: accessPolicy.allowedModels,
          providers: accessPolicy.allowedProviders,
        })
        .from(accessPolicyAssignment)
        .innerJoin(
          accessPolicy,
          eq(accessPolicy.id, accessPolicyAssignment.policyId),
        )
        .where(inArray(accessPolicyAssignment.workspaceId, workspaceIds))
    : [];
  if (assigned.length === 0) {
    return new Map();
  }
  const creators = [
    ...new Set(keys.flatMap((key) => (key.createdBy ? [key.createdBy] : []))),
  ];
  const members = new Set(
    creators.length
      ? (
          await db
            .select({ userId: member.userId })
            .from(member)
            .where(
              and(
                eq(member.organizationId, organizationId),
                inArray(member.userId, creators),
              ),
            )
        ).map((row) => row.userId)
      : [],
  );
  // an assignment counts only in its own workspace: a key moved elsewhere leaves its own behind
  const find = (
    workspaceId: string,
    memberUserId: string | null,
    keyId: string | null,
  ): AccessLists | null =>
    assigned.find(
      (row) =>
        row.workspaceId === workspaceId &&
        row.memberUserId === memberUserId &&
        row.keyId === keyId,
    ) ?? null;
  return new Map(
    keys.map((key) => [
      key.id,
      {
        workspace: find(key.workspaceId, null, null),
        creator: key.createdBy
          ? find(key.workspaceId, key.createdBy, null)
          : null,
        hasCreator: key.createdBy !== null && members.has(key.createdBy),
        own: find(key.workspaceId, null, key.id),
      },
    ]),
  );
};

/** The lists in force for one key: what GET /api/v1/models narrows its list by. */
export const listsOfKey = async (organizationId: string, key: KeyRow) =>
  listsFor((await policiesOfKeys(organizationId, [key])).get(key.id));

/**
 * Every provider's model with the catalog model it serves, published or not:
 * the gateway serves published models only, whatever a key's list names, so
 * publishing or hiding a model changes no key's list.
 */
export const catalogEndpoints = (): Promise<CatalogEndpoint[]> =>
  db
    .select({
      modelId: catalogModelEndpoint.modelId,
      provider: catalogModelEndpoint.provider,
      providerModel: catalogModelEndpoint.providerModel,
    })
    .from(catalogModelEndpoint)
    .orderBy(catalogModelEndpoint.provider, catalogModelEndpoint.providerModel);

/**
 * Marks a workspace's keys as not carrying its policies, in the transaction
 * of the change, and returns the version to report as applied once they do.
 */
export const markAccessChanged = async (tx: Writer, workspaceId: string) => {
  const [row] = await tx
    .insert(accessPolicySync)
    .values({ workspaceId })
    .onConflictDoUpdate({
      target: accessPolicySync.workspaceId,
      set: { version: sql`${accessPolicySync.version} + 1` },
    })
    .returning({ version: accessPolicySync.version });
  if (!row) {
    throw new Error("access_policy_sync upsert returned no row");
  }
  return row.version;
};

/**
 * The same for every workspace that has had a policy: a provider's model now
 * serves another catalog model, so any list of models may name it wrongly.
 */
export const markAllAccessChanged = (tx: Writer) =>
  tx
    .update(accessPolicySync)
    .set({ version: sql`${accessPolicySync.version} + 1` });
