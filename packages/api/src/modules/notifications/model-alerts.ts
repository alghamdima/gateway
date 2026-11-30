import { and, eq, gt, lte, sql } from "@workspace/db";
import {
  catalogModel,
  catalogModelChange,
  notificationJobCursor,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { logger } from "@workspace/shared/logger";

import { accessForOrganization } from "../data-policy/policy";
import { listPublicModels } from "../v1/models";
import { getNotificationDefaults } from "./defaults";
import { claimDeliveries } from "./delivery";
import { deliverToDestinations } from "./destinations";
import { recipientsOf } from "./recipients";

import type { Transport } from "./outbound";
import type { EmailVariables } from "@workspace/email";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The model alerts (docs/platform/plans/notifications.md, stage 2; CAT-15,
 * ORG-09), as OpenRouter's: a model in recent use scheduled to be retired, a
 * daily digest of price drops on endpoints in recent use, and new models.
 * Each is claimed in notification_delivery before it is sent, so a job that
 * runs again tells no one twice.
 */

/** How many price drops a digest shows in full; the rest go by name on one line (OpenRouter: five). */
const DIGEST_FULL_ITEMS = 5;

// a model id is maker/name; each part is encoded on its own, as the web app's path does
const modelUrl = (origin: string, id: string) =>
  new URL(
    `/models/${id.split("/").map(encodeURIComponent).join("/")}`,
    origin,
  ).toString();

const send = async <T extends EmailTemplate>(
  to: string,
  template: T,
  variables: EmailVariables[T],
) => {
  try {
    await sendEmail({ to, template, variables });
    return 1;
  } catch (error) {
    logger.error(error, `${template} email failed`);
    return 0;
  }
};

// rows of the raw queries below: types, because the driver wants an index signature
type UseRow = {
  organization_id: string;
  name: string;
  slug: string;
  model_id: string;
  provider: string;
  provider_model: string;
  requests: string;
};

/**
 * What each account used recently: its charged requests per catalog endpoint
 * over the staff's recent-use window. A charge names the provider and the
 * provider's model; the catalog endpoint says which model that is.
 */
const recentUse = async (days: number, now: Date, modelId?: string) => [
  ...(await db.execute<UseRow>(sql`
    SELECT e.organization_id, o.name, o.slug, c.model_id, c.provider, c.provider_model,
           count(*) AS requests
      FROM credit_ledger_entry e
      JOIN organization o ON o.id = e.organization_id
      JOIN catalog_model_endpoint c
        ON c.provider = e.metadata->>'provider'
       AND lower(c.provider_model) = lower(e.metadata->>'model')
     WHERE e.kind = 'usage'
       AND e.created_at >= ${now.toISOString()}::timestamptz - make_interval(days => ${days})
       ${modelId ? sql`AND c.model_id = ${modelId}` : sql``}
     GROUP BY e.organization_id, o.name, o.slug, c.model_id, c.provider, c.provider_model`)),
];

/** The day written out, for an email: "March 1, 2027". */
const writtenDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en", {
    dateStyle: "long",
    timeZone: "UTC",
  });

/**
 * A published model scheduled to be retired, not yet past its day: every
 * account that used it recently is told once per model and date (a changed
 * date tells again), with what to move to.
 */
