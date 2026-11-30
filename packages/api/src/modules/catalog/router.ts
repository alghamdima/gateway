import { Hono } from "hono";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import {
  GatewayError,
  GatewayNotConfiguredError,
} from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth, validate } from "../../middleware";
import { catalogProviderIdSchema, catalogQuerySchema } from "../../schema";
import { getProviderLogo } from "../providers";
import { listCatalog, listPins, pinModel, unpinModel } from "./list";
import { getModelPage } from "./model-page";
import { getProviderPage, listProviders } from "./providers";
import { queryCatalog } from "./query";

import type { User } from "@workspace/auth";

/**
 * /api/catalog: the public model page's data (docs/platform/plans/model-page.md,
 * stage 2). No sign-in: the catalog is public, as OpenRouter's. A model id is
 * provider/name, so it is two path segments.
 */
const unavailable = (error: unknown) => {
  if (
    error instanceof GatewayError ||
    error instanceof GatewayNotConfiguredError
  ) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "error.general",
    });
  }
  throw error;
};

const pinSchema = z.object({
  modelId: z
    .string()
    .min(3)
    .max(200)
    .regex(/^[^/]+\/.+$/),
});

export const catalogRouter = new Hono<{ Variables: { user: User } }>()
  // the catalog list (stage 9): searched, filtered and sorted here, with the
  // signed-in user's pins (CAT-06); signed out, pins are empty and "pinned" shows nothing
  .get("/models", validate("query", catalogQuerySchema), async (c) => {
    const [list, session] = await Promise.all([
      listCatalog().catch(unavailable),
      auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null),
    ]);
    const pins = session?.user ? await listPins(session.user.id) : [];
    return c.json({
      ...queryCatalog(list, c.req.valid("query"), pins),
      outputs: list.outputs,
      isTrafficPublic: list.isTrafficPublic,
      providers: [...new Set(list.models.flatMap((m) => m.providers))].sort(),
      authors: [...new Set(list.models.map((m) => m.author))].sort(),
      pins,
      isSignedIn: Boolean(session?.user),
    });
  })
  // the signed-in user's pins (CAT-06): a pin survives sign-out
  .get("/pins", enforceAuth, async (c) => c.json(await listPins(c.var.user.id)))
  .put("/pins", enforceAuth, validate("json", pinSchema), async (c) => {
    await pinModel(c.var.user.id, c.req.valid("json").modelId);
    return c.json({ isPinned: true });
  })
  .delete("/pins", enforceAuth, validate("json", pinSchema), async (c) => {
    await unpinModel(c.var.user.id, c.req.valid("json").modelId);
    return c.json({ isPinned: false });
  })
  // the providers (SPEC C10): those with a model on offer, and a page each
  .get("/providers", async (c) =>
    c.json(await listProviders().catch(unavailable)),
  )
  .get(
    "/providers/:id",
    validate("param", z.object({ id: catalogProviderIdSchema })),
    async (c) => {
      const page = await getProviderPage(c.req.valid("param").id).catch(
        unavailable,
      );
      if (!page) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.notFound",
        });
      }
      return c.json(page);
    },
  )
  // a logo is served as the bytes staff uploaded, with its type read from them, sandboxed so an
  // SVG opened on its own runs nothing; its URL carries its hash, so it may be cached for long
  .get(
    "/providers/:id/logo",
    validate("param", z.object({ id: catalogProviderIdSchema })),
    async (c) => {
      const logo = await getProviderLogo(c.req.valid("param").id);
      if (!logo) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.notFound",
        });
      }
      return c.body(new Uint8Array(logo.bytes), 200, {
        "Content-Type": logo.contentType,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "Cache-Control": "public, max-age=86400",
        ETag: `"${logo.hash}"`,
      });
    },
  )
  .get("/models/:author/:slug", async (c) => {
    const id = `${c.req.param("author")}/${c.req.param("slug")}`;
    const page = await getModelPage(id).catch(unavailable);
    if (!page) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.notFound",
      });
    }
    return c.json(page);
  });
