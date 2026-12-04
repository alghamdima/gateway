import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "@workspace/db";
import {
  WORKSPACE_BUDGET_WINDOWS,
  apiKey,
  member,
  user,
  workspace,
  workspaceBudget,
  workspaceChange,
  workspaceMember,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { markAccessChanged } from "../access-policies/applied";
import { dropAssignment } from "../access-policies/policies";
import { pushWorkspaceChange } from "../access-policies/sync";
import { dropBudgetAssignment } from "../budget-policies/policies";
import { ensureGatewayCustomer } from "../keys/customer";
import { requireFeature } from "../plans/plans";
import { workspaceLimitInForce } from "./limit";

import type {
  WorkspaceBudgetWindow,
  WorkspaceChangeKind,
} from "@workspace/db/schema";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * Workspaces (docs/platform/plans/workspaces.md, SPEC B2, ORG-14): groups of
 * keys in an organization or a personal account, each a team in the gateway,
 * with members and budgets. The organization's owner and admins manage every
 * workspace; a member reaches only the workspaces they belong to. Each change
 * is recorded in workspace_change in the same transaction.
 */

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Who is asking, and whether they manage the organization's workspaces. */
export interface Viewer {
  userId: string;
  isManager: boolean;
}

/** The caller's role in the organization, or undefined when they are not a member. */
export const viewerIn = async (
  organizationId: string,
  userId: string,
): Promise<Viewer | undefined> => {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(
      and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
    );
  if (!row) {
    return undefined;
  }
  return {
    userId,
    isManager: row.role === "owner" || row.role === "admin",
  };
};

const error = (status: HttpStatusCode, reason: string) =>
  new HttpException(status, {
    code: `organization:workspaces.error.${reason}`,
  });

const notFound = () => error(HttpStatusCode.NOT_FOUND, "notFound");

/** The change is saved and the workspace marked: the scheduled job pushes its keys. */
const notPushedYet = (cause: unknown) =>
  logger.error("access policies: keys not pushed to the gateway yet", cause);

const record = (
  tx: Transaction,
  change: {
    organizationId: string;
    workspaceId: string;
    kind: WorkspaceChangeKind;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    changedBy: string | null;
  },
) =>
  tx.insert(workspaceChange).values({
    ...change,
    before: change.before ?? null,
    after: change.after ?? null,
  });

/** What a member may reach: every workspace for a manager, their own for the rest. */
const reachable = (viewer: Viewer) =>
  viewer.isManager
    ? undefined
    : inArray(
        workspace.id,
        db
          .select({ id: workspaceMember.workspaceId })
          .from(workspaceMember)
          .where(eq(workspaceMember.userId, viewer.userId)),
      );

/** The workspace, if the viewer may reach it; 404 otherwise, as for one that does not exist. */
const reachableWorkspace = async (
  organizationId: string,
  workspaceId: string,
  viewer: Viewer,
) => {
  const [row] = await db
    .select()
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        reachable(viewer),
      ),
    );
  if (!row) {
    throw notFound();
  }
  return row;
};

const requireManager = (viewer: Viewer) => {
  if (!viewer.isManager) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
};

/** The organization's Default workspace: every organization and personal account has one (migration 0050). */
export const defaultWorkspaceId = async (organizationId: string) => {
  const [row] = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.isDefault, true),
      ),
    );
  if (!row) {
    throw new Error(`organization ${organizationId} has no Default workspace`);
  }
  return row.id;
};

/**
 * Where a new key goes: the workspace named, or the Default when none is,
 * provided the viewer may use it.
 */
export const workspaceForNewKey = async (
  organizationId: string,
  workspaceId: string | undefined,
  viewer: Viewer,
) =>
  (
    await reachableWorkspace(
      organizationId,
      workspaceId ?? (await defaultWorkspaceId(organizationId)),
      viewer,
    )
  ).id;

