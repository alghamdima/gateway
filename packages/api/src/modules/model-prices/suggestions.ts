import { and, desc, eq } from "@workspace/db";
import { modelPrice, modelPriceSuggestion } from "@workspace/db/schema";
import { TYPED_RATE_FIELDS } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { offeredModels } from "./datasheet";
import {
  SYSTEM_AUTHOR,
  getVersionAt,
  getVersionsInForce,
  rateColumns,
  targetKey,
  toVersion,
  versionValues,
} from "./prices";
import { pushNow } from "./push";
import {
  TYPED_RATE_COLUMNS,
  hasAnyRate,
  normalizeRates,
  ratesByField,
  ratesEqual,
  ratesFromGateway,
  usdPerMillion,
  withProviderRates,
} from "./rates";
import { disagreements, fetchSecondSource } from "./second-source";

import type { ModelPriceVersion } from "./prices";
import type { Rates } from "./rates";
import type { ModelPriceSuggestionStatus } from "@workspace/db/schema";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * Suggestions (docs/platform/adr/0018-model-price-table.md): the datasheet's
 * price for a model, when it differs from ours. A sync writes suggestions and
 * nothing else; approving one makes it a new version. The daily job approves
 * each the second source confirms as the system and tells staff (amendment
 * 2026-12-02); a rate the provider does not send is kept.
 */

type Row = typeof modelPriceSuggestion.$inferSelect;

export interface ModelPriceSuggestion extends Rates {
  id: number;
  provider: string;
  model: string;
  source: string;
  basePriceId: number | null;
  status: ModelPriceSuggestionStatus;
  createdAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  reason: string;
}

const toSuggestion = (row: Row): ModelPriceSuggestion => ({
  id: row.id,
  provider: row.provider,
  model: row.model,
  source: row.source,
  basePriceId: row.basePriceId,
  ...normalizeRates({
    inputUsd: row.inputUsd,
    outputUsd: row.outputUsd,
    cacheReadUsd: row.cacheReadUsd,
    cacheWriteUsd: row.cacheWriteUsd,
    cacheWrite1hUsd: row.cacheWrite1hUsd,
    otherRates: row.otherRates,
  }),
  status: row.status,
  createdAt: row.createdAt,
  decidedBy: row.decidedBy,
  decidedAt: row.decidedAt,
  reason: row.reason,
});

export interface SuggestionWithBase extends ModelPriceSuggestion {
  /** The price it would replace, when there is one. */
  base: ModelPriceVersion | null;
}

/** The inbox: suggestions of one status, newest first, each beside the price it would replace. */
export const listSuggestions = async ({
  status,
}: {
  status: ModelPriceSuggestionStatus;
}): Promise<SuggestionWithBase[]> => {
  const rows = await db
    .select({ suggestion: modelPriceSuggestion, base: modelPrice })
    .from(modelPriceSuggestion)
    .leftJoin(modelPrice, eq(modelPrice.id, modelPriceSuggestion.basePriceId))
    .where(eq(modelPriceSuggestion.status, status))
    .orderBy(
      desc(modelPriceSuggestion.createdAt),
      desc(modelPriceSuggestion.id),
    )
    .limit(1000);
  return rows.map(({ suggestion, base }) => ({
    ...toSuggestion(suggestion),
    base: base ? toVersion(base) : null,
  }));
};

export interface SuggestionSync {
  checked: number;
  created: number;
  superseded: number;
  unchanged: number;
  /** Models the datasheet does not price. */
  unpriced: number;
}

/**
 * Compares the datasheet's upstream price of every model the gateway offers
 * with our provider-wide price in force, and proposes the difference: our
 * price with the provider's rates written over it, so only the rates the
 * provider sends are compared and a rate it does not send is kept. Never
 * writes a price. A suggestion already pending with the same rates is left
 * alone, the same rates rejected against the same price are not proposed
 * again, and a pending suggestion with other rates is superseded.
 */
