import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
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
 * Model and provider access policies, the first of the three guardrail policy
 * types (docs/platform/plans/governance-and-broadcast.md, stage 1). A policy
 * belongs to a workspace and does nothing until it is assigned: to the
 * workspace as its default, to a member, or to a key. The lists that apply to
 * a key intersect, with each other and with the organization's data policy,
 * and the gateway enforces the result through the key's allowlist.
 */

const at = () => timestamp({ withTimezone: true, mode: "date" });

export const MAX_ACCESS_POLICY_NAME_LENGTH = 200;
/** Ceilings against a typo or a runaway client, not business rules. */
export const MAX_ACCESS_POLICY_MODELS = 2000;
export const MAX_ACCESS_POLICY_PROVIDERS = 200;

export const accessPolicy = pgTable(
  "access_policy",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Catalog model ids. Null: every model. Never empty. */
    allowedModels: text().array(),
    /** The gateway's provider names. Null: every provider. Never empty. */
    allowedProviders: text().array(),
    createdBy: text().notNull(),
    createdAt: at().notNull().defaultNow(),
    updatedBy: text().notNull(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    unique("access_policy_workspace_name_unique").on(t.workspaceId, t.name),
    // what an assignment references, so it can only name a policy of its own workspace
    unique("access_policy_id_workspace_unique").on(t.id, t.workspaceId),
    check(
      "access_policy_name",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(MAX_ACCESS_POLICY_NAME_LENGTH))}`,
    ),
    check(
      "access_policy_models",
      sql`${t.allowedModels} is null or cardinality(${t.allowedModels}) between 1 and ${sql.raw(String(MAX_ACCESS_POLICY_MODELS))}`,
    ),
    check(
      "access_policy_providers",
      sql`${t.allowedProviders} is null or cardinality(${t.allowedProviders}) between 1 and ${sql.raw(String(MAX_ACCESS_POLICY_PROVIDERS))}`,
    ),
  ],
);

/**
 * A policy put on a subject of its workspace: a member (`memberUserId`), a
 * key (`keyId`), or the workspace itself when both are null (its default,
 * which covers every key in it). A subject holds at most one access policy.
 * Deleted with its policy, and with its subject: a member taken out of the
 * workspace, a key deleted.
 */
export const accessPolicyAssignment = pgTable(
  "access_policy_assignment",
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
      name: "access_policy_assignment_policy_fk",
      columns: [t.policyId, t.workspaceId],
      foreignColumns: [accessPolicy.id, accessPolicy.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "access_policy_assignment_member_fk",
      columns: [t.workspaceId, t.memberUserId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    unique("access_policy_assignment_subject_unique")
      .on(t.workspaceId, t.memberUserId, t.keyId)
      .nullsNotDistinct(),
    index("access_policy_assignment_policy_idx").on(t.policyId),
    index("access_policy_assignment_key_idx").on(t.keyId),
    check(
      "access_policy_assignment_one_subject",
      sql`num_nonnulls(${t.memberUserId}, ${t.keyId}) <= 1`,
    ),
  ],
);

/**
 * Whether a workspace's keys carry what its policies imply, as the data
 * policy's own pair (`organization_data_policy`): every change that may alter
 * a key's access raises `version` in its transaction, and `appliedVersion`
 * follows once the gateway has the keys' lists. They differ while a change is
 * being pushed and after a push that failed, which the scheduled job finishes.
 */
export const accessPolicySync = pgTable(
  "access_policy_sync",
  {
    workspaceId: text()
      .primaryKey()
      .references(() => workspace.id, { onDelete: "cascade" }),
    version: integer().notNull().default(1),
    appliedVersion: integer().notNull().default(0),
  },
  (t) => [
    check(
      "access_policy_sync_versions",
      sql`${t.version} >= 1 and ${t.appliedVersion} >= 0 and ${t.appliedVersion} <= ${t.version}`,
    ),
  ],
);

export const ACCESS_POLICY_CHANGE_KINDS = [
  "created",
  "updated",
  "deleted",
  "assigned",
  "unassigned",
] as const;
export type AccessPolicyChangeKind =
  (typeof ACCESS_POLICY_CHANGE_KINDS)[number];

/**
 * The history of policies and their assignments: who did what, with before
 * and after. Append-only: a trigger rejects UPDATE and DELETE. No foreign
 * key, so the history outlives the policy and its workspace.
 */
export const accessPolicyChange = pgTable(
  "access_policy_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text().notNull(),
    workspaceId: text().notNull(),
    policyId: text().notNull(),
    kind: text().$type<AccessPolicyChangeKind>().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
    /** Null: the database took an assignment off, with a member who left or a key that was deleted. */
    changedBy: text(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("access_policy_change_workspace_idx").on(t.workspaceId, t.changedAt),
    index("access_policy_change_organization_idx").on(
      t.organizationId,
      t.changedAt,
    ),
    check(
      "access_policy_change_kind",
      sql`${t.kind} in (${sql.raw(ACCESS_POLICY_CHANGE_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
  ],
);