/** Default first, then by name; with how many members and keys each has. */
export const listWorkspaces = async (
  organizationId: string,
  viewer: Viewer,
) => {
  const rows = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      description: workspace.description,
      isDefault: workspace.isDefault,
      createdAt: workspace.createdAt,
      // $count qualifies each column with its table: a plain sql subquery wrote
      // "workspace_id" = "id", which inside api_key compared the key with itself
      members: db.$count(
        workspaceMember,
        eq(workspaceMember.workspaceId, workspace.id),
      ),
      keys: db.$count(apiKey, eq(apiKey.workspaceId, workspace.id)),
    })
    .from(workspace)
    .where(and(eq(workspace.organizationId, organizationId), reachable(viewer)))
    .orderBy(sql`${workspace.isDefault} desc`, asc(workspace.name));
  const budgets = rows.length
    ? await db
        .select({
          workspaceId: workspaceBudget.workspaceId,
          window: workspaceBudget.window,
          limitMicroSar: workspaceBudget.limitMicroSar,
        })
        .from(workspaceBudget)
        .where(
          inArray(
            workspaceBudget.workspaceId,
            rows.map((row) => row.id),
          ),
        )
    : [];
  return rows.map((row) => ({
    ...row,
    budgets: budgets
      .filter((budget) => budget.workspaceId === row.id)
      .map(({ window, limitMicroSar }) => ({ window, limitMicroSar })),
  }));
};

export const getWorkspace = async (
  organizationId: string,
  workspaceId: string,
  viewer: Viewer,
) => {
  const row = await reachableWorkspace(organizationId, workspaceId, viewer);
  const [members, budgets, keyCount, changes] = await Promise.all([
    db
      .select({
        userId: workspaceMember.userId,
        name: user.name,
        email: user.email,
        addedAt: workspaceMember.createdAt,
      })
      .from(workspaceMember)
      .innerJoin(user, eq(user.id, workspaceMember.userId))
      .where(eq(workspaceMember.workspaceId, workspaceId))
      .orderBy(asc(user.name)),
    db
      .select({
        window: workspaceBudget.window,
        limitMicroSar: workspaceBudget.limitMicroSar,
      })
      .from(workspaceBudget)
      .where(eq(workspaceBudget.workspaceId, workspaceId)),
    db
      .select({ value: count() })
      .from(apiKey)
      .where(eq(apiKey.workspaceId, workspaceId)),
    viewer.isManager
      ? db
          .select({
            id: workspaceChange.id,
            kind: workspaceChange.kind,
            before: workspaceChange.before,
            after: workspaceChange.after,
            changedBy: workspaceChange.changedBy,
            changedByName: user.name,
            changedAt: workspaceChange.changedAt,
          })
          .from(workspaceChange)
          .leftJoin(user, eq(user.id, workspaceChange.changedBy))
          .where(eq(workspaceChange.workspaceId, workspaceId))
          .orderBy(sql`${workspaceChange.changedAt} desc`)
          .limit(100)
      : Promise.resolve([]),
  ]);
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    isDefault: row.isDefault,
    createdAt: row.createdAt,
    members,
    budgets,
    keys: keyCount[0]?.value ?? 0,
    changes,
  };
};

export interface WorkspaceFields {
  name: string;
  slug: string;
  description: string;
}

const slugTaken = () => error(HttpStatusCode.CONFLICT, "slugTaken");

/** A unique constraint refused it; drizzle wraps the driver's error in its own, as `cause`. */
const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (("code" in error && error.code === "23505") ||
    ("cause" in error && isUniqueViolation(error.cause)));

