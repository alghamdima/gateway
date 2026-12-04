import { and, eq, isNotNull } from "@workspace/db";
import { apiKey } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";

import { pushAccessToKeys } from "../data-policy/policy";

import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The keys of members who left (SPEC C2; owner, 2026-11-29, as OpenRouter
 * deactivates a departed member's keys). A trigger on `member` marks the keys
 * a leaver made in that organization, by whatever path they left (removed,
 * leaving, account deleted: migration 0059); the credits plugin refuses a
 * marked key's paid requests at once. This disables each in the gateway
 * first, so even a free model refuses it, then here, and clears the mark, so
 * an admin who enables the key again is not overruled. Idempotent: run every
 * minute by /api/internal/leaver-keys, it finishes what a failure left.
 */

export interface LeaverKeysResult {
  /** Keys disabled, in the gateway and here. */
  disabled: number;
  /** Keys the gateway could not update; the next run retries them. */
  failed: number;
}

export const disableKeysOfLeavers = async (
  gateway: GatewayClient = getGateway(),
): Promise<LeaverKeysResult> => {
  const marked = await db
    .select({ id: apiKey.id, organizationId: apiKey.organizationId })
    .from(apiKey)
    .where(isNotNull(apiKey.stopRequestedAt));
  let disabled = 0;
  let failed = 0;
  for (const { id, organizationId } of marked) {
    // the leaver's access policy no longer applies to the key: only its workspace's and its own.
    // Before the transaction, never inside it: a push waits for the organization's lock, and must
    // not hold a connection while it does. Then one key at a time, locked while the gateway is
    // told, so two runs cannot both act on it
    const outcome = await pushAccessToKeys(
      organizationId,
      eq(apiKey.id, id),
      gateway,
    )
      .then(() =>
        db.transaction(async (tx) => {
          const [key] = await tx
            .select({ virtualKeyId: apiKey.virtualKeyId })
            .from(apiKey)
            .where(and(eq(apiKey.id, id), isNotNull(apiKey.stopRequestedAt)))
            .for("update", { skipLocked: true });
          if (!key) {
            return "skipped";
          }
          await gateway.updateVirtualKey(key.virtualKeyId, { isActive: false });
          await tx
            .update(apiKey)
            .set({ disabledAt: new Date(), stopRequestedAt: null })
            .where(eq(apiKey.id, id));
          return "disabled";
        }),
      )
      .catch((error: unknown) => {
        logger.error("could not disable the key of a member who left", {
          keyId: id,
          error,
        });
        return "failed";
      });
    if (outcome === "disabled") disabled++;
    if (outcome === "failed") failed++;
  }
  return { disabled, failed };
};
