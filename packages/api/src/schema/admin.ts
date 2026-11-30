import * as z from "zod";

import {
  InvitationStatus,
  MemberRole,
  SocialProvider,
  UserRole,
} from "@workspace/auth";
import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_OUTPUT_MODALITIES,
  MAX_CREDIT_EXPIRY_DAYS,
  MAX_PLAN_WORKSPACES,
  MAX_REQUESTS_PER_MINUTE,
  MAX_REQUESTS_PER_SECOND,
  MAX_TOKENS_PER_MINUTE,
  MAX_REFUND_WINDOW_HOURS,
  MAX_TOPUP_FEE_BPS,
  MAX_TOPUP_FEE_MIN_MICRO_SAR,
  MAX_TOPUP_FEE_NOTE_LENGTH,
  MAX_TOPUP_MICRO_SAR,
  MAX_TOPUP_PRESETS,
  MAX_FX_SPREAD_BPS,
  MAX_USD_TO_SAR_RATE_E6,
  MIN_USD_TO_SAR_RATE_E6,
  PAYMENT_MODES,
  PAYMENT_PROVIDERS,
  PROVIDER_AGREEMENTS,
  PROVIDER_REGIONS,
  selectCustomerSchema,
} from "@workspace/db/schema";
import { offsetPaginationSchema } from "@workspace/shared/schema";

import {
  sortQuerySchema,
  multiValueQuerySchema,
  rangeQuerySchema,
  booleanQuerySchema,
} from "./shared";

export const getUsersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  role: multiValueQuerySchema(z.enum(UserRole)).optional(),
  twoFactorEnabled: multiValueQuerySchema(booleanQuerySchema).optional(),
  banned: multiValueQuerySchema(booleanQuerySchema).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetUsersInput = z.infer<typeof getUsersInputSchema>;

export const getUsersResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      createdAt: z.coerce.date(),
      updatedAt: z.coerce.date(),
      email: z.string(),
      emailVerified: z.boolean(),
      name: z.string(),
      image: z.string().nullish(),
      twoFactorEnabled: z.boolean().nullable(),
      isAnonymous: z.boolean(),
      banned: z.boolean().nullable(),
      role: z.string().nullish(),
      banReason: z.string().nullish(),
      banExpires: z.coerce.date().nullish(),
    }),
  ),
  total: z.number(),
});

export type GetUsersResponse = z.infer<typeof getUsersResponseSchema>;

export const getUserAccountsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  providerId: multiValueQuerySchema(
    z.enum(["credential", ...Object.values(SocialProvider)]),
  ).optional(),
  createdAt: rangeQuerySchema.optional(),
  updatedAt: rangeQuerySchema.optional(),
});

export type GetUserAccountsInput = z.infer<typeof getUserAccountsInputSchema>;

export const getUserAccountsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      userId: z.string(),
      providerId: z.string(),
      accountId: z.string(),
      createdAt: z.coerce.date(),
      updatedAt: z.coerce.date(),
    }),
  ),
  total: z.number(),
});

export type GetUserAccountsResponse = z.infer<
  typeof getUserAccountsResponseSchema
>;

export const getUserMembershipsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  role: multiValueQuerySchema(z.enum(MemberRole)).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetUserMembershipsInput = z.infer<
  typeof getUserMembershipsInputSchema
>;

export const getUserMembershipsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      organizationId: z.string(),
      role: z.enum(MemberRole),
      createdAt: z.coerce.date(),
      userId: z.string(),
      organization: z.object({
        id: z.string(),
        name: z.string(),
        slug: z.string().nullish(),
        logo: z.string().nullish(),
      }),
      user: z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
      }),
    }),
  ),
  total: z.number(),
});

export type GetUserMembershipsResponse = z.infer<
  typeof getUserMembershipsResponseSchema
>;

export const getUserInvitationsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  role: multiValueQuerySchema(z.enum(MemberRole)).optional(),
  status: multiValueQuerySchema(z.enum(InvitationStatus)).optional(),
  expiresAt: rangeQuerySchema.optional(),
});

export type GetUserInvitationsInput = z.infer<
  typeof getUserInvitationsInputSchema
