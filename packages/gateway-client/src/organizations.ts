import { eq } from "@workspace/db";
import { apiKey, gatewayCustomer, workspace } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { getGateway } from "./server";

/** What an organization has in the gateway: its keys, its workspaces' teams and its customer. */
export interface OrganizationGatewayResources {
  virtualKeyIds: string[];
  teamIds: string[];
  customerIds: string[];
}

/**
 * Reads what an organization has in the gateway. A deletion reads it inside
 * its transaction, before it deletes the rows that say it (`executor`).
 */
export const gatewayResourcesOf = async (
  organizationId: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<OrganizationGatewayResources> => {
  const keys = await executor
    .select({ virtualKeyId: apiKey.virtualKeyId })
    .from(apiKey)
    .where(eq(apiKey.organizationId, organizationId));
  // deleting the customer only detaches its teams in the gateway: they go too
  const teams = await executor
    .select({ teamId: workspace.gatewayTeamId })
    .from(workspace)
    .where(eq(workspace.organizationId, organizationId));
  const customers = await executor
    .select({ customerId: gatewayCustomer.customerId })
    .from(gatewayCustomer)
    .where(eq(gatewayCustomer.organizationId, organizationId));
  return {
    virtualKeyIds: keys.map(({ virtualKeyId }) => virtualKeyId),
    teamIds: teams.flatMap(({ teamId }) => (teamId ? [teamId] : [])),
    customerIds: customers.map(({ customerId }) => customerId),
  };
};

/**
 * Removes an organization's virtual keys, its workspaces' teams (SPEC B2) and
 * its customer from the gateway
 * (docs/platform/adr/0004-key-model.md). It is told what to remove
 * (`gatewayResourcesOf`), so it reads nothing: the rows may be gone already.
 * If the gateway cannot be reached this throws and the deletion stops, so no
 * key outlives its organization. Already-deleted keys and customers count as
 * removed, so a retry is safe.
 */
export const removeOrganizationFromGateway = async ({
  virtualKeyIds,
  teamIds,
  customerIds,
}: OrganizationGatewayResources) => {
  if (
    virtualKeyIds.length === 0 &&
    teamIds.length === 0 &&
    customerIds.length === 0
  ) {
    return;
  }

  const gateway = getGateway();
  for (const virtualKeyId of virtualKeyIds) {
    await gateway.deleteVirtualKey(virtualKeyId);
  }
  for (const teamId of teamIds) {
    await gateway.deleteTeam(teamId);
  }
  for (const customerId of customerIds) {
    await gateway.deleteCustomer(customerId);
  }
};
