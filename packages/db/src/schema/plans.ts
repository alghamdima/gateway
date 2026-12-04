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
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { organization } from "./auth";
import { MAX_TOPUP_FEE_BPS, MAX_TOPUP_FEE_MIN_MICRO_SAR } from "./pricing";

/**
 * Plans (SPEC B3, PLANS-01, PLANS-05; docs/platform/plans/plans-foundation.md).
 * Every account, personal or organization, is on one of four fixed plans.
 * Staff edit what each plan includes and which one new accounts start on, and
 * move an account between them; every change is in plan_change. What a plan
 * costs and the free plan's own rules come with C3.
 */

const at = () => timestamp({ withTimezone: true, mode: "date" });

/** The four plans, cheapest first. Fixed: staff edit their contents, not the list. */
export const PLAN_IDS = ["free", "standard", "business", "enterprise"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/**
 * What a plan can switch on or off, one name per feature that exists. A
 * feature built later adds its name here, with its check and its test.
 * Budgets on a workspace are on every plan (as OpenRouter's, 2026-12-04;
 * the feature `workspaceBudgets` was removed by migration 0097).
 *
 * - dataPolicy: restricting where requests may go (ADR 0015)
 * - workspaces: workspaces beyond Default (ORG-14)
 * - memberBudgets: budgets on a member, across all their keys (ORG-15)
 * - keyLimits: a key's own spending limit (KEYS-06); without it a key gets
 *   the platform's default limit
 * - managementKeys: keys that manage the account's API keys through
 *   /api/v1/keys and cannot call models (KEYS-07, ORG-10)
 * - advancedNotifications: the workspace budget, member budget, key spend and
 *   new model alerts, and Slack and webhook delivery (ORG-09)
 * - guardrails: making, changing and assigning a workspace's access policies
 *   (docs/platform/plans/governance-and-broadcast.md); policies already
 *   assigned stay enforced without it, and can be taken off or deleted
 */
export const PLAN_FEATURES = [
  "dataPolicy",
  "workspaces",
  "memberBudgets",
  "keyLimits",
  "managementKeys",
  "advancedNotifications",
  "guardrails",
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const MAX_PLAN_NAME_LENGTH = 50;
export const MAX_PLAN_DESCRIPTION_LENGTH = 500;
export const MAX_PLAN_NOTE_LENGTH = 500;
/** A ceiling against a typo on a plan's workspace limit (OpenRouter's Business: 1,000). */
export const MAX_PLAN_WORKSPACES = 100_000;
/** Ceilings against a typo on a rate limit: requests a second, requests a minute, tokens a minute. */
export const MAX_REQUESTS_PER_SECOND = 10_000;
export const MAX_REQUESTS_PER_MINUTE = 600_000;
export const MAX_TOKENS_PER_MINUTE = 10_000_000_000;

const planIdList = sql.raw(PLAN_IDS.map((id) => `'${id}'`).join(", "));

export const plan = pgTable(
  "plan",
  {
    id: text().$type<PlanId>().primaryKey(),
    name: text().notNull(),
    description: text().notNull().default(""),
    /** Cheapest first, as the plans are shown. */
    sortOrder: smallint().notNull(),
    /** The plan a new account starts on; exactly one. */
    isDefault: boolean().notNull().default(false),
    /**
     * The top-up fee of the plan's accounts (SPEC PLANS-02): a percentage in
     * basis points and a minimum in micro-SAR. Null: the platform default
     * (`pricing_settings`). An organization's own fee overrides it.
     */
    topupFeeBps: integer(),
    topupFeeMinMicroSar: bigint({ mode: "number" }),
    /** How many workspaces an account may have, Default included (PLANS-04). Null: no limit. */
    maxWorkspaces: integer(),
    /**
     * What an account on the plan may send (ADR 0022): requests a second (the
     * burst), requests a minute and tokens a minute. Null: no limit of that
     * kind. An organization's own limits (`organization_rate_limit`) replace
     * all three.
     */
    requestsPerSecond: integer(),
    requestsPerMinute: integer(),
    tokensPerMinute: bigint({ mode: "number" }),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check("plan_id", sql`${t.id} in (${planIdList})`),
    check(
      "plan_rate_limits",
      sql`(${t.requestsPerSecond} is null or ${t.requestsPerSecond} between 1 and ${sql.raw(String(MAX_REQUESTS_PER_SECOND))})
        and (${t.requestsPerMinute} is null or ${t.requestsPerMinute} between 1 and ${sql.raw(String(MAX_REQUESTS_PER_MINUTE))})
        and (${t.tokensPerMinute} is null or ${t.tokensPerMinute} between 1 and ${sql.raw(String(MAX_TOKENS_PER_MINUTE))})`,
    ),
    check(
      "plan_topup_fee",
      sql`(${t.topupFeeBps} is null or ${t.topupFeeBps} between 0 and ${sql.raw(String(MAX_TOPUP_FEE_BPS))})
        and (${t.topupFeeMinMicroSar} is null or ${t.topupFeeMinMicroSar} between 0 and ${sql.raw(String(MAX_TOPUP_FEE_MIN_MICRO_SAR))})`,
    ),
    check(
      "plan_max_workspaces",
      sql`${t.maxWorkspaces} is null or ${t.maxWorkspaces} between 1 and ${sql.raw(String(MAX_PLAN_WORKSPACES))}`,
    ),
    check(
      "plan_name",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(MAX_PLAN_NAME_LENGTH))}`,
    ),
    check(
      "plan_description",
      sql`char_length(${t.description}) <= ${sql.raw(String(MAX_PLAN_DESCRIPTION_LENGTH))}`,
    ),
    uniqueIndex("plan_one_default_idx")
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
  ],
);

/** Whether a plan includes a feature; every plan has a row for every feature (migration 0051). */
export const planFeature = pgTable(
  "plan_feature",
  {
    planId: text()
      .$type<PlanId>()
      .notNull()
      .references(() => plan.id, { onDelete: "cascade" }),
    feature: text().$type<PlanFeature>().notNull(),
    isEnabled: boolean().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.feature] }),
    check(
      "plan_feature_feature",
      sql`${t.feature} in (${sql.raw(PLAN_FEATURES.map((feature) => `'${feature}'`).join(", "))})`,
    ),
  ],
);

/** The plan an account is on: one row per organization, made by a trigger with the organization. */
export const accountPlan = pgTable(
  "account_plan",
  {
    organizationId: text()
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    planId: text()
      .$type<PlanId>()
      .notNull()
      .references(() => plan.id),
    /** Why staff moved it, for the next person who looks. */
    note: text().notNull().default(""),
    updatedAt: at().notNull().defaultNow(),
    /** Null: the database put it on the starting plan. */
    updatedBy: text(),
  },
  (t) => [
    index("account_plan_plan_idx").on(t.planId),
    check(
      "account_plan_note",
      sql`char_length(${t.note}) <= ${sql.raw(String(MAX_PLAN_NOTE_LENGTH))}`,
    ),
  ],
);

export const PLAN_CHANGE_KINDS = [
  /** A plan's name, description or features. */
  "plan_updated",
  /** Which plan new accounts start on. */
  "default_changed",
  /** An account moved to another plan. */
  "account_moved",
] as const;
export type PlanChangeKind = (typeof PLAN_CHANGE_KINDS)[number];

/**
 * Every change to plans, append-only (a trigger rejects UPDATE and DELETE).
 * No foreign key to organization, so an account's plan history outlives it.
 */
export const planChange = pgTable(
  "plan_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    kind: text().$type<PlanChangeKind>().notNull(),
    planId: text().$type<PlanId>(),
    organizationId: text(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
    /** Null: the database or a migration made the change. */
    changedBy: text(),
    changedAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("plan_change_plan_idx").on(t.planId, t.changedAt),
    index("plan_change_organization_idx").on(t.organizationId, t.changedAt),
    check(
      "plan_change_kind",
      sql`${t.kind} in (${sql.raw(PLAN_CHANGE_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
  ],
);

export type SelectPlan = typeof plan.$inferSelect;

export const MAX_ENTERPRISE_TERM_LENGTH = 500;
export const MAX_ENTERPRISE_NOTES_LENGTH = 2000;

/**
 * An Enterprise account's terms as agreed with us (SPEC C3, PLANS-08; owner
 * 2026-11-29): how it pays, who supports it, the service level, and notes.
 * Recorded by staff on the organization's admin page, each change in the
 * audit log with before and after; the fee and rate limits are the
 * organization's own (ADMIN-24, its rate limit), and invoicing is BILL-05.
 */
export const enterpriseTerms = pgTable(
  "enterprise_terms",
  {
    organizationId: text()
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    paymentTerms: text().notNull().default(""),
    supportContact: text().notNull().default(""),
    serviceLevel: text().notNull().default(""),
    notes: text().notNull().default(""),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check(
      "enterprise_terms_lengths",
      sql`char_length(${t.paymentTerms}) <= ${sql.raw(String(MAX_ENTERPRISE_TERM_LENGTH))}
        and char_length(${t.supportContact}) <= ${sql.raw(String(MAX_ENTERPRISE_TERM_LENGTH))}
        and char_length(${t.serviceLevel}) <= ${sql.raw(String(MAX_ENTERPRISE_TERM_LENGTH))}
        and char_length(${t.notes}) <= ${sql.raw(String(MAX_ENTERPRISE_NOTES_LENGTH))}`,
    ),
  ],
);