>;

export const getUserInvitationsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      role: z.enum(MemberRole),
      status: z.enum(InvitationStatus),
      expiresAt: z.coerce.date(),
      createdAt: z.coerce.date(),
      inviterId: z.string(),
      organizationId: z.string(),
      organization: z.object({
        id: z.string(),
        name: z.string(),
        logo: z.string().nullish(),
      }),
    }),
  ),
  total: z.number(),
});

export type GetUserInvitationsResponse = z.infer<
  typeof getUserInvitationsResponseSchema
>;

export const getOrganizationsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  createdAt: rangeQuerySchema.optional(),
  members: rangeQuerySchema.optional(),
});

export type GetOrganizationsInput = z.infer<typeof getOrganizationsInputSchema>;

export const getOrganizationsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string().nullish(),
      logo: z.string().nullish(),
      createdAt: z.coerce.date(),
      // set only for a personal account (ADR 0020): whose it is
      personalOwnerEmail: z.string().nullish(),
      members: z.number(),
    }),
  ),
  total: z.number(),
  max: z.object({
    members: z.number(),
  }),
});

export type GetOrganizationsResponse = z.infer<
  typeof getOrganizationsResponseSchema
>;

export const getOrganizationResponseSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string().nullish(),
    logo: z.string().nullish(),
    createdAt: z.coerce.date(),
    personalOwnerEmail: z.string().nullish(),
  })
  .nullable();

export type GetOrganizationResponse = z.infer<
  typeof getOrganizationResponseSchema
>;

export const getCustomersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  provider: multiValueQuerySchema(z.string()).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetCustomersInput = z.infer<typeof getCustomersInputSchema>;

export const getCustomersResponseSchema = z.object({
  data: z.array(
    selectCustomerSchema.extend({
      user: z
        .object({
          name: z.string(),
          image: z.string().nullish(),
        })
        .nullable(),
      organization: z
        .object({
          name: z.string(),
          logo: z.string().nullish(),
        })
        .nullable(),
    }),
  ),
  total: z.number(),
  options: z.object({
    provider: z.array(z.string()),
  }),
});

export type GetCustomersResponse = z.infer<typeof getCustomersResponseSchema>;

const rateSchema = (max: number) =>
  z.number().int().positive().max(max).nullable();

/** Rate limits (ADR 0022): each null is no limit of that kind. */
export const rateLimitsSchema = z.object({
  requestsPerSecond: rateSchema(MAX_REQUESTS_PER_SECOND),
  requestsPerMinute: rateSchema(MAX_REQUESTS_PER_MINUTE),
  tokensPerMinute: rateSchema(MAX_TOKENS_PER_MINUTE),
});

/** An organization's own limits, which replace its plan's. */
export const setOrganizationRateLimitSchema = rateLimitsSchema;

/** An organization's own workspace limit, which replaces its plan's; null is no limit. */
export const setOrganizationWorkspaceLimitSchema = z.object({
  maxWorkspaces: z.number().int().min(1).max(MAX_PLAN_WORKSPACES).nullable(),
});

export const adjustOrganizationCreditsSchema = z.object({
  /** Signed micro-SAR (1 SAR = 1,000,000): positive adds credit, negative removes it. */
  amount: z
    .number()
    .int()
    .refine((value) => value !== 0),
  reason: z.string().trim().min(3).max(500),
  /** Send the same key when retrying, so one decision is never applied twice. */
  idempotencyKey: z.string().min(8).max(200).optional(),
});

export type AdjustOrganizationCreditsInput = z.infer<
  typeof adjustOrganizationCreditsSchema
>;

/** The admin form checks the same ceilings before sending. */
export {
  MAX_CREDIT_EXPIRY_DAYS,
  MAX_FX_SPREAD_BPS,
  MAX_REFUND_WINDOW_HOURS,
  MAX_TOPUP_MICRO_SAR,
  MAX_TOPUP_PRESETS,
  MAX_USD_TO_SAR_RATE_E6,
  MIN_USD_TO_SAR_RATE_E6,
};