export const syncSuggestions = async (
  gateway: GatewayClient,
  now = new Date(),
): Promise<SuggestionSync> => {
  const [offered, versions, pending] = await Promise.all([
    offeredModels(gateway),
    getVersionsInForce(now, { scope: "provider" }),
    db
      .select()
      .from(modelPriceSuggestion)
      .where(eq(modelPriceSuggestion.status, "pending")),
  ]);
  const priceByTarget = new Map(
    versions.map((version) => [targetKey(version), version]),
  );
  const pendingByTarget = new Map(
    pending.map((row) => [
      targetKey({ ...row, providerKeyId: null }),
      toSuggestion(row),
    ]),
  );
  const sync: SuggestionSync = {
    checked: 0,
    created: 0,
    superseded: 0,
    unchanged: 0,
    unpriced: 0,
  };

  for (const { provider, model, entry } of offered) {
    sync.checked += 1;
    const sent = entry?.upstream
      ? ratesFromGateway(entry.upstream).rates
      : undefined;
    if (!sent || !hasAnyRate(sent)) {
      sync.unpriced += 1;
      continue;
    }
    const key = targetKey({ provider, model, providerKeyId: null });
    const current = priceByTarget.get(key);
    const proposed = current ? withProviderRates(current, sent) : sent;
    const open = pendingByTarget.get(key);
    if (current && ratesEqual(current, proposed)) {
      // the datasheet came back to our price: nothing to propose any more
      if (open) {
        await supersede(open.id, now);
        sync.superseded += 1;
      } else {
        sync.unchanged += 1;
      }
      continue;
    }
    if (
      open &&
      ratesEqual(open, proposed) &&
      open.basePriceId === (current?.id ?? null)
    ) {
      sync.unchanged += 1;
      continue;
    }
    if (await wasRejected(provider, model, current?.id ?? null, proposed)) {
      // what is open is no longer what the provider says: it must not be applied
      if (open) {
        await supersede(open.id, now);
        sync.superseded += 1;
      } else {
        sync.unchanged += 1;
      }
      continue;
    }
    await db.transaction(async (tx) => {
      if (open) {
        await tx
          .update(modelPriceSuggestion)
          .set({ status: "superseded", decidedAt: now })
          .where(
            and(
              eq(modelPriceSuggestion.id, open.id),
              eq(modelPriceSuggestion.status, "pending"),
            ),
          );
      }
      await tx.insert(modelPriceSuggestion).values({
        provider,
        model,
        source: "datasheet",
        basePriceId: current?.id ?? null,
        ...rateColumns(proposed),
        createdAt: now,
      });
    });
    if (open) {
      sync.superseded += 1;
    }
    sync.created += 1;
  }
  return sync;
};

const supersede = async (id: number, now: Date) => {
  await db
    .update(modelPriceSuggestion)
    .set({ status: "superseded", decidedAt: now })
    .where(
      and(
        eq(modelPriceSuggestion.id, id),
        eq(modelPriceSuggestion.status, "pending"),
      ),
    );
};

const wasRejected = async (
  provider: string,
  model: string,
  basePriceId: number | null,
  proposed: Rates,
) => {
  const rejected = await db
    .select()
    .from(modelPriceSuggestion)
    .where(
      and(
        eq(modelPriceSuggestion.provider, provider),
        eq(modelPriceSuggestion.model, model),
        eq(modelPriceSuggestion.status, "rejected"),
      ),
    )
    .orderBy(desc(modelPriceSuggestion.id))
    .limit(20);
  return rejected
    .map(toSuggestion)
    .some(
      (row) => row.basePriceId === basePriceId && ratesEqual(row, proposed),
    );
};

const notPending = () =>
  new HttpException(HttpStatusCode.CONFLICT, {
    code: "error.conflict",
    message: "This suggestion was already decided.",
  });

const lockPending = async (
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  id: number,
) => {
  const [row] = await tx
    .select()
    .from(modelPriceSuggestion)
    .where(eq(modelPriceSuggestion.id, id))
    .for("update");
  if (!row) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.notFound",
    });
  }
  if (row.status !== "pending") {
    throw notPending();
  }
  return toSuggestion(row);
};

const suggestionValues = (suggestion: ModelPriceSuggestion) => ({
  id: suggestion.id,
  provider: suggestion.provider,
  model: suggestion.model,
  status: suggestion.status,
  basePriceId: suggestion.basePriceId,
  rates: ratesByField(suggestion),
});

