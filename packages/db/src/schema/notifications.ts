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
  unique,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";

import { organization, user } from "./auth";

/**
 * Notifications (docs/platform/plans/notifications.md; ORG-09, CAT-15,
 * BILL-09, ADMIN-14), as OpenRouter's: each account chooses which alerts are
 * on, what triggers them and who receives them.
 */

const at = () => timestamp({ withTimezone: true, mode: "date" });
const microSar = () => bigint({ mode: "number" });

/**
 * The alerts. Low balance, model deprecation and price drop are on every plan;
 * the rest need the plan feature `advancedNotifications`. Member budgets are
 * ours (owner, 2026-11-30).
 */
export const NOTIFICATION_ALERTS = [
  "low_balance",
  "model_deprecation",
  "price_drop",
  "workspace_budget",
  "member_budget",
  "key_spend",
  "new_model",
] as const;
export type NotificationAlert = (typeof NOTIFICATION_ALERTS)[number];

/** The alerts on every plan; the others need `advancedNotifications`. */
export const BASIC_NOTIFICATION_ALERTS = [
  "low_balance",
  "model_deprecation",
  "price_drop",
] as const satisfies readonly NotificationAlert[];

/** Ceilings against a typo. */
export const MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR = 1_000_000 * 1_000_000;
export const MAX_RECENT_USE_DAYS = 365;
export const MAX_NOTIFICATION_SHARES = 5;
export const MAX_NAMED_RECIPIENTS = 20;

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * The staff's defaults (ADMIN-14), one row: what an account starts from
 * before it chooses. Each change is in notification_defaults_change.
 */
export const notificationDefaults = pgTable(
  "notification_defaults",
  {
    id: smallint().primaryKey().default(1),
    /** Where a low-balance alert fires until the account sets its own amount. */
    lowBalanceThresholdMicroSar: microSar().notNull().default(20_000_000),
    /** How far above its amount the balance must come back before the next dip alerts again. */
    lowBalanceRearmMarginMicroSar: microSar().notNull().default(5_000_000),
    /** What "recent use" is, for the model alerts. */
    recentUseDays: integer().notNull().default(30),
    /** The shares of a limit budget and key alerts start from, in percent. */
    sharesPercent: smallint()
      .array()
      .notNull()
      .default(sql`'{80,100}'::smallint[]`),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check("notification_defaults_single_row", sql`${t.id} = 1`),
    check(
      "notification_defaults_low_balance",
      sql`${t.lowBalanceThresholdMicroSar} between 1 and ${sql.raw(String(MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR))}
        and ${t.lowBalanceRearmMarginMicroSar} between 0 and ${sql.raw(String(MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR))}`,
    ),
    check(
      "notification_defaults_recent_use",
      sql`${t.recentUseDays} between 1 and ${sql.raw(String(MAX_RECENT_USE_DAYS))}`,
    ),
    check(
      "notification_defaults_shares",
      sql`cardinality(${t.sharesPercent}) between 1 and ${sql.raw(String(MAX_NOTIFICATION_SHARES))}
        and 1 <= all(${t.sharesPercent}) and 100 >= all(${t.sharesPercent})`,
    ),
  ],
);

/** Append-only: who changed the staff's defaults, from what to what. */
export const notificationDefaultsChange = pgTable(
  "notification_defaults_change",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    before: jsonb().$type<Record<string, unknown>>().notNull(),
    after: jsonb().$type<Record<string, unknown>>().notNull(),
    changedBy: text().notNull(),
    changedAt: at().notNull().defaultNow(),
  },
);

/**
 * One account's choice for one alert. No row: on, to the owner and admins,
 * from the staff's defaults.
 */
export const notificationSetting = pgTable(
  "notification_setting",
  {
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    alert: text({ enum: NOTIFICATION_ALERTS }).notNull(),
    isEnabled: boolean().notNull().default(true),
    /** The owner and admins receive it (OpenRouter's "Org admins" role). Not for low balance. */
    toAdmins: boolean().notNull().default(true),
    /** Low balance: the amount; null: the staff's default. */
    thresholdMicroSar: microSar(),
    /** Budget and key alerts: the shares in percent; null: the staff's default. */
    sharesPercent: smallint().array(),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.alert] }),
    check(
      "notification_setting_alert",
      sql`${t.alert} in (${inList(NOTIFICATION_ALERTS)})`,
    ),
    check(
      "notification_setting_threshold",
      sql`${t.thresholdMicroSar} is null or ${t.thresholdMicroSar} between 1 and ${sql.raw(String(MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR))}`,
    ),
    check(
      "notification_setting_shares",
      sql`${t.sharesPercent} is null or (cardinality(${t.sharesPercent}) between 1 and ${sql.raw(String(MAX_NOTIFICATION_SHARES))}
        and 1 <= all(${t.sharesPercent}) and 100 >= all(${t.sharesPercent}))`,
    ),
  ],
);

/**
 * The members named for an alert, on top of the roles. For low balance, the
 * one address it goes to (OpenRouter: "one chosen email address"), a member's;
 * none: the owner. Sending reads only current members, so one who leaves
 * receives nothing.
 */
export const notificationRecipient = pgTable(
  "notification_recipient",
  {
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    alert: text({ enum: NOTIFICATION_ALERTS }).notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.alert, t.userId] }),
    check(
      "notification_recipient_alert",
      sql`${t.alert} in (${inList(NOTIFICATION_ALERTS)})`,
    ),
  ],
);

/**
 * The low-balance watch of each account: set when an alert goes out, cleared
 * once the balance is back above the amount by the staff's margin, so one dip
 * sends one alert.
 */
export const lowBalanceWatch = pgTable("low_balance_watch", {
  organizationId: text()
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  notifiedAt: at().notNull(),
});

/**
 * Every alert sent, one row per alert, event and recipient, written before
 * the email leaves: a retried job finds the row and sends nothing twice.
 */
export const notificationDelivery = pgTable(
  "notification_delivery",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    alert: text({ enum: NOTIFICATION_ALERTS }).notNull(),
    /** What happened, so the same thing never alerts twice: e.g. a dip's start. */
    eventKey: text().notNull(),
    userId: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    unique("notification_delivery_once").on(
      t.organizationId,
      t.alert,
      t.eventKey,
      t.userId,
    ),
    index("notification_delivery_organization_idx").on(
      t.organizationId,
      t.createdAt,
    ),
  ],
);

/**
 * Where each alert job stopped: the price-drop digest and the new-model alert
 * look at what changed since their last run, so nothing is skipped when a run
 * is late and nothing is told twice.
 */
export const notificationJobCursor = pgTable("notification_job_cursor", {
  job: text().primaryKey(),
  cursor: at().notNull(),
});
