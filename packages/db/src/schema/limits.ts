import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { organization } from "./auth";

/**
 * An organization's own rate limits across all its keys, set by staff
 * (ADR 0022). A row replaces all three of its plan's limits; a null column is
 * no limit of that kind. No row: the plan's limits. The credits plugin reads
 * it on each request.
 */
export const organizationRateLimit = pgTable(
  "organization_rate_limit",
  {
    organizationId: text()
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    requestsPerSecond: integer(),
    requestsPerMinute: integer(),
    tokensPerMinute: bigint({ mode: "number" }),
    updatedBy: text().notNull(),
    updatedAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    check(
      "organization_rate_limit_second_positive",
      sql`${t.requestsPerSecond} is null or ${t.requestsPerSecond} > 0`,
    ),
    check(
      "organization_rate_limit_requests_positive",
      sql`${t.requestsPerMinute} is null or ${t.requestsPerMinute} > 0`,
    ),
    check(
      "organization_rate_limit_tokens_positive",
      sql`${t.tokensPerMinute} is null or ${t.tokensPerMinute} > 0`,
    ),
  ],
);

/**
 * What an organization has sent in the current second and minute: one row an
 * organization, counted by the credits plugin as each request is admitted
 * (requests) and answered (tokens). The windows are the clock's own second and
 * minute, so a count belongs to the window its start names and an older start
 * means zero.
 */
export const rateLimitUsage = pgTable(
  "rate_limit_usage",
  {
    organizationId: text()
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    secondStart: timestamp({ withTimezone: true }).notNull(),
    secondRequests: integer().notNull().default(0),
    minuteStart: timestamp({ withTimezone: true }).notNull(),
    minuteRequests: integer().notNull().default(0),
    minuteTokens: bigint({ mode: "number" }).notNull().default(0),
  },
  (t) => [
    check(
      "rate_limit_usage_counts",
      sql`${t.secondRequests} >= 0 and ${t.minuteRequests} >= 0 and ${t.minuteTokens} >= 0`,
    ),
  ],
);

export type SelectOrganizationRateLimit =
  typeof organizationRateLimit.$inferSelect;
