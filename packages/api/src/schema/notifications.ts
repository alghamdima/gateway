import * as z from "zod";

import {
  MAX_LOW_BALANCE_THRESHOLD_MICRO_SAR,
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

export type UpdateNotificationDefaultsInput = z.infer<
  typeof updateNotificationDefaultsSchema
>;
export type UpdateLowBalanceAlertInput = z.infer<
  typeof updateLowBalanceAlertSchema
>;
