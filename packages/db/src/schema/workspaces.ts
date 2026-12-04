import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { organization, user } from "./auth";
import { MAX_PLAN_WORKSPACES } from "./plans";

/**
 * Workspaces (docs/platform/plans/workspaces.md, SPEC B2, ORG-14): groups of
 * keys inside an organization or a personal account, each with its members
 * and budgets. A workspace is a team in the gateway, which owns the
 * workspace's keys there; its money is the organization's one balance, and
 * its budgets are enforced by the credits plugin, in SAR, as a key's
 * spending limit is.
 *
 * Every organization and personal account has a Default workspace: a trigger
 * makes it with the organization, another adds every new member to it, and a
 * third removes a member who leaves from every workspace of the organization
 * (migration 0050), so the rules hold whichever code path changes members.
 */

const at = () => timestamp({ withTimezone: true, mode: "date" });

export const MAX_WORKSPACE_NAME_LENGTH = 100;
export const MAX_WORKSPACE_SLUG_LENGTH = 64;
export const MAX_WORKSPACE_DESCRIPTION_LENGTH = 500;
/** Lowercase letters, numbers and single hyphens between them, as OpenRouter's slugs. */
export const WORKSPACE_SLUG_PATTERN = "^[a-z0-9]+(-[a-z0-9]+)*$";
export const DEFAULT_WORKSPACE_SLUG = "default";

export const workspace = pgTable(
  "workspace",
  {
    id: text().primaryKey().$defaultFn(generateId),
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    slug: text().notNull(),
    description: text().notNull().default(""),
    /** The workspace every organization has, and every new member joins. It cannot be deleted. */
    isDefault: boolean().notNull().default(false),
    /** The gateway team that owns the workspace's keys; made by the API on first use. */
    gatewayTeamId: text().unique(),
    /** Who made it; null for a Default workspace, which the database makes. */
    createdBy: text(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    unique("workspace_organization_slug_unique").on(t.organizationId, t.slug),
    // one Default per organization
    uniqueIndex("workspace_one_default_idx")
      .on(t.organizationId)
      .where(sql`${t.isDefault}`),
    check(
      "workspace_name",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(MAX_WORKSPACE_NAME_LENGTH))}`,
    ),
    check(
      "workspace_slug",
      sql`char_length(${t.slug}) between 1 and ${sql.raw(String(MAX_WORKSPACE_SLUG_LENGTH))} and ${t.slug} ~ '${sql.raw(WORKSPACE_SLUG_PATTERN)}'`,
    ),
    check(
      "workspace_description",
      sql`char_length(${t.description}) <= ${sql.raw(String(MAX_WORKSPACE_DESCRIPTION_LENGTH))}`,
    ),
  ],
);

/** A member of the organization who may use the workspace: create keys in it, see its keys. */
export const workspaceMember = pgTable(
  "workspace_member",
  {
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Who added them; null when the database did (a new member joining Default). */
    addedBy: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("workspace_member_user_idx").on(t.userId),
  ],
);

/** A budget's window: the key limit's UTC calendar windows (migration 0040), or the whole life of the workspace. */
/**
 * An organization's own workspace limit, set by staff on its admin page: it
 * replaces its plan's (PLANS-04), Default included. Null is no limit. No row:
 * the plan's limit. Each change is in the audit log.
 */
export const organizationWorkspaceLimit = pgTable(
  "organization_workspace_limit",
  {
    organizationId: text()
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    maxWorkspaces: integer(),
    updatedBy: text().notNull(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    check(
      "organization_workspace_limit_range",
      sql`${t.maxWorkspaces} is null or ${t.maxWorkspaces} between 1 and ${sql.raw(String(MAX_PLAN_WORKSPACES))}`,
    ),
  ],
);

export const WORKSPACE_BUDGET_WINDOWS = [
  "daily",
  "weekly",
  "monthly",
  "lifetime",
] as const;
export type WorkspaceBudgetWindow = (typeof WORKSPACE_BUDGET_WINDOWS)[number];

/** The same ceiling as a key's limit (keys.ts): SAR 4,000,000, against a typo. */
export const MAX_WORKSPACE_BUDGET_MICRO_SAR = 4_000_000_000_000;

/**
 * A cap on what the workspace's keys may spend in a window, in micro-SAR. A
 * workspace holds at most one per window and every one must hold: a hold
 * that would take the workspace past any of them is refused.
 */
export const workspaceBudget = pgTable(
  "workspace_budget",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    window: text().$type<WorkspaceBudgetWindow>().notNull(),
    limitMicroSar: bigint({ mode: "number" }).notNull(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    unique("workspace_budget_window_unique").on(t.workspaceId, t.window),
    check(
      "workspace_budget_window",
      sql`${t.window} in ('daily', 'weekly', 'monthly', 'lifetime')`,
    ),
    check(
      "workspace_budget_limit_range",
      sql`${t.limitMicroSar} between 1 and ${sql.raw(String(MAX_WORKSPACE_BUDGET_MICRO_SAR))}`,
    ),
  ],
);

/** What a change did to a workspace, for its history. */
export const WORKSPACE_CHANGE_KINDS = [
  "created",
  "updated",
  "deleted",
  "member_added",
  "member_removed",
  "budget_set",
  "budget_removed",
  "key_moved",
] as const;
export type WorkspaceChangeKind = (typeof WORKSPACE_CHANGE_KINDS)[number];

/**
 * A workspace's history: who did what, with before and after. Append-only: a
 * trigger rejects UPDATE and DELETE. Not tied to workspace by a foreign key,
 * so the history of a deleted workspace stays with its organization.
 */
export const workspaceChange = pgTable(
  "workspace_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text().notNull(),
    workspaceId: text().notNull(),
    kind: text().$type<WorkspaceChangeKind>().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
    /** Null: the database or a job made the change. */
    changedBy: text(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("workspace_change_workspace_idx").on(t.workspaceId, t.changedAt),
    index("workspace_change_organization_idx").on(
      t.organizationId,
      t.changedAt,
    ),
    check(
      "workspace_change_kind",
      sql`${t.kind} in (${sql.raw(WORKSPACE_CHANGE_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
  ],
);

export type SelectWorkspace = typeof workspace.$inferSelect;
export type SelectWorkspaceBudget = typeof workspaceBudget.$inferSelect;
