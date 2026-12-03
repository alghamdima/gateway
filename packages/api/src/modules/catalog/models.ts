import { and, asc, desc, eq, inArray, isNull, sql } from "@workspace/db";
import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_OUTPUT_MODALITIES,
  catalogModel,
  catalogModelChange,
  catalogModelEndpoint,
  catalogProvider,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { markAllAccessChanged } from "../access-policies/applied";
import { isFreeAtProvider } from "./free";
import { catalogModelDescription, catalogModelName } from "./naming";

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
  /**
   * YYYY-MM-DD: the day it is scheduled to be retired, a notice to customers
   * (CAT-15); null: none. Left out: unchanged.
   */
  retiresOn?: string | null;
  /** The published model to move to, named in the notice; only with a date. Left out: unchanged. */
  replacementModelId?: string | null;
}

export interface CatalogModel extends CatalogModelFields {
  id: string;
  isFree: boolean;
  retiresOn: string | null;
  replacementModelId: string | null;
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
  retiresOn: catalogModel.retiresOn,
  replacementModelId: catalogModel.replacementModelId,
  modalitiesByStaff: catalogModel.modalitiesByStaff,
  nameByStaff: catalogModel.nameByStaff,
  descriptionByStaff: catalogModel.descriptionByStaff,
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
  retiresOn,
  replacementModelId,
  status,
}: CatalogModel) => ({
  name,
  description,
  inputModalities,
  outputModalities,
  releasedOn,
  priceUnit,
  isFree,
  retiresOn,
  replacementModelId,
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
        imageOutputTokensMax: catalogModelEndpoint.imageOutputTokensMax,
        imageOutputTokensLow: catalogModelEndpoint.imageOutputTokensLow,
        imageOutputTokensMedium: catalogModelEndpoint.imageOutputTokensMedium,
        imageInputTokensMax: catalogModelEndpoint.imageInputTokensMax,
        speechOutputTokensPer1kChars:
          catalogModelEndpoint.speechOutputTokensPer1kChars,
        speechSecondsPer1kChars: catalogModelEndpoint.speechSecondsPer1kChars,
        transcriptionAudioTokensPerMinute:
          catalogModelEndpoint.transcriptionAudioTokensPerMinute,
        transcriptionOutputTokensPerMinute:
          catalogModelEndpoint.transcriptionOutputTokensPerMinute,
        videoDurations: catalogModelEndpoint.videoDurations,
        videoSizes: catalogModelEndpoint.videoSizes,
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
    // modalities staff change by hand stop following the providers (owner, 2026-11-29)
    const isTouched =
      (change.inputModalities !== undefined &&
        !sameSet(change.inputModalities, current.inputModalities)) ||
      (change.outputModalities !== undefined &&
        !sameSet(change.outputModalities, current.outputModalities));
    const [model] = await tx
      .update(catalogModel)
      .set({
        ...change,
        ...(isTouched ? { modalitiesByStaff: true } : {}),
        // so do a name and a description staff write (owner, 2026-12-02)
        ...(change.name !== undefined && change.name !== current.name
          ? { nameByStaff: true }
          : {}),
        ...(change.description !== undefined &&
        change.description !== current.description
          ? { descriptionByStaff: true }
          : {}),
        updatedAt: new Date(),
        updatedBy: staffId,
      })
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
  modalitiesFromProvider,
  nameFromProvider,
  descriptionFromProvider,
  ...fields
}: CatalogModelFields & {
  id: string;
  staffId: string;
  gateway?: GatewayClient;
  /** Let the modalities follow the providers again, from now on. */
  modalitiesFromProvider?: boolean;
  /** Let the name, or the description, follow the provider again, from now on. */
  nameFromProvider?: boolean;
  descriptionFromProvider?: boolean;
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
  // a retirement notice names what to move to: a published model, not this one; no date, no replacement
  if (fields.retiresOn === null) {
    fields.replacementModelId = null;
  }
  if (fields.replacementModelId) {
    const [replacement] = await db
      .select({ status: catalogModel.status })
      .from(catalogModel)
      .where(eq(catalogModel.id, fields.replacementModelId));
    const hasDate =
      fields.retiresOn ??
      (
        await db
          .select({ retiresOn: catalogModel.retiresOn })
          .from(catalogModel)
          .where(eq(catalogModel.id, id))
      )[0]?.retiresOn;
    if (
      replacement?.status !== "published" ||
      fields.replacementModelId === id ||
      !hasDate
    ) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "admin:catalog.models.error.replacement",
      });
    }
  }
  if (
    !modalitiesFromProvider &&
    !nameFromProvider &&
    !descriptionFromProvider
  ) {
    return changeModel(id, staffId, fields);
  }
  // what is handed back to the providers is not saved from the form: the sync writes it
  const { inputModalities, outputModalities, name, description, ...rest } =
    fields;
  await db
    .update(catalogModel)
    .set({
      ...(modalitiesFromProvider ? { modalitiesByStaff: false } : {}),
      ...(nameFromProvider ? { nameByStaff: false } : {}),
      ...(descriptionFromProvider ? { descriptionByStaff: false } : {}),
    })
    .where(eq(catalogModel.id, id));
  const changed = await changeModel(id, staffId, {
    ...rest,
    ...(modalitiesFromProvider ? {} : { inputModalities, outputModalities }),
    ...(nameFromProvider ? {} : { name }),
    ...(descriptionFromProvider ? {} : { description }),
  });
  const listed = await (gateway ?? getGateway()).listModels();
  if (modalitiesFromProvider) {
    await syncModalitiesFromGateway(listed, [id]);
  }
  if (nameFromProvider || descriptionFromProvider) {
    await syncFactsFromGateway(listed, [id]);
  }
  return changed;
};

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value) => b.includes(value));

