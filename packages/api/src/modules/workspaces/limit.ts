import { eq } from "@workspace/db";
import {
  accountPlan,
  organization,
  organizationWorkspaceLimit,
  plan,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * How many workspaces an organization may have, Default included (PLANS-04):
 * its plan's, unless staff gave it a limit of its own, which replaces it. Null
 * is no limit.
 */
export interface WorkspaceLimit {
  /** The organization's own limit; null while it follows its plan. */
  own: {
    maxWorkspaces: number | null;
    updatedBy: string;
    updatedAt: Date;
  } | null;
  plan: { id: string; name: string; maxWorkspaces: number | null };
  /** The limit in force: its own when it has one, else its plan's. */
  maxWorkspaces: number | null;
}

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, { code: "error.notFound" });

const readLimit = async (
  tx: Tx | typeof db,
  organizationId: string,
): Promise<WorkspaceLimit | undefined> => {
  const [row] = await tx
    .select({ plan, own: organizationWorkspaceLimit })
    .from(accountPlan)
    .innerJoin(plan, eq(plan.id, accountPlan.planId))
    .leftJoin(
      organizationWorkspaceLimit,
      eq(organizationWorkspaceLimit.organizationId, accountPlan.organizationId),
    )
    .where(eq(accountPlan.organizationId, organizationId));
  if (!row) {
    return undefined;
  }
  const own = row.own
    ? {
        maxWorkspaces: row.own.maxWorkspaces,
        updatedBy: row.own.updatedBy,
        updatedAt: row.own.updatedAt,
      }
    : null;
  return {
    own,
    plan: {
      id: row.plan.id,
      name: row.plan.name,
      maxWorkspaces: row.plan.maxWorkspaces,
    },
    maxWorkspaces: own ? own.maxWorkspaces : row.plan.maxWorkspaces,
  };
};

export const getWorkspaceLimit = async (organizationId: string) => {
  const limit = await readLimit(db, organizationId);
  if (!limit) {
    throw notFound();
  }
  return limit;
};

/** The limit in force, read inside the transaction that creates a workspace. */
export const workspaceLimitInForce = async (tx: Tx, organizationId: string) =>
  (await readLimit(tx, organizationId))?.maxWorkspaces ?? null;

/** Gives the organization a limit of its own; null is no limit. Returns before and after, for the audit log. */
export const setOrganizationWorkspaceLimit = async ({
  organizationId,
  maxWorkspaces,
  staffId,
}: {
  organizationId: string;
  maxWorkspaces: number | null;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const [org] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!org) {
      throw notFound();
    }
    const [current] = await tx
      .select({ maxWorkspaces: organizationWorkspaceLimit.maxWorkspaces })
      .from(organizationWorkspaceLimit)
      .where(eq(organizationWorkspaceLimit.organizationId, organizationId));
    const values = { maxWorkspaces, updatedBy: staffId, updatedAt: new Date() };
    await tx
      .insert(organizationWorkspaceLimit)
      .values({ organizationId, ...values })
      .onConflictDoUpdate({
        target: organizationWorkspaceLimit.organizationId,
        set: values,
      });
    return { before: current ?? null, after: { maxWorkspaces } };
  });

/** Puts the organization back on its plan's limit. Returns what it removed, or null when it had none. */
export const removeOrganizationWorkspaceLimit = async (
  organizationId: string,
) => {
  const [removed] = await db
    .delete(organizationWorkspaceLimit)
    .where(eq(organizationWorkspaceLimit.organizationId, organizationId))
    .returning({ maxWorkspaces: organizationWorkspaceLimit.maxWorkspaces });
  return { before: removed ?? null, after: null };
};
