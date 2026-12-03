import { and, eq, lt } from "@workspace/db";
import { accessPolicySync, apiKey, workspace } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";

import { pushAccessToKeys } from "../data-policy/policy";

import type { SQL } from "@workspace/db";
import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * Pushing a workspace's access policies to its keys in the gateway, through
 * the data policy's own sync (data-policy/policy.ts), which computes each
 * key's access. A change marks the workspace in its transaction
 * (`markAccessChanged`), then pushes the keys it touches here; if the gateway
 * fails, the workspace stays marked and the scheduled job pushes all its keys.
 */

/**
 * Pushes the keys a change touched (`only`, within the workspace), then
 * records its version as applied, provided no other change is outstanding:
 * one that failed, or one still being pushed, leaves the workspace marked for
 * the job, which pushes every key.
 */
export const pushWorkspaceChange = async (
  change: {
    organizationId: string;
    workspaceId: string;
    version: number;
    only: SQL | undefined;
  },
  gateway: GatewayClient = getGateway(),
) => {
  await pushAccessToKeys(
    change.organizationId,
    and(eq(apiKey.workspaceId, change.workspaceId), change.only),
    gateway,
  );
  await db
    .update(accessPolicySync)
    .set({ appliedVersion: change.version })
    .where(
      and(
        eq(accessPolicySync.workspaceId, change.workspaceId),
        eq(accessPolicySync.version, change.version),
        eq(accessPolicySync.appliedVersion, change.version - 1),
      ),
    );
};

export interface ApplyAccessResult {
  applied: number;
  /** Workspaces whose keys could not be updated; the next run retries them. */
  failed: string[];
}

/**
 * Pushes every workspace whose keys are not known to carry its policies. One
 * failing workspace does not stop the others.
 */
export const applyPendingAccess = async (
  gateway: GatewayClient = getGateway(),
): Promise<ApplyAccessResult> => {
  const pending = await db
    .select({
      workspaceId: accessPolicySync.workspaceId,
      organizationId: workspace.organizationId,
      version: accessPolicySync.version,
    })
    .from(accessPolicySync)
    .innerJoin(workspace, eq(workspace.id, accessPolicySync.workspaceId))
    .where(lt(accessPolicySync.appliedVersion, accessPolicySync.version));
  const result: ApplyAccessResult = { applied: 0, failed: [] };
  for (const { workspaceId, organizationId, version } of pending) {
    try {
      await pushAccessToKeys(
        organizationId,
        eq(apiKey.workspaceId, workspaceId),
        gateway,
      );
      // only if nothing changed meanwhile: a newer version is pushed by the next run
      await db
        .update(accessPolicySync)
        .set({ appliedVersion: version })
        .where(
          and(
            eq(accessPolicySync.workspaceId, workspaceId),
            eq(accessPolicySync.version, version),
          ),
        );
      result.applied++;
    } catch (error) {
      logger.error(
        `access policies: could not push the keys of workspace ${workspaceId}`,
        error,
      );
      result.failed.push(workspaceId);
    }
  }
  return result;
};