/**
 * Keeps each model's modalities as its providers say (the gateway's
 * datasheet, every provider that serves it together), unless staff set them by
 * hand. Run by the catalog sync every minute; a change is recorded as the
 * sync's. A provider that says nothing leaves the record as it is.
 */
export const syncModalitiesFromGateway = async (
  listed: GatewayModel[],
  only?: string[],
) => {
  const byPair = new Map(
    listed
      .filter((model) => model.architecture?.input_modalities?.length)
      .map((model) => [
        `${model.provider}\u0000${model.name.toLowerCase()}`,
        model,
      ]),
  );
  if (byPair.size === 0) return { updated: 0 };
  const rows = await db
    .select({
      id: catalogModel.id,
      inputModalities: catalogModel.inputModalities,
      outputModalities: catalogModel.outputModalities,
      provider: catalogModelEndpoint.provider,
      providerModel: catalogModelEndpoint.providerModel,
    })
    .from(catalogModel)
    .innerJoin(
      catalogModelEndpoint,
      eq(catalogModelEndpoint.modelId, catalogModel.id),
    )
    .where(
      and(
        eq(catalogModel.modalitiesByStaff, false),
        only ? inArray(catalogModel.id, only) : undefined,
      ),
    );
  const wanted = new Map<
    string,
    { current: (typeof rows)[number]; input: Set<string>; output: Set<string> }
  >();
  for (const row of rows) {
    const model = byPair.get(
      `${row.provider}\u0000${row.providerModel.toLowerCase()}`,
    );
    if (!model) continue;
    const entry = wanted.get(row.id) ?? {
      current: row,
      input: new Set<string>(),
      output: new Set<string>(),
    };
    for (const value of model.architecture?.input_modalities ?? [])
      entry.input.add(value);
    for (const value of model.architecture?.output_modalities ?? [])
      entry.output.add(value);
    wanted.set(row.id, entry);
  }
  let updated = 0;
  for (const [id, { current, input, output }] of wanted) {
    const inputModalities = knownModalities(CATALOG_INPUT_MODALITIES, [
      ...input,
    ]);
    const outputModalities = knownModalities(CATALOG_OUTPUT_MODALITIES, [
      ...output,
    ]);
    if (
      sameSet(inputModalities, current.inputModalities) &&
      sameSet(outputModalities, current.outputModalities)
    ) {
      continue;
    }
    await db.transaction(async (tx) => {
      const [changed] = await tx
        .update(catalogModel)
        .set({ inputModalities, outputModalities, updatedAt: new Date() })
        .where(
          and(
            eq(catalogModel.id, id),
            eq(catalogModel.modalitiesByStaff, false),
          ),
        )
        .returning({ id: catalogModel.id });
      if (!changed) return;
      await tx.insert(catalogModelChange).values({
        modelId: id,
        before: {
          inputModalities: current.inputModalities,
          outputModalities: current.outputModalities,
        },
        after: { inputModalities, outputModalities },
        changedBy: null,
      });
      updated++;
    });
  }
  return { updated };
};

