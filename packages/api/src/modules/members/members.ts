import {
  and,
  count,
  desc,
  eq,
  gte,
  isNull,
  notExists,
  sql,
} from "@workspace/db";
import {
  apiKey,
  creditLedgerEntry,
  member,
  memberBudget,
  memberBudgetChange,
  personalAccount,
  user,
  workspace,
  workspaceMember,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  getPlatformTimeZone,
  lastLocalDays,
  localDay,
  startOfLocalDay,
} from "../accounts/time-zone";
import { getActivity } from "../activity/queries";
import { modelAccessCounts } from "../data-policy/policy";
import { requireFeature } from "../plans/plans";

import type { Viewer } from "../workspaces/workspaces";
import type { MemberBudgetWindow } from "@workspace/db/schema";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * Members of an organization (SPEC C2, docs/platform/plans/members.md): the
 * members page (ORG-06), a member's profile (ORG-07) and budgets per member
 * (ORG-15). The member behind a charge is the key's creator, recorded on each
 * charge since migration 0056; an older charge is theirs through its key while
 * the key exists. The owner and admins see everyone's figures and set budgets
 * on anyone; a member sees their own (ORG-02).
 */

const error = (status: HttpStatusCode, reason: string) =>
  new HttpException(status, { code: `organization:members.error.${reason}` });

/** Members exist in an organization; a personal account has only its owner. */
const requireOrganization = async (organizationId: string) => {
  const [personal] = await db
    .select({ userId: personalAccount.userId })
    .from(personalAccount)
    .where(eq(personalAccount.organizationId, organizationId));
  if (personal) {
    throw error(HttpStatusCode.NOT_FOUND, "personalAccount");
  }
};

const requireManager = (viewer: Viewer) => {
  if (!viewer.isManager) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
};

const isMember = async (organizationId: string, userId: string) =>
  (
    await db
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
        ),
      )
  ).length > 0;

const usageSince = (organizationId: string, from: Date | null) =>
  and(
    eq(creditLedgerEntry.organizationId, organizationId),
    eq(creditLedgerEntry.kind, "usage"),
    from ? gte(creditLedgerEntry.createdAt, from) : undefined,
  );

const spend = sql<string>`coalesce(-sum(${creditLedgerEntry.amount}), 0)`;

/**
 * Spend per member since `from` (all time when null), in micro-SAR: charges
 * that record their member, plus older ones through a key that still exists.
 * `unattributed` is what no member can be named for: older charges of keys
 * since deleted, and the organization's own keys (KEYS-07).
 */
const spendByMember = async (organizationId: string, from: Date | null) => {
  const [recorded, throughKeys, [orphaned]] = await Promise.all([
    db
      .select({ userId: creditLedgerEntry.memberUserId, spend })
      .from(creditLedgerEntry)
      .where(
        and(
          usageSince(organizationId, from),
          sql`${creditLedgerEntry.memberUserId} is not null`,
        ),
      )
      .groupBy(creditLedgerEntry.memberUserId),
    db
      .select({ userId: apiKey.createdBy, spend })
      .from(creditLedgerEntry)
      .innerJoin(
        apiKey,
        and(
          eq(apiKey.virtualKeyId, creditLedgerEntry.virtualKeyId),
          eq(apiKey.organizationId, organizationId),
        ),
      )
      .where(
        and(
          usageSince(organizationId, from),
          isNull(creditLedgerEntry.memberUserId),
        ),
      )
      .groupBy(apiKey.createdBy),
    db
      .select({ spend })
      .from(creditLedgerEntry)
      .where(
        and(
          usageSince(organizationId, from),
          isNull(creditLedgerEntry.memberUserId),
          notExists(
            db
              .select({ id: apiKey.id })
              .from(apiKey)
              .where(eq(apiKey.virtualKeyId, creditLedgerEntry.virtualKeyId)),
          ),
        ),
      ),
  ]);
  const byUser = new Map<string, number>();
  // the organization's own keys (made by a management key naming no member, KEYS-07) are no one's
  let unattributed = Number(orphaned?.spend ?? 0);
  for (const row of [...recorded, ...throughKeys]) {
    if (row.userId) {
      byUser.set(row.userId, (byUser.get(row.userId) ?? 0) + Number(row.spend));
    } else {
      unattributed += Number(row.spend);
    }
  }
  return { byUser, unattributed };
};

// the period starts at midnight of its first day in the platform's zone (Saudi time to start)
const windowStart = async (days: number | null, now: Date) => {
  if (days === null) return null;
  const timeZone = await getPlatformTimeZone();
  const [first] = lastLocalDays(days, now, timeZone);
  return startOfLocalDay(first ?? localDay(now, timeZone), timeZone);
};

