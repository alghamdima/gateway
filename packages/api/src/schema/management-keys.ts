import * as z from "zod";

import {
  API_KEY_LIMIT_RESETS,
  MANAGEMENT_KEY_ACCESS,
  MAX_KEY_LIMIT_MICRO_SAR,
  MAX_MANAGEMENT_KEY_NAME_LENGTH,
} from "@workspace/db/schema";

import { KEY_EXPIRY_CHOICES } from "./keys";

export { MANAGEMENT_KEY_ACCESS } from "@workspace/db/schema";
export type { ManagementKeyAccess } from "@workspace/db/schema";

/** The dashboard's form for a management key (KEYS-07). Access and expiry are fixed once made. */
export const createManagementKeySchema = z.object({
  name: z.string().trim().min(1).max(MAX_MANAGEMENT_KEY_NAME_LENGTH),
  access: z.enum(MANAGEMENT_KEY_ACCESS),
  expiry: z.enum(KEY_EXPIRY_CHOICES),
  /** Omitted: the whole organization. Else only this workspace's keys. */
  workspaceId: z.string().min(1).max(64).optional(),
});

/** Only disabling or enabling it: its name, access, scope and expiry stay as made. */
export const updateManagementKeySchema = z.object({
  disabled: z.boolean(),
});

/** SAR, as every public answer (ADR 0017); at most the ceiling of a key's limit. */
const sarLimitSchema = z
  .number()
  .positive()
  .max(MAX_KEY_LIMIT_MICRO_SAR / 1_000_000)
  // stored in micro-SAR: what rounds to none is no limit at all
  .refine((sar) => Math.round(sar * 1_000_000) >= 1, {
    message: "A limit is at least 0.000001 SAR",
  });

/**
 * POST /api/v1/keys, as OpenRouter's (its field names), with the money in SAR.
 * `expires_at` omitted: the platform's default expiry; null: none, when the
 * platform's maximum lifetime allows it.
 */
export const createKeyThroughApiSchema = z.object({
  name: z.string().trim().min(1).max(100),
  limit: sarLimitSchema.nullable().optional(),
  limit_reset: z.enum(API_KEY_LIMIT_RESETS).nullable().optional(),
  expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  workspace_id: z.string().min(1).max(64).optional(),
  /**
   * The member the key is for. Omitted: the member who made the management key, as
   * OpenRouter's. null: the organization's own key, no member's.
   */
  creator_user_id: z.string().min(1).max(64).nullable().optional(),
});

/** PATCH /api/v1/keys/{hash}: as OpenRouter's; the expiry and the creator never change. */
export const updateKeyThroughApiSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    disabled: z.boolean().optional(),
    limit: sarLimitSchema.nullable().optional(),
    limit_reset: z.enum(API_KEY_LIMIT_RESETS).nullable().optional(),
    workspace_id: z.string().min(1).max(64).optional(),
  })
  .refine((input) => Object.values(input).some((v) => v !== undefined), {
    message: "No update fields provided",
  });

export type CreateManagementKeyInput = z.infer<
  typeof createManagementKeySchema
>;