/** A calendar day (YYYY-MM-DD, UTC) of a time; null when it is not one a provider could mean. */
const dayOf = (time: Date) => {
  const day = Number.isNaN(time.getTime())
    ? ""
    : time.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
};

/** What a provider's own list of models says about one model, as the catalog records it. */
const factsOf = (model: GatewayModel, providerNames: Map<string, string>) => {
  const said = {
    id: model.name,
    displayName: model.display_name,
    description: model.description,
  };
  return {
    name: catalogModelName({
      ...said,
      providerName: providerNames.get(model.provider) ?? model.provider,
    }),
    description: catalogModelDescription(said),
    releasedOn:
      model.created === undefined
        ? null
        : dayOf(new Date(model.created * 1000)),
    retiresOn: model.shutdown_date
      ? dayOf(new Date(model.shutdown_date))
      : null,
  };
};

/** Each provider's name as the catalog shows it; one with no profile goes by its gateway name. */
const providerNames = async () =>
  new Map(
    (
      await db
        .select({ id: catalogProvider.id, name: catalogProvider.displayName })
        .from(catalogProvider)
    ).map((row) => [row.id, row.name]),
  );

/**
 * Keeps each model's name and description as its provider says (the gateway's
 * list, from the provider's own list of models), published or not, unless
 * staff wrote them; and gives a model with no retirement day the one its
 * provider announced. The provider is the one the model's id names. Run by the
 * catalog sync every minute; a change is recorded as the sync's. A model its
 * provider says nothing about (its list not read yet, or the model not on it)
 * is left as it is.
 */
