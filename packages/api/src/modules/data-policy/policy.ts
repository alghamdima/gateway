import { and, eq, lt, sql } from "@workspace/db";
import {
  accessPolicySync,
  apiKey,
  organization,
  organizationDataPolicy,
  organizationDataPolicyChange,
  workspace,
} from "@workspace/db/schema";
import { db, lockDb } from "@workspace/db/server";
import {
  GatewayError,
  GatewayNotConfiguredError,
  getGateway,
} from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { catalogEndpoints, policiesOfKeys } from "../access-policies/applied";
import { accessForKey } from "../access-policies/rule";
import { requireFeature } from "../plans/plans";
import { getProviderCatalog } from "../providers";
import { listOfferedWithKeys } from "../v1/models";
import { accessFor, isOpen, OPEN_POLICY, satisfies } from "./eligibility";

import type { KeyRow } from "../access-policies/applied";
import type { ProviderCatalogEntry } from "../providers";
import type { DataPolicy } from "./eligibility";
import type { SQL } from "@workspace/db";
import type {
  GatewayClient,
  VirtualKeyAccess,
} from "@workspace/gateway-client/server";

/**
 * An organization's data policy and its enforcement (step D2 in
 * docs/platform/PLAN.md, ADR 0015). The policy is ours; the gateway enforces
 * it through the allowlist on each of the organization's keys.
 */

interface StoredPolicy extends DataPolicy {
  /** 0: never set. */
  version: number;
  appliedVersion: number;
}

const NEVER_SET: StoredPolicy = {
  ...OPEN_POLICY,
  version: 0,
  appliedVersion: 0,
};

const policyColumns = {
  requireZeroRetention: organizationDataPolicy.requireZeroRetention,
  forbidTraining: organizationDataPolicy.forbidTraining,
  allowedRegions: organizationDataPolicy.allowedRegions,
  allowedProviders: organizationDataPolicy.allowedProviders,
  version: organizationDataPolicy.version,
  appliedVersion: organizationDataPolicy.appliedVersion,
};

const storedPolicy = async (organizationId: string): Promise<StoredPolicy> => {
  const [row] = await db
    .select(policyColumns)
    .from(organizationDataPolicy)
    .where(eq(organizationDataPolicy.organizationId, organizationId));
  return row ?? NEVER_SET;
};

const gatewayUnavailable = (error: unknown): never => {
  if (
    error instanceof GatewayError ||
    error instanceof GatewayNotConfiguredError
  ) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "error.general",
    });
  }
  throw error;
};

/**
 * What a new key of the organization may reach. The catalog is only read
 * when the policy restricts something.
 */
export const accessForOrganization = async (
  organizationId: string,
  gateway: GatewayClient = getGateway(),
): Promise<VirtualKeyAccess> => {
  const policy = await storedPolicy(organizationId);
  return isOpen(policy)
    ? { allowAll: true }
    : accessFor(policy, await getProviderCatalog(gateway));
};

/** How many offered models the organization's policy leaves open, as one layer of access. */
export interface ModelAccessCounts {
  /** Every endpoint of the model is allowed. */
  available: number;
  /** Some of its endpoints are allowed. */
  partial: number;
  /** None is. */
  unavailable: number;
}

/**
 * The organization's layer of model access (SPEC ORG-07): each offered model
 * counted by how many of its endpoints the policy allows, with the allowlist
 * the gateway enforces on the organization's keys (`accessForOrganization`).
 * Workspace and member layers come with guardrails (owner, 2026-11-29).
 */
export const modelAccessCounts = async (
  organizationId: string,
  gateway: GatewayClient = getGateway(),
): Promise<ModelAccessCounts> => {
  const [access, { models, keysById }] = await Promise.all([
    accessForOrganization(organizationId, gateway),
    listOfferedWithKeys(gateway),
  ]);
  const allowed = access.allowAll
    ? null
    : new Set(access.providers.flatMap((provider) => provider.keyIds));
  const counts: ModelAccessCounts = {
    available: 0,
    partial: 0,
    unavailable: 0,
  };
  for (const model of models) {
    const keys = keysById.get(model.id) ?? [];
    const open = allowed
      ? keys.filter((key) => allowed.has(key)).length
      : keys.length;
    if (keys.length > 0 && open === keys.length) counts.available++;
    else if (open > 0) counts.partial++;
    else counts.unavailable++;
  }
  return counts;
};

/** One endpoint as the organization may see it: no key names or ids. */
export interface PolicyEndpoint {
  provider: string;
  region: string | null;
  isZeroRetention: boolean;
  isNeverTrainedOn: boolean;
  isAllowed: boolean;
}

export interface OrganizationDataPolicy extends DataPolicy {
  version: number;
  /** False while a change is being pushed to the keys, or after a push failed. */
  isApplied: boolean;
  endpoints: PolicyEndpoint[];
}