/** A top-up amount in micro-SAR: whole halalas, above zero, under the typo ceiling. */
const topupAmountMicroSarSchema = z
  .number()
  .int()
  .positive()
  .max(MAX_TOPUP_MICRO_SAR)
  .refine((value) => value % 10_000 === 0, {
    message: "Must be a whole number of halalas",
  });

/**
 * The same rules as the database checks on pricing_settings (packages/db/src/schema/pricing.ts).
 * There is no markup on requests: the platform's revenue is the top-up fee (ADR 0010).
 */
export const updatePricingSettingsSchema = z
  .object({
    /** Basis points added on a top-up payment. */
    topupFeeBps: z.number().int().min(0).max(MAX_TOPUP_FEE_BPS),
    /** The least fee a top-up pays, in micro-SAR (1 SAR = 1,000,000). */
    topupFeeMinMicroSar: z
      .number()
      .int()
      .min(0)
      .max(MAX_TOPUP_FEE_MIN_MICRO_SAR),
    /** The least credit one top-up may buy, in micro-SAR. */
    topupMinMicroSar: topupAmountMicroSarSchema,
    /** The most credit one top-up may buy, in micro-SAR. */
    topupMaxMicroSar: topupAmountMicroSarSchema,
    /** The quick-pick amounts of the top-up form, in micro-SAR. */
    topupPresetsMicroSar: z
      .array(topupAmountMicroSarSchema)
      .min(1)
      .max(MAX_TOPUP_PRESETS),
    /**
     * The official USD to SAR rate × 1,000,000 (3.75 is 3,750,000). The range
     * is a ceiling against a typo, as in the database.
     */
    usdToSarRateE6: z
      .number()
      .int()
      .min(MIN_USD_TO_SAR_RATE_E6, {
        message: "The USD to SAR rate must be between 3 and 5",
      })
      .max(MAX_USD_TO_SAR_RATE_E6, {
        message: "The USD to SAR rate must be between 3 and 5",
      }),
    /** The bank's conversion commission in bps, added to the official rate: 100 = 1%. */
    fxSpreadBps: z.number().int().min(0).max(MAX_FX_SPREAD_BPS, {
      message: "The bank's spread must be between 0% and 10%",
    }),
  })
  .superRefine((value, ctx) => {
    if (value.topupMaxMicroSar < value.topupMinMicroSar) {
      ctx.addIssue({
        code: "custom",
        path: ["topupMaxMicroSar"],
        message: "The top-up maximum must be at least the minimum",
      });
    }
    value.topupPresetsMicroSar.forEach((preset, index) => {
      if (preset < value.topupMinMicroSar || preset > value.topupMaxMicroSar) {
        ctx.addIssue({
          code: "custom",
          path: ["topupPresetsMicroSar", index],
          message: "Each quick-pick amount must be within the top-up limits",
        });
      }
    });
  });

export type UpdatePricingSettingsInput = z.infer<
  typeof updatePricingSettingsSchema
>;

/**
 * The refund window and the credit expiry (ADMIN-23), with the database's
 * bounds on pricing_settings: 0 hours switches self-serve refunds off, null
 * days means credit never expires.
 */
export const updateCreditTermsSchema = z.object({
  refundWindowHours: z
    .number()
    .int()
    .min(0, { message: "The refund window cannot be negative" })
    .max(MAX_REFUND_WINDOW_HOURS, {
      message: `The refund window must be at most ${MAX_REFUND_WINDOW_HOURS} hours`,
    }),
  creditExpiryDays: z
    .number()
    .int()
    .min(1, { message: "Credit must last at least one day, or never expire" })
    .max(MAX_CREDIT_EXPIRY_DAYS, {
      message: `Credit expiry must be at most ${MAX_CREDIT_EXPIRY_DAYS} days`,
    })
    .nullable(),
});

export type UpdateCreditTermsInput = z.infer<typeof updateCreditTermsSchema>;

/**
 * One organization's top-up fee (ADMIN-24): a null field uses the default's
 * value, at least one must be set. The bounds are the default's.
 */