export const syncFactsFromGateway = async (
  listed: GatewayModel[],
  only?: string[],
) => {
  const byPair = new Map(
    listed
      .filter(
        (model) =>
          model.created !== undefined ||
          model.description ||
          model.shutdown_date,
      )
      .map((model) => [
        `${model.provider}\u0000${model.name.toLowerCase()}`,
        model,
      ]),
  );
  if (byPair.size === 0) return { updated: 0 };
  const [names, rows] = await Promise.all([
    providerNames(),
    db
      .select({
        id: catalogModel.id,
        name: catalogModel.name,
        description: catalogModel.description,
        retiresOn: catalogModel.retiresOn,
        nameByStaff: catalogModel.nameByStaff,
        descriptionByStaff: catalogModel.descriptionByStaff,
        provider: catalogModelEndpoint.provider,
        providerModel: catalogModelEndpoint.providerModel,
      })
      .from(catalogModel)
      .innerJoin(
        catalogModelEndpoint,
        and(
          eq(catalogModelEndpoint.modelId, catalogModel.id),
          sql`${catalogModelEndpoint.provider} = split_part(${catalogModel.id}, '/', 1)`,
        ),
      )
      .where(only ? inArray(catalogModel.id, only) : undefined),
  ]);
  let updated = 0;
  for (const row of rows) {
    const model = byPair.get(
      `${row.provider}\u0000${row.providerModel.toLowerCase()}`,
    );
    if (!model) continue;
    const facts = factsOf(model, names);
    const isRenamed = !row.nameByStaff && facts.name !== row.name;
    const isDescribed =
      !row.descriptionByStaff && facts.description !== row.description;
    const isRetiring = row.retiresOn === null && facts.retiresOn !== null;
    if (!isRenamed && !isDescribed && !isRetiring) continue;
    const before = {
      ...(isRenamed ? { name: row.name } : {}),
      ...(isDescribed ? { description: row.description } : {}),
      ...(isRetiring ? { retiresOn: row.retiresOn } : {}),
    };
    const after = {
      ...(isRenamed ? { name: facts.name } : {}),
      ...(isDescribed ? { description: facts.description } : {}),
      ...(isRetiring ? { retiresOn: facts.retiresOn } : {}),
    };
    await db.transaction(async (tx) => {
      // not when staff wrote one of them since the read above
      const [changed] = await tx
        .update(catalogModel)
        .set({ ...after, updatedAt: new Date() })
        .where(
          and(
            eq(catalogModel.id, row.id),
            isRenamed ? eq(catalogModel.nameByStaff, false) : undefined,
            isDescribed
              ? eq(catalogModel.descriptionByStaff, false)
              : undefined,
            isRetiring ? isNull(catalogModel.retiresOn) : undefined,
          ),
        )
        .returning({ id: catalogModel.id });
      if (!changed) return;
      await tx
        .insert(catalogModelChange)
        .values({ modelId: row.id, before, after, changedBy: null });
      updated++;
    });
  }
  return { updated };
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const endpointError = (
  code: string,
  status: HttpStatusCode = HttpStatusCode.CONFLICT,
) => new HttpException(status, { code: `admin:catalog.models.error.${code}` });

const endpointsOf = async (tx: Tx, modelId: string) =>
  (
    await tx
      .select({
        provider: catalogModelEndpoint.provider,
        providerModel: catalogModelEndpoint.providerModel,
      })
      .from(catalogModelEndpoint)
      .where(eq(catalogModelEndpoint.modelId, modelId))
      .orderBy(asc(catalogModelEndpoint.provider))
  ).map((e) => `${e.provider}/${e.providerModel}`);

/**
 * Moves one provider's model (an endpoint) from the model that has it to
 * another, recording the change in both histories. A model left with no
 * endpoint cannot be served: a draft goes (its history stays), any other is
 * hidden.
 */
const moveEndpoint = async (
  tx: Tx,
  endpoint: { provider: string; providerModel: string; modelId: string },
  toId: string,
  staffId: string,
) => {
  const fromId = endpoint.modelId;
  // a key's list names models by their endpoints: every workspace with access policies is pushed again
  await markAllAccessChanged(tx);
  const [beforeFrom, beforeTo] = await Promise.all([
    endpointsOf(tx, fromId),
    endpointsOf(tx, toId),
  ]);
  await tx
    .update(catalogModelEndpoint)
    .set({ modelId: toId })
    .where(
      and(
        eq(catalogModelEndpoint.provider, endpoint.provider),
        eq(catalogModelEndpoint.providerModel, endpoint.providerModel),
      ),
    );
  const [afterFrom, afterTo] = await Promise.all([
    endpointsOf(tx, fromId),
    endpointsOf(tx, toId),
  ]);
  await tx.insert(catalogModelChange).values([
    {
      modelId: toId,
      before: { endpoints: beforeTo },
      after: { endpoints: afterTo },
      changedBy: staffId,
    },
    {
      modelId: fromId,
      before: { endpoints: beforeFrom },
      after: { endpoints: afterFrom, movedTo: toId },
      changedBy: staffId,
    },
  ]);
  if (afterFrom.length > 0) return;
  const [from] = await tx
    .select({ status: catalogModel.status })
    .from(catalogModel)
    .where(eq(catalogModel.id, fromId));
  if (from?.status === "draft") {
    await tx.delete(catalogModel).where(eq(catalogModel.id, fromId));
  } else if (from && from.status !== "hidden") {
    await tx
      .update(catalogModel)
      .set({ status: "hidden", updatedAt: new Date(), updatedBy: staffId })
      .where(eq(catalogModel.id, fromId));
    await tx.insert(catalogModelChange).values({
      modelId: fromId,
      before: { status: from.status },
      after: { status: "hidden", reason: "no endpoint left" },
      changedBy: staffId,
    });
  }
};

const lockEndpoint = async (
  tx: Tx,
  provider: string,
  providerModel: string,
) => {
  const [endpoint] = await tx
    .select({
      provider: catalogModelEndpoint.provider,
      providerModel: catalogModelEndpoint.providerModel,
      modelId: catalogModelEndpoint.modelId,
    })
    .from(catalogModelEndpoint)
    .where(
      and(
        eq(catalogModelEndpoint.provider, provider),
        eq(catalogModelEndpoint.providerModel, providerModel),
      ),
    )
    .for("update");
  if (!endpoint) {
    throw endpointError("endpointNotFound", HttpStatusCode.NOT_FOUND);
  }
  return endpoint;
};

/**
 * Serves a model through one more provider (SPEC C10): another provider's
 * model, as the gateway lists it, becomes an endpoint of this one. One
 * endpoint per provider; routing between them is C5.
 */
export const attachCatalogEndpoint = ({
  modelId,
  provider,
  providerModel,
  staffId,
}: {
  modelId: string;
  provider: string;
  providerModel: string;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: catalogModel.id })
      .from(catalogModel)
      .where(eq(catalogModel.id, modelId))
      .for("update");
    if (!target) {
      throw notFound();
    }
    const endpoint = await lockEndpoint(tx, provider, providerModel);
    if (endpoint.modelId === modelId) {
      throw endpointError("alreadyAttached");
    }
    const served = await endpointsOf(tx, modelId);
    if (served.some((e) => e.startsWith(`${provider}/`))) {
      throw endpointError("providerAlreadyServes");
    }
    const before = {
      [modelId]: served,
      [endpoint.modelId]: await endpointsOf(tx, endpoint.modelId),
    };
    await moveEndpoint(tx, endpoint, modelId, staffId);
    const endpoints = await endpointsOf(tx, modelId);
    return {
      modelId,
      endpoints,
      before,
      after: {
        [modelId]: endpoints,
        [endpoint.modelId]: await endpointsOf(tx, endpoint.modelId),
      },
    };
  });

