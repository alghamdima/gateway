import * as z from "zod";

import {
  MAX_ACCESS_POLICY_MODELS,
  MAX_ACCESS_POLICY_NAME_LENGTH,
  MAX_ACCESS_POLICY_PROVIDERS,
  MAX_CATALOG_MODEL_ID_LENGTH,
} from "@workspace/db/schema";

export { MAX_ACCESS_POLICY_NAME_LENGTH };

/**
 * The two allowlists of an access policy
 * (docs/platform/plans/governance-and-broadcast.md, stage 1). Null allows
 * everything; an empty list is saved as null.
 */
export const accessListsSchema = z.object({
  allowedModels: z
    .array(z.string().min(1).max(MAX_CATALOG_MODEL_ID_LENGTH))
    .max(MAX_ACCESS_POLICY_MODELS)
    .nullable(),
  allowedProviders: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/))
    .max(MAX_ACCESS_POLICY_PROVIDERS)
    .nullable(),
});

export const accessPolicySchema = accessListsSchema.extend({
  name: z.string().trim().min(1).max(MAX_ACCESS_POLICY_NAME_LENGTH),
});

export type AccessPolicyInput = z.infer<typeof accessPolicySchema>;

/** Who a policy is put on: the workspace as its default, a member of it, or one of its keys. */
export const accessPolicySubjectSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("workspace") }),
  z.object({ type: z.literal("member"), userId: z.string().min(1).max(64) }),
  z.object({ type: z.literal("key"), keyId: z.string().min(1).max(64) }),
]);

export type AccessPolicySubject = z.infer<typeof accessPolicySubjectSchema>;