export const alertModelDeprecations = async ({
  origin,
  now = new Date(),
  transport,
}: {
  origin: string;
  now?: Date;
  /** How destinations are reached; replaced in tests. */
  transport?: Transport;
}) => {
  const { recentUseDays } = await getNotificationDefaults();
  const today = now.toISOString().slice(0, 10);
  const retiring = await db
    .select({
      id: catalogModel.id,
      name: catalogModel.name,
      retiresOn: catalogModel.retiresOn,
      replacementModelId: catalogModel.replacementModelId,
    })
    .from(catalogModel)
    .where(
      and(
        eq(catalogModel.status, "published"),
        sql`${catalogModel.retiresOn} >= ${today}`,
      ),
    );
  let emailed = 0;
  for (const model of retiring) {
    if (!model.retiresOn) continue;
    const accounts = new Map(
      (await recentUse(recentUseDays, now, model.id)).map((row) => [
        row.organization_id,
        row,
      ]),
    );
    for (const account of accounts.values()) {
      const recipients = await recipientsOf(
        account.organization_id,
        "model_deprecation",
      );
      const claimed = await claimDeliveries({
        organizationId: account.organization_id,
        alert: "model_deprecation",
        eventKey: `retire:${model.id}:${model.retiresOn}`,
        userIds: recipients.map((recipient) => recipient.userId),
      });
      await deliverToDestinations({
        organizationId: account.organization_id,
        alert: "model_deprecation",
        eventKeys: [`retire:${model.id}:${model.retiresOn}`],
        now,
        transport,
        message: {
          type: "model_deprecation",
          text: `${model.name} (${model.id}) is scheduled to be retired on ${writtenDay(model.retiresOn)}.${
            model.replacementModelId
              ? ` We suggest moving to ${model.replacementModelId}.`
              : ""
          } ${modelUrl(origin, model.id)}`,
          organization: { id: account.organization_id, name: account.name },
          data: {
            model: model.id,
            name: model.name,
            retires_on: model.retiresOn,
            replacement_model: model.replacementModelId,
            url: modelUrl(origin, model.id),
          },
        },
      });
      for (const recipient of recipients) {
        if (!claimed.has(recipient.userId)) continue;
        emailed += await send(
          recipient.email,
          EmailTemplate.MODEL_DEPRECATION,
          {
            url: modelUrl(origin, model.id),
            organization: account.name,
            modelId: model.id,
            modelName: model.name,
            retiresOn: writtenDay(model.retiresOn),
            replacementId: model.replacementModelId,
            replacementUrl: model.replacementModelId
              ? modelUrl(origin, model.replacementModelId)
              : null,
          },
        );
      }
    }
  }
  return { retiring: retiring.length, emailed };
};

/** Where a job stopped; a job that never ran starts now, so old history is not announced. */
const cursorOf = async (job: string, now: Date) => {
  const [row] = await db
    .insert(notificationJobCursor)
    .values({ job, cursor: now })
    .onConflictDoNothing()
    .returning({ cursor: notificationJobCursor.cursor });
  if (row) {
    return { cursor: row.cursor, isFirstRun: true };
  }
  const [existing] = await db
    .select({ cursor: notificationJobCursor.cursor })
    .from(notificationJobCursor)
    .where(eq(notificationJobCursor.job, job));
  return { cursor: existing?.cursor ?? now, isFirstRun: false };
};

const moveCursor = (job: string, to: Date) =>
  db
    .update(notificationJobCursor)
    .set({ cursor: to })
    .where(eq(notificationJobCursor.job, job));

type DropRow = {
  price_id: string;
  provider: string;
  model: string;
  input_before: string | null;
  input_after: string | null;
  output_before: string | null;
  output_after: string | null;
};

