import * as z from "zod";

import {
  MAX_OWNED_ORGANIZATIONS_CEILING,
  MAX_PLAN_CHANGE_WAIT_DAYS,
  PLATFORM_TIME_ZONES,
  MAX_TRANSFER_WAIT_HOURS,
} from "@workspace/db/schema";

export {
  MAX_OWNED_ORGANIZATIONS_CEILING,
  MAX_PLAN_CHANGE_WAIT_DAYS,
  MAX_TRANSFER_WAIT_HOURS,
  PLATFORM_TIME_ZONES,
};

const ownedOrganizationsSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_OWNED_ORGANIZATIONS_CEILING);

/** How many organizations a user may own, and the waits on credit transfers (ADR 0020). */
const transferWaitHoursSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_TRANSFER_WAIT_HOURS);

export const updateAccountSettingsSchema = z.object({
  maxOwnedOrganizations: ownedOrganizationsSchema,
  /** Credit transfers (BILL-12): the two waits, in hours; 0 is no wait. */
  transferMemberTenureHours: transferWaitHoursSchema,
  transferCooldownHours: transferWaitHoursSchema,
  /** Days between plan changes an account makes itself (SPEC C3); 0 is no wait. */
  planChangeWaitDays: z.number().int().min(0).max(MAX_PLAN_CHANGE_WAIT_DAYS),
  /** The platform's time zone: every limit's window and the activity's days (owner, 2026-11-29). */
  timeZone: z.enum(PLATFORM_TIME_ZONES),
});

/** One user's own limit; null: the general limit applies. */
export const setUserOrganizationLimitSchema = z.object({
  maxOwnedOrganizations: ownedOrganizationsSchema.nullable(),
});

export type UpdateAccountSettingsInput = z.infer<
  typeof updateAccountSettingsSchema
>;
export type SetUserOrganizationLimitInput = z.infer<
  typeof setUserOrganizationLimitSchema
>;
