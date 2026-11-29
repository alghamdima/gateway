import { connection } from "next/server";
import { cache } from "react";

import { handle } from "@workspace/api/utils";
import { logger } from "@workspace/shared/logger";

import { api } from "~/lib/api/server";

import { DEFAULT_APPEARANCE } from "./appearance-values";

import type { InferResponseType } from "hono/client";

export {
  DEFAULT_APPEARANCE,
  FONT_STACKS,
  FONT_WORD_SPACING,
  RADIUS_VALUES,
} from "./appearance-values";

/**
 * How the product looks, as staff set it in the admin (owner, 2026-11-29):
 * the brand colour, font pair, corner radius, the mode a visitor starts in,
 * and the admin's own colour. Drawn on the server, so a page never flashes
 * another look before it settles.
 */
export type Appearance = InferResponseType<
  typeof api.site.appearance.$get,
  200
>;

/** Read once per request; the shipped look when it cannot be read, never a broken page. */
export const getAppearance = cache(async (): Promise<Appearance> => {
  await connection();
  try {
    return await handle(api.site.appearance.$get)();
  } catch (error) {
    logger.error(error);
    return DEFAULT_APPEARANCE;
  }
});