/**
 * Sets the most output tokens one image an endpoint makes can be (C8), or clears it: the credits
 * plugin holds that many per image for a model the provider prices by tokens, and refuses its
 * images while it is not set. Recorded in the model's history and the audit log.
 */
export const setEndpointImageTokens = ({
  provider,
  providerModel,
  imageOutputTokensMax,
  imageOutputTokensLow,
  imageOutputTokensMedium,
  imageInputTokensMax,
  staffId,
}: {
  provider: string;
  providerModel: string;
  imageOutputTokensMax: number | null;
  imageOutputTokensLow: number | null;
  imageOutputTokensMedium: number | null;
  imageInputTokensMax: number | null;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const endpoint = await lockEndpoint(tx, provider, providerModel);
    const pair = and(
      eq(catalogModelEndpoint.provider, provider),
      eq(catalogModelEndpoint.providerModel, providerModel),
    );
    const [current] = await tx
      .select({
        imageOutputTokensMax: catalogModelEndpoint.imageOutputTokensMax,
        imageOutputTokensLow: catalogModelEndpoint.imageOutputTokensLow,
        imageOutputTokensMedium: catalogModelEndpoint.imageOutputTokensMedium,
        imageInputTokensMax: catalogModelEndpoint.imageInputTokensMax,
      })
      .from(catalogModelEndpoint)
      .where(pair);
    const name = `${provider}/${providerModel}`;
    const values = {
      imageOutputTokensMax,
      imageOutputTokensLow,
      imageOutputTokensMedium,
      imageInputTokensMax,
    };
    const before = { imageOutputTokens: { [name]: current ?? null } };
    const after = { imageOutputTokens: { [name]: values } };
    await tx.update(catalogModelEndpoint).set(values).where(pair);
    await tx.insert(catalogModelChange).values({
      modelId: endpoint.modelId,
      before,
      after,
      changedBy: staffId,
    });
    return { modelId: endpoint.modelId, before, after };
  });

