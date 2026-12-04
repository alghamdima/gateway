import { and, eq, gte, sql } from "@workspace/db";
import { apiKey, creditLedgerEntry, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { csvLine, plainSar } from "./csv";
import { ledgerScope } from "./scope";

import type { ActivityScope } from "./scope";

/**
 * The activity export (ACT-10), as OpenRouter's "Export to CSV": what an
 * account spent and used over a period, each period split into steps (an
 * hour by minute, a day by hour, a month by day, a year by month) and grouped
 * by model, API key or member. Read from the ledger, so it is what was
 * charged; steps are in the platform's time zone, as the activity page.
 */

export const EXPORT_PERIODS = ["hour", "day", "month", "year"] as const;
export type ExportPeriod = (typeof EXPORT_PERIODS)[number];
export const EXPORT_GROUPS = ["model", "key", "member"] as const;
export type ExportGroup = (typeof EXPORT_GROUPS)[number];

/** How far back each period reaches, and the step it is split into. */
const PERIODS: Record<ExportPeriod, { back: string; step: string }> = {
  hour: { back: "1 hour", step: "minute" },
  day: { back: "1 day", step: "hour" },
  month: { back: "1 month", step: "day" },
  year: { back: "1 year", step: "month" },
};

const HEADER = [
  "period_start",
  "group",
  "provider",
  "requests",
  "prompt_tokens",
  "completion_tokens",
  "reasoning_tokens",
  "cached_tokens",
  "cost_sar",
];

// a row of the query below: a type, because the driver wants an index signature
type ExportRow = {
  period_start: string;
  group_name: string;
  provider: string;
  requests: string;
  prompt_tokens: string;
  completion_tokens: string;
  reasoning_tokens: string;
  cached_tokens: string;
  spend: string;
};

export const exportActivityCsv = async ({
  organizationId,
  period,
  groupBy,
  scope = {},
}: {
  organizationId: string;
  period: ExportPeriod;
  groupBy: ExportGroup;
  scope?: ActivityScope;
}) => {
  const { back, step } = PERIODS[period];
  // created_at is a UTC wall-clock time; the step is the platform's
  const local = sql`(${creditLedgerEntry.createdAt} at time zone 'UTC') at time zone platform_time_zone()`;
  const periodStart = sql<string>`to_char(date_trunc(${sql.raw(`'${step}'`)}, ${local}), 'YYYY-MM-DD"T"HH24:MI')`;
  const group =
    groupBy === "model"
      ? sql<string>`coalesce(${creditLedgerEntry.metadata}->>'model', '')`
      : groupBy === "key"
        ? sql<string>`coalesce(${apiKey.name}, 'deleted key')`
        : sql<string>`coalesce(${user.name}, ${user.email}, 'unattributed')`;
  const provider =
    groupBy === "model"
      ? sql<string>`coalesce(${creditLedgerEntry.metadata}->>'provider', '')`
      : sql<string>`''`;
  const rows = await db
    .select({
      period_start: periodStart,
      group_name: group,
      provider,
      requests: sql<string>`count(*)`,
      prompt_tokens: sql<string>`coalesce(sum((${creditLedgerEntry.metadata}->>'prompt_tokens')::bigint), 0)`,
      completion_tokens: sql<string>`coalesce(sum((${creditLedgerEntry.metadata}->>'completion_tokens')::bigint), 0)`,
      reasoning_tokens: sql<string>`coalesce(sum(${creditLedgerEntry.reasoningTokens}), 0)`,
      cached_tokens: sql<string>`coalesce(sum(${creditLedgerEntry.cachedTokens}), 0)`,
      spend: sql<string>`coalesce(-sum(${creditLedgerEntry.amount}), 0)`,
    })
    .from(creditLedgerEntry)
    .leftJoin(
      apiKey,
      and(
        eq(apiKey.virtualKeyId, creditLedgerEntry.virtualKeyId),
        eq(apiKey.organizationId, creditLedgerEntry.organizationId),
      ),
    )
    // a charge's member as it recorded it, else the member of a key that still exists
    .leftJoin(
      user,
      eq(
        user.id,
        sql`coalesce(${creditLedgerEntry.memberUserId}, ${apiKey.createdBy})`,
      ),
    )
    .where(
      and(
        eq(creditLedgerEntry.organizationId, organizationId),
        eq(creditLedgerEntry.kind, "usage"),
        gte(
          creditLedgerEntry.createdAt,
          sql`(now() at time zone 'UTC') - interval ${sql.raw(`'${back}'`)}`,
        ),
        ledgerScope(organizationId, scope),
      ),
    )
    // by position: the provider of a grouping that has none is a constant, which Postgres cannot name
    .groupBy(sql`1, 2, 3`)
    .orderBy(sql`1, 2, 3`);

  const lines = [
    csvLine(HEADER),
    ...(rows as ExportRow[]).map((row) =>
      csvLine([
        row.period_start,
        row.group_name,
        row.provider,
        Number(row.requests),
        Number(row.prompt_tokens),
        Number(row.completion_tokens),
        Number(row.reasoning_tokens),
        Number(row.cached_tokens),
        plainSar(Number(row.spend)),
      ]),
    ),
  ];
  // a byte-order mark, so a spreadsheet reads Arabic names as UTF-8
  return `﻿${lines.join("\r\n")}\r\n`;
};
