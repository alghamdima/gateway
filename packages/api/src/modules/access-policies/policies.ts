import { and, asc, eq, inArray, isNull, ne, or, sql } from "@workspace/db";
import {
  accessPolicy,
  accessPolicyAssignment,
  accessPolicyChange,
  accessPolicySync,
  apiKey,
  catalogModel,
  catalogModelEndpoint,
  catalogProvider,
  user,
  workspace,
  workspaceMember,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  GatewayError,
  GatewayNotConfiguredError,
  getGateway,
} from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { accessForOrganization } from "../data-policy/policy";
import { requireFeature } from "../plans/plans";
import { getProviderCatalog } from "../providers";
import { listAudioModels } from "../v1/audio-models";
import { listPublicModels } from "../v1/models";
import { listVideoModels } from "../v1/video-models";
import { markAccessChanged } from "./applied";
import { pushWorkspaceChange } from "./sync";

import type { Viewer } from "../workspaces/workspaces";
import type { AccessLists } from "./rule";
import type { SQL } from "@workspace/db";
import type { AccessPolicyChangeKind } from "@workspace/db/schema";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * A workspace's model and provider access policies and who they are put on
 * (docs/platform/plans/governance-and-broadcast.md, stage 1). The owner and
 * admins of the organization manage them. Each change is recorded in
 * access_policy_change and marks the workspace in the same transaction; the
 * keys it touches are then pushed to the gateway. If that push fails the
 * change stays saved, the caller gets 503 and the scheduled job finishes it.
 *
 * Making, changing and assigning a policy are in the plan (`guardrails`,
 * SPEC B3). An account that leaves the plan keeps what it assigned enforced:
 * a downgrade never loosens access. It can still take a policy off or delete
 * it.
 */

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Who a policy is put on: the workspace as its default, a member of it, or one of its keys. */
export type Subject =
  | { type: "workspace" }
  | { type: "member"; userId: string }
  | { type: "key"; keyId: string };

export interface PolicyFields {
  name: string;
  /** Catalog model ids; null or empty: every model. */
  allowedModels: string[] | null;
  /** Provider names; null or empty: every provider. */
  allowedProviders: string[] | null;
}

interface Scope {
  organizationId: string;
  workspaceId: string;
  viewer: Viewer;
}

const error = (status: HttpStatusCode, reason: string) =>
  new HttpException(status, {
    code: `organization:guardrails.error.${reason}`,
  });

const notFound = () => error(HttpStatusCode.NOT_FOUND, "notFound");

/** Only the organization's owner and admins; the workspace must be theirs. */
const requireManaged = async ({
  organizationId,
  workspaceId,
  viewer,
}: Scope) => {
  if (!viewer.isManager) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
  const [row] = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
      ),
    );
  if (!row) {
    throw notFound();
  }
};

/** A unique constraint refused it; drizzle wraps the driver's error in its own, as `cause`. */
const isUniqueViolation = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  (("code" in cause && cause.code === "23505") ||
    ("cause" in cause && isUniqueViolation(cause.cause)));

const nameTaken = (cause: unknown): never => {
  throw isUniqueViolation(cause)
    ? error(HttpStatusCode.CONFLICT, "nameTaken")
    : cause;
};

/** A gateway that is down is the server's problem: the change is saved and the job pushes it. */
const gatewayUnavailable = (cause: unknown): never => {
  if (
    cause instanceof GatewayError ||
    cause instanceof GatewayNotConfiguredError
  ) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "error.general",
    });
  }
  throw cause;
};

const record = (
  tx: Transaction,
  scope: Scope,
  change: {
    policyId: string;
    kind: AccessPolicyChangeKind;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
  },
) =>
  tx.insert(accessPolicyChange).values({
    organizationId: scope.organizationId,
    workspaceId: scope.workspaceId,
    changedBy: scope.viewer.userId,
    before: null,
    after: null,
    ...change,
  });

const listOrNull = (values: string[] | null) =>
  values?.length ? [...new Set(values)] : null;

/**
 * The lists as stored: no repeats, and null for a list that restricts
 * nothing. A model must be one the catalog has shown (a draft is not yet
 * anyone's to name), a provider one that serves a model.
 */
