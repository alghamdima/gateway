import { Hono } from "hono";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { validate } from "../../middleware";
import {
  createProviderAccountSchema,
  defineProviderModelSchema,
  removeProviderModelDefinitionSchema,
  createProviderKeySchema,
  providerKeyIdSchema,
  providerNameSchema,
  saveProviderProfileSchema,
  setProviderLogoSchema,
  setProviderTermsSchema,
  updateProviderKeySchema,
} from "../../schema";
import { applyPendingAccess } from "../access-policies/sync";
import { applyPendingPolicies } from "../data-policy/policy";
import {
  createProviderAccount,
  createProviderKey,
  deleteProviderAccount,
  deleteProviderKey,
  listProviderAccounts,
  refreshProviderModels,
  syncProviderPrices,
  updateProviderKey,
} from "./accounts";
import { getProviderKinds } from "./kinds";
import { listProviderLimits } from "./limits";
import {
  defineProviderModel,
  listProviderModels,
  removeProviderModelDefinition,
} from "./model-definitions";
import {
  getProviderProfile,
  listProviderProfiles,
  removeProviderLogo,
  saveProviderProfile,
  setProviderLogo,
} from "./profile";
import { listProviderReadiness } from "./readiness";
import {
  getProviderCatalog,
  removeProviderTerms,
  setProviderTerms,
} from "./terms";

import type { AuditChange } from "../admin/access-middleware";
import type { User } from "@workspace/auth";

const keyParamSchema = z.object({ keyId: providerKeyIdSchema });
const accountParamSchema = z.object({ provider: providerNameSchema });
const accountKeyParamSchema = accountParamSchema.extend({
  keyId: providerKeyIdSchema,
});

/**
 * A change of terms, or of the providers and keys themselves, changes what
 * data policies and access policies allow: push them now. The counts are the
 * organizations and the workspaces whose keys could not be updated; they stay
 * marked as not applied and the scheduled job retries them.
 */
const pushPolicies = async () => ({
  unappliedPolicies: (await applyPendingPolicies()).failed.length,
  unappliedAccessPolicies: (await applyPendingAccess()).failed.length,
});

