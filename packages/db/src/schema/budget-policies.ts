import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { apiKey } from "./keys";
import { workspace, workspaceMember } from "./workspaces";

/**
 * Budget policies, the second of the three guardrail policy types
 * (docs/platform/plans/governance-and-broadcast.md, stage 2). A policy belongs
 * to a workspace: a limit in micro-SAR and the window it resets in. It does
 * nothing until it is assigned: to the workspace as its default, to a member,
 * or to a key. A budget is never a pool: the default gives each member and
 * each key a count of their own, a member's policy counts what that member's
 * keys spend in the workspace, a key's policy what the key spends. The
 * credits plugin checks each on its own at hold time, beside the key's limit
 * and the workspace's and member's own budgets, through the database's
 * budget_policies_of_key (migration 0093), which GET /api/v1/key reads too.
 */

const at = () => timestamp({ withTimezone: true, mode: "date" });

export const MAX_BUDGET_POLICY_NAME_LENGTH = 200;
/** The same ceiling as a key's limit (keys.ts): SAR 4,000,000, against a typo. */
export const MAX_BUDGET_POLICY_MICRO_SAR = 4_000_000_000_000;

/** The windows a budget resets in: the key limit's, cut in the platform's time zone (migration 0068). */
export const BUDGET_POLICY_RESET_INTERVALS = [
  "daily",
  "weekly",
  "monthly",
] as const;
export type BudgetPolicyResetInterval =
  (typeof BUDGET_POLICY_RESET_INTERVALS)[number];

export const budgetPolicy = pgTable(
  "budget_policy",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** What each member or key it covers may spend in a window. Zero refuses every charged request; free models take no hold and are not counted. */
    limitMicroSar: bigint({ mode: "number" }).notNull(),
    resetInterval: text().$type<BudgetPolicyResetInterval>().notNull(),
    createdBy: text().notNull(),
    createdAt: at().notNull().defaultNow(),
    updatedBy: text().notNull(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    unique("budget_policy_workspace_name_unique").on(t.workspaceId, t.name),
    // what an assignment references, so it can only name a policy of its own workspace
    unique("budget_policy_id_workspace_unique").on(t.id, t.workspaceId),
    check(
      "budget_policy_name",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(MAX_BUDGET_POLICY_NAME_LENGTH))}`,
    ),
    check(
      "budget_policy_limit_range",
      sql`${t.limitMicroSar} between 0 and ${sql.raw(String(MAX_BUDGET_POLICY_MICRO_SAR))}`,
    ),
    check(
      "budget_policy_reset_interval",
      sql`${t.resetInterval} in (${sql.raw(BUDGET_POLICY_RESET_INTERVALS.map((interval) => `'${interval}'`).join(", "))})`,
    ),
  ],
);

/**
 * A policy put on a subject of its workspace: a member (`memberUserId`), a
 * key (`keyId`), or the workspace itself when both are null (its default). A
 * subject holds at most one budget policy. Deleted with its policy, and with
 * its subject: a member taken out of the workspace, a key deleted.
 */
export const budgetPolicyAssignment = pgTable(
  "budget_policy_assignment",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text().notNull(),
    policyId: text().notNull(),
    memberUserId: text(),
    /** A key of this workspace: the code checks it, and removes the assignment when the key moves. */
    keyId: text().references(() => apiKey.id, { onDelete: "cascade" }),
    assignedBy: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "budget_policy_assignment_policy_fk",
      columns: [t.policyId, t.workspaceId],
      foreignColumns: [budgetPolicy.id, budgetPolicy.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "budget_policy_assignment_member_fk",
      columns: [t.workspaceId, t.memberUserId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    unique("budget_policy_assignment_subject_unique")
      .on(t.workspaceId, t.memberUserId, t.keyId)
      .nullsNotDistinct(),
    index("budget_policy_assignment_policy_idx").on(t.policyId),
    index("budget_policy_assignment_key_idx").on(t.keyId),
    check(
      "budget_policy_assignment_one_subject",
      sql`num_nonnulls(${t.memberUserId}, ${t.keyId}) <= 1`,
    ),
  ],
);

export const BUDGET_POLICY_CHANGE_KINDS = [
  "created",
  "updated",
  "deleted",
  "assigned",
  "unassigned",
] as const;
export type BudgetPolicyChangeKind =
  (typeof BUDGET_POLICY_CHANGE_KINDS)[number];

/**
 * The history of budget policies and their assignments: who did what, with
 * before and after. Append-only: a trigger rejects UPDATE and DELETE. No
 * foreign key, so the history outlives the policy and its workspace.
 */
export const budgetPolicyChange = pgTable(
  "budget_policy_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text().notNull(),
    workspaceId: text().notNull(),
    policyId: text().notNull(),
    kind: text().$type<BudgetPolicyChangeKind>().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
    /** Null: the database took an assignment off, with a member who left or a key that was deleted. */
    changedBy: text(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("budget_policy_change_workspace_idx").on(t.workspaceId, t.changedAt),
    index("budget_policy_change_organization_idx").on(
      t.organizationId,
      t.changedAt,
    ),
    check(
      "budget_policy_change_kind",
      sql`${t.kind} in (${sql.raw(BUDGET_POLICY_CHANGE_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
  ],
);