/**
 * Makes a pending suggestion a new provider-wide version. Refused (409) when
 * it is no longer pending, or when the price in force is no longer the one it
 * was made against: a price staff set after it wins, and the suggestion has
 * to be looked at again.
 */
export const approveSuggestion = async ({
  id,
  staffId,
  effectiveFrom,
  reason = "",
  now = new Date(),
}: {
  id: number;
  staffId: string;
  effectiveFrom?: Date;
  reason?: string;
  now?: Date;
}) => {
  const from = effectiveFrom ?? now;
  if (from.getTime() < now.getTime() - 60_000) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "error.badRequest",
      message: "A price cannot start in the past.",
    });
  }
  return db.transaction(async (tx) => {
    const suggestion = await lockPending(tx, id);
    const target = {
      provider: suggestion.provider,
      model: suggestion.model,
      providerKeyId: null,
    };
    const current = await getVersionAt(target, now, tx);
    if ((current?.id ?? null) !== suggestion.basePriceId) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "error.conflict",
        message:
          "The price changed after this suggestion was made; it can only be rejected.",
      });
    }
    const [row] = await tx
      .insert(modelPrice)
      .values({
        ...target,
        effectiveFrom: from,
        ...rateColumns(suggestion),
        source: "suggestion",
        suggestionId: suggestion.id,
        note: reason,
        createdBy: staffId,
        createdAt: now,
      })
      .returning();
    if (!row) {
      throw new Error("model_price insert returned no row");
    }
    await tx
      .update(modelPriceSuggestion)
      .set({ status: "approved", decidedBy: staffId, decidedAt: now, reason })
      .where(eq(modelPriceSuggestion.id, id));
    const version = toVersion(row);
    return {
      version,
      before: {
        suggestion: suggestionValues(suggestion),
        price: versionValues(current),
      },
      after: {
        suggestion: { ...suggestionValues(suggestion), status: "approved" },
        price: versionValues(version),
      },
    };
  });
};

/** Closes a pending suggestion with a reason; the price stays as it is. */
export const rejectSuggestion = async ({
  id,
  staffId,
  reason,
  now = new Date(),
}: {
  id: number;
  staffId: string;
  reason: string;
  now?: Date;
}) =>
  db.transaction(async (tx) => {
    const suggestion = await lockPending(tx, id);
    await tx
      .update(modelPriceSuggestion)
      .set({ status: "rejected", decidedBy: staffId, decidedAt: now, reason })
      .where(eq(modelPriceSuggestion.id, id));
    return {
      before: suggestionValues(suggestion),
      after: { ...suggestionValues(suggestion), status: "rejected", reason },
    };
  });

/** Why the system approved a suggestion: kept on the suggestion and on the version's note. */
const APPLIED_REASON = "Applied automatically: the provider's price changed";

const TOKEN_RATE_WORDS = {
  inputUsd: "input",
  outputUsd: "output",
  cacheReadUsd: "cache read",
  cacheWriteUsd: "cache write",
  cacheWrite1hUsd: "1-hour cache write",
} as const;

const perMillion = (rate?: string) => (rate ? usdPerMillion(rate) : "none");

/**
 * One line for staff about a price applied by itself: each token rate that
 * changed, in USD per million tokens, the names of the other rates that
 * changed, and the rates kept because the provider does not send them (staff
 * derive those from the provider's, so they look at them again).
 */