/**
 * Sets the most output audio 1,000 characters of input make, for a speech model whose provider
 * prices its output (C8): the credits plugin holds that much and refuses the model's speech while
 * neither figure its price needs is set. Recorded in the model's history and the audit log.
 */
export const setEndpointSpeechFigures = ({
  provider,
  providerModel,
  speechOutputTokensPer1kChars,
  speechSecondsPer1kChars,
  staffId,
}: {
  provider: string;
  providerModel: string;
  speechOutputTokensPer1kChars: number | null;
  speechSecondsPer1kChars: number | null;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const endpoint = await lockEndpoint(tx, provider, providerModel);
    const pair = and(
      eq(catalogModelEndpoint.provider, provider),
      eq(catalogModelEndpoint.providerModel, providerModel),
    );
    const [current] = await tx
      .select({
        speechOutputTokensPer1kChars:
          catalogModelEndpoint.speechOutputTokensPer1kChars,
        speechSecondsPer1kChars: catalogModelEndpoint.speechSecondsPer1kChars,
      })
      .from(catalogModelEndpoint)
      .where(pair);
    const name = `${provider}/${providerModel}`;
    const values = { speechOutputTokensPer1kChars, speechSecondsPer1kChars };
    const before = { speechFigures: { [name]: current ?? null } };
    const after = { speechFigures: { [name]: values } };
    await tx.update(catalogModelEndpoint).set(values).where(pair);
    await tx.insert(catalogModelChange).values({
      modelId: endpoint.modelId,
      before,
      after,
      changedBy: staffId,
    });
    return { modelId: endpoint.modelId, before, after };
  });

/**
 * Sets the most tokens a minute of audio makes, for a transcription model whose provider prices by
 * tokens (C8): the credits plugin holds that much for the most audio a file can hold, and refuses
 * the model while either figure is unset. Recorded in the model's history and the audit log.
 */
export const setEndpointTranscriptionFigures = ({
  provider,
  providerModel,
  transcriptionAudioTokensPerMinute,
  transcriptionOutputTokensPerMinute,
  staffId,
}: {
  provider: string;
  providerModel: string;
  transcriptionAudioTokensPerMinute: number | null;
  transcriptionOutputTokensPerMinute: number | null;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const endpoint = await lockEndpoint(tx, provider, providerModel);
    const pair = and(
      eq(catalogModelEndpoint.provider, provider),
      eq(catalogModelEndpoint.providerModel, providerModel),
    );
    const [current] = await tx
      .select({
        transcriptionAudioTokensPerMinute:
          catalogModelEndpoint.transcriptionAudioTokensPerMinute,
        transcriptionOutputTokensPerMinute:
          catalogModelEndpoint.transcriptionOutputTokensPerMinute,
      })
      .from(catalogModelEndpoint)
      .where(pair);
    const name = `${provider}/${providerModel}`;
    const values = {
      transcriptionAudioTokensPerMinute,
      transcriptionOutputTokensPerMinute,
    };
    const before = { transcriptionFigures: { [name]: current ?? null } };
    const after = { transcriptionFigures: { [name]: values } };
    await tx.update(catalogModelEndpoint).set(values).where(pair);
    await tx.insert(catalogModelChange).values({
      modelId: endpoint.modelId,
      before,
      after,
      changedBy: staffId,
    });
    return { modelId: endpoint.modelId, before, after };
  });

