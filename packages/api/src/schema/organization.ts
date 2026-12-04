import * as z from "zod";

import { InvitationStatus, MemberRole } from "@workspace/auth";
import { offsetPaginationSchema } from "@workspace/shared/schema";

import { MEMBER_SPEND_PERIODS } from "./members";
import {
  rangeQuerySchema,
  multiValueQuerySchema,
  sortQuerySchema,
} from "./shared";

export const getMembersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  role: multiValueQuerySchema(z.enum(MemberRole)).optional(),
  createdAt: rangeQuerySchema.optional(),
  /** The spend column's window (SPEC ORG-06; owner, 2026-11-29): 30 days by default. */
  period: z.enum(MEMBER_SPEND_PERIODS).default("30"),
});

export type GetMembersInput = z.infer<typeof getMembersInputSchema>;

export const getMembersResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      organizationId: z.string(),
      role: z.enum(MemberRole),
      createdAt: z.coerce.date(),
      userId: z.string(),
      user: z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
        image: z
          .string()
          .nullish()
          .transform((val) => (val === null ? undefined : val)),
      }),
      /** Keys, workspaces and spend (micro-SAR): everyone's for the owner and admins, a member's own otherwise. */
      figures: z
        .object({ keys: z.number(), workspaces: z.number(), spend: z.number() })
        .nullish(),
    }),
  ),
  total: z.number(),
  /** Spent by older charges of keys since deleted, which no member can be named for; managers only. */
  unattributedSpend: z.number().nullish(),
});

export type GetMembersResponse = z.infer<typeof getMembersResponseSchema>;

export const getInvitationsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  email: z.string().optional(),
  role: multiValueQuerySchema(z.enum(MemberRole)).optional(),
  status: multiValueQuerySchema(z.enum(InvitationStatus)).optional(),
  expiresAt: rangeQuerySchema.optional(),
});

export type GetInvitationsInput = z.infer<typeof getInvitationsInputSchema>;

export const getInvitationsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      organizationId: z.string(),
      email: z.string(),
      role: z.enum(MemberRole),
      expiresAt: z.coerce.date(),
      createdAt: z.coerce.date(),
      inviterId: z.string(),
      status: z.enum(InvitationStatus),
    }),
  ),
  total: z.number(),
});

export type GetInvitationsResponse = z.infer<
  typeof getInvitationsResponseSchema
>;
