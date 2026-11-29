import { asc, desc, eq, inArray, sql } from "@workspace/db";
import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_OUTPUT_MODALITIES,
  catalogModel,
  catalogModelChange,
  catalogModelEndpoint,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { isFreeAtProvider } from "./free";

import type {
  CatalogInputModality,
  CatalogModelStatus,
  CatalogOutputModality,
  CatalogPriceUnit,
} from "@workspace/db/schema";
import type {
  GatewayClient,
  GatewayModel,
} from "@workspace/gateway-client/server";

/**
 * The catalog's record of each model (docs/platform/plans/catalog-foundation.md,
 * SPEC B1): what staff say about it and whether it is on offer. Only
 * published models are listed (`v1/models.ts`) and served: the gateway's
 * credits plugin reads the published pairs and refuses the rest. Each change
 * is recorded in catalog_model_change in the same transaction, and in the
 * admin audit log by the route.
 */

/** What staff edit on a model. */
export interface CatalogModelFields {
  name: string;
  description: string;
  inputModalities: CatalogInputModality[];
  outputModalities: CatalogOutputModality[];
  /** YYYY-MM-DD, or null when not known. */
  releasedOn: string | null;
  priceUnit: CatalogPriceUnit;
  /** Offered free (SPEC C3, D8): free only while its price is also 0. Left out: unchanged. */
  isFree?: boolean;
}

export interface CatalogModel extends CatalogModelFields {
  id: string;
  isFree: boolean;
  status: CatalogModelStatus;
  updatedAt: Date;
}

const columns = {
  id: catalogModel.id,
  name: catalogModel.name,
  description: catalogModel.description,
  inputModalities: catalogModel.inputModalities,
  outputModalities: catalogModel.outputModalities,
  releasedOn: catalogModel.releasedOn,
  priceUnit: catalogModel.priceUnit,
  isFree: catalogModel.isFree,
  status: catalogModel.status,
  updatedAt: catalogModel.updatedAt,
};

/** What a change records: the record without its timestamps. */
const recordOf = ({
  name,
  description,
  inputModalities,
  outputModalities,
  releasedOn,
  priceUnit,
  isFree,
  status,
}: CatalogModel) => ({
  name,
  description,
  inputModalities,
  outputModalities,
  releasedOn,
  priceUnit,
  isFree,
  status,
});

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "admin:catalog.models.error.notFound",
  });

/** Drafts first, as they are what staff have to act on, then by id. */
const statusOrder = sql`case ${catalogModel.status} when 'draft' then 0 when 'published' then 1 else 2 end`;

export const listCatalogModels = async (status?: CatalogModelStatus) => {
  const models = await db
    .select(columns)
    .from(catalogModel)
    .where(status ? eq(catalogModel.status, status) : undefined)
    .orderBy(statusOrder, asc(catalogModel.id));
  const endpoints = models.length
    ? await db
        .select({
          modelId: catalogModelEndpoint.modelId,
          provider: catalogModelEndpoint.provider,
          providerModel: catalogModelEndpoint.providerModel,
        })
        .from(catalogModelEndpoint)
        .where(
          inArray(
            catalogModelEndpoint.modelId,
            models.map((model) => model.id),
          ),
        )
        .orderBy(
          asc(catalogModelEndpoint.provider),
          asc(catalogModelEndpoint.providerModel),
        )
    : [];
  return models.map((model) => ({
    ...model,
    endpoints: endpoints
      .filter((endpoint) => endpoint.modelId === model.id)
      .map(({ provider, providerModel }) => ({ provider, providerModel })),
  }));
};

