import { and, desc, eq, gte, lt, or, sql } from "@workspace/db";
import { catalogApp, modelAppStatHourly } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import type { CatalogAppStatus } from "@workspace/db/schema";

/**
 * Apps (docs/platform/plans/model-page.md, stage 8): which apps call a model,
 * public only once staff approve them (owner, 2026-11-29). An app is the
 * origin of its HTTP-Referer; X-Title is free text anyone can send, so the
 * public name is the one staff set, never the title.
 */

const DAY_MS = 86_400_000;
/** The staff queue ranks apps by their calls over this window. */
const QUEUE_DAYS = 30;
/** The most apps a model page shows. */
export const MODEL_PAGE_APPS = 10;

const columns = {
  origin: catalogApp.origin,
  suggestedTitle: catalogApp.suggestedTitle,
  displayName: catalogApp.displayName,
  status: catalogApp.status,
  firstSeenAt: catalogApp.firstSeenAt,
  updatedAt: catalogApp.updatedAt,
};

const recordOf = (app: {
  displayName: string | null;
  status: CatalogAppStatus;
}) => ({ displayName: app.displayName, status: app.status });

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "admin:catalog.apps.error.notFound",
  });

/** Pending first, as they are what staff have to act on, then the busiest. */
const statusOrder = sql`case ${catalogApp.status} when 'pending' then 0 when 'approved' then 1 else 2 end`;

/** Every app the gateway has seen, with its calls over the last 30 days (staff only). */
export const listCatalogApps = async ({
  now = new Date(),
}: { now?: Date } = {}) => {
  const since = new Date(now.getTime() - QUEUE_DAYS * DAY_MS);
  const usage = db
    .select({
      origin: modelAppStatHourly.origin,
      requests: sql<number>`sum(${modelAppStatHourly.requests})::float8`.as(
        "requests",
      ),
      tokens: sql<number>`sum(${modelAppStatHourly.tokens})::float8`.as(
        "tokens",
      ),
    })
    .from(modelAppStatHourly)
    .where(gte(modelAppStatHourly.hour, since))
    .groupBy(modelAppStatHourly.origin)
    .as("usage");
  return db
    .select({
      ...columns,
      requests: sql<number>`coalesce(${usage.requests}, 0)`,
      tokens: sql<number>`coalesce(${usage.tokens}, 0)`,
    })
    .from(catalogApp)
    .leftJoin(usage, eq(usage.origin, catalogApp.origin))
    .orderBy(
      statusOrder,
      desc(sql`coalesce(${usage.tokens}, 0)`),
      catalogApp.origin,
    );
};

/**
 * Approves an app under a display name, hides it, or puts it back to pending;
 * a name given alone renames it. Approving needs a name, given now or before.
 */
export const changeCatalogApp = ({
  origin,
  status,
  displayName,
  staffId,
}: {
  origin: string;
  status?: CatalogAppStatus;
  displayName?: string;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    // lock the row so two staff saving at once are recorded in order
    const [current] = await tx
      .select(columns)
      .from(catalogApp)
      .where(eq(catalogApp.origin, origin))
      .for("update");
    if (!current) {
      throw notFound();
    }
    const name = displayName?.trim() || current.displayName;
    if ((status ?? current.status) === "approved" && !name) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "admin:catalog.apps.error.nameRequired",
      });
    }
    const [app] = await tx
      .update(catalogApp)
      .set({
        displayName: name,
        status: status ?? current.status,
        updatedAt: new Date(),
        updatedBy: staffId,
      })
      .where(eq(catalogApp.origin, origin))
      .returning(columns);
    if (!app) {
      throw notFound();
    }
    return { app, before: recordOf(current), after: recordOf(app) };
  });

/**
 * The approved apps that called a model's endpoints since `since`, the most
 * tokens first: what a model page shows. Pending and hidden apps never leave
 * this query. Tokens are given only when staff make traffic public.
 */
export const topAppsForModel = async ({
  endpoints,
  since,
  now,
  isTrafficPublic,
}: {
  endpoints: { provider: string; providerModel: string }[];
  since: Date;
  now: Date;
  isTrafficPublic: boolean;
}) => {
  if (!endpoints.length) {
    return [];
  }
  const tokens = sql<number>`sum(${modelAppStatHourly.tokens})::float8`;
  const rows = await db
    .select({
      origin: catalogApp.origin,
      name: catalogApp.displayName,
      tokens,
    })
    .from(modelAppStatHourly)
    .innerJoin(
      catalogApp,
      and(
        eq(catalogApp.origin, modelAppStatHourly.origin),
        eq(catalogApp.status, "approved"),
      ),
    )
    .where(
      and(
        gte(modelAppStatHourly.hour, since),
        lt(modelAppStatHourly.hour, now),
        or(
          ...endpoints.map((endpoint) =>
            and(
              eq(modelAppStatHourly.provider, endpoint.provider),
              eq(modelAppStatHourly.model, endpoint.providerModel),
            ),
          ),
        ),
      ),
    )
    .groupBy(catalogApp.origin, catalogApp.displayName)
    .orderBy(desc(tokens), catalogApp.origin)
    .limit(MODEL_PAGE_APPS);
  return rows.map((row) => ({
    origin: row.origin,
    name: row.name ?? row.origin,
    tokens: isTrafficPublic ? row.tokens : null,
  }));
};
