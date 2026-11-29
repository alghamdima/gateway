import { Hono } from "hono";

import {
  GatewayError,
  GatewayNotConfiguredError,
} from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { getModelPage } from "./model-page";

/**
 * /api/catalog: the public model page's data (docs/platform/plans/model-page.md,
 * stage 2). No sign-in: the catalog is public, as OpenRouter's. A model id is
 * provider/name, so it is two path segments.
 */
export const catalogRouter = new Hono().get(
  "/models/:author/:slug",
  async (c) => {
    const id = `${c.req.param("author")}/${c.req.param("slug")}`;
    const page = await getModelPage(id).catch((error: unknown) => {
      if (
        error instanceof GatewayError ||
        error instanceof GatewayNotConfiguredError
      ) {
        throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
          code: "error.general",
        });
      }
      throw error;
    });
    if (!page) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.notFound",
      });
    }
    return c.json(page);
  },
);
