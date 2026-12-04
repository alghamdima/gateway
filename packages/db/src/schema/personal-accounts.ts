import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { organization, user } from "./auth";

export const ACCOUNT_TYPES = ["individual", "organization"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/**
 * A user's personal account (ADR 0020): one per user, stored as an
 * organization row so credits, keys and the gateway treat it as any other
 * account. This table is what marks that organization as personal: it is
 * closed to other people and goes when the user's account is deleted.
 */
export const personalAccount = pgTable(
  "personal_account",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    /**
     * Onboarding (ONB-03): when the user finished the welcome wizard, or joined
     * by invitation and skipped it; null: the wizard is still to be shown.
     */
    onboardedAt: timestamp("onboarded_at"),
    /** What they said they will use the product as; they can use both either way. */
    accountType: text("account_type").$type<AccountType>(),
    /** The starter key the wizard minted (ONB-08), so a reload does not mint another. */
    starterKeyId: text("starter_key_id"),
  },
  (t) => [
    check(
      "personal_account_account_type",
      sql`${t.accountType} is null or ${t.accountType} in (${sql.raw(ACCOUNT_TYPES.map((type) => `'${type}'`).join(", "))})`,
    ),
  ],
);

/** A ceiling against a typo; nobody owns this many organizations. */
export const MAX_OWNED_ORGANIZATIONS_CEILING = 1000;

/** A ceiling against a typo: one year. */
export const MAX_TRANSFER_WAIT_HOURS = 8760;
/** A ceiling against a typo on the wait between plan changes (SPEC C3). */
export const MAX_PLAN_CHANGE_WAIT_DAYS = 365;

/**
 * The time zones the platform may keep its days, weeks and months in (owner,
 * 2026-11-29: Saudi time, as the platform is in Saudi Arabia). Every limit's
 * window, the free daily limit and the activity's days follow it.
 */
export const PLATFORM_TIME_ZONES = [
  "Asia/Riyadh",
  "UTC",
  "Asia/Dubai",
  "Asia/Kuwait",
  "Asia/Bahrain",
  "Asia/Qatar",
  "Africa/Cairo",
] as const;
export type PlatformTimeZone = (typeof PLATFORM_TIME_ZONES)[number];

/**
 * What staff set about accounts (ADR 0020, SPEC rule 6). A single row
 * (id = 1), seeded by migration 0043; each change is recorded in
 * account_settings_change.
 *
 * - maxOwnedOrganizations: how many organizations one user may own. Their
 *   personal account is not counted. `user_organization_limit` raises or
 *   lowers it for one user.
 */
export const accountSettings = pgTable(
  "account_settings",
  {
    id: smallint().primaryKey().default(1),
    maxOwnedOrganizations: integer().notNull().default(5),
    /**
     * Credit transfers (BILL-12): how long a user must have been a member of
     * an organization before it can receive their credit, in hours; 0: at once.
     */
    transferMemberTenureHours: integer().notNull().default(24),
    /** How long after receiving a transfer an organization waits for the next, in hours; 0: no wait. */
    transferCooldownHours: integer().notNull().default(1),
    /**
     * Days an account waits between plan changes it makes itself (SPEC C3,
     * owner 2026-11-29), so a lower fee cannot be had by switching plan just
     * to top up; 0: no wait. A move staff make, or the move to Standard with
     * a Free account's first credit, does not count.
     */
    planChangeWaitDays: integer().notNull().default(30),
    /** The zone a day, a week and a month start in, for every limit and the activity. */
    timeZone: text().$type<PlatformTimeZone>().notNull().default("Asia/Riyadh"),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check("account_settings_single_row", sql`${t.id} = 1`),
    check(
      "account_settings_plan_change_wait_range",
      sql`${t.planChangeWaitDays} between 0 and ${sql.raw(String(MAX_PLAN_CHANGE_WAIT_DAYS))}`,
    ),
    check(
      "account_settings_transfer_waits_range",
      sql`${t.transferMemberTenureHours} between 0 and ${sql.raw(String(MAX_TRANSFER_WAIT_HOURS))} and ${t.transferCooldownHours} between 0 and ${sql.raw(String(MAX_TRANSFER_WAIT_HOURS))}`,
    ),
    check(
      "account_settings_time_zone",
      sql`${t.timeZone} in (${sql.raw(PLATFORM_TIME_ZONES.map((zone) => `'${zone}'`).join(", "))})`,
    ),
    check(
      "account_settings_max_owned_organizations_range",
      sql`${t.maxOwnedOrganizations} between 0 and ${sql.raw(String(MAX_OWNED_ORGANIZATIONS_CEILING))}`,
    ),
  ],
);

/** Append-only: a trigger rejects UPDATE and DELETE, as for key_settings_change. */
export const accountSettingsChange = pgTable("account_settings_change", {
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  before: jsonb().$type<Record<string, unknown>>().notNull(),
  after: jsonb().$type<Record<string, unknown>>().notNull(),
  changedBy: text().notNull(),
  changedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * One user's own limit on organizations owned, set by staff in place of the
 * general one; no row: the general limit applies. Changes are in the admin
 * audit log with before and after.
 */
export const userOrganizationLimit = pgTable(
  "user_organization_limit",
  {
    userId: text()
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    maxOwnedOrganizations: integer().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check(
      "user_organization_limit_range",
      sql`${t.maxOwnedOrganizations} between 0 and ${sql.raw(String(MAX_OWNED_ORGANIZATIONS_CEILING))}`,
    ),
  ],
);
