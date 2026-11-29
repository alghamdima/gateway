import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { organization, user } from "./auth";
import { WORKSPACE_BUDGET_WINDOWS } from "./workspaces";

import type { WorkspaceBudgetWindow } from "./workspaces";

/**
 * Budgets per member (SPEC C2, ORG-15; docs/platform/plans/members.md): a cap
 * on what one member's keys may spend in the organization, across every
 * workspace (owner, 2026-11-29). The member behind a charge is the key's
 * creator, recorded on each hold and charge (`member_user_id`, migration
 * 0056). The credits plugin checks them at hold time after the key's limit and
 * the workspace's budgets. Set by the owner and admins on any member.
 */

const at = () => timestamp({ withTimezone: true, mode: "date" });

/** The same windows as a workspace budget: UTC daily, weekly, monthly, and lifetime. */
export const MEMBER_BUDGET_WINDOWS = WORKSPACE_BUDGET_WINDOWS;
export type MemberBudgetWindow = WorkspaceBudgetWindow;

/** The same ceiling as a key's limit (keys.ts): SAR 4,000,000, against a typo. */
export const MAX_MEMBER_BUDGET_MICRO_SAR = 4_000_000_000_000;

/**
 * At most one per window for a member of an organization, and every one must
 * hold. Kept when the member leaves (their keys are disabled then, migration
 * 0059), so a key an admin enables again is still capped; removed with the
 * organization or with the user.
 */
export const memberBudget = pgTable(
  "member_budget",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    window: text().$type<MemberBudgetWindow>().notNull(),
    limitMicroSar: bigint({ mode: "number" }).notNull(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    unique("member_budget_window_unique").on(
      t.organizationId,
      t.userId,
      t.window,
    ),
    check(
      "member_budget_window",
      sql`${t.window} in ('daily', 'weekly', 'monthly', 'lifetime')`,
    ),
    check(
      "member_budget_limit_range",
      sql`${t.limitMicroSar} between 1 and ${sql.raw(String(MAX_MEMBER_BUDGET_MICRO_SAR))}`,
    ),
  ],
);

export const MEMBER_BUDGET_CHANGE_KINDS = [
  "budget_set",
  "budget_removed",
] as const;
export type MemberBudgetChangeKind =
  (typeof MEMBER_BUDGET_CHANGE_KINDS)[number];

/**
 * Who set or removed a member's budget, with before and after. Append-only: a
 * trigger rejects UPDATE and DELETE. No foreign keys, so the history stays
 * with the organization whatever happens to the member.
 */
export const memberBudgetChange = pgTable(
  "member_budget_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text().notNull(),
    userId: text().notNull(),
    kind: text().$type<MemberBudgetChangeKind>().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
    /** Null: the database made the change (a member who left, before migration 0059). */
    changedBy: text(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("member_budget_change_member_idx").on(
      t.organizationId,
      t.userId,
      t.changedAt,
    ),
    check(
      "member_budget_change_kind",
      sql`${t.kind} in (${sql.raw(MEMBER_BUDGET_CHANGE_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
  ],
);

export type SelectMemberBudget = typeof memberBudget.$inferSelect;
