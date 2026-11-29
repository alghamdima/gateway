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
import { catalogQuerySchema } from "../../schema";
import { listCatalog, listPins, pinModel, unpinModel } from "./list";
import { getModelPage } from "./model-page";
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