/** USD per token, as stored, to "$2.50" per million tokens. */
const perMillion = (usdPerToken: string) => {
  const value = Number(usdPerToken) * 1_000_000;
  return `$${value.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
};

/**
 * How far before its cursor a job looks again. A price may be approved to
 * take effect up to a minute in the past, and a model is published in a
 * transaction that may commit after a run read past its start: a row written
 * that late is still found. Each item is claimed on its own, so looking again
 * tells no one twice.
 */
const LOOK_BACK_MS = 10 * 60_000;

/** Where a run reads from: its cursor less the look-back, except a first run, which starts the watch. */
const readFrom = ({
  cursor,
  isFirstRun,
}: {
  cursor: Date;
  isFirstRun: boolean;
}) => (isFirstRun ? cursor : new Date(cursor.getTime() - LOOK_BACK_MS));

/**
 * The provider-wide prices that came into force since the last run and are
 * lower, for input or output, than the version before them. In the
 * provider's USD, as the model page shows them: a change of the exchange
 * rate or the bank spread is not a price drop, and neither is a key's own
 * negotiated price.
 */
const priceDropsBetween = async (from: Date, to: Date) => [
  ...(await db.execute<DropRow>(sql`
    SELECT p.id::text AS price_id, p.provider, p.model,
           prev.input_usd AS input_before, p.input_usd AS input_after,
           prev.output_usd AS output_before, p.output_usd AS output_after
      FROM model_price p
      JOIN LATERAL (
             SELECT q.input_usd, q.output_usd FROM model_price q
              WHERE q.provider = p.provider AND q.model = p.model AND q.provider_key_id IS NULL
                AND q.effective_from < p.effective_from
              ORDER BY q.effective_from DESC LIMIT 1) prev ON true
     WHERE p.provider_key_id IS NULL AND NOT p.is_removed
       AND p.effective_from > ${from.toISOString()}::timestamptz
       AND p.effective_from <= ${to.toISOString()}::timestamptz
       AND (p.input_usd < prev.input_usd OR p.output_usd < prev.output_usd)`)),
];

/**
 * Claims each item for each recipient, and says which items are new to whom:
 * an alert made of several items tells each person only what they have not
 * been told, whatever run told them the rest.
 */
const claimItems = async (
  organizationId: string,
  alert: "price_drop" | "new_model",
  itemKeys: readonly string[],
  userIds: readonly string[],
) => {
  const newTo = new Map<string, Set<string>>();
  for (const itemKey of itemKeys) {
    const claimed = await claimDeliveries({
      organizationId,
      alert,
      eventKey: itemKey,
      userIds,
    });
    for (const userId of claimed) {
      newTo.set(userId, (newTo.get(userId) ?? new Set()).add(itemKey));
    }
  }
  return newTo;
};

/** One account's failure (the gateway down for its data policy, say) is logged and stops no other. */
const forEachAccount = async <T>(
  job: string,
  accounts: Iterable<[string, T]>,
  run: (organizationId: string, account: T) => Promise<number>,
) => {
  let emailed = 0;
  for (const [organizationId, account] of accounts) {
    try {
      emailed += await run(organizationId, account);
    } catch (error) {
      logger.error(error, `${job} for ${organizationId} failed`);
    }
  }
  return emailed;
};

const PRICE_DROP_JOB = "price_drop";

/**
 * The daily digest (OpenRouter): for each account, the price drops since the
 * last run on endpoints it used recently, ordered by how much of its traffic
 * each carries; the first five in full, the rest by name.
 */
export const sendPriceDropDigests = async ({
  origin,
  now = new Date(),
  transport,
}: {
  origin: string;
  now?: Date;
  /** How destinations are reached; replaced in tests. */
  transport?: Transport;
}) => {
  const drops = await priceDropsBetween(
    readFrom(await cursorOf(PRICE_DROP_JOB, now)),
    now,
  );
  let emailed = 0;
  if (drops.length > 0) {
    const { recentUseDays } = await getNotificationDefaults();
    const dropOf = new Map(
      drops.map((drop) => [
        `${drop.provider}/${drop.model.toLowerCase()}`,
        drop,
      ]),
    );
    const byAccount = new Map<string, { row: UseRow; drop: DropRow }[]>();
    for (const row of await recentUse(recentUseDays, now)) {
      const drop = dropOf.get(
        `${row.provider}/${row.provider_model.toLowerCase()}`,
      );
      if (!drop) continue;
      byAccount.set(row.organization_id, [
        ...(byAccount.get(row.organization_id) ?? []),
        { row, drop },
      ]);
    }
    const lower = (before: string | null, after: string | null) =>
      before !== null && after !== null && Number(after) < Number(before)
        ? { before: perMillion(before), after: perMillion(after) }
        : null;
    emailed = await forEachAccount(
      PRICE_DROP_JOB,
      byAccount,
      async (organizationId, used) => {
        const first = used[0];
        if (!first) return 0;
        const busiest = [...used].sort(
          (a, b) => Number(b.row.requests) - Number(a.row.requests),
        );
        const itemOf = ({ row, drop }: { row: UseRow; drop: DropRow }) => ({
          key: `drop:${drop.price_id}`,
          model: row.model_id,
          provider: row.provider,
          input: lower(drop.input_before, drop.input_after),
          output: lower(drop.output_before, drop.output_after),
        });
        const items = busiest.map(itemOf);
        const itemKeys = items.map((item) => item.key);
        // a destination always gets every item in full (OpenRouter)
        await deliverToDestinations({
          organizationId,
          alert: "price_drop",
          eventKeys: itemKeys,
          now,
          transport,
          message: {
            type: "price_drop",
            text: `Price drops on models ${first.row.name} used recently: ${items
              .map((item) => item.model)
              .join(", ")}. ${new URL("/models", origin).toString()}`,
            organization: { id: organizationId, name: first.row.name },
            data: {
              drops: items.map(({ key: _key, ...item }) => item),
              url: new URL("/models", origin).toString(),
            },
          },
        });
        const recipients = await recipientsOf(organizationId, "price_drop");
        const newTo = await claimItems(
          organizationId,
          "price_drop",
          itemKeys,
          recipients.map((recipient) => recipient.userId),
        );
        let sent = 0;
        for (const recipient of recipients) {
          const fresh = items.filter((item) =>
            newTo.get(recipient.userId)?.has(item.key),
          );
          if (fresh.length === 0) continue;
          sent += await send(recipient.email, EmailTemplate.PRICE_DROPS, {
            url: new URL("/models", origin).toString(),
            organization: first.row.name,
            drops: fresh
              .slice(0, DIGEST_FULL_ITEMS)
              .map(({ key: _key, ...item }) => item),
            others: fresh.slice(DIGEST_FULL_ITEMS).map((item) => item.model),
          });
        }
        return sent;
      },
    );
  }
  await moveCursor(PRICE_DROP_JOB, now);
  return { drops: drops.length, emailed };
};

const NEW_MODEL_JOB = "new_model";

/**
 * The models published since the last run, in one email per account, to the
 * accounts that turned the alert on and whose plan has it. A model the
 * account's data policy leaves out is not announced to it.
 */
export const alertNewModels = async ({
  origin,
  now = new Date(),
  gateway,
  transport,
}: {
  origin: string;
  now?: Date;
  gateway?: GatewayClient;
  /** How destinations are reached; replaced in tests. */
  transport?: Transport;
}) => {
  const from = readFrom(await cursorOf(NEW_MODEL_JOB, now));
  // each publication is its own event: a model hidden and published again is news again
  const publications = await db
    .select({
      changeId: catalogModelChange.id,
      id: catalogModel.id,
      name: catalogModel.name,
    })
    .from(catalogModelChange)
    .innerJoin(catalogModel, eq(catalogModel.id, catalogModelChange.modelId))
    .where(
      and(
        gt(catalogModelChange.changedAt, from),
        lte(catalogModelChange.changedAt, now),
        sql`${catalogModelChange.after}->>'status' = 'published'`,
        sql`${catalogModelChange.before}->>'status' is distinct from 'published'`,
        // still on offer now
        eq(catalogModel.status, "published"),
      ),
    );
  // one entry per model, under its latest publication
  const latest = new Map<string, (typeof publications)[number]>();
  for (const item of publications) {
    const known = latest.get(item.id);
    if (!known || item.changeId > known.changeId) latest.set(item.id, item);
  }
  const published = [...latest.values()];
  let emailed = 0;
  if (published.length > 0) {
    // only accounts that chose this alert: it starts off
    const accounts = await db
      .select({ id: organization.id, name: organization.name })
      .from(organization)
      .where(
        sql`exists (select 1 from notification_setting s
                     where s.organization_id = ${organization.id}
                       and s.alert = 'new_model' and s.is_enabled)`,
      );
    emailed = await forEachAccount(
      NEW_MODEL_JOB,
      accounts.map((account) => [account.id, account] as const),
      async (organizationId, account) => {
        const access = await accessForOrganization(organizationId, gateway);
        const offered = access.allowAll
          ? null
          : new Set(
              (await listPublicModels(gateway, now.getTime(), access)).data.map(
                (model) => model.id,
              ),
            );
        const models = published
          .filter((model) => offered?.has(model.id) ?? true)
          .map((model) => ({
            ...model,
            key: `published:${model.id}:${model.changeId}`,
          }));
        if (models.length === 0) return 0;
        const describe = (list: typeof models) =>
          list.map((model) => ({
            id: model.id,
            name: model.name,
            url: modelUrl(origin, model.id),
          }));
        await deliverToDestinations({
          organizationId,
          alert: "new_model",
          eventKeys: models.map((model) => model.key),
          now,
          transport,
          message: {
            type: "new_model",
            text: `New models ${account.name} can use: ${models
              .map((model) => model.id)
              .join(", ")}. ${new URL("/models", origin).toString()}`,
            organization: { id: organizationId, name: account.name },
            data: { models: describe(models) },
          },
        });
        const recipients = await recipientsOf(organizationId, "new_model");
        const newTo = await claimItems(
          organizationId,
          "new_model",
          models.map((model) => model.key),
          recipients.map((recipient) => recipient.userId),
        );
        let sent = 0;
        for (const recipient of recipients) {
          const fresh = models.filter((model) =>
            newTo.get(recipient.userId)?.has(model.key),
          );
          if (fresh.length === 0) continue;
          sent += await send(recipient.email, EmailTemplate.NEW_MODELS, {
            url: new URL("/models", origin).toString(),
            organization: account.name,
            models: describe(fresh),
          });
        }
        return sent;
      },
    );
  }
  await moveCursor(NEW_MODEL_JOB, now);
  return { published: published.length, emailed };
};