/**
 * The durations and sizes a video model's videos are made in, the first of each the default (C8,
 * docs/platform/plans/videos.md): the credits plugin refuses a request outside them and holds
 * exactly what runs. Null clears them; without both, the model's videos are refused.
 */
export const setEndpointVideoOptions = ({
  provider,
  providerModel,
  videoDurations,
  videoSizes,
  staffId,
}: {
  provider: string;
  providerModel: string;
  videoDurations: number[] | null;
  videoSizes: string[] | null;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const endpoint = await lockEndpoint(tx, provider, providerModel);
    const pair = and(
      eq(catalogModelEndpoint.provider, provider),
      eq(catalogModelEndpoint.providerModel, providerModel),
    );
    const [current] = await tx
      .select({
        videoDurations: catalogModelEndpoint.videoDurations,
        videoSizes: catalogModelEndpoint.videoSizes,
      })
      .from(catalogModelEndpoint)
      .where(pair);
    const name = `${provider}/${providerModel}`;
    const values = { videoDurations, videoSizes };
    const before = { videoOptions: { [name]: current ?? null } };
    const after = { videoOptions: { [name]: values } };
    await tx.update(catalogModelEndpoint).set(values).where(pair);
    await tx.insert(catalogModelChange).values({
      modelId: endpoint.modelId,
      before,
      after,
      changedBy: staffId,
    });
    return { modelId: endpoint.modelId, before, after };
  });

/**
 * Takes one provider's model off the model it serves, back to a draft of its
 * own (`provider/providerModel`) for staff to describe and publish again.
 */
export const detachCatalogEndpoint = ({
  provider,
  providerModel,
  staffId,
}: {
  provider: string;
  providerModel: string;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const endpoint = await lockEndpoint(tx, provider, providerModel);
    const [current] = await tx
      .select(columns)
      .from(catalogModel)
      .where(eq(catalogModel.id, endpoint.modelId))
      .for("update");
    if (!current) {
      throw notFound();
    }
    if ((await endpointsOf(tx, current.id)).length < 2) {
      throw endpointError("onlyEndpoint");
    }
    const ownId = `${provider}/${providerModel}`;
    if (ownId === current.id) {
      throw endpointError("ownEndpoint");
    }
    const [own] = await tx
      .select({ id: catalogModel.id })
      .from(catalogModel)
      .where(eq(catalogModel.id, ownId))
      .for("update");
    if (!own) {
      await tx.insert(catalogModel).values({
        id: ownId,
        name: providerModel,
        inputModalities: current.inputModalities,
        outputModalities: current.outputModalities,
        status: "draft",
        updatedBy: staffId,
      });
    }
    const before = {
      [current.id]: await endpointsOf(tx, current.id),
      [ownId]: await endpointsOf(tx, ownId),
    };
    await moveEndpoint(tx, endpoint, ownId, staffId);
    return {
      modelId: ownId,
      from: current.id,
      before,
      after: {
        [current.id]: await endpointsOf(tx, current.id),
        [ownId]: await endpointsOf(tx, ownId),
      },
    };
  });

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
  // in the catalog's own order, each once
  const known = values.filter((value) => (given ?? []).includes(value));
  return known.length ? known : (["text"] as T[]);
};

/**
 * Gives every model the gateway lists that the catalog does not have yet a
 * draft record, so staff see it to describe and publish: a draft is neither
 * listed nor served. The draft starts from what the gateway knows: its
 * modalities, and its provider's name for it, description and dates
 * (factsOf). A deprecated model gets none. Idempotent: a model with a
 * record, or a (provider, model) pair that already serves one, is left alone.
 */
