import { randomBytes } from "node:crypto";

import { and, desc, eq, sql } from "@workspace/db";
import { managementKey, workspace } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { expiresAtFor, isWithinMaxLifetime } from "../keys/expiry";
import { hashKey } from "../keys/keys";
import { getKeySettings } from "../keys/settings";
import { planAllows, requireFeature } from "../plans/plans";
import { viewerIn } from "../workspaces/workspaces";

import type { KeyExpiryChoice, ManagementKeyAccess } from "../../schema";

/**
 * Management keys (KEYS-07, ORG-10; docs/platform/plans/management-keys.md):
 * as OpenRouter's, they manage the organization's API keys through
 * /api/v1/keys and cannot call a model. The gateway never knows them, so no
 * inference route accepts one. Only a hash of the value is kept; the value
 * goes to its maker once.
 */

/** Never the API keys' "sk-bf-": a management key cannot be mistaken for one. */
export const MANAGEMENT_KEY_PREFIX = "sk-mgmt-";

/** Enough to tell keys apart, not enough to use one. */
const PREFIX_LENGTH = MANAGEMENT_KEY_PREFIX.length + 6;

/** What may be shown about a management key: never its hash. */
const publicColumns = {
  id: managementKey.id,
  name: managementKey.name,
  prefix: managementKey.prefix,
  access: managementKey.access,
  workspaceId: managementKey.workspaceId,
  expiresAt: managementKey.expiresAt,
  disabledAt: managementKey.disabledAt,
  createdBy: managementKey.createdBy,
  lastUsedAt: managementKey.lastUsedAt,
  createdAt: managementKey.createdAt,
};

const forbidden = () =>
  new HttpException(HttpStatusCode.FORBIDDEN, { code: "error.forbidden" });

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, { code: "error.notFound" });

/** Only the organization's owner and admins make, see and stop management keys. */
const requireManager = async (organizationId: string, userId: string) => {
  const viewer = await viewerIn(organizationId, userId);
  if (!viewer?.isManager) {
    throw forbidden();
  }
  return viewer;
};

export interface CreateManagementKeyInput {
  organizationId: string;
  userId: string;
  name: string;
  access: ManagementKeyAccess;
  expiry: KeyExpiryChoice;
  workspaceId?: string;
}

