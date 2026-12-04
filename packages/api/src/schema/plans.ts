import * as z from "zod";

import {
  MAX_ENTERPRISE_NOTES_LENGTH,
  MAX_ENTERPRISE_TERM_LENGTH,
  MAX_PLAN_DESCRIPTION_LENGTH,
  MAX_PLAN_NAME_LENGTH,
  MAX_PLAN_NOTE_LENGTH,
  MAX_PLAN_WORKSPACES,
  MAX_TOPUP_FEE_BPS,
  MAX_TOPUP_FEE_MIN_MICRO_SAR,
  PLAN_FEATURES,
  PLAN_IDS,
} from "@workspace/db/schema";

import { rateLimitsSchema } from "./admin";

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
  /** The plan's top-up fee (PLANS-02); null uses the platform default. */
  topupFeeBps: z.number().int().min(0).max(MAX_TOPUP_FEE_BPS).nullable(),
  topupFeeMinMicroSar: z
    .number()
    .int()
    .min(0)
    .max(MAX_TOPUP_FEE_MIN_MICRO_SAR)
    .nullable(),
  /** How many workspaces an account may have, Default included (PLANS-04); null: no limit. */
  maxWorkspaces: z.number().int().min(1).max(MAX_PLAN_WORKSPACES).nullable(),
  /** What an account on the plan may send (ADR 0022); each null is no limit of that kind. */
  ...rateLimitsSchema.shape,
});

export const setStartingPlanSchema = z.object({ planId: planIdSchema });

/** The plan an account chooses itself (SPEC C3); the module refuses Enterprise. */
export const changeOwnPlanSchema = z.object({ planId: planIdSchema });

export const setAccountPlanSchema = z.object({
  planId: planIdSchema,
  note: z.string().trim().max(MAX_PLAN_NOTE_LENGTH),
});

/** An Enterprise account's terms as agreed (SPEC C3, PLANS-08). */
export const enterpriseTermsSchema = z.object({
  paymentTerms: z.string().trim().max(MAX_ENTERPRISE_TERM_LENGTH),
  supportContact: z.string().trim().max(MAX_ENTERPRISE_TERM_LENGTH),
  serviceLevel: z.string().trim().max(MAX_ENTERPRISE_TERM_LENGTH),
  notes: z.string().trim().max(MAX_ENTERPRISE_NOTES_LENGTH),
});