export const syncDraftsFromGateway = async (listed: GatewayModel[]) => {
  const names = await providerNames();
  const candidates = listed
    .filter((model) => !model.is_deprecated)
    .map((model) => ({
      id: `${model.provider}/${model.name}`,
      provider: model.provider,
      providerModel: model.name,
      ...factsOf(model, names),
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
        fresh.map(
          ({ provider: _provider, providerModel: _model, ...draft }) => ({
            ...draft,
            status: "draft" as const,
          }),
        ),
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
 * Takes a provider the gateway no longer has off the catalog: each of its
 * models leaves the record it served, and a record left with no provider goes
 * if it was a draft and is hidden otherwise, as when staff detach one. Each
 * change is in the record's history. Called when staff delete the provider,
 * and by the scheduled job for a provider that left the gateway another way
 * (taken out of the engine, deleted outside the admin). changedBy is null for
 * the job.
 */
export const releaseCatalogProvider = (
  provider: string,
  changedBy: string | null,
) =>
  db.transaction(async (tx) => {
    const endpoints = await tx
      .select({ modelId: catalogModelEndpoint.modelId })
      .from(catalogModelEndpoint)
      .where(eq(catalogModelEndpoint.provider, provider))
      .for("update");
    const modelIds = [...new Set(endpoints.map((e) => e.modelId))];
    let removed = 0;
    let hidden = 0;
    for (const modelId of modelIds) {
      const before = await endpointsOf(tx, modelId);
      await tx
        .delete(catalogModelEndpoint)
        .where(
          and(
            eq(catalogModelEndpoint.modelId, modelId),
            eq(catalogModelEndpoint.provider, provider),
          ),
        );
      const after = await endpointsOf(tx, modelId);
      await tx.insert(catalogModelChange).values({
        modelId,
        before: { endpoints: before },
        after: { endpoints: after, reason: "provider removed", provider },
        changedBy,
      });
      if (after.length > 0) {
        continue;
      }
      const [model] = await tx
        .select({ status: catalogModel.status })
        .from(catalogModel)
        .where(eq(catalogModel.id, modelId))
        .for("update");
      if (model?.status === "draft") {
        await tx.delete(catalogModel).where(eq(catalogModel.id, modelId));
        removed++;
      } else if (model && model.status !== "hidden") {
        await tx
          .update(catalogModel)
          .set({
            status: "hidden",
            updatedAt: new Date(),
            updatedBy: changedBy,
          })
          .where(eq(catalogModel.id, modelId));
        await tx.insert(catalogModelChange).values({
          modelId,
          before: { status: model.status },
          after: { status: "hidden", reason: "no endpoint left" },
          changedBy,
        });
        hidden++;
      }
    }
    return { endpoints: endpoints.length, removed, hidden };
  });

/**
 * Releases from the catalog every provider it names that the gateway no longer
 * has (releaseCatalogProvider). A gateway that lists no provider at all is
 * taken for one that could not say, and nothing is released.
 */
export const releaseRemovedProviders = async (gatewayProviders: string[]) => {
  if (gatewayProviders.length === 0) {
    return { providers: [] as string[] };
  }
  const known = new Set(gatewayProviders);
  const named = await db
    .selectDistinct({ provider: catalogModelEndpoint.provider })
    .from(catalogModelEndpoint);
  const gone = named.map((row) => row.provider).filter((p) => !known.has(p));
  for (const provider of gone) {
    await releaseCatalogProvider(provider, null);
  }
  return { providers: gone };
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
      imageOutputTokensMax: catalogModelEndpoint.imageOutputTokensMax,
      speechOutputTokensPer1kChars:
        catalogModelEndpoint.speechOutputTokensPer1kChars,
      speechSecondsPer1kChars: catalogModelEndpoint.speechSecondsPer1kChars,
      transcriptionAudioTokensPerMinute:
        catalogModelEndpoint.transcriptionAudioTokensPerMinute,
      transcriptionOutputTokensPerMinute:
        catalogModelEndpoint.transcriptionOutputTokensPerMinute,
      videoDurations: catalogModelEndpoint.videoDurations,
      videoSizes: catalogModelEndpoint.videoSizes,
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