const changeLine = (
  before: Record<string, string>,
  version: ModelPriceVersion,
  sent: Record<string, string>,
) => {
  const after = ratesByField(version);
  const typed = new Set<string>(Object.values(TYPED_RATE_FIELDS));
  const tokens = TYPED_RATE_COLUMNS.map((column) => ({
    word: TOKEN_RATE_WORDS[column],
    field: TYPED_RATE_FIELDS[column],
  }))
    .filter(({ field }) => before[field] !== after[field])
    .map(
      ({ word, field }) =>
        `${word} ${perMillion(before[field])} to ${perMillion(after[field])}`,
    );
  const others = Object.keys(after).filter(
    (field) => !typed.has(field) && before[field] !== after[field],
  );
  const kept = Object.keys(after).filter((field) => !(field in sent));
  return `${version.provider}, ${version.model}: ${[
    ...(tokens.length > 0
      ? [`${tokens.join(", ")} USD per million tokens`]
      : []),
    ...(others.length > 0 ? [`also changed: ${others.join(", ")}`] : []),
    ...(kept.length > 0
      ? [
          `kept as they were, the provider does not send them: ${kept.join(", ")}`,
        ]
      : []),
  ].join("; ")}`;
};

/**
 * Applies every pending suggestion the second source confirms (owner,
 * 2026-12-02: while a raised price waited for staff we charged the old one and
 * the provider billed the new one; and one price list alone is not trusted to
 * change a price). Each goes through approveSuggestion as the system, so the
 * version, the suggestion's record and the push are what a staff approval
 * makes. A model the gateway no longer offers is left for staff; one that
 * fails is logged and stays pending while the others run. The second source
 * is read once a run, and when it cannot be read nothing is applied. Returns
 * one line per price applied or left waiting, for staff.
 */
export const applyProviderChanges = async (
  gateway: GatewayClient,
  now = new Date(),
  secondSource = fetchSecondSource,
): Promise<string[]> => {
  const pending = await listSuggestions({ status: "pending" });
  if (pending.length === 0) {
    return [];
  }
  const sentByTarget = new Map(
    (await offeredModels(gateway)).map(({ provider, model, entry }) => [
      targetKey({ provider, model, providerKeyId: null }),
      ratesByField(ratesFromGateway(entry?.upstream ?? {}).rates),
    ]),
  );
  const lines: string[] = [];
  const changes: {
    suggestion: SuggestionWithBase;
    sent: Record<string, string>;
  }[] = [];
  for (const suggestion of pending) {
    const { provider, model } = suggestion;
    const sent = sentByTarget.get(
      targetKey({ provider, model, providerKeyId: null }),
    );
    // the price list has no rates for it now: what is pending is not what the provider says
    if (!sent || Object.keys(sent).length === 0) {
      continue;
    }
    // a paid rate turned free is a slip of the price list far more often than a gift: staff decide
    const proposed = ratesByField(suggestion);
    const freed = Object.entries(
      suggestion.base ? ratesByField(suggestion.base) : {},
    )
      .filter(
        ([field, rate]) => Number(rate) > 0 && Number(proposed[field]) === 0,
      )
      .map(([field]) => field);
    if (freed.length > 0) {
      lines.push(
        `${provider}, ${model}: not applied, it waits for staff: the price list now says 0 for ${freed.join(", ")}`,
      );
      continue;
    }
    changes.push({ suggestion, sent });
  }
  if (changes.length === 0) {
    return lines;
  }
  const confirmed = await secondSource().catch((error: unknown) => {
    logger.error(error, "model-prices: the second source could not be read");
  });
  if (!confirmed) {
    return [
      ...lines,
      `The second source of prices (models.dev) could not be read: nothing was applied, ${changes.length} changes wait`,
    ];
  }
  for (const { suggestion, sent } of changes) {
    const { id, provider, model } = suggestion;
    const cost = confirmed(provider, model);
    const differences = cost ? disagreements(suggestion, cost) : [];
    if (!cost || differences.length > 0) {
      lines.push(
        `${provider}, ${model}: not applied, it waits for staff: the second source (models.dev) ${
          cost
            ? `disagrees: ${differences.join(", ")} USD per million tokens`
            : "does not list the model"
        }`,
      );
      continue;
    }
    try {
      const { version, before } = await approveSuggestion({
        id,
        staffId: SYSTEM_AUTHOR,
        reason: APPLIED_REASON,
        now,
      });
      lines.push(changeLine(before.price?.rates ?? {}, version, sent));
      await pushNow(gateway, version, now);
    } catch (error) {
      logger.error(
        error,
        `model-prices: suggestion ${id} (${provider}/${model}) was not applied or not pushed`,
      );
    }
  }
  return lines;
};
