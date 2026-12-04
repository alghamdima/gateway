import { and, asc, eq, isNull } from "@workspace/db";
import {
  apiKey,
  budgetPolicy,
  budgetPolicyAssignment,
  budgetPolicyChange,
  user,
  workspace,
  workspaceMember,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { requireFeature } from "../plans/plans";

import type { BudgetPolicyInput } from "../../schema";
import type { Subject } from "../access-policies/policies";
import type { Viewer } from "../workspaces/workspaces";
import type { BudgetPolicyChangeKind } from "@workspace/db/schema";

/**
 * A workspace's budget policies and who they are put on
 * (docs/platform/plans/governance-and-broadcast.md, stage 2). The owner and
 * admins of the organization manage them. Each change is recorded in
 * budget_policy_change. Nothing is pushed anywhere: the credits plugin reads
 * the policies that apply to a key at each hold (budget_policies_of_key,
 * migration 0093), so a change is in force for the next request.
 *
 * Making, changing and assigning a policy are in the plan (`guardrails`, SPEC
 * B3). An account that leaves the plan keeps what it assigned enforced, and
 * can still take a policy off or delete it. A limit that is raised does not
 * reset the count, and there is no reset by hand.
 */

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface Scope {
  organizationId: string;
  workspaceId: string;
  viewer: Viewer;
}

interface SubjectColumns {
  memberUserId: string | null;
  keyId: string | null;
}

const error = (status: HttpStatusCode, reason: string) =>
  new HttpException(status, {
    code: `organization:guardrails.budget.error.${reason}`,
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

const record = (
  tx: Transaction,
  scope: { organizationId: string; workspaceId: string; changedBy: string },
  change: {
    policyId: string;
    kind: BudgetPolicyChangeKind;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
  },
) =>
  tx.insert(budgetPolicyChange).values({
    organizationId: scope.organizationId,
    workspaceId: scope.workspaceId,
    changedBy: scope.changedBy,
    before: null,
    after: null,
    ...change,
  });

const columns = {
  id: budgetPolicy.id,
  name: budgetPolicy.name,
  limitMicroSar: budgetPolicy.limitMicroSar,
  resetInterval: budgetPolicy.resetInterval,
  updatedAt: budgetPolicy.updatedAt,
};

/** What the history keeps of a policy. */
const fieldsOf = ({
  name,
  limitMicroSar,
  resetInterval,
}: BudgetPolicyInput) => ({
  name,
  limitMicroSar,
  resetInterval,
});

const policyIn = (workspaceId: string, policyId: string) =>
  and(eq(budgetPolicy.id, policyId), eq(budgetPolicy.workspaceId, workspaceId));

const subjectColumns = (subject: Subject): SubjectColumns => ({
  memberUserId: subject.type === "member" ? subject.userId : null,
  keyId: subject.type === "key" ? subject.keyId : null,
});

const assignmentOf = (workspaceId: string, subject: SubjectColumns) =>
  and(
    eq(budgetPolicyAssignment.workspaceId, workspaceId),
    subject.memberUserId === null
      ? isNull(budgetPolicyAssignment.memberUserId)
      : eq(budgetPolicyAssignment.memberUserId, subject.memberUserId),
    subject.keyId === null
      ? isNull(budgetPolicyAssignment.keyId)
      : eq(budgetPolicyAssignment.keyId, subject.keyId),
  );

/** The workspace's budget policies by name, each with who it is on. */
export const listBudgetPolicies = async (scope: Scope) => {
  await requireManaged(scope);
  const [policies, assignments] = await Promise.all([
    db
      .select(columns)
      .from(budgetPolicy)
      .where(eq(budgetPolicy.workspaceId, scope.workspaceId))
      .orderBy(asc(budgetPolicy.name)),
    db
      .select({
        policyId: budgetPolicyAssignment.policyId,
        memberUserId: budgetPolicyAssignment.memberUserId,
        memberName: user.name,
        keyId: budgetPolicyAssignment.keyId,
        keyName: apiKey.name,
      })
      .from(budgetPolicyAssignment)
      .leftJoin(user, eq(user.id, budgetPolicyAssignment.memberUserId))
      .leftJoin(apiKey, eq(apiKey.id, budgetPolicyAssignment.keyId))
      .where(eq(budgetPolicyAssignment.workspaceId, scope.workspaceId))
      .orderBy(asc(budgetPolicyAssignment.id)),
  ]);
  return {
    policies: policies.map((policy) => ({
      ...policy,
      assignments: assignments
        .filter((assignment) => assignment.policyId === policy.id)
        .map(({ policyId: _policyId, ...assignment }) => assignment),
    })),
  };
};

/** A new policy caps nobody until it is assigned. */
export const createBudgetPolicy = async (
  scope: Scope & { fields: BudgetPolicyInput },
) => {
  await requireManaged(scope);
  await requireFeature(scope.organizationId, "guardrails");
  const fields = fieldsOf(scope.fields);
  return db
    .transaction(async (tx) => {
      const [created] = await tx
        .insert(budgetPolicy)
        .values({
          workspaceId: scope.workspaceId,
          ...fields,
          createdBy: scope.viewer.userId,
          updatedBy: scope.viewer.userId,
        })
        .returning(columns);
      if (!created) {
        throw new Error("budget_policy insert returned no row");
      }
      await record(
        tx,
        { ...scope, changedBy: scope.viewer.userId },
        { policyId: created.id, kind: "created", after: fields },
      );
      return created;
    })
    .catch(nameTaken);
};

/** Saves the policy; everyone it is on is under the new limit from their next request. */
export const updateBudgetPolicy = async (
  scope: Scope & { policyId: string; fields: BudgetPolicyInput },
) => {
  await requireManaged(scope);
  await requireFeature(scope.organizationId, "guardrails");
  const fields = fieldsOf(scope.fields);
  return db
    .transaction(async (tx) => {
      const [before] = await tx
        .select(columns)
        .from(budgetPolicy)
        .where(policyIn(scope.workspaceId, scope.policyId))
        .for("update");
      if (!before) {
        throw notFound();
      }
      const [after] = await tx
        .update(budgetPolicy)
        .set({
          ...fields,
          updatedBy: scope.viewer.userId,
          updatedAt: new Date(),
        })
        .where(eq(budgetPolicy.id, scope.policyId))
        .returning(columns);
      if (!after) {
        throw notFound();
      }
      await record(
        tx,
        { ...scope, changedBy: scope.viewer.userId },
        {
          policyId: scope.policyId,
          kind: "updated",
          before: fieldsOf(before),
          after: fields,
        },
      );
      return after;
    })
    .catch(nameTaken);
};

/** Deletes the policy with its assignments. */
export const deleteBudgetPolicy = async (
  scope: Scope & { policyId: string },
) => {
  await requireManaged(scope);
  await db.transaction(async (tx) => {
    const assignments = await tx
      .select({
        memberUserId: budgetPolicyAssignment.memberUserId,
        keyId: budgetPolicyAssignment.keyId,
      })
      .from(budgetPolicyAssignment)
      .where(eq(budgetPolicyAssignment.policyId, scope.policyId));
    const [before] = await tx
      .delete(budgetPolicy)
      .where(policyIn(scope.workspaceId, scope.policyId))
      .returning(columns);
    if (!before) {
      throw notFound();
    }
    await record(
      tx,
      { ...scope, changedBy: scope.viewer.userId },
      {
        policyId: scope.policyId,
        kind: "deleted",
        before: { ...fieldsOf(before), assignments },
      },
    );
  });
};

/**
 * Puts the policy on a subject of its workspace, in place of the one the
 * subject had: a subject holds one budget policy.
 */
export const assignBudgetPolicy = async (
  scope: Scope & { policyId: string; subject: Subject },
) => {
  await requireManaged(scope);
  await requireFeature(scope.organizationId, "guardrails");
  const subject = subjectColumns(scope.subject);
  await db.transaction(async (tx) => {
    const [policy] = await tx
      .select({ id: budgetPolicy.id })
      .from(budgetPolicy)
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
      .delete(budgetPolicyAssignment)
      .where(assignmentOf(scope.workspaceId, subject))
      .returning({ policyId: budgetPolicyAssignment.policyId });
    await tx.insert(budgetPolicyAssignment).values({
      workspaceId: scope.workspaceId,
      policyId: scope.policyId,
      ...subject,
      assignedBy: scope.viewer.userId,
    });
    await record(
      tx,
      { ...scope, changedBy: scope.viewer.userId },
      {
        policyId: scope.policyId,
        kind: "assigned",
        ...(previous ? { before: { ...subject, ...previous } } : {}),
        after: { ...subject },
      },
    );
  });
};

/** Takes the policy off a subject. Nothing to do when it was not on it. */
export const unassignBudgetPolicy = async (
  scope: Scope & { policyId: string; subject: Subject },
) => {
  await requireManaged(scope);
  const subject = subjectColumns(scope.subject);
  await db.transaction(async (tx) => {
    const rows = await tx
      .delete(budgetPolicyAssignment)
      .where(
        and(
          assignmentOf(scope.workspaceId, subject),
          eq(budgetPolicyAssignment.policyId, scope.policyId),
        ),
      )
      .returning({ id: budgetPolicyAssignment.id });
    if (rows.length > 0) {
      await record(
        tx,
        { ...scope, changedBy: scope.viewer.userId },
        {
          policyId: scope.policyId,
          kind: "unassigned",
          before: { ...subject },
        },
      );
    }
  });
};

/**
 * A member is leaving the workspace, or a key is moving out of it: the budget
 * policy on them goes with them, in the caller's transaction.
 */
export const dropBudgetAssignment = async (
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
    .delete(budgetPolicyAssignment)
    .where(assignmentOf(change.workspaceId, subject))
    .returning({ policyId: budgetPolicyAssignment.policyId });
  if (removed) {
    await record(tx, change, {
      policyId: removed.policyId,
      kind: "unassigned",
      before: { ...subject },
    });
  }
};