const describe = (
  policy: StoredPolicy,
  catalog: ProviderCatalogEntry[],
): OrganizationDataPolicy => ({
  requireZeroRetention: policy.requireZeroRetention,
  forbidTraining: policy.forbidTraining,
  allowedRegions: policy.allowedRegions,
  allowedProviders: policy.allowedProviders,
  version: policy.version,
  isApplied: policy.appliedVersion === policy.version,
  endpoints: catalog
    .filter((entry) => entry.isInGateway && entry.isEnabled)
    .map((entry) => ({
      provider: entry.provider,
      region: entry.terms?.region ?? null,
      isZeroRetention: entry.isZeroRetention,
      isNeverTrainedOn: entry.isNeverTrainedOn,
      isAllowed: satisfies(entry, policy),
    })),
});

export const getDataPolicy = async (
  organizationId: string,
  gateway: GatewayClient = getGateway(),
): Promise<OrganizationDataPolicy> => {
  const [policy, catalog] = await Promise.all([
    storedPolicy(organizationId),
    getProviderCatalog(gateway),
  ]);
  return describe(policy, catalog);
};

/** How long a push waits for another of the same organization, and how often it looks. */
const LOCK_WAIT_MS = 30_000;
const LOCK_POLL_MS = 100;

/**
 * One at a time per organization: whoever computes what keys may reach also
 * writes it before anyone else computes, so an older answer can never land on
 * top of a newer one, and a key being made is seen by the push that follows
 * a change. A Postgres advisory lock held by a transaction that does nothing
 * else, on a connection of `lockDb`, apart from the pool the work runs on:
 * however many organizations push at once, the work always has `db`'s
 * connections, so holders finish and free the lock connections others queue
 * for. The lock goes with its transaction, so neither work that throws nor a
 * process that dies can leave it held. It is tried, not waited for; after
 * LOCK_WAIT_MS of another push of the same organization the caller gets 503
 * and the change stays for the job. Never call this from inside a transaction
 * of `db`: that connection would be held while waiting here.
 */