export const getCatalogModel = async (id: string) => {
  const [model] = await db
    .select(columns)
    .from(catalogModel)
    .where(eq(catalogModel.id, id));
  if (!model) {
    throw notFound();
  }
  const [endpoints, changes] = await Promise.all([
    db
      .select({
        provider: catalogModelEndpoint.provider,
        providerModel: catalogModelEndpoint.providerModel,
      })
      .from(catalogModelEndpoint)
      .where(eq(catalogModelEndpoint.modelId, id))
      .orderBy(asc(catalogModelEndpoint.provider)),
    db
      .select({
        id: catalogModelChange.id,
        before: catalogModelChange.before,
        after: catalogModelChange.after,
        changedBy: catalogModelChange.changedBy,
        changedByEmail: user.email,
        changedAt: catalogModelChange.changedAt,
      })
      .from(catalogModelChange)
      .leftJoin(user, eq(user.id, catalogModelChange.changedBy))
      .where(eq(catalogModelChange.modelId, id))
      .orderBy(desc(catalogModelChange.changedAt), desc(catalogModelChange.id)),
  ]);
  return { ...model, endpoints, changes };
};

/** Changes one model in a transaction, recording before and after. */
const changeModel = async (
  id: string,
  staffId: string,
  change: Partial<CatalogModelFields> & { status?: CatalogModelStatus },
) =>
  db.transaction(async (tx) => {
    // lock the row so two staff saving at once are recorded in order
    const [current] = await tx
      .select(columns)
      .from(catalogModel)
      .where(eq(catalogModel.id, id))
      .for("update");
    if (!current) {
      throw notFound();
    }
    const [model] = await tx
      .update(catalogModel)
      .set({ ...change, updatedAt: new Date(), updatedBy: staffId })
      .where(eq(catalogModel.id, id))
      .returning(columns);
    if (!model) {
      throw notFound();
    }
    const before = recordOf(current);
    const after = recordOf(model);
    await tx
      .insert(catalogModelChange)
      .values({ modelId: id, before, after, changedBy: staffId });
    return { model, before, after };
  });

export const updateCatalogModel = async ({
  id,
  staffId,
  gateway,
  ...fields
}: CatalogModelFields & {
  id: string;
  staffId: string;
  gateway?: GatewayClient;
}) => {
  // a model is free only when its provider offers it free (owner, 2026-11-29, as OpenRouter)
  if (fields.isFree) {
    const [current] = await db
      .select({ isFree: catalogModel.isFree })
      .from(catalogModel)
      .where(eq(catalogModel.id, id));
    if (
      current &&
      !current.isFree &&
      !(await isFreeAtProvider(id, gateway ?? getGateway()))
    ) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "admin:catalog.models.error.providerCharges",
      });
    }
  }
  return changeModel(id, staffId, fields);
};

/**
 * Publishes or hides a model, or puts it back to draft. The gateway serves the
 * change within its next refresh of the published models (30 seconds).
 */
export const setCatalogModelStatus = ({
  id,
  status,
  staffId,
}: {
  id: string;
  status: CatalogModelStatus;
  staffId: string;
}) => changeModel(id, staffId, { status });

/**
 * Publishes, hides or drafts several models at once (owner, 2026-11-29: from
 * the admin's model list). Each model's change is recorded in its own
 * history; a model already in that status is left alone. All or none.
 */
export const setCatalogModelsStatus = async ({
  ids,
  status,
  staffId,
}: {
  ids: string[];
  status: CatalogModelStatus;
  staffId: string;
}) => {
  const changed: { id: string; before: CatalogModelStatus }[] = [];
  await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: catalogModel.id, status: catalogModel.status })
      .from(catalogModel)
      .where(inArray(catalogModel.id, ids))
      .for("update");
    if (rows.length !== new Set(ids).size) {
      throw notFound();
    }
    for (const row of rows.filter((r) => r.status !== status)) {
      await tx
        .update(catalogModel)
        .set({ status, updatedAt: new Date(), updatedBy: staffId })
        .where(eq(catalogModel.id, row.id));
      await tx.insert(catalogModelChange).values({
        modelId: row.id,
        before: { status: row.status },
        after: { status },
        changedBy: staffId,
      });
      changed.push({ id: row.id, before: row.status });
    }
  });
  return {
    changed: changed.map((c) => c.id),
    before: Object.fromEntries(changed.map((c) => [c.id, c.before])),
    after: Object.fromEntries(changed.map((c) => [c.id, status])),
  };
};

