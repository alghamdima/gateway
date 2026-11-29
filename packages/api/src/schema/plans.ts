import * as z from "zod";

import {
  MAX_PLAN_DESCRIPTION_LENGTH,
  MAX_PLAN_NAME_LENGTH,
  MAX_PLAN_NOTE_LENGTH,
  PLAN_FEATURES,
  PLAN_IDS,
} from "@workspace/db/schema";

export { PLAN_FEATURES, PLAN_IDS };

export const planIdSchema = z.enum(PLAN_IDS);

/** A plan's contents as staff edit them (SPEC B3): every feature named, on or off. */
export const updatePlanSchema = z.object({
  name: z.string().trim().min(1).max(MAX_PLAN_NAME_LENGTH),
  description: z.string().trim().max(MAX_PLAN_DESCRIPTION_LENGTH),
  features: z.object(
    Object.fromEntries(
      PLAN_FEATURES.map((feature) => [feature, z.boolean()]),
    ) as {
      [K in (typeof PLAN_FEATURES)[number]]: z.ZodBoolean;
    },
  ),
});

export const setStartingPlanSchema = z.object({ planId: planIdSchema });

export const setAccountPlanSchema = z.object({
  planId: planIdSchema,
  note: z.string().trim().max(MAX_PLAN_NOTE_LENGTH),
});