const checkedLists = async (fields: PolicyFields) => {
  const allowedModels = listOrNull(fields.allowedModels);
  const allowedProviders = listOrNull(fields.allowedProviders);
  const [models, providers] = await Promise.all([
    allowedModels
      ? db.$count(
          catalogModel,
          and(
            inArray(catalogModel.id, allowedModels),
            ne(catalogModel.status, "draft"),
          ),
        )
      : 0,
    allowedProviders
      ? db
          .selectDistinct({ provider: catalogModelEndpoint.provider })
          .from(catalogModelEndpoint)
          .where(inArray(catalogModelEndpoint.provider, allowedProviders))
      : [],
  ]);
  if (allowedModels && models !== allowedModels.length) {
    throw error(HttpStatusCode.UNPROCESSABLE_ENTITY, "unknownModel");
  }
  if (allowedProviders && providers.length !== allowedProviders.length) {
    throw error(HttpStatusCode.UNPROCESSABLE_ENTITY, "unknownProvider");
  }
  return { allowedModels, allowedProviders };
};

const columns = {
  id: accessPolicy.id,
  name: accessPolicy.name,
  allowedModels: accessPolicy.allowedModels,
  allowedProviders: accessPolicy.allowedProviders,
  updatedAt: accessPolicy.updatedAt,
};

const policyIn = (workspaceId: string, policyId: string) =>
  and(eq(accessPolicy.id, policyId), eq(accessPolicy.workspaceId, workspaceId));

/** The keys of the workspace a subject covers; undefined is every key in it. */
const keysOf = (subject: {
  memberUserId: string | null;
  keyId: string | null;
}): SQL | undefined =>
  subject.keyId !== null
    ? eq(apiKey.id, subject.keyId)
    : subject.memberUserId !== null
      ? eq(apiKey.createdBy, subject.memberUserId)
      : undefined;

/** The keys a policy covers through the subjects it is on; none when it is on nobody. */
const keysUnder = (
  subjects: { memberUserId: string | null; keyId: string | null }[],
): SQL | undefined => {
  const filters = subjects.map(keysOf);
  return filters.includes(undefined)
    ? undefined
    : (or(...filters) ?? sql`false`);
};

const subjectColumns = (subject: Subject) => ({
  memberUserId: subject.type === "member" ? subject.userId : null,
  keyId: subject.type === "key" ? subject.keyId : null,
});

const assignmentOf = (
  workspaceId: string,
  subject: { memberUserId: string | null; keyId: string | null },
) =>
  and(
    eq(accessPolicyAssignment.workspaceId, workspaceId),
    subject.memberUserId === null
      ? isNull(accessPolicyAssignment.memberUserId)
      : eq(accessPolicyAssignment.memberUserId, subject.memberUserId),
    subject.keyId === null
      ? isNull(accessPolicyAssignment.keyId)
      : eq(accessPolicyAssignment.keyId, subject.keyId),
  );

/** The workspace's policies by name, each with who it is on. */
export const listAccessPolicies = async (scope: Scope) => {
  await requireManaged(scope);
  const [policies, assignments, [sync]] = await Promise.all([
    db
      .select(columns)
      .from(accessPolicy)
      .where(eq(accessPolicy.workspaceId, scope.workspaceId))
      .orderBy(asc(accessPolicy.name)),
    db
      .select({
        policyId: accessPolicyAssignment.policyId,
        memberUserId: accessPolicyAssignment.memberUserId,
        memberName: user.name,
        keyId: accessPolicyAssignment.keyId,
        keyName: apiKey.name,
      })
      .from(accessPolicyAssignment)
      .leftJoin(user, eq(user.id, accessPolicyAssignment.memberUserId))
      .leftJoin(apiKey, eq(apiKey.id, accessPolicyAssignment.keyId))
      .where(eq(accessPolicyAssignment.workspaceId, scope.workspaceId))
      .orderBy(asc(accessPolicyAssignment.id)),
    db
      .select({
        version: accessPolicySync.version,
        appliedVersion: accessPolicySync.appliedVersion,
      })
      .from(accessPolicySync)
      .where(eq(accessPolicySync.workspaceId, scope.workspaceId)),
  ]);
  return {
    /** False while a change is being pushed to the keys, or after a push that failed. */
    isApplied: !sync || sync.appliedVersion === sync.version,
    policies: policies.map((policy) => ({
      ...policy,
      assignments: assignments
        .filter((assignment) => assignment.policyId === policy.id)
        .map(({ policyId: _policyId, ...assignment }) => assignment),
    })),
  };
};

/** A new policy restricts nobody until it is assigned, so nothing is pushed. */
export const createAccessPolicy = async (
  scope: Scope & { fields: PolicyFields },
) => {
  await requireManaged(scope);
  await requireFeature(scope.organizationId, "guardrails");
  const lists = await checkedLists(scope.fields);
  return db
    .transaction(async (tx) => {
      const [created] = await tx
        .insert(accessPolicy)
        .values({
          workspaceId: scope.workspaceId,
          name: scope.fields.name,
          ...lists,
          createdBy: scope.viewer.userId,
          updatedBy: scope.viewer.userId,
        })
        .returning(columns);
      if (!created) {
        throw new Error("access_policy insert returned no row");
      }
      await record(tx, scope, {
        policyId: created.id,
        kind: "created",
        after: { name: created.name, ...lists },
      });
      return created;
    })
    .catch(nameTaken);
};