export const setOrganizationTopupFeeSchema = z
  .object({
    /** 100 bps = 1%; null uses the default percentage. */
    feeBps: z
      .number()
      .int()
      .min(0)
      .max(MAX_TOPUP_FEE_BPS, {
        message: "The fee must be between 0% and 100%",
      })
      .nullable(),
    /** micro-SAR; null uses the default minimum. */
    feeMinMicroSar: z
      .number()
      .int()
      .min(0)
      .max(MAX_TOPUP_FEE_MIN_MICRO_SAR, {
        message: "The fee minimum must be at most SAR 400",
      })
      .nullable(),
    /** From this moment the default applies again; null never expires. */
    expiresAt: z.coerce
      .date()
      .refine((value) => value.getTime() > Date.now(), {
        message: "The expiry must be in the future",
      })
      .nullable(),
    note: z.string().trim().max(MAX_TOPUP_FEE_NOTE_LENGTH),
  })
  .refine((value) => value.feeBps !== null || value.feeMinMicroSar !== null, {
    message: "Set a fee percentage or a minimum, or clear the fee instead",
    path: ["feeBps"],
  });

export type SetOrganizationTopupFeeInput = z.infer<
  typeof setOrganizationTopupFeeSchema
>;

/** A payment provider the product implements (ADMIN-03). */
export const paymentProviderSchema = z.enum(PAYMENT_PROVIDERS);

export const updatePaymentSettingsSchema = z.object({
  /** Off refuses new checkouts; payments already started still credit. */
  topupsEnabled: z.boolean(),
  /** The provider new checkouts go to. */
  activeProvider: paymentProviderSchema,
});

export const updatePaymentProviderSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(PAYMENT_MODES),
});

export type UpdatePaymentSettingsInput = z.infer<
  typeof updatePaymentSettingsSchema
>;
export type UpdatePaymentProviderInput = z.infer<
  typeof updatePaymentProviderSchema
>;

/** The gateway's key_id for a provider key. */
export const providerKeyIdSchema = z.string().min(1).max(255);

/**
 * The data terms of one provider key (ADR 0015). Null retention or training
 * is "unknown", which a policy treats as the worst case.
 */
export const setProviderTermsSchema = z.object({
  region: z.enum(PROVIDER_REGIONS),
  retentionDays: z.number().int().min(0).max(36_500).nullable(),
  trainsOnData: z.boolean().nullable(),
  agreement: z.enum(PROVIDER_AGREEMENTS),
  source: z.string().trim().min(1).max(500),
  verifiedOn: z.iso.date(),
});

export type SetProviderTermsInput = z.infer<typeof setProviderTermsSchema>;

/** A provider's name in the gateway: what a model id starts with ("openai/gpt-..."). */
export const providerNameSchema = z
  .string()
  .trim()
  // at most 50 characters: the width of the gateway's pricing table (ADR 0021)
  .regex(/^[a-z0-9][a-z0-9_-]{0,49}$/);

/**
 * A provider the gateway knows by name, or one of our own: then `baseProvider`
 * names the protocol it speaks and `baseUrl` where it is.
 */
export const createProviderAccountSchema = z
  .object({
    name: providerNameSchema,
    baseProvider: providerNameSchema.optional(),
    baseUrl: z.url().max(500).optional(),
    /** How a provider of our own ends a stream, where it differs from its base. */
    stream: z
      .object({
        sendsNoDoneMarker: z.boolean(),
        usageComesLast: z.boolean(),
      })
      .optional(),
  })
  .refine((value) => Boolean(value.baseProvider) === Boolean(value.baseUrl), {
    path: ["baseUrl"],
  })
  .refine((value) => !value.stream || Boolean(value.baseProvider), {
    path: ["stream"],
  })
  // the gateway reads past the finish reason only for a provider that sends no [DONE] line
  .refine(
    (value) => !value.stream?.usageComesLast || value.stream.sendsNoDoneMarker,
    { path: ["stream", "usageComesLast"] },
  );

const MAX_MODEL_TOKENS = 100_000_000;
const modelTokens = z.number().int().min(1).max(MAX_MODEL_TOKENS);

