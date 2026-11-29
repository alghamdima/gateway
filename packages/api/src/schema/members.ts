import * as z from "zod";

import {
  MAX_MEMBER_BUDGET_MICRO_SAR,
  MEMBER_BUDGET_WINDOWS,
} from "@workspace/db/schema";
import { MICRO_SAR_PER_HALALA } from "@workspace/shared/utils";

export { MEMBER_BUDGET_WINDOWS };

/** A budget on a member (SPEC C2): one window, a whole number of halalas. */
export const memberBudgetSchema = z.object({
  window: z.enum(MEMBER_BUDGET_WINDOWS),
  limitMicroSar: z
    .number()
    .int()
    .min(MICRO_SAR_PER_HALALA)
    .max(MAX_MEMBER_BUDGET_MICRO_SAR)
    .refine((value) => value % MICRO_SAR_PER_HALALA === 0, {
      message: "A budget is a whole number of halalas",
    }),
});

export const removeMemberBudgetSchema = z.object({
  window: z.enum(MEMBER_BUDGET_WINDOWS),
});

/** The members page's spend window (owner, 2026-11-29): 30 days by default. */
export const MEMBER_SPEND_PERIODS = ["7", "30", "90", "all"] as const;

/** A member's usage chart: 7, 30 or 90 days. */
export const MEMBER_PROFILE_DAYS = ["7", "30", "90"] as const;
export const memberProfileQuerySchema = z.object({
  days: z.enum(MEMBER_PROFILE_DAYS).default("30"),
});