/** Saves the policy, then pushes the keys of everyone it is on. */
export const updateAccessPolicy = async (
  scope: Scope & { policyId: string; fields: PolicyFields },
  gateway: GatewayClient = getGateway(),
) => {
  await requireManaged(scope);
  await requireFeature(scope.organizationId, "guardrails");
  const lists = await checkedLists(scope.fields);
  const saved = await db
    .transaction(async (tx) => {
      const [before] = await tx
        .select(columns)
        .from(accessPolicy)
        .where(policyIn(scope.workspaceId, scope.policyId))
        .for("update");
      if (!before) {
        throw notFound();
      }
      const [after] = await tx
        .update(accessPolicy)
        .set({
          name: scope.fields.name,
          ...lists,
          updatedBy: scope.viewer.userId,
          updatedAt: new Date(),
        })
        .where(eq(accessPolicy.id, scope.policyId))
        .returning(columns);
      if (!after) {
        throw notFound();
      }
      await record(tx, scope, {
        policyId: scope.policyId,
        kind: "updated",
        before: {
          name: before.name,
          allowedModels: before.allowedModels,
          allowedProviders: before.allowedProviders,
        },
        after: { name: after.name, ...lists },
      });
      const subjects = await tx
        .select({
          memberUserId: accessPolicyAssignment.memberUserId,
          keyId: accessPolicyAssignment.keyId,
        })
        .from(accessPolicyAssignment)
        .where(eq(accessPolicyAssignment.policyId, scope.policyId));
      return {
        policy: after,
        only: keysUnder(subjects),
        version: await markAccessChanged(tx, scope.workspaceId),
      };
    })
    .catch(nameTaken);
  await pushWorkspaceChange({ ...scope, ...saved }, gateway).catch(
    gatewayUnavailable,
  );
  return saved.policy;
};

/** Deletes the policy with its assignments, then pushes the keys it was on. */
export const deleteAccessPolicy = async (
  scope: Scope & { policyId: string },
  gateway: GatewayClient = getGateway(),
) => {
  await requireManaged(scope);
  const deleted = await db.transaction(async (tx) => {
    const subjects = await tx
      .select({
        memberUserId: accessPolicyAssignment.memberUserId,
        keyId: accessPolicyAssignment.keyId,
      })
      .from(accessPolicyAssignment)
      .where(eq(accessPolicyAssignment.policyId, scope.policyId));
    const [before] = await tx
      .delete(accessPolicy)
      .where(policyIn(scope.workspaceId, scope.policyId))
      .returning(columns);
    if (!before) {
      throw notFound();
    }
    await record(tx, scope, {
      policyId: scope.policyId,
      kind: "deleted",
      before: {
        name: before.name,
        allowedModels: before.allowedModels,
        allowedProviders: before.allowedProviders,
        assignments: subjects,
      },
    });
    return {
      only: keysUnder(subjects),
      version: await markAccessChanged(tx, scope.workspaceId),
    };
  });
  await pushWorkspaceChange({ ...scope, ...deleted }, gateway).catch(
    gatewayUnavailable,
  );
};

/**
 * Puts the policy on a subject of its workspace, in place of the one the
 * subject had (a subject holds one), then pushes the subject's keys.
 */
export const assignAccessPolicy = async (
  scope: Scope & { policyId: string; subject: Subject },
  gateway: GatewayClient = getGateway(),
) => {
  await requireManaged(scope);
  await requireFeature(scope.organizationId, "guardrails");
  const subject = subjectColumns(scope.subject);
  const assigned = await db.transaction(async (tx) => {
    const [policy] = await tx
      .select({ id: accessPolicy.id })
      .from(accessPolicy)
      .where(policyIn(scope.workspaceId, scope.policyId))
      .for("update");
    if (!policy) {
      throw notFound();
    }
    const [found] =
      subject.memberUserId !== null
        ? await tx
            .select({ id: workspaceMember.userId })
            .from(workspaceMember)
            .where(
              and(
                eq(workspaceMember.workspaceId, scope.workspaceId),
                eq(workspaceMember.userId, subject.memberUserId),
              ),
            )
        : subject.keyId !== null
          ? await tx
              .select({ id: apiKey.id })
              .from(apiKey)
              .where(
                and(
                  eq(apiKey.workspaceId, scope.workspaceId),
                  eq(apiKey.id, subject.keyId),
                ),
              )
          : [policy];
    if (!found) {
      throw error(HttpStatusCode.NOT_FOUND, "subjectNotFound");
    }
    const [previous] = await tx
      .delete(accessPolicyAssignment)
      .where(assignmentOf(scope.workspaceId, subject))
      .returning({ policyId: accessPolicyAssignment.policyId });
    await tx.insert(accessPolicyAssignment).values({
      workspaceId: scope.workspaceId,
      policyId: scope.policyId,
      ...subject,
      assignedBy: scope.viewer.userId,
    });
    await record(tx, scope, {
      policyId: scope.policyId,
      kind: "assigned",
      ...(previous ? { before: { ...subject, ...previous } } : {}),
      after: subject,
    });
    return { version: await markAccessChanged(tx, scope.workspaceId) };
  });
  await pushWorkspaceChange(
    { ...scope, ...assigned, only: keysOf(subject) },
    gateway,
  ).catch(gatewayUnavailable);
};