export const withAccessLock = async <T>(
  organizationId: string,
  work: () => Promise<T>,
): Promise<T> => {
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    const done = await lockDb.transaction(async (tx) => {
      const [row] = await tx.execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${`key-access:${organizationId}`}, 0)) as locked`,
      );
      return row?.locked ? { result: await work() } : undefined;
    });
    if (done) {
      return done.result;
    }
    if (waited >= LOCK_WAIT_MS) {
      throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
        code: "error.general",
      });
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
};

/**
 * What each of these keys may reach: what the organization's data policy
 * allows, narrowed by the access policies on the key, its maker and its
 * workspace (access-policies/rule.ts). The one place a key's access is
 * computed: a new key, the push to the gateway and every re-sync read it
 * here, under the organization's lock. The catalogs are only read when
 * something restricts.
 */
const accessOfKeys = async (
  organizationId: string,
  keys: KeyRow[],
  gateway: GatewayClient,
): Promise<VirtualKeyAccess[]> => {
  const [policy, policies] = await Promise.all([
    storedPolicy(organizationId),
    policiesOfKeys(organizationId, keys),
  ]);
  if (isOpen(policy) && policies.size === 0) {
    return keys.map(() => ({ allowAll: true }));
  }
  const catalog = await getProviderCatalog(gateway);
  const base = accessFor(policy, catalog);
  if (policies.size === 0) {
    return keys.map(() => base);
  }
  const narrowing = {
    providers: [
      ...new Set(
        catalog
          .filter((entry) => entry.isInGateway)
          .map((entry) => entry.provider),
      ),
    ],
    endpoints: await catalogEndpoints(),
  };
  return keys.map((key) => accessForKey(base, policies.get(key.id), narrowing));
};

/**
 * What a key about to be made may reach, from its first request. Call it,
 * make the key and record it inside `withAccessLock`: a change to a policy
 * meanwhile then pushes after the key is recorded, and reaches it.
 */
export const accessForNewKey = async (
  organizationId: string,
  key: KeyRow,
  gateway: GatewayClient = getGateway(),
): Promise<VirtualKeyAccess> => {
  const [access] = await accessOfKeys(organizationId, [key], gateway);
  if (!access) {
    throw new Error("no access computed for the new key");
  }
  return access;
};

/**
 * Writes to each of the organization's keys (or only those `only` selects)
 * what it may reach, as the database says at that moment. Each write replaces
 * a key's whole list, so repeating it after a failure partway is safe.
 */
export const pushAccessToKeys = (
  organizationId: string,
  only?: SQL,
  gateway: GatewayClient = getGateway(),
) =>
  withAccessLock(organizationId, async () => {
    const keys = await db
      .select({
        id: apiKey.id,
        virtualKeyId: apiKey.virtualKeyId,
        workspaceId: apiKey.workspaceId,
        createdBy: apiKey.createdBy,
      })
      .from(apiKey)
      .where(and(eq(apiKey.organizationId, organizationId), only));
    if (keys.length === 0) {
      return;
    }
    const access = await accessOfKeys(organizationId, keys, gateway);
    for (const [index, key] of keys.entries()) {
      await gateway.setVirtualKeyAccess(
        key.virtualKeyId,
        access[index] ?? { allowAll: false, providers: [] },
      );
    }
  });

/**
 * Writes what the organization's policies imply to every one of its keys,
 * then records what the keys now carry: the data policy's version, provided
 * neither it nor what it implies changed since this read them, and each of
 * the organization's workspaces' access policies likewise (every key was just
 * written, so the job need not write them again). What was written is at least
 * as new as what was read. If the gateway fails partway, nothing is recorded
 * and the next call starts over.
 */
const pushToKeys = async (organizationId: string, gateway: GatewayClient) => {
  const [[policy], workspaces] = await Promise.all([
    db
      .select({
        version: organizationDataPolicy.version,
        syncGeneration: organizationDataPolicy.syncGeneration,
      })
      .from(organizationDataPolicy)
      .where(eq(organizationDataPolicy.organizationId, organizationId)),
    db
      .select({
        workspaceId: accessPolicySync.workspaceId,
        version: accessPolicySync.version,
      })
      .from(accessPolicySync)
      .innerJoin(workspace, eq(workspace.id, accessPolicySync.workspaceId))
      .where(eq(workspace.organizationId, organizationId)),
  ]);
  await pushAccessToKeys(organizationId, undefined, gateway);
  if (policy) {
    await db
      .update(organizationDataPolicy)
      .set({ appliedVersion: policy.version })
      .where(
        and(
          eq(organizationDataPolicy.organizationId, organizationId),
          eq(organizationDataPolicy.version, policy.version),
          eq(organizationDataPolicy.syncGeneration, policy.syncGeneration),
        ),
      );
  }
  for (const { workspaceId, version } of workspaces) {
    await db
      .update(accessPolicySync)
      .set({ appliedVersion: version })
      .where(
        and(
          eq(accessPolicySync.workspaceId, workspaceId),
          eq(accessPolicySync.version, version),
        ),
      );
  }
};

export interface SetDataPolicyInput extends DataPolicy {
  organizationId: string;
  userId: string;
}

/**
 * Records the policy as a new version, then pushes it to the organization's
 * keys. If the push fails the policy is recorded but not applied, and the
 * caller gets 503: saving again, or the scheduled re-apply, finishes it.
 */
export const setDataPolicy = async (
  { organizationId, userId, ...policy }: SetDataPolicyInput,
  gateway: GatewayClient = getGateway(),
): Promise<OrganizationDataPolicy> => {
  const [org] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId));
  if (!org) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.notFound",
    });
  }
  // restricting is in the plan (SPEC B3); an open policy can always be saved, so an
  // account moved to a plan without it can still lift what it set
  if (!isOpen(policy)) {
    await requireFeature(organizationId, "dataPolicy");
  }

  // read first: with the gateway down, nothing is recorded that cannot be pushed
  const catalog = await getProviderCatalog(gateway);
  const values = { ...policy, updatedBy: userId, updatedAt: new Date() };
  // the version and its entry in the history are written together
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(organizationDataPolicy)
      .values({ organizationId, ...values })
      .onConflictDoUpdate({
        target: organizationDataPolicy.organizationId,
        set: {
          ...values,
          version: sql`${organizationDataPolicy.version} + 1`,
        },
      })
      .returning(policyColumns);
    if (saved) {
      await tx.insert(organizationDataPolicyChange).values({
        organizationId,
        version: saved.version,
        ...policy,
        changedBy: userId,
        changedAt: values.updatedAt,
      });
    }
    return saved;
  });
  if (!row) {
    throw new Error("organization_data_policy upsert returned no row");
  }

  try {
    await pushToKeys(organizationId, gateway);
  } catch (error) {
    gatewayUnavailable(error);
  }
  return describe({ ...row, appliedVersion: row.version }, catalog);
};

export interface ApplyResult {
  applied: number;
  failed: string[];
}

/**
 * Pushes every policy whose keys are not known to carry it. One failing
 * organization does not stop the others; it stays unapplied for the next run.
 */
export const applyPendingPolicies = async (
  gateway: GatewayClient = getGateway(),
): Promise<ApplyResult> => {
  const pending = await db
    .select({ organizationId: organizationDataPolicy.organizationId })
    .from(organizationDataPolicy)
    .where(
      lt(organizationDataPolicy.appliedVersion, organizationDataPolicy.version),
    );
  if (pending.length === 0) {
    return { applied: 0, failed: [] };
  }

  const result: ApplyResult = { applied: 0, failed: [] };
  for (const { organizationId } of pending) {
    try {
      await pushToKeys(organizationId, gateway);
      result.applied++;
    } catch (error) {
      logger.error(
        `data policy: could not apply the policy of ${organizationId}`,
        error,
      );
      result.failed.push(organizationId);
    }
  }
  return result;
};
