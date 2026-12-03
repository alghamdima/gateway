import { eq, sql } from "@workspace/db";
import { organizationDataPolicy } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { markAllAccessChanged } from "../access-policies/applied";

/**
 * Marks every policy as not applied (ADR 0015). Called in the same
 * transaction as a change to an endpoint's terms: what the keys carry may no
 * longer be what the policies imply, until applyPendingPolicies pushes them.
 */
export const markPoliciesUnapplied = (tx: Pick<typeof db, "update"> = db) =>
  tx
    .update(organizationDataPolicy)
    .set({ appliedVersion: sql`${organizationDataPolicy.version} - 1` })
    .where(
      eq(organizationDataPolicy.appliedVersion, organizationDataPolicy.version),
    );

/**
 * A provider or one of its keys was added or removed: what any key's list
 * names may be short of it, or still name it. Every data policy and every
 * workspace with access policies is pushed again (applyPendingPolicies,
 * applyPendingAccess).
 */
export const markProvidersChanged = () =>
  db.transaction(async (tx) => {
    await markPoliciesUnapplied(tx);
    await markAllAccessChanged(tx);
  });