/** Takes the policy off a subject, then pushes the subject's keys. Nothing to do when it was not on it. */
export const unassignAccessPolicy = async (
  scope: Scope & { policyId: string; subject: Subject },
  gateway: GatewayClient = getGateway(),
) => {
  await requireManaged(scope);
  const subject = subjectColumns(scope.subject);
  const removed = await db.transaction(async (tx) => {
    const rows = await tx
      .delete(accessPolicyAssignment)
      .where(
        and(
          assignmentOf(scope.workspaceId, subject),
          eq(accessPolicyAssignment.policyId, scope.policyId),
        ),
      )
      .returning({ id: accessPolicyAssignment.id });
    if (rows.length === 0) {
      return undefined;
    }
    await record(tx, scope, {
      policyId: scope.policyId,
      kind: "unassigned",
      before: subject,
    });
    return { version: await markAccessChanged(tx, scope.workspaceId) };
  });
  if (removed) {
    await pushWorkspaceChange(
      { ...scope, ...removed, only: keysOf(subject) },
      gateway,
    ).catch(gatewayUnavailable);
  }
};

/**
 * A member is leaving the workspace, or a key is moving out of it: the policy
 * on them goes with them, in the caller's transaction, which then pushes the
 * keys this returns the version for. Undefined: there was none.
 */
export const dropAssignment = async (
  tx: Transaction,
  change: {
    organizationId: string;
    workspaceId: string;
    changedBy: string;
    subject: Subject;
  },
) => {
  const subject = subjectColumns(change.subject);
  const [removed] = await tx
    .delete(accessPolicyAssignment)
    .where(assignmentOf(change.workspaceId, subject))
    .returning({ policyId: accessPolicyAssignment.policyId });
  if (removed) {
    await tx.insert(accessPolicyChange).values({
      organizationId: change.organizationId,
      workspaceId: change.workspaceId,
      policyId: removed.policyId,
      kind: "unassigned",
      before: subject,
      after: null,
      changedBy: change.changedBy,
    });
  }
  return removed;
};

/**
 * What the lists leave of what the organization may use: the models offered
 * to it and the providers it reaches under its data policy, narrowed by the
 * lists. With no list, everything a policy can choose from.
 */
export const previewAccess = async (
  scope: Scope & { draft: AccessLists },
  gateway: GatewayClient = getGateway(),
) => {
  await requireManaged(scope);
  const { organizationId, draft } = scope;
  const lists = {
    models: listOrNull(draft.models),
    providers: listOrNull(draft.providers),
  };
  const access = await accessForOrganization(organizationId, gateway).catch(
    gatewayUnavailable,
  );
  const [general, audio, video, reached, names] = await Promise.all([
    listPublicModels(gateway, undefined, access, lists),
    listAudioModels(gateway, undefined, access, lists),
    listVideoModels(gateway, undefined, access, lists),
    access.allowAll
      ? getProviderCatalog(gateway).then((catalog) =>
          catalog
            .filter((entry) => entry.isInGateway)
            .map((entry) => entry.provider),
        )
      : access.providers.map((entry) => entry.provider),
    db
      .select({ id: catalogProvider.id, name: catalogProvider.displayName })
      .from(catalogProvider),
  ]).catch(gatewayUnavailable);
  const models = new Map(
    [...general.data, ...audio.speech, ...audio.transcription, ...video].map(
      (model) => [model.id, model.name],
    ),
  );
  const nameOf = new Map(names.map((provider) => [provider.id, provider.name]));
  return {
    models: [...models]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    providers: [...new Set(reached)]
      .filter((id) => lists.providers?.includes(id) ?? true)
      .map((id) => ({ id, name: nameOf.get(id) ?? id }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
};
