import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type { GatewayModel } from "@workspace/gateway-client/server";
import type postgres from "postgres";

// The catalog's model records (SPEC B1, docs/platform/plans/catalog-foundation.md),
// against real Postgres. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

const listed = (
  name: string,
  more: Partial<GatewayModel> = {},
): GatewayModel => ({ name, provider: "openai", ...more });

/** The gateway listing one model at two providers, with the modalities each says. */
const listedEyes = (acmeInput: string[]) =>
  [
    {
      name: "eyes",
      provider: "acme",
      architecture: {
        input_modalities: acmeInput,
        output_modalities: ["text"],
      },
    },
    {
      name: "eyes",
      provider: "other",
      architecture: {
        input_modalities: ["text", "audio"],
        output_modalities: ["text"],
      },
    },
  ] as GatewayModel[];

describe.skipIf(!adminUrl)("catalog models (SPEC B1)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let catalog: typeof import("../models");

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;

    sql = (await import("postgres")).default(database.url, { max: 2 });
    catalog = await import("../models");
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values ('staff', 'Staff', 'staff@example.com', true, now(), now())`;
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("gives each model the gateway newly lists a draft, from what the gateway knows", async () => {
    const result = await catalog.syncDraftsFromGateway([
      listed("gpt-new", {
        architecture: {
          input_modalities: ["text", "image", "unknown-kind", "image"],
          output_modalities: ["text"],
        },
      }),
      listed("gpt-plain"),
      listed("gpt-retired", { is_deprecated: true }),
    ]);

    expect(result).toEqual({ created: 2 });
    const models = await catalog.listCatalogModels();
    expect(models.map((model) => [model.id, model.status])).toEqual([
      ["openai/gpt-new", "draft"],
      ["openai/gpt-plain", "draft"],
    ]);
    expect(models[0]).toMatchObject({
      name: "gpt-new",
      description: "",
      // what the catalog does not know is dropped, and each kind is kept once
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      priceUnit: "tokens",
      endpoints: [{ provider: "openai", providerModel: "gpt-new" }],
    });
    // with no modalities from the gateway, a model is text in and text out
    expect(models[1]).toMatchObject({
      inputModalities: ["text"],
      outputModalities: ["text"],
    });
    const detail = await catalog.getCatalogModel("openai/gpt-new");
    expect(detail.changes).toMatchObject([
      {
        before: null,
        changedBy: null,
        after: { status: "draft", source: "gateway" },
      },
    ]);
  });

  it("leaves a model it already has alone, whatever its record says now", async () => {
    await catalog.updateCatalogModel({
      id: "openai/gpt-new",
      name: "GPT New",
      description: "Described by staff.",
      inputModalities: ["text"],
      outputModalities: ["text"],
      releasedOn: null,
      priceUnit: "tokens",
      staffId: "staff",
    });

    // listed again, and under another case: the pair already serves a model
    expect(
      await catalog.syncDraftsFromGateway([
        listed("gpt-new"),
        listed("GPT-PLAIN"),
      ]),
    ).toEqual({ created: 0 });
    const detail = await catalog.getCatalogModel("openai/gpt-new");
    expect(detail).toMatchObject({
      name: "GPT New",
      description: "Described by staff.",
    });
  });

  it("records each edit with before, after and who made it, in an append-only history", async () => {
    const { before, after } = await catalog.updateCatalogModel({
      id: "openai/gpt-plain",
      name: "GPT Plain",
      description: "A plain model.",
      inputModalities: ["text", "file"],
      outputModalities: ["text"],
      releasedOn: "2026-11-01",
      priceUnit: "tokens",
      staffId: "staff",
    });

    expect(before).toMatchObject({
      name: "gpt-plain",
      description: "",
      releasedOn: null,
    });
    expect(after).toMatchObject({
      name: "GPT Plain",
      description: "A plain model.",
      inputModalities: ["text", "file"],
      releasedOn: "2026-11-01",
      status: "draft",
    });
    const detail = await catalog.getCatalogModel("openai/gpt-plain");
    expect(detail.changes[0]).toMatchObject({
      before,
      after,
      changedBy: "staff",
      changedByEmail: "staff@example.com",
    });
    await expect(sql`delete from catalog_model_change`).rejects.toThrow(
      /append-only/,
    );
    await expect(
      sql`update catalog_model_change set changed_by = 'someone'`,
    ).rejects.toThrow(/append-only/);
  });

  it("publishes and hides, and only a published model is offered", async () => {
    await catalog.setCatalogModelStatus({
      id: "openai/gpt-plain",
      status: "published",
      staffId: "staff",
    });

    let published = await catalog.getPublishedByPair();
    expect(published.get("openai", "gpt-plain")).toMatchObject({
      name: "GPT Plain",
    });
    // looked up without case, as prices are
    expect(published.get("openai", "GPT-Plain")).toBeDefined();
    expect(published.get("openai", "gpt-new")).toBeUndefined();

    const { before, after } = await catalog.setCatalogModelStatus({
      id: "openai/gpt-plain",
      status: "hidden",
      staffId: "staff",
    });
    expect([before.status, after.status]).toEqual(["published", "hidden"]);
    published = await catalog.getPublishedByPair();
    expect(published.get("openai", "gpt-plain")).toBeUndefined();
    // drafts first, then the rest
    expect(
      (await catalog.listCatalogModels()).map((model) => model.status),
    ).toEqual(["draft", "hidden"]);
    expect(await catalog.listCatalogModels("hidden")).toHaveLength(1);
  });

  it("answers 404 for a model it does not have", async () => {
    await expect(
      catalog.getCatalogModel("openai/nothing"),
    ).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      catalog.setCatalogModelStatus({
        id: "openai/nothing",
        status: "published",
        staffId: "staff",
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("refuses in the database what the API would refuse", async () => {
    const refused = [
      sql`insert into catalog_model (id, name) values ('no-slash', 'x')`,
      sql`insert into catalog_model (id, name) values ('openai/has space', 'x')`,
      sql`insert into catalog_model (id, name) values ('openai/x', '')`,
      sql`insert into catalog_model (id, name, status) values ('openai/x', 'x', 'live')`,
      sql`insert into catalog_model (id, name, price_unit) values ('openai/x', 'x', 'requests')`,
      sql`insert into catalog_model (id, name, input_modalities) values ('openai/x', 'x', array['smell'])`,
      sql`insert into catalog_model (id, name, output_modalities) values ('openai/x', 'x', array[]::text[])`,
      // one pair serves one model
      sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values ('openai/gpt-new', 'openai', 'gpt-plain')`,
    ];
    for (const statement of refused) {
      await expect(statement).rejects.toThrow(/catalog_model/);
    }
  });

  it("publishes or hides several models at once, all or none, recording each that changed", async () => {
    await sql`insert into catalog_model (id, name, status) values
      ('acme/bulk-a', 'A', 'draft'), ('acme/bulk-b', 'B', 'published'), ('acme/bulk-c', 'C', 'draft')`;
    const result = await catalog.setCatalogModelsStatus({
      ids: ["acme/bulk-a", "acme/bulk-b", "acme/bulk-c"],
      status: "published",
      staffId: "staff",
    });
    // B was already published: left alone
    expect(result.changed.sort()).toEqual(["acme/bulk-a", "acme/bulk-c"]);
    expect(result.before).toEqual({
      "acme/bulk-a": "draft",
      "acme/bulk-c": "draft",
    });
    const history =
      await sql`select model_id, before, after from catalog_model_change
      where model_id like 'acme/bulk-%' order by model_id`;
    expect(history).toEqual([
      {
        model_id: "acme/bulk-a",
        before: { status: "draft" },
        after: { status: "published" },
      },
      {
        model_id: "acme/bulk-c",
        before: { status: "draft" },
        after: { status: "published" },
      },
    ]);
    // one unknown id: nothing changes
    await expect(
      catalog.setCatalogModelsStatus({
        ids: ["acme/bulk-a", "acme/nope"],
        status: "hidden",
        staffId: "staff",
      }),
    ).rejects.toMatchObject({ status: 404 });
    const [a] =
      await sql`select status from catalog_model where id = 'acme/bulk-a'`;
    expect(a?.status).toBe("published");
  });

  it("offers a model free only when its provider charges nothing for it, and takes the mark off when it starts charging", async () => {
    await sql`insert into catalog_model (id, name, status) values ('acme/gift', 'Gift', 'published'), ('acme/paid', 'Paid', 'published')`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values
      ('acme/gift', 'acme', 'gift'), ('acme/paid', 'acme', 'paid')`;
    let giftCost = 0;
    const gateway = {
      listDatasheetEntries: async () => [
        {
          provider: "acme",
          model: "gift",
          mode: "chat",
          isCustom: false,
          upstream: {
            input_cost_per_token: giftCost,
            output_cost_per_token: 0,
          },
          effective: null,
        },
        {
          provider: "acme",
          model: "paid",
          mode: "chat",
          isCustom: false,
          upstream: {
            input_cost_per_token: 0.000001,
            output_cost_per_token: 0.000002,
          },
          effective: null,
        },
      ],
    } as unknown as import("@workspace/gateway-client/server").GatewayClient;
    const fields = {
      name: "x",
      description: "",
      inputModalities: ["text" as const],
      outputModalities: ["text" as const],
      releasedOn: null,
      priceUnit: "tokens" as const,
    };

    await expect(
      catalog.updateCatalogModel({
        id: "acme/paid",
        ...fields,
        isFree: true,
        staffId: "staff",
        gateway,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "admin:catalog.models.error.providerCharges",
    });
    await catalog.updateCatalogModel({
      id: "acme/gift",
      ...fields,
      isFree: true,
      staffId: "staff",
      gateway,
    });
    const [gift] =
      await sql`select is_free from catalog_model where id = 'acme/gift'`;
    expect(gift?.is_free).toBe(true);

    const { unmarkModelsNoLongerFree } = await import("../free");
    expect(await unmarkModelsNoLongerFree(gateway)).toEqual({ unmarked: [] });
    // a datasheet without the model's row (not synced yet) is not a price: the mark stays
    const empty = {
      listDatasheetEntries: async () => [],
    } as unknown as typeof gateway;
    expect(await unmarkModelsNoLongerFree(empty)).toEqual({ unmarked: [] });
    giftCost = 0.0000001;
    expect(await unmarkModelsNoLongerFree(gateway)).toEqual({
      unmarked: ["acme/gift"],
    });
    const [after] =
      await sql`select is_free from catalog_model where id = 'acme/gift'`;
    expect(after?.is_free).toBe(false);
  });

  it("keeps modalities as the providers say, unless staff set them by hand", async () => {
    await sql`insert into catalog_model (id, name, status) values ('acme/eyes', 'Eyes', 'published')`;
    await sql`insert into catalog_model_endpoint (model_id, provider, provider_model) values
      ('acme/eyes', 'acme', 'eyes'), ('acme/eyes', 'other', 'eyes')`;

    // every provider that serves it together, in the catalog's order
    expect(
      await catalog.syncModalitiesFromGateway(listedEyes(["text", "image"])),
    ).toEqual({ updated: 1 });
    const [synced] =
      await sql`select input_modalities, modalities_by_staff from catalog_model where id = 'acme/eyes'`;
    expect(synced).toEqual({
      input_modalities: ["text", "image", "audio"],
      modalities_by_staff: false,
    });
    expect(
      await catalog.syncModalitiesFromGateway(listedEyes(["text", "image"])),
    ).toEqual({ updated: 0 });

    // staff set them by hand: the sync leaves them
    const fields = {
      name: "Eyes",
      description: "",
      outputModalities: ["text" as const],
      releasedOn: null,
      priceUnit: "tokens" as const,
    };
    await catalog.updateCatalogModel({
      id: "acme/eyes",
      ...fields,
      inputModalities: ["text"],
      staffId: "staff",
    });
    await catalog.syncModalitiesFromGateway(
      listedEyes(["text", "image", "video"]),
    );
    const [kept] =
      await sql`select input_modalities, modalities_by_staff from catalog_model where id = 'acme/eyes'`;
    expect(kept).toEqual({
      input_modalities: ["text"],
      modalities_by_staff: true,
    });

    // and hand them back to the providers
    const gateway = {
      listModels: async () => listedEyes(["text", "video"]),
    } as unknown as import("@workspace/gateway-client/server").GatewayClient;
    await catalog.updateCatalogModel({
      id: "acme/eyes",
      ...fields,
      inputModalities: ["text"],
      modalitiesFromProvider: true,
      staffId: "staff",
      gateway,
    });
    const [back] =
      await sql`select input_modalities, modalities_by_staff from catalog_model where id = 'acme/eyes'`;
    expect(back).toEqual({
      input_modalities: ["text", "audio", "video"],
      modalities_by_staff: false,
    });
  });

  it("schedules a retirement with a published replacement, recorded, and clears both together (CAT-15)", async () => {
    await sql`insert into catalog_model (id, name, status) values
      ('openai/retire-me', 'Retire me', 'published'), ('openai/move-here', 'Move here', 'published'),
      ('openai/still-draft', 'Still draft', 'draft')`;
    const fields = {
      id: "openai/retire-me",
      name: "Retire me",
      description: "",
      inputModalities: ["text" as const],
      outputModalities: ["text" as const],
      releasedOn: null,
      priceUnit: "tokens" as const,
      staffId: "staff",
    };
    // a replacement must be published, another model, and needs a date
    for (const refused of [
      { retiresOn: "2099-03-01", replacementModelId: "openai/still-draft" },
      { retiresOn: "2099-03-01", replacementModelId: "openai/retire-me" },
      { retiresOn: "2099-03-01", replacementModelId: "openai/nowhere" },
    ]) {
      await expect(
        catalog.updateCatalogModel({ ...fields, ...refused }),
      ).rejects.toMatchObject({ status: 422 });
    }
    const { before, after } = await catalog.updateCatalogModel({
      ...fields,
      retiresOn: "2099-03-01",
      replacementModelId: "openai/move-here",
    });
    expect(before).toMatchObject({ retiresOn: null, replacementModelId: null });
    expect(after).toMatchObject({
      retiresOn: "2099-03-01",
      replacementModelId: "openai/move-here",
    });
    // an edit that says nothing about it leaves it
    expect(
      (await catalog.updateCatalogModel({ ...fields, name: "Renamed" })).after,
    ).toMatchObject({ retiresOn: "2099-03-01", name: "Renamed" });
    // taking the date away takes the replacement too
    expect(
      (await catalog.updateCatalogModel({ ...fields, retiresOn: null })).after,
    ).toMatchObject({ retiresOn: null, replacementModelId: null });
  });

  it("takes a provider the gateway no longer has off the catalog: its drafts go, a published model with no provider left is hidden", async () => {
    await catalog.syncDraftsFromGateway([
      { ...listed("kev"), provider: "ollama" },
      { ...listed("kev-small"), provider: "ollama" },
      { ...listed("shared"), provider: "ollama" },
      { ...listed("shared"), provider: "deepinfra" },
      { ...listed("served"), provider: "ollama" },
    ] as GatewayModel[]);
    // one model served by two providers, one published model served only by the one going
    await catalog.attachCatalogEndpoint({
      modelId: "deepinfra/shared",
      provider: "ollama",
      providerModel: "shared",
      staffId: "staff",
    });
    await catalog.setCatalogModelStatus({
      id: "ollama/served",
      status: "published",
      staffId: "staff",
    });

    // a gateway that lists no provider could not say: nothing is released
    expect(await catalog.releaseRemovedProviders([])).toEqual({
      providers: [],
    });

    expect(
      await catalog.releaseRemovedProviders([
        "openai",
        "deepinfra",
        "acme",
        "other",
      ]),
    ).toEqual({ providers: ["ollama"] });

    const ids = (await catalog.listCatalogModels()).map((model) => [
      model.id,
      model.status,
      model.endpoints.map((e) => e.provider),
    ]);
    // the drafts that only it served are gone
    expect(ids.find(([id]) => id === "ollama/kev")).toBeUndefined();
    expect(ids.find(([id]) => id === "ollama/kev-small")).toBeUndefined();
    // the shared model keeps its other provider
    expect(ids).toContainEqual(["deepinfra/shared", "draft", ["deepinfra"]]);
    // the published one is hidden, with why in its history
    expect(ids).toContainEqual(["ollama/served", "hidden", []]);
    const served = await catalog.getCatalogModel("ollama/served");
    expect(served.changes[0]).toMatchObject({
      changedBy: null,
      after: { status: "hidden", reason: "no endpoint left" },
    });
    // nothing named ollama is left to attach elsewhere
    expect(
      (await catalog.listCatalogModels())
        .flatMap((m) => m.endpoints)
        .filter((e) => e.provider === "ollama"),
    ).toEqual([]);
    // run again: nothing more to do
    expect(
      await catalog.releaseRemovedProviders([
        "openai",
        "deepinfra",
        "acme",
        "other",
      ]),
    ).toEqual({ providers: [] });
  });
});