/** One member's figures on the members page (SPEC ORG-06). */
export interface MemberFigures {
  keys: number;
  workspaces: number;
  /** Micro-SAR spent over the period. */
  spend: number;
}

/**
 * The members page's figures: for each member, how many keys and workspaces
 * they have and what they spent over the last `days` days (all time when
 * null). The owner and admins get everyone's; a member gets only their own.
 * `unattributedSpend` is what no member can be named for: older charges of
 * keys since deleted, the organization's own keys, and the charges of people
 * who have left (managers only). With it the rows add up to the activity's total.
 */
export const memberFigures = async ({
  organizationId,
  viewer,
  days,
  now = new Date(),
}: {
  organizationId: string;
  viewer: Viewer;
  days: number | null;
  now?: Date;
}) => {
  await requireOrganization(organizationId);
  const [current, keys, workspaces, spent] = await Promise.all([
    db
      .select({ userId: member.userId })
      .from(member)
      .where(eq(member.organizationId, organizationId)),
    db
      .select({ userId: apiKey.createdBy, keys: count() })
      .from(apiKey)
      .where(eq(apiKey.organizationId, organizationId))
      .groupBy(apiKey.createdBy),
    db
      .select({ userId: workspaceMember.userId, workspaces: count() })
      .from(workspaceMember)
      .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
      .where(eq(workspace.organizationId, organizationId))
      .groupBy(workspaceMember.userId),
    windowStart(days, now).then((from) => spendByMember(organizationId, from)),
  ]);
  const keysOf = new Map(keys.map((row) => [row.userId, row.keys]));
  const workspacesOf = new Map(
    workspaces.map((row) => [row.userId, row.workspaces]),
  );
  const of = (userId: string): MemberFigures | null =>
    viewer.isManager || userId === viewer.userId
      ? {
          keys: keysOf.get(userId) ?? 0,
          workspaces: workspacesOf.get(userId) ?? 0,
          spend: spent.byUser.get(userId) ?? 0,
        }
      : null;
  // someone who has left has no row on the page: what they spent is under no member
  const members = new Set(current.map((row) => row.userId));
  const former = [...spent.byUser]
    .filter(([userId]) => !members.has(userId))
    .reduce((sum, [, amount]) => sum + amount, 0);
  return {
    days,
    unattributedSpend: viewer.isManager ? spent.unattributed + former : null,
    of,
  };
};

/** A member's budgets, each with what they spent in its current window and their open holds. */
const budgetsOf = async (organizationId: string, userId: string) =>
  db
    .select({
      window: memberBudget.window,
      limitMicroSar: memberBudget.limitMicroSar,
      updatedAt: memberBudget.updatedAt,
      // the credits plugin's own count (memberSpendSQL): charges in the window, plus open holds
      spentMicroSar: sql<string>`(
        coalesce((select -sum(amount) from credit_ledger_entry
                   where organization_id = ${organizationId} and member_user_id = ${userId} and kind = 'usage'
                     and created_at >= key_limit_window_start(${memberBudget.window}, now() at time zone 'UTC')), 0)
      + coalesce((select sum(amount) from credit_reservation
                   where organization_id = ${organizationId} and member_user_id = ${userId} and settled_at is null), 0)
      )`,
      resetsAt: sql<
        string | null
      >`key_limit_window_end(${memberBudget.window}, now() at time zone 'UTC') at time zone 'UTC'`,
    })
    .from(memberBudget)
    .where(
      and(
        eq(memberBudget.organizationId, organizationId),
        eq(memberBudget.userId, userId),
      ),
    )
    .then((rows) =>
      rows.map((row) => ({
        ...row,
        spentMicroSar: Number(row.spentMicroSar),
        // when the window starts again; null for a lifetime budget
        resetsAt: row.resetsAt ? new Date(row.resetsAt) : null,
      })),
    );

/**
 * One member's profile: their usage over the last `days` days, their keys,
 * workspaces and budgets, and the organization's layer of model access. The
 * owner and admins see anyone's; a member sees their own.
 */
