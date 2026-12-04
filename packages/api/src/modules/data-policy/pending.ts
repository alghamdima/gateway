import { sql } from "@workspace/db";
import { organizationDataPolicy } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { markAllAccessChanged } from "../access-policies/applied";

/**
 * Marks every policy as not applied (ADR 0015). Called in the same
 * transaction as a change to an endpoint's terms: what the keys carry may no
 * longer be what the policies imply, until applyPendingPolicies pushes them.
 * The generation is raised every time, so a push already writing, which read
 * the one before, does not record its version as applied.
 */
export const markPoliciesUnapplied = (tx: Pick<typeof db, "update"> = db) =>
  tx.update(organizationDataPolicy).set({
    syncGeneration: sql`${organizationDataPolicy.syncGeneration} + 1`,
    appliedVersion: sql`least(${organizationDataPolicy.appliedVersion}, ${organizationDataPolicy.version} - 1)`,
  });

/**
 * A provider or one of its keys was added or removed: what any key's list
 * names may be short of it, or still name it. Every data policy and every
 * workspace with access policies is pushed again by the scheduled job
 * (/api/internal/data-policy, every five minutes): staff's request only marks.
 * Until then a provider that was removed cannot serve, since the gateway no
 * longer has it, and one that was added is not yet reachable by keys whose
 * list names their providers.
 */
export const markProvidersChanged = () =>
  db.transaction(async (tx) => {
    await markPoliciesUnapplied(tx);
    await markAllAccessChanged(tx);
  });
