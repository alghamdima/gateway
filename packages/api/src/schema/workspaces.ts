import * as z from "zod";

import {
  MAX_WORKSPACE_BUDGET_MICRO_SAR,
  MAX_WORKSPACE_DESCRIPTION_LENGTH,
  MAX_WORKSPACE_NAME_LENGTH,
  MAX_WORKSPACE_SLUG_LENGTH,
  WORKSPACE_BUDGET_WINDOWS,
  WORKSPACE_SLUG_PATTERN,
} from "@workspace/db/schema";
import { MICRO_SAR_PER_HALALA } from "@workspace/shared/utils";

export {
  MAX_WORKSPACE_BUDGET_MICRO_SAR,
  MAX_WORKSPACE_DESCRIPTION_LENGTH,
  MAX_WORKSPACE_NAME_LENGTH,
  MAX_WORKSPACE_SLUG_LENGTH,
  WORKSPACE_BUDGET_WINDOWS,
  WORKSPACE_SLUG_PATTERN,
};

/** A workspace's name, slug and description (SPEC B2, ORG-14). */
export const workspaceFieldsSchema = z.object({
  name: z.string().trim().min(1).max(MAX_WORKSPACE_NAME_LENGTH),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(MAX_WORKSPACE_SLUG_LENGTH)
    .regex(new RegExp(WORKSPACE_SLUG_PATTERN)),
  description: z.string().trim().max(MAX_WORKSPACE_DESCRIPTION_LENGTH),
});

export type WorkspaceFieldsInput = z.infer<typeof workspaceFieldsSchema>;

export const workspaceMemberSchema = z.object({
  userId: z.string().min(1).max(64),
});

/** A budget for one window, in micro-SAR, whole halalas. */
export const workspaceBudgetSchema = z.object({
  window: z.enum(WORKSPACE_BUDGET_WINDOWS),
  limitMicroSar: z
    .number()
    .int()
    .min(MICRO_SAR_PER_HALALA)
    .max(MAX_WORKSPACE_BUDGET_MICRO_SAR)
    .refine((value) => value % MICRO_SAR_PER_HALALA === 0, {
      message: "A budget is a whole number of halalas",
    }),
});

export const moveKeySchema = z.object({
  workspaceId: z.string().min(1).max(64),
});
