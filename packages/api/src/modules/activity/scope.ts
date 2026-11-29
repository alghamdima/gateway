import { and, eq, inArray, isNull, or } from "@workspace/db";
import { apiKey, creditLedgerEntry, workspace } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/**
 * Whose activity a page shows (SPEC B2, ORG-02): the whole organization, or
 * the keys one member made, or one workspace, or both. A member is always
 * scoped to their own keys; the owner and admins choose.
 */
export interface ActivityScope {
  /** Only the keys this user made: who a request is attributed to. */
  createdBy?: string;
  /** Only what was charged in this workspace, as each charge recorded it. */
  workspaceId?: string;
}

/** The keys a user made in the organization, as gateway virtual key ids. */
const keysMadeBy = (organizationId: string, userId: string) =>
  db
    .select({ virtualKeyId: apiKey.virtualKeyId })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.organizationId, organizationId),
        eq(apiKey.createdBy, userId),
      ),
    );

/**
 * The gateway keys a member's requests went through: the keys they made, and
 * keys since deleted that their charges recorded (SPEC C2), so the log's
 * requests of a deleted key stay theirs while the log keeps them.
 */
const memberKeyIds = async (organizationId: string, userId: string) => {
  const [made, charged] = await Promise.all([
    keysMadeBy(organizationId, userId),
    db
      .selectDistinct({ virtualKeyId: creditLedgerEntry.virtualKeyId })
      .from(creditLedgerEntry)
      .where(
        and(
          eq(creditLedgerEntry.organizationId, organizationId),
          eq(creditLedgerEntry.memberUserId, userId),
        ),
      ),
  ]);
  return [
    ...new Set(
      [...made, ...charged].flatMap((key) =>
        key.virtualKeyId ? [key.virtualKeyId] : [],
      ),
    ),
  ];
};

/**
 * A member's charges: each records its member since migration 0056 (SPEC C2),
 * so it stays theirs after the key is deleted; an older charge, which records
 * none, is theirs when its key still exists and they made it.
 */
export const chargedTo = (organizationId: string, userId: string) =>
  or(
    eq(creditLedgerEntry.memberUserId, userId),
    and(
      isNull(creditLedgerEntry.memberUserId),
      inArray(
        creditLedgerEntry.virtualKeyId,
        keysMadeBy(organizationId, userId),
      ),
    ),
  );

/** The ledger's side: added to the organization's usage condition. */
export const ledgerScope = (organizationId: string, scope: ActivityScope) =>
  and(
    scope.createdBy ? chargedTo(organizationId, scope.createdBy) : undefined,
    scope.workspaceId
      ? eq(creditLedgerEntry.workspaceId, scope.workspaceId)
      : undefined,
  );

/**
 * The gateway log's side: the member's keys, and the workspace's team. A
 * workspace whose team does not exist yet has had no request through it.
 */
export const logScope = async (
  organizationId: string,
  scope: ActivityScope,
): Promise<{ virtualKeyIds?: string[]; teamId?: string }> => {
  const narrow: { virtualKeyIds?: string[]; teamId?: string } = {};
  if (scope.createdBy) {
    narrow.virtualKeyIds = await memberKeyIds(organizationId, scope.createdBy);
  }
  if (scope.workspaceId) {
    const [row] = await db
      .select({ teamId: workspace.gatewayTeamId })
      .from(workspace)
      .where(
        and(
          eq(workspace.id, scope.workspaceId),
          eq(workspace.organizationId, organizationId),
        ),
      );
    if (row?.teamId) {
      narrow.teamId = row.teamId;
    } else {
      narrow.virtualKeyIds = [];
    }
  }
  return narrow;
};

/** Whether a gateway virtual key is in the scope, for a single request read from the log. */
export const keyInScope = async (
  organizationId: string,
  scope: ActivityScope,
  virtualKeyId: string | undefined | null,
) => {
  if (!scope.createdBy && !scope.workspaceId) {
    return true;
  }
  if (!virtualKeyId) {
    return false;
  }
  const [key] = await db
    .select({ createdBy: apiKey.createdBy, workspaceId: apiKey.workspaceId })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.organizationId, organizationId),
        eq(apiKey.virtualKeyId, virtualKeyId),
      ),
    );
  if (key) {
    return (
      (!scope.createdBy || key.createdBy === scope.createdBy) &&
      (!scope.workspaceId || key.workspaceId === scope.workspaceId)
    );
  }
  // a key since deleted: in scope when a charge it made recorded this member and workspace
  const [charged] = await db
    .select({ id: creditLedgerEntry.id })
    .from(creditLedgerEntry)
    .where(
      and(
        eq(creditLedgerEntry.organizationId, organizationId),
        eq(creditLedgerEntry.virtualKeyId, virtualKeyId),
        scope.createdBy
          ? eq(creditLedgerEntry.memberUserId, scope.createdBy)
          : undefined,
        scope.workspaceId
          ? eq(creditLedgerEntry.workspaceId, scope.workspaceId)
          : undefined,
      ),
    )
    .limit(1);
  return charged !== undefined;
};