export const createWorkspace = async ({
  organizationId,
  viewer,
  ...fields
}: WorkspaceFields & { organizationId: string; viewer: Viewer }) => {
  requireManager(viewer);
  // workspaces beyond Default are in the plan (SPEC B3); deleting one always works
  await requireFeature(organizationId, "workspaces");
  try {
    return await db.transaction(async (tx) => {
      // the workspace limit (PLANS-04), Default included: the organization's own when staff set
      // one, else its plan's; counted under a lock per organization, so two creations at once
      // cannot both pass it
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`workspaces:${organizationId}`}, 0))`,
      );
      const maxWorkspaces = await workspaceLimitInForce(tx, organizationId);
      if (maxWorkspaces !== null) {
        const existing = await tx.$count(
          workspace,
          eq(workspace.organizationId, organizationId),
        );
        if (existing >= maxWorkspaces) {
          throw new HttpException(HttpStatusCode.FORBIDDEN, {
            code: "organization:workspaces.error.limitReached",
            message: `This account may have ${maxWorkspaces} workspaces.`,
          });
        }
      }
      const [created] = await tx
        .insert(workspace)
        .values({
          organizationId,
          ...fields,
          createdBy: viewer.userId,
          updatedBy: viewer.userId,
        })
        .returning();
      if (!created) {
        throw new Error("workspace insert returned nothing");
      }
      // whoever creates it is in it
      await tx
        .insert(workspaceMember)
        .values({
          workspaceId: created.id,
          userId: viewer.userId,
          addedBy: viewer.userId,
        })
        .onConflictDoNothing();
      await record(tx, {
        organizationId,
        workspaceId: created.id,
        kind: "created",
        after: { ...fields },
        changedBy: viewer.userId,
      });
      return created;
    });
  } catch (cause) {
    throw isUniqueViolation(cause) ? slugTaken() : cause;
  }
};

export const updateWorkspace = async ({
  organizationId,
  workspaceId,
  viewer,
  ...fields
}: WorkspaceFields & {
  organizationId: string;
  workspaceId: string;
  viewer: Viewer;
}) => {
  requireManager(viewer);
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(workspace)
        .where(
          and(
            eq(workspace.id, workspaceId),
            eq(workspace.organizationId, organizationId),
          ),
        )
        .for("update");
      if (!current) {
        throw notFound();
      }
      const [updated] = await tx
        .update(workspace)
        .set({ ...fields, updatedAt: new Date(), updatedBy: viewer.userId })
        .where(eq(workspace.id, workspaceId))
        .returning();
      await record(tx, {
        organizationId,
        workspaceId,
        kind: "updated",
        before: {
          name: current.name,
          slug: current.slug,
          description: current.description,
        },
        after: { ...fields },
        changedBy: viewer.userId,
      });
      return updated;
    });
  } catch (cause) {
    throw isUniqueViolation(cause) ? slugTaken() : cause;
  }
};

/**
 * Deletes a workspace that holds no key, with its gateway team. The Default
 * workspace cannot be deleted: every member joins it.
 */
export const deleteWorkspace = async (
  {
    organizationId,
    workspaceId,
    viewer,
  }: { organizationId: string; workspaceId: string; viewer: Viewer },
  gateway: GatewayClient = getGateway(),
) => {
  requireManager(viewer);
  const removed = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(workspace)
      .where(
        and(
          eq(workspace.id, workspaceId),
          eq(workspace.organizationId, organizationId),
        ),
      )
      .for("update");
    if (!current) {
      throw notFound();
    }
    if (current.isDefault) {
      throw error(HttpStatusCode.CONFLICT, "defaultCannotBeDeleted");
    }
    const [keys] = await tx
      .select({ value: count() })
      .from(apiKey)
      .where(eq(apiKey.workspaceId, workspaceId));
    if ((keys?.value ?? 0) > 0) {
      throw error(HttpStatusCode.CONFLICT, "hasKeys");
    }
    await tx.delete(workspace).where(eq(workspace.id, workspaceId));
    await record(tx, {
      organizationId,
      workspaceId,
      kind: "deleted",
      before: {
        name: current.name,
        slug: current.slug,
        description: current.description,
      },
      changedBy: viewer.userId,
    });
    return current;
  });
  if (removed.gatewayTeamId) {
    // the row is gone; a team left behind owns no key and is only untidy
    await gateway.deleteTeam(removed.gatewayTeamId).catch((cause: unknown) =>
      logger.error("gateway team left behind by a deleted workspace", {
        workspaceId,
        teamId: removed.gatewayTeamId,
        cause,
      }),
    );
  }
};

/** Adds a member of the organization to a workspace. */
export const addWorkspaceMember = async ({
  organizationId,
  workspaceId,
  memberUserId,
  viewer,
}: {
  organizationId: string;
  workspaceId: string;
  memberUserId: string;
  viewer: Viewer;
}) => {
  requireManager(viewer);
  await reachableWorkspace(organizationId, workspaceId, viewer);
  if (!(await viewerIn(organizationId, memberUserId))) {
    throw error(HttpStatusCode.BAD_REQUEST, "notAMember");
  }
  await db.transaction(async (tx) => {
    const added = await tx
      .insert(workspaceMember)
      .values({ workspaceId, userId: memberUserId, addedBy: viewer.userId })
      .onConflictDoNothing()
      .returning();
    if (added.length) {
      await record(tx, {
        organizationId,
        workspaceId,
        kind: "member_added",
        after: { userId: memberUserId },
        changedBy: viewer.userId,
      });
    }
  });
};

export const removeWorkspaceMember = async (
  {
    organizationId,
    workspaceId,
    memberUserId,
    viewer,
  }: {
    organizationId: string;
    workspaceId: string;
    memberUserId: string;
    viewer: Viewer;
  },
  gateway: GatewayClient = getGateway(),
) => {
  requireManager(viewer);
  await reachableWorkspace(organizationId, workspaceId, viewer);
  const version = await db.transaction(async (tx) => {
    // the access policy on the member goes with them, and their keys here stop following it
    const dropped = await dropAssignment(tx, {
      organizationId,
      workspaceId,
      changedBy: viewer.userId,
      subject: { type: "member", userId: memberUserId },
    });
    const marked = dropped
      ? await markAccessChanged(tx, workspaceId)
      : undefined;
    // their budget policy too: their keys here are no longer counted as a member's
    await dropBudgetAssignment(tx, {
      organizationId,
      workspaceId,
      changedBy: viewer.userId,
      subject: { type: "member", userId: memberUserId },
    });
    const removed = await tx
      .delete(workspaceMember)
      .where(
        and(
          eq(workspaceMember.workspaceId, workspaceId),
          eq(workspaceMember.userId, memberUserId),
        ),
      )
      .returning();
    if (removed.length) {
      await record(tx, {
        organizationId,
        workspaceId,
        kind: "member_removed",
        before: { userId: memberUserId },
        changedBy: viewer.userId,
      });
    }
    return marked;
  });
  if (version !== undefined) {
    await pushWorkspaceChange(
      {
        organizationId,
        workspaceId,
        version,
        only: eq(apiKey.createdBy, memberUserId),
      },
      gateway,
    ).catch(notPushedYet);
  }
};

/** Sets, or replaces, the workspace's budget for one window. */
export const setWorkspaceBudget = async ({
  organizationId,
  workspaceId,
  window,
  limitMicroSar,
  viewer,
}: {
  organizationId: string;
  workspaceId: string;
  window: WorkspaceBudgetWindow;
  limitMicroSar: number;
  viewer: Viewer;
}) => {
  requireManager(viewer);
  await reachableWorkspace(organizationId, workspaceId, viewer);
  await db.transaction(async (tx) => {
    // one save at a time per workspace, so two saves cannot each pass the order against the
    // budgets the other is about to change
    await tx
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .for("no key update");
    const budgets = await tx
      .select({
        window: workspaceBudget.window,
        limitMicroSar: workspaceBudget.limitMicroSar,
      })
      .from(workspaceBudget)
      .where(eq(workspaceBudget.workspaceId, workspaceId));
    requireBudgetOrder(budgets, window, limitMicroSar);
    const before = budgets.find((budget) => budget.window === window);
    await tx
      .insert(workspaceBudget)
      .values({ workspaceId, window, limitMicroSar, updatedBy: viewer.userId })
      .onConflictDoUpdate({
        target: [workspaceBudget.workspaceId, workspaceBudget.window],
        set: { limitMicroSar, updatedAt: new Date(), updatedBy: viewer.userId },
      });
    await record(tx, {
      organizationId,
      workspaceId,
      kind: "budget_set",
      before: before ? { window, limitMicroSar: before.limitMicroSar } : null,
      after: { window, limitMicroSar },
      changedBy: viewer.userId,
    });
  });
};

// WORKSPACE_BUDGET_WINDOWS runs from the shortest window to the longest
const place = (of: WorkspaceBudgetWindow) =>
  WORKSPACE_BUDGET_WINDOWS.indexOf(of);
const sar = (microSar: number) =>
  `SAR ${new Intl.NumberFormat("en", { maximumFractionDigits: 6 }).format(microSar / 1_000_000)}`;

/**
 * The ordering rule (as OpenRouter's workspace budgets): among the windows a
 * workspace has a budget for, the limits fall strictly as the window narrows,
 * lifetime above monthly above weekly above daily. Only the budget being
 * saved is checked, against the others as they are: budgets saved before the
 * rule (2026-12-04) stay and keep being enforced, and the next save of one of
 * them must fit.
 */
const requireBudgetOrder = (
  budgets: { window: WorkspaceBudgetWindow; limitMicroSar: number }[],
  window: WorkspaceBudgetWindow,
  limitMicroSar: number,
) => {
  const others = budgets
    .filter((budget) => budget.window !== window)
    .sort((a, b) => place(a.window) - place(b.window));
  // the nearest budget in the way is named, with what to do about it
  const shorter = others
    .slice()
    .reverse()
    .find(
      (other) =>
        place(other.window) < place(window) &&
        other.limitMicroSar >= limitMicroSar,
    );
  if (shorter) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "organization:workspaces.error.budgetNotAboveShorter",
      message: `The ${shorter.window} budget (${sar(shorter.limitMicroSar)}) must be below the ${window} one: lower or remove the ${shorter.window} budget first.`,
    });
  }
  const longer = others.find(
    (other) =>
      place(other.window) > place(window) &&
      other.limitMicroSar <= limitMicroSar,
  );
  if (longer) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "organization:workspaces.error.budgetNotBelowLonger",
      message: `The ${longer.window} budget (${sar(longer.limitMicroSar)}) must be above the ${window} one: raise or remove the ${longer.window} budget first.`,
    });
  }
};

export const removeWorkspaceBudget = async ({
  organizationId,
  workspaceId,
  window,
  viewer,
}: {
  organizationId: string;
  workspaceId: string;
  window: WorkspaceBudgetWindow;
  viewer: Viewer;
}) => {
  requireManager(viewer);
  await reachableWorkspace(organizationId, workspaceId, viewer);
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(workspaceBudget)
      .where(
        and(
          eq(workspaceBudget.workspaceId, workspaceId),
          eq(workspaceBudget.window, window),
        ),
      )
      .returning({ limitMicroSar: workspaceBudget.limitMicroSar });
    if (removed[0]) {
      await record(tx, {
        organizationId,
        workspaceId,
        kind: "budget_removed",
        before: { window, limitMicroSar: removed[0].limitMicroSar },
        changedBy: viewer.userId,
      });
    }
  });
};

/**
 * The workspace's gateway team, made on first use under the organization's
 * gateway customer, so the team's keys reach who pays. Named by workspace id,
 * which never changes, so an operator can find it and a rename never touches
 * the gateway. Two requests racing both ask the gateway; the one that loses
 * the update deletes its team again.
 */
export const ensureWorkspaceTeam = async (
  workspaceId: string,
  gateway: GatewayClient = getGateway(),
) => {
  const [current] = await db
    .select({
      organizationId: workspace.organizationId,
      gatewayTeamId: workspace.gatewayTeamId,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!current) {
    throw notFound();
  }
  if (current.gatewayTeamId) {
    return current.gatewayTeamId;
  }
  const customerId = await ensureGatewayCustomer(
    current.organizationId,
    gateway,
  );
  const created = await gateway.createTeam(workspaceId, customerId);
  const [claimed] = await db
    .update(workspace)
    .set({ gatewayTeamId: created.id })
    .where(and(eq(workspace.id, workspaceId), isNull(workspace.gatewayTeamId)))
    .returning({ gatewayTeamId: workspace.gatewayTeamId });
  if (claimed?.gatewayTeamId) {
    return claimed.gatewayTeamId;
  }
  await gateway.deleteTeam(created.id).catch((cause: unknown) =>
    logger.error("gateway team left behind after a lost race", {
      workspaceId,
      teamId: created.id,
      cause,
    }),
  );
  const [winner] = await db
    .select({ gatewayTeamId: workspace.gatewayTeamId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!winner?.gatewayTeamId) {
    throw new Error(`no gateway team for workspace ${workspaceId}`);
  }
  return winner.gatewayTeamId;
};

/**
 * Puts the key's gateway key under its workspace's team, and records that it
 * is there. A failure leaves the record as it was, so the job tries again.
 */
const placeKey = async (
  key: { id: string; virtualKeyId: string; workspaceId: string },
  gateway: GatewayClient,
) => {
  const teamId = await ensureWorkspaceTeam(key.workspaceId, gateway);
  await gateway.moveVirtualKeyToTeam(key.virtualKeyId, teamId);
  await db
    .update(apiKey)
    .set({ gatewayTeamId: teamId })
    .where(and(eq(apiKey.id, key.id), eq(apiKey.workspaceId, key.workspaceId)));
};

/** Moves a key to another workspace of its organization, here and in the gateway. */
export const moveKeyToWorkspace = async (
  {
    organizationId,
    keyId,
    workspaceId,
    viewer,
  }: {
    organizationId: string;
    keyId: string;
    workspaceId: string;
    viewer: Viewer;
  },
  gateway: GatewayClient = getGateway(),
) => {
  const target = await reachableWorkspace(organizationId, workspaceId, viewer);
  const moved = await db.transaction(async (tx) => {
    const [key] = await tx
      .select({
        id: apiKey.id,
        virtualKeyId: apiKey.virtualKeyId,
        workspaceId: apiKey.workspaceId,
        createdBy: apiKey.createdBy,
      })
      .from(apiKey)
      .where(
        and(eq(apiKey.id, keyId), eq(apiKey.organizationId, organizationId)),
      )
      .for("update");
    // a member moves only their own keys, and only out of a workspace they belong to
    const mayMove =
      key !== undefined &&
      (viewer.isManager ||
        (key.createdBy === viewer.userId &&
          (
            await tx
              .select({ userId: workspaceMember.userId })
              .from(workspaceMember)
              .where(
                and(
                  eq(workspaceMember.workspaceId, key.workspaceId),
                  eq(workspaceMember.userId, viewer.userId),
                ),
              )
          ).length > 0));
    if (!key || !mayMove) {
      throw error(HttpStatusCode.NOT_FOUND, "keyNotFound");
    }
    if (key.workspaceId === target.id) {
      return undefined;
    }
    // the key's own access and budget policies belong to the workspace it leaves; it now
    // follows the policies of the one it enters
    await dropAssignment(tx, {
      organizationId,
      workspaceId: key.workspaceId,
      changedBy: viewer.userId,
      subject: { type: "key", keyId },
    });
    await dropBudgetAssignment(tx, {
      organizationId,
      workspaceId: key.workspaceId,
      changedBy: viewer.userId,
      subject: { type: "key", keyId },
    });
    const version = await markAccessChanged(tx, target.id);
    await tx
      .update(apiKey)
      .set({ workspaceId: target.id })
      .where(eq(apiKey.id, keyId));
    await record(tx, {
      organizationId,
      workspaceId: target.id,
      kind: "key_moved",
      before: { keyId, workspaceId: key.workspaceId },
      after: { keyId, workspaceId: target.id },
      changedBy: viewer.userId,
    });
    return {
      id: key.id,
      virtualKeyId: key.virtualKeyId,
      workspaceId: target.id,
      version,
    };
  });
  if (moved) {
    // the budgets follow the row at once; the gateway's team is put right now, or by the job
    await placeKey(moved, gateway).catch((cause: unknown) =>
      logger.error("key moved here but not yet in the gateway", {
        keyId,
        cause,
      }),
    );
    // the workspace it enters may allow it less: a push that fails is the caller's to know
    // (503), the move stays, and the job finishes the push
    await pushWorkspaceChange(
      {
        organizationId,
        workspaceId: target.id,
        version: moved.version,
        only: eq(apiKey.id, keyId),
      },
      gateway,
    );
  }
};

/**
 * Puts every key whose gateway key is not under its workspace's team there:
 * the keys made before workspaces, and any move the gateway did not take.
 * Each key on its own, so one failure does not stop the rest. Idempotent.
 */
export const syncWorkspaceTeams = async (
  gateway: GatewayClient = getGateway(),
  limit = 500,
) => {
  const waiting = await db
    .select({
      id: apiKey.id,
      virtualKeyId: apiKey.virtualKeyId,
      workspaceId: apiKey.workspaceId,
    })
    .from(apiKey)
    .innerJoin(workspace, eq(workspace.id, apiKey.workspaceId))
    .where(
      or(
        isNull(apiKey.gatewayTeamId),
        isNull(workspace.gatewayTeamId),
        ne(apiKey.gatewayTeamId, workspace.gatewayTeamId),
      ),
    )
    .limit(limit);
  let placed = 0;
  let failed = 0;
  for (const key of waiting) {
    try {
      await placeKey(key, gateway);
      placed++;
    } catch (cause) {
      failed++;
      logger.error("key not yet placed under its workspace's gateway team", {
        keyId: key.id,
        cause,
      });
    }
  }
  return { waiting: waiting.length, placed, failed };
};