/** Mounted under /api/admin, behind enforceAdmin. */
export const providersRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange; auditTargetId?: string };
}>()
  .get("/", async (c) => c.json(await getProviderCatalog()))
  // a provider's profile and logo as the catalog shows them (SPEC C10)
  .get("/profiles", async (c) => c.json(await listProviderProfiles()))
  .get(
    "/profiles/:provider",
    validate("param", accountParamSchema),
    async (c) =>
      c.json(await getProviderProfile(c.req.valid("param").provider)),
  )
  .put(
    "/profiles/:provider",
    validate("param", accountParamSchema),
    validate("json", saveProviderProfileSchema),
    async (c) => {
      const change = await saveProviderProfile({
        id: c.req.valid("param").provider,
        staffId: c.var.user.id,
        ...c.req.valid("json"),
      });
      c.set("auditChange", change);
      return c.json(change.after);
    },
  )
  .put(
    "/profiles/:provider/logo",
    validate("param", accountParamSchema),
    validate("json", setProviderLogoSchema),
    async (c) => {
      const change = await setProviderLogo({
        id: c.req.valid("param").provider,
        staffId: c.var.user.id,
        data: c.req.valid("json").data,
      });
      c.set("auditChange", change);
      return c.json(change.after);
    },
  )
  .delete(
    "/profiles/:provider/logo",
    validate("param", accountParamSchema),
    async (c) => {
      const change = await removeProviderLogo({
        id: c.req.valid("param").provider,
        staffId: c.var.user.id,
      });
      c.set("auditChange", change);
      return c.json(change.after);
    },
  )
  .post("/price-sync", async (c) => {
    await syncProviderPrices();
    return c.json({ isSynced: true });
  })
  // what each provider still needs before its models can be served (ADR 0021)
  .get("/readiness", async (c) => c.json(await listProviderReadiness()))
  // what each provider the gateway supports needs from a key (ADR 0021)
  .get("/kinds", async (c) => c.json(await getProviderKinds()))
  // what each provider says of our account's rate limits, and the refusals each key met (ADR 0023)
  .get("/limits", async (c) => c.json(await listProviderLimits()))
  // the providers themselves and their keys, which live in the gateway
  .get("/accounts", async (c) => c.json(await listProviderAccounts()))
  .post(
    "/accounts",
    validate("json", createProviderAccountSchema),
    async (c) => {
      const input = c.req.valid("json");
      await createProviderAccount(input);
      // the path does not name what was made: the audit entry is about this provider
      c.set("auditTargetId", input.name);
      return c.json({ isCreated: true, ...(await pushPolicies()) });
    },
  )
  .delete(
    "/accounts/:provider",
    validate("param", accountParamSchema),
    async (c) => {
      const removed = await deleteProviderAccount(
        c.req.valid("param").provider,
        c.var.user.id,
      );
      c.set("auditChange", { before: removed, after: null });
      return c.json({ isDeleted: true, ...(await pushPolicies()) });
    },
  )
  .post(
    "/accounts/:provider/refresh-models",
    validate("param", accountParamSchema),
    async (c) => {
      await refreshProviderModels(c.req.valid("param").provider);
      return c.json({ isRefreshed: true });
    },
  )
  // a provider's models, and the definitions of those the datasheet does not know
  .get(
    "/accounts/:provider/models",
    validate("param", accountParamSchema),
    async (c) =>
      c.json(await listProviderModels(c.req.valid("param").provider)),
  )
  .put(
    "/accounts/:provider/models",
    validate("param", accountParamSchema),
    validate("json", defineProviderModelSchema),
    async (c) => {
      const { audit } = await defineProviderModel(
        c.req.valid("param").provider,
        c.req.valid("json"),
      );
      c.set("auditChange", audit);
      return c.json({ isDefined: true });
    },
  )
  .post(
    "/accounts/:provider/models/remove",
    validate("param", accountParamSchema),
    validate("json", removeProviderModelDefinitionSchema),
    async (c) => {
      const { audit } = await removeProviderModelDefinition(
        c.req.valid("param").provider,
        c.req.valid("json").model,
      );
      c.set("auditChange", audit);
      return c.json({ isRemoved: true });
    },
  )
  .post(
    "/accounts/:provider/keys",
    validate("param", accountParamSchema),
    validate("json", createProviderKeySchema),
    async (c) => {
      const { key, audit } = await createProviderKey(
        c.req.valid("param").provider,
        c.req.valid("json"),
      );
      c.set("auditChange", audit);
      return c.json({ ...key, ...(await pushPolicies()) });
    },
  )
  .put(
    "/accounts/:provider/keys/:keyId",
    validate("param", accountKeyParamSchema),
    validate("json", updateProviderKeySchema),
    async (c) => {
      const { provider, keyId } = c.req.valid("param");
      const { key, audit } = await updateProviderKey(
        provider,
        keyId,
        c.req.valid("json"),
      );
      c.set("auditChange", audit);
      return c.json(key);
    },
  )
  .delete(
    "/accounts/:provider/keys/:keyId",
    validate("param", accountKeyParamSchema),
    async (c) => {
      const { provider, keyId } = c.req.valid("param");
      await deleteProviderKey(provider, keyId, c.var.user.id);
      return c.json({ isDeleted: true, ...(await pushPolicies()) });
    },
  )
  .put(
    "/:keyId/terms",
    validate("param", keyParamSchema),
    validate("json", setProviderTermsSchema),
    async (c) => {
      const terms = await setProviderTerms({
        ...c.req.valid("param"),
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      return c.json({ ...terms, ...(await pushPolicies()) });
    },
  )
  .delete("/:keyId/terms", validate("param", keyParamSchema), async (c) => {
    const isRemoved = await removeProviderTerms(
      c.req.valid("param").keyId,
      c.var.user.id,
    );
    if (!isRemoved) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.notFound",
      });
    }
    return c.json({ isRemoved, ...(await pushPolicies()) });
  });