export const createManagementKey = async ({
  organizationId,
  userId,
  name,
  access,
  expiry,
  workspaceId,
}: CreateManagementKeyInput) => {
  await requireManager(organizationId, userId);
  await requireFeature(organizationId, "managementKeys");
  if (workspaceId) {
    const [found] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.id, workspaceId),
          eq(workspace.organizationId, organizationId),
        ),
      );
    if (!found) {
      throw notFound();
    }
  }
  // fixed once made, within the platform's maximum key lifetime (ADMIN-12)
  const now = new Date();
  const expiresAt = expiresAtFor(expiry, now);
  const settings = await getKeySettings();
  if (!isWithinMaxLifetime(expiresAt, settings.maxLifetimeSeconds, now)) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "organization:keys.error.expiryBeyondMaxLifetime",
    });
  }
  const value = `${MANAGEMENT_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const [row] = await db
    .insert(managementKey)
    .values({
      organizationId,
      workspaceId: workspaceId ?? null,
      name,
      prefix: value.slice(0, PREFIX_LENGTH),
      valueHash: hashKey(value),
      access,
      expiresAt,
      createdBy: userId,
      createdAt: now,
    })
    .returning(publicColumns);
  if (!row) {
    throw new Error("management_key insert returned no row");
  }
  return { key: value, managementKey: row };
};

export const listManagementKeys = async (
  organizationId: string,
  userId: string,
) => {
  await requireManager(organizationId, userId);
  return db
    .select(publicColumns)
    .from(managementKey)
    .where(eq(managementKey.organizationId, organizationId))
    .orderBy(desc(managementKey.createdAt));
};

export const setManagementKeyDisabled = async (
  organizationId: string,
  userId: string,
  id: string,
  disabled: boolean,
) => {
  await requireManager(organizationId, userId);
  const [row] = await db
    .update(managementKey)
    // disabling again keeps the day it first stopped
    .set({
      disabledAt: disabled
        ? sql`coalesce(${managementKey.disabledAt}, now())`
        : null,
    })
    .where(
      and(
        eq(managementKey.id, id),
        eq(managementKey.organizationId, organizationId),
      ),
    )
    .returning(publicColumns);
  if (!row) {
    throw notFound();
  }
  return row;
};

/** The keys it made stay: they are the organization's, and say which management key made them. */
export const deleteManagementKey = async (
  organizationId: string,
  userId: string,
  id: string,
) => {
  await requireManager(organizationId, userId);
  const deleted = await db
    .delete(managementKey)
    .where(
      and(
        eq(managementKey.id, id),
        eq(managementKey.organizationId, organizationId),
      ),
    )
    .returning({ id: managementKey.id });
  if (deleted.length === 0) {
    throw notFound();
  }
};

/** A management key that may act: who made it, what it may do and where. */
export interface CallingManagementKey {
  id: string;
  organizationId: string;
  /** null: the whole organization. */
  workspaceId: string | null;
  access: ManagementKeyAccess;
  /** Its maker, still an owner or admin of the organization. */
  createdBy: string;
}

export type ManagementKeyRefusalReason =
  | "key_invalid"
  | "key_disabled"
  | "key_expired"
  | "creator_not_admin"
  | "not_in_plan";

export type ManagementKeyAuthResult =
  | { isAuthenticated: true; key: CallingManagementKey }
  | {
      isAuthenticated: false;
      reason: ManagementKeyRefusalReason;
      status: 401 | 403;
      message: string;
    };

export const MANAGEMENT_AUTH_MESSAGES: Record<
  ManagementKeyRefusalReason,
  string
> = {
  key_invalid: "Invalid management key",
  key_disabled: "This management key is disabled",
  key_expired: "This management key has expired",
  creator_not_admin:
    "The member who made this management key is no longer an owner or admin of the organization",
  not_in_plan: "Management keys are not in the organization's plan",
};

const refused = (
  reason: ManagementKeyRefusalReason,
  status: 401 | 403,
): ManagementKeyAuthResult => ({
  isAuthenticated: false,
  reason,
  status,
  message: MANAGEMENT_AUTH_MESSAGES[reason],
});

/**
 * Checks a management key on every use: it exists, is enabled and unexpired,
 * its maker is still an owner or admin (an admin's power does not outlast the
 * role), and the plan still has the feature. An API key is never one.
 */
export const authenticateManagementKey = async (
  value: string,
  now = new Date(),
): Promise<ManagementKeyAuthResult> => {
  const [row] = await db
    .select({
      id: managementKey.id,
      organizationId: managementKey.organizationId,
      workspaceId: managementKey.workspaceId,
      access: managementKey.access,
      createdBy: managementKey.createdBy,
      disabledAt: managementKey.disabledAt,
      expiresAt: managementKey.expiresAt,
      createdAt: managementKey.createdAt,
    })
    .from(managementKey)
    .where(eq(managementKey.valueHash, hashKey(value)));
  if (!row) {
    return refused("key_invalid", 401);
  }
  if (row.disabledAt) {
    return refused("key_disabled", 401);
  }
  // the platform's maximum lifetime as it is now (ADMIN-12): staff shortening it cuts keys made before
  const { maxLifetimeSeconds } = await getKeySettings();
  const isPastMaximum =
    maxLifetimeSeconds !== null &&
    row.createdAt.getTime() + maxLifetimeSeconds * 1000 <= now.getTime();
  if ((row.expiresAt && row.expiresAt <= now) || isPastMaximum) {
    return refused("key_expired", 401);
  }
  const maker = await viewerIn(row.organizationId, row.createdBy);
  if (!maker?.isManager) {
    return refused("creator_not_admin", 403);
  }
  if (!(await planAllows(row.organizationId, "managementKeys"))) {
    return refused("not_in_plan", 403);
  }
  await db
    .update(managementKey)
    .set({ lastUsedAt: now })
    .where(eq(managementKey.id, row.id));
  return {
    isAuthenticated: true,
    key: {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      access: row.access,
      createdBy: row.createdBy,
    },
  };
};
