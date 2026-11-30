import * as z from "zod";

import {
  MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR,
  MAX_NAMED_RECIPIENTS,
  MAX_NOTIFICATION_SHARES,
  MAX_RECENT_USE_DAYS,
} from "@workspace/db/schema";

export {
  BASIC_NOTIFICATION_ALERTS,
  NOTIFICATION_ALERTS,
} from "@workspace/db/schema";
export type { NotificationAlert } from "@workspace/db/schema";

/** micro-SAR in whole halalas, as every amount a person types. */
const halalas = (min: number) =>
  z
    .number()
    .int()
    .min(min)
    .max(MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR)
    .refine((value) => value % 10_000 === 0, "Whole halalas only");

const sharesSchema = z
  .array(z.number().int().min(1).max(100))
  .min(1)
  .max(MAX_NOTIFICATION_SHARES);

/** The staff's defaults (ADMIN-14). */
export const updateNotificationDefaultsSchema = z.object({
  lowBalanceThresholdMicroSar: halalas(10_000),
  lowBalanceRearmMarginMicroSar: halalas(0),
  recentUseDays: z.number().int().min(1).max(MAX_RECENT_USE_DAYS),
  sharesPercent: sharesSchema,
});

/** An account's low-balance alert (BILL-09): on or off, its amount, the one member it goes to. */
export const updateLowBalanceAlertSchema = z.object({
  isEnabled: z.boolean(),
  /** null: the staff's default amount. */
  thresholdMicroSar: halalas(10_000).nullable(),
  /** null: the owner. */
  recipientUserId: z.string().min(1).max(64).nullable(),
});

/** The alerts set on the Notifications page with a switch and who receives them (not low balance, which has its own form). */
export const MODEL_ALERTS = [
  "model_deprecation",
  "price_drop",
  "new_model",
] as const;
export type ModelAlert = (typeof MODEL_ALERTS)[number];

/** The alerts about a limit reaching a share of itself; each has shares the account may set. */
export const SPEND_ALERTS = [
  "workspace_budget",
  "member_budget",
  "key_spend",
] as const;
export type SpendAlert = (typeof SPEND_ALERTS)[number];

/** Every alert set with a card on the Notifications page. */
export const CARD_ALERTS = [...MODEL_ALERTS, ...SPEND_ALERTS] as const;
export type CardAlert = (typeof CARD_ALERTS)[number];

/** One alert's choice: on or off, whether the owner and admins receive it, and the members named on top. */
export const updateAlertSchema = z.object({
  isEnabled: z.boolean(),
  toAdmins: z.boolean(),
  /** Spend alerts only: the shares of the limit, in percent; null or left out: the staff's default. */
  sharesPercent: sharesSchema.nullable().optional(),
  recipientUserIds: z
    .array(z.string().min(1).max(64))
    .max(MAX_NAMED_RECIPIENTS),
});

export type UpdateAlertInput = z.infer<typeof updateAlertSchema>;
export type UpdateNotificationDefaultsInput = z.infer<
  typeof updateNotificationDefaultsSchema
>;
export type UpdateLowBalanceAlertInput = z.infer<
  typeof updateLowBalanceAlertSchema
>;