export const getMemberProfile = async ({
  organizationId,
  userId,
  viewer,
  days,
  now = new Date(),
  gateway,
}: {
  organizationId: string;
  userId: string;
  viewer: Viewer;
  days: number;
  now?: Date;
  gateway?: GatewayClient;
}) => {
  await requireOrganization(organizationId);
  if (!viewer.isManager && viewer.userId !== userId) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
  const [profile] = await db
    .select({
      memberId: member.id,
      userId: member.userId,
      role: member.role,
      joinedAt: member.createdAt,
      name: user.name,
      email: user.email,
      image: user.image,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
    );
  if (!profile) {
    throw error(HttpStatusCode.NOT_FOUND, "notAMember");
  }
  const [activity, keys, workspaces, budgets, modelAccess, history] =
    await Promise.all([
      getActivity({
        organizationId,
        days,
        scope: { createdBy: userId },
        now,
        gateway,
      }),
      db
        .select({
          id: apiKey.id,
          name: apiKey.name,
          prefix: apiKey.prefix,
          workspaceId: apiKey.workspaceId,
          workspaceName: workspace.name,
          limitMicroSar: apiKey.limitMicroSar,
          limitReset: apiKey.limitReset,
          disabledAt: apiKey.disabledAt,
          expiresAt: apiKey.expiresAt,
          createdAt: apiKey.createdAt,
        })
        .from(apiKey)
        .innerJoin(workspace, eq(workspace.id, apiKey.workspaceId))
        .where(
          and(
            eq(apiKey.organizationId, organizationId),
            eq(apiKey.createdBy, userId),
          ),
        )
        .orderBy(desc(apiKey.createdAt)),
      db
        .select({
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
        })
        .from(workspaceMember)
        .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
        .where(
          and(
            eq(workspace.organizationId, organizationId),
            eq(workspaceMember.userId, userId),
          ),
        )
        .orderBy(workspace.name),
      budgetsOf(organizationId, userId),
      modelAccessCounts(organizationId, gateway).catch(() => null),
      db
        .select({
          kind: memberBudgetChange.kind,
          before: memberBudgetChange.before,
          after: memberBudgetChange.after,
          changedBy: memberBudgetChange.changedBy,
          changedAt: memberBudgetChange.changedAt,
        })
        .from(memberBudgetChange)
        .where(
          and(
            eq(memberBudgetChange.organizationId, organizationId),
            eq(memberBudgetChange.userId, userId),
          ),
        )
        .orderBy(desc(memberBudgetChange.changedAt))
        .limit(50),
    ]);
  return {
    member: { ...profile, isYou: profile.userId === viewer.userId },
    activity,
    keys,
    workspaces,
    budgets,
    budgetHistory: history,
    /** Null when the gateway could not be read. Workspace and member layers come with guardrails. */
    modelAccess: modelAccess && { organization: modelAccess },
  };
};

/** Sets one window's budget on a member (owner and admins, on anyone), audited with before and after. */
export const setMemberBudget = async ({
  organizationId,
  userId,
  window,
  limitMicroSar,
  viewer,
}: {
  organizationId: string;
  userId: string;
  window: MemberBudgetWindow;
  limitMicroSar: number;
  viewer: Viewer;
}) => {
  requireManager(viewer);
  await requireOrganization(organizationId);
  if (!(await isMember(organizationId, userId))) {
    throw error(HttpStatusCode.NOT_FOUND, "notAMember");
  }
  // budgets are in the plan (SPEC B3); removing one always works, and those set keep holding
  await requireFeature(organizationId, "memberBudgets");
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ limitMicroSar: memberBudget.limitMicroSar })
      .from(memberBudget)
      .where(
        and(
          eq(memberBudget.organizationId, organizationId),
          eq(memberBudget.userId, userId),
          eq(memberBudget.window, window),
        ),
      )
      .for("update");
    await tx
      .insert(memberBudget)
      .values({
        organizationId,
        userId,
        window,
        limitMicroSar,
        updatedBy: viewer.userId,
      })
      .onConflictDoUpdate({
        target: [
          memberBudget.organizationId,
          memberBudget.userId,
          memberBudget.window,
        ],
        set: { limitMicroSar, updatedAt: new Date(), updatedBy: viewer.userId },
      });
    await tx.insert(memberBudgetChange).values({
      organizationId,
      userId,
      kind: "budget_set",
      before: before ? { window, limitMicroSar: before.limitMicroSar } : null,
      after: { window, limitMicroSar },
      changedBy: viewer.userId,
    });
  });
};

/** Removes one window's budget from a member; always allowed to the owner and admins. */
export const removeMemberBudget = async ({
  organizationId,
  userId,
  window,
  viewer,
}: {
  organizationId: string;
  userId: string;
  window: MemberBudgetWindow;
  viewer: Viewer;
}) => {
  requireManager(viewer);
  await requireOrganization(organizationId);
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(memberBudget)
      .where(
        and(
          eq(memberBudget.organizationId, organizationId),
          eq(memberBudget.userId, userId),
          eq(memberBudget.window, window),
        ),
      )
      .returning({ limitMicroSar: memberBudget.limitMicroSar });
    if (removed[0]) {
      await tx.insert(memberBudgetChange).values({
        organizationId,
        userId,
        kind: "budget_removed",
        before: { window, limitMicroSar: removed[0].limitMicroSar },
        changedBy: viewer.userId,
      });
    }
  });
};

export type MemberProfile = Awaited<ReturnType<typeof getMemberProfile>>;
