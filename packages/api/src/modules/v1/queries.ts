import { and, eq, sql } from "@workspace/db";
import { API_KEY_LIMIT_RESETS, creditLedgerEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { CURRENCY } from "@workspace/shared/utils";

import { getBalance, MICRO_SAR } from "../credits/ledger";
import { getKeyUsage } from "../keys/usage";

import type { CallingKey } from "./auth";
import type { ApiKeyLimitReset } from "@workspace/db/schema";

/**
 * The public API speaks amounts as JSON numbers, as OpenRouter's, but in the
 * account's currency, SAR, where OpenRouter's are USD: credits, limits and
 * usage are what the ledger holds, and a USD figure would be a conversion at
 * today's rate that changes with it (docs/platform/adr/0017-sar-ledger.md).
 * Each response says its currency.
 */
export const toSar = (microSar: number) => microSar / MICRO_SAR;

/**
 * GET /api/v1/key: OpenRouter's self-inspection shape. limit_remaining is
 * what the credits plugin would still let the key hold in its window
 * (docs/platform/adr/0013-key-limits-in-the-ledger.md): the limit, minus the
 * window's usage, minus open holds. limit_resets_at is when the window starts
 * again (null for a limit that never resets). The figures are the key page's
 * (keys/usage.ts), with the windows the plugin enforces. Amounts are SAR.
 *
 * budgets are every budget the key is held to, in the order the credits
 * plugin checks them at each hold (Reserve, plugins/credits/store.go), under
 * OpenRouter's scopes: the key's own limit (key_limit), the budgets of its
 * workspace (workspace), the budgets of the member who made it (member, with
 * the budget's id), then the budget policies, which the database's
 * budget_policies_of_key (migration 0093) answers for the plugin and for
 * here: the key's creator under the workspace default
 * (workspace_default_member) or their own policy (member), or the key under
 * the default (workspace_default_key) or its own policy (api_key). What is
 * spent counts open holds, as the plugin counts them. effective_budget is the
 * one that blocks first. What theirs has and ours leaves out is listed in
 * docs/platform/plans/openrouter-alignment.md (A4).
 */
export const describeKey = async (key: CallingKey) => {
  const reset = isReset(key.limitReset) ? key.limitReset : null;
  const [usage, own, policies, [free]] = await Promise.all([
    getKeyUsage(key.virtualKeyId, reset),
    // the plugin's workspaceSpendSQL and memberSpendSQL, per budget
    db.execute<{
      scope: "workspace" | "member";
      id: string;
      limit: string;
      window: string;
      spent: string;
      resets_at: string | null;
    }>(sql`
      select 'workspace' as scope, b.id::text as id, b.limit_micro_sar as "limit", b."window",
             coalesce((select -sum(e.amount) from credit_ledger_entry e
                        where e.workspace_id = b.workspace_id and e.kind = 'usage'
                          and e.created_at >= key_limit_window_start(b."window"::text, now() at time zone 'UTC')), 0)
           + coalesce((select sum(r.amount) from credit_reservation r
                        where r.workspace_id = b.workspace_id and r.settled_at is null), 0) as spent,
             ${windowEnd} as resets_at
        from workspace_budget b where b.workspace_id = ${key.workspaceId}
      union all
      select 'member', b.id::text, b.limit_micro_sar, b."window",
             coalesce((select -sum(e.amount) from credit_ledger_entry e
                        where e.organization_id = b.organization_id and e.member_user_id = b.user_id and e.kind = 'usage'
                          and e.created_at >= key_limit_window_start(b."window"::text, now() at time zone 'UTC')), 0)
           + coalesce((select sum(r.amount) from credit_reservation r
                        where r.organization_id = b.organization_id and r.member_user_id = b.user_id
                          and r.settled_at is null), 0),
             ${windowEnd}
        from member_budget b
       where b.organization_id = ${key.organizationId} and b.user_id = ${key.createdBy}`),
    db.execute<{
      scope: string;
      limit: string;
      reset: string;
      spent: string;
      resets_at: string;
    }>(sql`select scope, limit_micro_sar as "limit", reset_interval as reset, spent_micro_sar as spent,
                  to_char(resets_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as resets_at
             from budget_policies_of_key(${key.virtualKeyId})
            order by array_position(array['workspace_default_member', 'workspace_default_key', 'member', 'key'], scope)`),
    // what the plugin's countFreeSQL decides a free request by
    db.execute<{
      bought: string;
      used: number;
      daily: number;
      daily_bought: number;
      threshold: string;
    }>(sql`
      select coalesce((select bought_micro_sar from credit_account where organization_id = ${key.organizationId}), 0) as bought,
             coalesce((select requests from free_request_day
                        where organization_id = ${key.organizationId}
                          and day = (now() at time zone platform_time_zone())::date), 0) as used,
             free_daily_requests as daily, free_daily_requests_bought as daily_bought,
             free_bought_threshold_micro_sar as threshold
        from catalog_settings where id = 1`),
  ]);

  const budgets: Budget[] = [
    ...(key.limitMicroSar === null
      ? []
      : [
          budget(
            "key_limit",
            null,
            key.limitMicroSar,
            usage.spentAgainstLimit,
            reset,
            usage.resetsAt?.toISOString() ?? null,
          ),
        ]),
    ...(["workspace", "member"] as const).flatMap((scope) =>
      own
        .filter((row) => row.scope === scope)
        .sort((a, b) => WINDOWS.indexOf(a.window) - WINDOWS.indexOf(b.window))
        .map((row) =>
          budget(
            scope,
            row.id,
            Number(row.limit),
            Number(row.spent),
            row.window === "lifetime" ? null : row.window,
            row.resets_at,
          ),
        ),
    ),
    ...policies.map((row) =>
      budget(
        // the key's own policy under OpenRouter's name for it, as the refusal names it
        row.scope === "key" ? "api_key" : row.scope,
        null,
        Number(row.limit),
        Number(row.spent),
        row.reset,
        row.resets_at,
      ),
    ),
  ];
  const bought = Number(free?.bought ?? 0);
  const freeLimit =
    free && bought >= Number(free.threshold)
      ? free.daily_bought
      : (free?.daily ?? 0);
  const freeUsed = free?.used ?? 0;

  return {
    data: {
      label: `${key.prefix}…`,
      name: key.name,
      limit: key.limitMicroSar === null ? null : toSar(key.limitMicroSar),
      limit_remaining:
        key.limitMicroSar === null
          ? null
          : toSar(Math.max(0, key.limitMicroSar - usage.spentAgainstLimit)),
      limit_reset: reset,
      limit_resets_at: usage.resetsAt?.toISOString() ?? null,
      include_byok_in_limit: false,
      usage: toSar(usage.total),
      usage_daily: toSar(usage.daily),
      usage_weekly: toSar(usage.weekly),
      usage_monthly: toSar(usage.monthly),
      budgets,
      effective_budget: effectiveBudget(budgets),
      // the account has bought no credit
      is_free_tier: bought <= 0,
      free_model_daily_requests: {
        used: freeUsed,
        limit: freeLimit,
        remaining: Math.max(0, freeLimit - freeUsed),
      },
      currency: CURRENCY,
      is_management_key: false,
      is_provisioning_key: false,
      creator_user_id: key.createdBy,
      organization_id: key.organizationId,
      workspace_id: key.workspaceId,
      disabled: false,
      expires_at: key.expiresAt?.toISOString() ?? null,
      created_at: key.createdAt.toISOString(),
    },
  };
};

/** One budget a key is held to, in OpenRouter's shape with SAR for USD. */
interface Budget {
  scope: string;
  /** The budget's id, for a workspace's or a member's budget. */
  budget_id: string | null;
  limit_sar: number;
  /** Charged in the window, plus requests in flight. */
  spend_sar: number;
  /** The limit minus the spend: zero or less blocks requests. */
  remaining_sar: number;
  reset_interval: string | null;
  resets_at: string | null;
  /** No customer provider keys yet (C7): their spend is never counted. */
  include_byok: false;
}

/** A budget's windows, the narrowest first. */
const WINDOWS = ["daily", "weekly", "monthly", "lifetime"];

/** When the window of the budget row `b` ends, as an ISO instant; null for a lifetime budget. */
const windowEnd = sql`to_char(key_limit_window_end(b."window"::text, now() at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const budget = (
  scope: string,
  id: string | null,
  limitMicroSar: number,
  spentMicroSar: number,
  interval: string | null,
  resetsAt: string | null,
): Budget => ({
  scope,
  budget_id: id,
  limit_sar: toSar(limitMicroSar),
  spend_sar: toSar(spentMicroSar),
  remaining_sar: toSar(limitMicroSar - spentMicroSar),
  reset_interval: interval,
  resets_at: resetsAt,
  include_byok: false,
});

/**
 * The budget that blocks first, as OpenRouter's: among those already spent,
 * the first the plugin checks (of a workspace's, the broadest window);
 * otherwise the one with the least left. Null when the key has none.
 */
const effectiveBudget = (budgets: Budget[]): Budget | null => {
  const spent = budgets.filter((b) => b.remaining_sar <= 0);
  const [first] = spent;
  if (first) {
    // a workspace's budgets come narrowest first: the last one spent is the broadest
    return first.scope === "workspace"
      ? spent.reduce((broadest, b) => (b.scope === "workspace" ? b : broadest))
      : first;
  }
  return budgets.reduce<Budget | null>(
    (least, b) => (least && least.remaining_sar <= b.remaining_sar ? least : b),
    null,
  );
};

const isReset = (value: string | null): value is ApiKeyLimitReset =>
  API_KEY_LIMIT_RESETS.some((reset) => reset === value);

/**
 * GET /api/v1/credits: OpenRouter's two running totals, for the key's
 * organization. total_credits is defined so that total_credits - total_usage
 * is the balance: it nets refunds and staff adjustments into what was bought.
 */
export const describeCredits = async (organizationId: string) => {
  const [{ balance }, [row]] = await Promise.all([
    getBalance(organizationId),
    db
      .select({
        usage: sql<string>`coalesce(-sum(${creditLedgerEntry.amount}), 0)`,
      })
      .from(creditLedgerEntry)
      .where(
        and(
          eq(creditLedgerEntry.organizationId, organizationId),
          eq(creditLedgerEntry.kind, "usage"),
        ),
      ),
  ]);
  const usage = Number(row?.usage ?? 0);
  return {
    data: {
      total_credits: toSar(balance + usage),
      total_usage: toSar(usage),
      currency: CURRENCY,
    },
  };
};
