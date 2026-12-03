import { Hono } from "hono";

import { logger } from "@workspace/shared/logger";

import { validate } from "../../middleware";
import {
  changeCatalogAppSchema,
  getCatalogModelQuerySchema,
  listCatalogModelsQuerySchema,
  setCatalogModelStatusSchema,
  setCatalogModelsStatusSchema,
  attachCatalogEndpointSchema,
  setEndpointImageTokensSchema,
  setEndpointSpeechFiguresSchema,
  setEndpointTranscriptionFiguresSchema,
  setEndpointVideoOptionsSchema,
  catalogEndpointSchema,
  updateCatalogModelSchema,
  updateCatalogSettingsSchema,
} from "../../schema";
import { applyPendingAccess } from "../access-policies/sync";
import { changeCatalogApp, listCatalogApps } from "./apps";
import {
  getCatalogModel,
  listCatalogModels,
  setCatalogModelStatus,
  setCatalogModelsStatus,
  attachCatalogEndpoint,
  detachCatalogEndpoint,
  setEndpointImageTokens,
  setEndpointSpeechFigures,
  setEndpointTranscriptionFigures,
  setEndpointVideoOptions,
  updateCatalogModel,
} from "./models";
import { whatModelNeeds } from "./offer";
import {
  getCatalogSettings,
  getCatalogSettingsChanges,
  updateCatalogSettings,
} from "./settings";

import type { AuditChange } from "../admin/access-middleware";
import type { User } from "@workspace/auth";

/**
 * A provider's model now serves another catalog model, which changes the keys
 * under an access policy that names either: push them now. Staff's change
 * stands either way; the answer says how many workspaces could not be pushed
 * (their keys may still reach a detached endpoint until the scheduled job
 * retries, within minutes).
 */
const pushAccessPolicies = async () => ({
  unappliedAccessPolicies: (await applyPendingAccess()).failed.length,
});

/**
 * The catalog settings (CAT-11), mounted under /api/admin/catalog-settings
 * behind enforceAdmin; access rules in admin/access.ts (pricing: read, update,
 * as the other values staff set about what customers are shown). Each change
 * sets auditChange, so the audit log keeps before and after.
 */
export const catalogSettingsAdminRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange };
}>()
  .get("/", async (c) => c.json(await getCatalogSettings()))
  .get("/changes", async (c) => c.json(await getCatalogSettingsChanges()))
  .put("/", validate("json", updateCatalogSettingsSchema), async (c) => {
    const { settings, before, after } = await updateCatalogSettings({
      ...c.req.valid("json"),
      staffId: c.var.user.id,
    });
    c.set("auditChange", { before, after });
    return c.json(settings);
  });

/**
 * The catalog's model records (SPEC B1), mounted under /api/admin/catalog/models
 * behind enforceAdmin; access rules in admin/access.ts (pricing: read, update).
 * A model id carries a slash, so it travels in the query or the body, never in
 * the path. Each change sets auditChange, so the audit log keeps before and after.
 */
export const catalogModelsAdminRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange };
}>()
  .get("/", validate("query", listCatalogModelsQuerySchema), async (c) =>
    c.json(await listCatalogModels(c.req.valid("query").status)),
  )
  // with what the model still needs before it can be offered, as the public lists decide it
  .get("/detail", validate("query", getCatalogModelQuerySchema), async (c) => {
    const model = await getCatalogModel(c.req.valid("query").id);
    return c.json({
      ...model,
      // the gateway is asked what it serves: when it cannot answer, the record still opens
      missing: await whatModelNeeds(model, model.endpoints).catch(
        (error: unknown) => {
          logger.error(error, "catalog: what the model needs is not known");
          return [];
        },
      ),
    });
  })
  .patch("/", validate("json", updateCatalogModelSchema), async (c) => {
    const { model, before, after } = await updateCatalogModel({
      ...c.req.valid("json"),
      staffId: c.var.user.id,
    });
    c.set("auditChange", { before, after });
    return c.json(model);
  })
  // one model served by several providers (SPEC C10)
  .post(
    "/endpoints/attach",
    validate("json", attachCatalogEndpointSchema),
    async (c) => {
      const { before, after, ...result } = await attachCatalogEndpoint({
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", { before, after });
      return c.json({ ...result, ...(await pushAccessPolicies()) });
    },
  )
  .post(
    "/endpoints/detach",
    validate("json", catalogEndpointSchema),
    async (c) => {
      const { before, after, ...result } = await detachCatalogEndpoint({
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", { before, after });
      return c.json({ ...result, ...(await pushAccessPolicies()) });
    },
  )
  // the most tokens of one image, for an image model priced by tokens (C8)
  .post(
    "/endpoints/image-tokens",
    validate("json", setEndpointImageTokensSchema),
    async (c) => {
      const { before, after, ...result } = await setEndpointImageTokens({
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", { before, after });
      return c.json(result);
    },
  )
  // the most output audio per 1,000 characters, for a speech model priced by its output (C8)
  .post(
    "/endpoints/speech-figures",
    validate("json", setEndpointSpeechFiguresSchema),
    async (c) => {
      const { before, after, ...result } = await setEndpointSpeechFigures({
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", { before, after });
      return c.json(result);
    },
  )
  // the most tokens a minute of audio makes, for a transcription model priced by tokens (C8)
  .post(
    "/endpoints/transcription-figures",
    validate("json", setEndpointTranscriptionFiguresSchema),
    async (c) => {
      const { before, after, ...result } =
        await setEndpointTranscriptionFigures({
          ...c.req.valid("json"),
          staffId: c.var.user.id,
        });
      c.set("auditChange", { before, after });
      return c.json(result);
    },
  )
  // the durations and sizes a video model's videos are made in (C8)
  .post(
    "/endpoints/video-options",
    validate("json", setEndpointVideoOptionsSchema),
    async (c) => {
      const { before, after, ...result } = await setEndpointVideoOptions({
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", { before, after });
      return c.json(result);
    },
  )
  .post(
    "/status-bulk",
    validate("json", setCatalogModelsStatusSchema),
    async (c) => {
      const { changed, before, after } = await setCatalogModelsStatus({
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", { before, after });
      return c.json({ changed });
    },
  )
  .post("/status", validate("json", setCatalogModelStatusSchema), async (c) => {
    const { model, before, after } = await setCatalogModelStatus({
      ...c.req.valid("json"),
      staffId: c.var.user.id,
    });
    c.set("auditChange", { before, after });
    return c.json(model);
  });

/**
 * The apps that call models (stage 8), mounted under /api/admin/catalog/apps
 * behind enforceAdmin; access rules in admin/access.ts (pricing: read, update,
 * as the other values staff set about what customers are shown). An app's
 * origin travels in the body. Each change sets auditChange, so the audit log
 * keeps before and after.
 */
export const catalogAppsAdminRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange };
}>()
  .get("/", async (c) => c.json(await listCatalogApps()))
  .patch("/", validate("json", changeCatalogAppSchema), async (c) => {
    const { app, before, after } = await changeCatalogApp({
      ...c.req.valid("json"),
      staffId: c.var.user.id,
    });
    c.set("auditChange", { before, after });
    return c.json(app);
  });
