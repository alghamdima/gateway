import * as z from "zod";

/** The members page's spend window (owner, 2026-11-29): 30 days by default. */
export const MEMBER_SPEND_PERIODS = ["7", "30", "90", "all"] as const;

/** A member's usage chart: 7, 30 or 90 days. */
export const MEMBER_PROFILE_DAYS = ["7", "30", "90"] as const;
export const memberProfileQuerySchema = z.object({
  days: z.enum(MEMBER_PROFILE_DAYS).default("30"),
});
