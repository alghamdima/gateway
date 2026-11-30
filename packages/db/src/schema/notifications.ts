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

import { generateId } from "@workspace/shared/utils";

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
export const MAX_DESTINATION_FAILURES = 100;
export const MAX_STAFF_ALERT_EMAILS = 10;
export const MAX_DESTINATIONS_PER_ACCOUNT = 10;
export const MAX_DESTINATION_NAME_LENGTH = 100;

/** Where an alert can go besides email (stage 4), on plans with advanced notifications. */
export const NOTIFICATION_DESTINATION_KINDS = ["slack", "webhook"] as const;
export type NotificationDestinationKind =
  (typeof NOTIFICATION_DESTINATION_KINDS)[number];

/**
 * The alerts a destination may receive, as OpenRouter's: the workspace budget
 * (and our member budget) and the model alerts. Low balance and a key's
 * spend are email only.
 */
export const DESTINATION_ALERTS = [
  "workspace_budget",
  "member_budget",
  "model_deprecation",
  "price_drop",
  "new_model",
] as const satisfies readonly NotificationAlert[];
export type DestinationAlert = (typeof DESTINATION_ALERTS)[number];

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
    /** How many sends in a row may fail before a Slack or webhook destination is switched off. */
    destinationMaxFailures: smallint().notNull().default(5),
    /**
     * Who the alerts for staff go to (stage 5): the daily reconciliation's
     * findings, a provider limit of ours nearly used up, a provider refusing
     * our account. Empty: no one is emailed, and the job says so in its answer.
     */
    staffAlertEmails: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** A difference between gateway and ledger under this many micro-USD is rounding. */
    reconciliationToleranceMicroUsd: integer().notNull().default(1),
    /** And under this share of the larger side, in parts per million (100 is 0.01%). */
    reconciliationToleranceRatioPpm: integer().notNull().default(100),
    /** Staff are told when what is left of a provider limit of ours is at or under this share of it, in percent. */
    providerLimitAlertPercent: smallint().notNull().default(10),
    updatedAt: at().notNull().defaultNow(),
    updatedBy: text(),
  },
  (t) => [
    check("notification_defaults_single_row", sql`${t.id} = 1`),
    check(
      "notification_defaults_staff_alerts",
      sql`cardinality(${t.staffAlertEmails}) <= ${sql.raw(String(MAX_STAFF_ALERT_EMAILS))}
        and ${t.reconciliationToleranceMicroUsd} between 0 and 1000000
        and ${t.reconciliationToleranceRatioPpm} between 0 and 1000000
        and ${t.providerLimitAlertPercent} between 1 and 100`,
    ),
    check(
      "notification_defaults_destination_failures",
      sql`${t.destinationMaxFailures} between 1 and ${sql.raw(String(MAX_DESTINATION_FAILURES))}`,
    ),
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

/**
 * A Slack channel or a webhook of the customer's that alerts also go to
 * (stage 4, as OpenRouter's). The address and the signing secret are secrets:
 * stored encrypted, never shown back or logged; `hint` is what may be shown.
 * A destination that keeps failing is switched off and shown so, until the
 * account enables it again.
 */
export const notificationDestination = pgTable(
  "notification_destination",
  {
    id: text().primaryKey().$defaultFn(generateId),
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text({ enum: NOTIFICATION_DESTINATION_KINDS }).notNull(),
    name: text().notNull(),
    /** AES-256-GCM, keyed from the app's secret (notifications/secrets.ts). */
    urlEncrypted: text().notNull(),
    /** The host, to tell destinations apart: never the path, which is the secret part. */
    hint: text().notNull(),
    /** Webhooks only: what the body is signed with, encrypted as the URL. */
    secretEncrypted: text(),
    /** The alerts it receives. */
    alerts: text().array().$type<DestinationAlert[]>().notNull(),
    disabledAt: at(),
    /** Why it was switched off, as the customer reads it; null when they did it. */
    disabledReason: text(),
    consecutiveFailures: smallint().notNull().default(0),
    lastSentAt: at(),
    createdBy: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("notification_destination_organization_idx").on(t.organizationId),
    check(
      "notification_destination_kind",
      sql`${t.kind} in (${inList(NOTIFICATION_DESTINATION_KINDS)})`,
    ),
    check(
      "notification_destination_name",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(MAX_DESTINATION_NAME_LENGTH))}`,
    ),
    check(
      "notification_destination_alerts",
      sql`${t.alerts} <@ array[${inList(DESTINATION_ALERTS)}]::text[]`,
    ),
    // a webhook is signed; a Slack channel is not
    check(
      "notification_destination_secret",
      sql`(${t.kind} = 'webhook') = (${t.secretEncrypted} is not null)`,
    ),
  ],
);

/**
 * The conditions staff were already told about (stage 5): a provider limit
 * nearly used up, a provider refusing our account. A row is written when the
 * alert goes out and removed once the condition has stayed away, so each is
 * told once until it comes back.
 */
export const staffAlertState = pgTable("staff_alert_state", {
  /** What it is about, e.g. "limit:openai:key_1:gpt-x:requests". */
  key: text().primaryKey(),
  notifiedAt: at().notNull().defaultNow(),
  /**
   * The last run that still saw it. It is forgotten only once unseen for the
   * gateway's whole window (an hour), so a limit that dips and recovers each
   * minute, or readings lost to a gateway restart, do not tell it again.
   */
  lastSeenAt: at().notNull().defaultNow(),
});