const knownModalities = <T extends string>(
  values: readonly T[],
  given: string[] | undefined,
): T[] => {
  const known = (given ?? []).filter((value): value is T =>
    values.includes(value as T),
  );
  return known.length ? [...new Set(known)] : (["text"] as T[]);
};

/**
 * Gives every model the gateway lists that the catalog does not have yet a
 * draft record, so staff see it to describe and publish: a draft is neither
 * listed nor served. The draft starts from what the gateway knows (its name
 * and modalities). A deprecated model gets none. Idempotent: a model with a
 * record, or a (provider, model) pair that already serves one, is left alone.
 */
export const syncDraftsFromGateway = async (listed: GatewayModel[]) => {
  const candidates = listed
    .filter((model) => !model.is_deprecated)
    .map((model) => ({
      id: `${model.provider}/${model.name}`,
      provider: model.provider,
      providerModel: model.name,
      name: model.name,
      inputModalities: knownModalities(
        CATALOG_INPUT_MODALITIES,
        model.architecture?.input_modalities,
      ),
      outputModalities: knownModalities(
        CATALOG_OUTPUT_MODALITIES,
        model.architecture?.output_modalities,
      ),
    }));
  if (!candidates.length) {
    return { created: 0 };
  }
  return db.transaction(async (tx) => {
    const served = await tx
      .select({
        provider: catalogModelEndpoint.provider,
        providerModel: catalogModelEndpoint.providerModel,
      })
      .from(catalogModelEndpoint)
      .where(
        inArray(catalogModelEndpoint.provider, [
          ...new Set(candidates.map((model) => model.provider)),
        ]),
      );
    const servedPairs = new Set(
      served.map(
        (pair) => `${pair.provider}\u0000${pair.providerModel.toLowerCase()}`,
      ),
    );
    const fresh = candidates.filter(
      (model) =>
        !servedPairs.has(
          `${model.provider}\u0000${model.providerModel.toLowerCase()}`,
        ),
    );
    if (!fresh.length) {
      return { created: 0 };
    }
    const created = await tx
      .insert(catalogModel)
      .values(
        fresh.map(({ id, name, inputModalities, outputModalities }) => ({
          id,
          name,
          inputModalities,
          outputModalities,
          status: "draft" as const,
        })),
      )
      .onConflictDoNothing()
      .returning(columns);
    if (!created.length) {
      return { created: 0 };
    }
    const createdIds = new Set(created.map((model) => model.id));
    await tx
      .insert(catalogModelEndpoint)
      .values(
        fresh
          .filter((model) => createdIds.has(model.id))
          .map(({ id, provider, providerModel }) => ({
            modelId: id,
            provider,
            providerModel,
          })),
      )
      .onConflictDoNothing();
    await tx.insert(catalogModelChange).values(
      created.map((model) => ({
        modelId: model.id,
        before: null,
        after: { ...recordOf(model), source: "gateway" },
        changedBy: null,
      })),
    );
    return { created: created.length };
  });
};

/**
 * The published record of each (provider, model) pair, keyed as the public
 * list looks it up: provider, then the model in lower case.
 */
export const getPublishedByPair = async () => {
  const rows = await db
    .select({
      ...columns,
      provider: catalogModelEndpoint.provider,
      providerModel: catalogModelEndpoint.providerModel,
    })
    .from(catalogModelEndpoint)
    .innerJoin(catalogModel, eq(catalogModel.id, catalogModelEndpoint.modelId))
    .where(eq(catalogModel.status, "published"));
  const byPair = new Map(
    rows.map((row) => [
      `${row.provider}/${row.providerModel.toLowerCase()}`,
      row,
    ]),
  );
  return {
    get: (provider: string, model: string) =>
      byPair.get(`${provider}/${model.toLowerCase()}`),
  };
};
