import * as z from "zod";

import {
  BUDGET_POLICY_RESET_INTERVALS,
  MAX_BUDGET_POLICY_MICRO_SAR,
  MAX_BUDGET_POLICY_NAME_LENGTH,
} from "@workspace/db/schema";
import { MICRO_SAR_PER_HALALA } from "@workspace/shared/utils";

export {
  BUDGET_POLICY_RESET_INTERVALS,
  MAX_BUDGET_POLICY_MICRO_SAR,
  MAX_BUDGET_POLICY_NAME_LENGTH,
};

/**
 * A budget policy (docs/platform/plans/governance-and-broadcast.md, stage 2):
 * what each member or key it covers may spend in a window, a whole number of
 * halalas in micro-SAR. Zero refuses every charged request; requests to free
 * models take no hold and are not counted against a budget. Who it is put on is an
 * access policy's subject (accessPolicySubjectSchema).
 */
export const budgetPolicySchema = z.object({
  name: z.string().trim().min(1).max(MAX_BUDGET_POLICY_NAME_LENGTH),
  limitMicroSar: z
    .number()
    .int()
    .min(0)
    .max(MAX_BUDGET_POLICY_MICRO_SAR)
    .refine((value) => value % MICRO_SAR_PER_HALALA === 0, {
      message: "A budget is a whole number of halalas",
    }),
  resetInterval: z.enum(BUDGET_POLICY_RESET_INTERVALS),
});

export type BudgetPolicyInput = z.infer<typeof budgetPolicySchema>;