/**
 * What the gateway's datasheet would say about a model it does not know
 * (ADR 0021). `mode` is one of the gateway's own pricing modes, checked
 * against its list. No price: prices are in the price table.
 */
export const defineProviderModelSchema = z.object({
  model: z.string().trim().min(1).max(200),
  mode: z.string().trim().min(1).max(40),
  contextLength: modelTokens.optional(),
  maxInputTokens: modelTokens.optional(),
  /** The most one answer may be: what a request's hold is sized by. */
  maxOutputTokens: modelTokens,
  inputModalities: z.array(z.enum(CATALOG_INPUT_MODALITIES)).min(1).max(8),
  outputModalities: z.array(z.enum(CATALOG_OUTPUT_MODALITIES)).min(1).max(8),
});

export type DefineProviderModelInput = z.infer<
  typeof defineProviderModelSchema
>;

export const removeProviderModelDefinitionSchema = z.object({
  model: z.string().trim().min(1).max(200),
});

export type CreateProviderAccountInput = z.infer<
  typeof createProviderAccountSchema
>;

const providerKeyModelsSchema = z
  .array(z.string().trim().min(1).max(200))
  .min(1)
  .max(500);

/**
 * The gateway reads some values as a reference and puts its own environment
 * variable or vault entry in their place (apps/gateway/core/schemas/secretvar.go):
 * text that starts with `env.` or `vault.`, the same inside quotes or
 * backquotes, and a JSON object written the way the gateway stores a
 * reference (`value`, or `ref` with `type`, or `env_var` with `from_env`).
 * A value typed by staff is always the value itself: with a provider address
 * of their choosing, a reference would send one of the gateway's own secrets
 * to that address (ADR 0021). A provider's own JSON, such as a Google service
 * account, has none of those fields and passes.
 */
export const isGatewayReference = (value: string, depth = 0): boolean => {
  const text = value.trim();
  if (/^(env|vault)\./.test(text)) {
    return true;
  }
  if (depth > 2) {
    return false;
  }
  if (text.length > 1 && text.startsWith("`") && text.endsWith("`")) {
    return isGatewayReference(text.slice(1, -1), depth + 1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof parsed === "string") {
    return isGatewayReference(parsed, depth + 1);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  return (
    "value" in parsed ||
    ("ref" in parsed && "type" in parsed) ||
    ("env_var" in parsed && "from_env" in parsed)
  );
};

/** A value staff type for the gateway to hold: never a reference to the gateway's own secrets. */
export const gatewayLiteral = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !isGatewayReference(value));

/**
 * The blocks some providers' keys need, by the gateway's field names. Their
 * shape is the provider's kind, which only the gateway knows: it is checked
 * against that after this (modules/providers/kinds.ts).
 */
const providerKeyConfigSchema = z.record(z.string().max(100), z.unknown());

/**
 * `value` is the secret. It is sent to the gateway and stored nowhere else.
 * Some providers keep their credentials in `config` and take no value.
 */
export const createProviderKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  value: gatewayLiteral(4000).optional(),
  models: providerKeyModelsSchema.optional(),
  weight: z.number().min(0).max(100).optional(),
  config: providerKeyConfigSchema.optional(),
});

export type CreateProviderKeyInput = z.infer<typeof createProviderKeySchema>;

export const updateProviderKeySchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    value: gatewayLiteral(4000).optional(),
    models: providerKeyModelsSchema.optional(),
    weight: z.number().min(0).max(100).optional(),
    isEnabled: z.boolean().optional(),
    config: providerKeyConfigSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export type UpdateProviderKeyInput = z.infer<typeof updateProviderKeySchema>;

/** The staff request log: newest first, optionally one organization or one outcome. */
export const getStaffRequestsInputSchema = z.object({
  organizationId: z.string().min(1).max(100).optional(),
  status: z.enum(["success", "error"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export type GetStaffRequestsInput = z.infer<typeof getStaffRequestsInputSchema>;

export const getAdminActionsInputSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  before: z.coerce.number().int().positive().optional(),
  actorId: z.string().min(1).max(100).optional(),
});

export type GetAdminActionsInput = z.infer<typeof getAdminActionsInputSchema>;
