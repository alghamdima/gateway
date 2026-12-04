import { eq } from "@workspace/db";
import { gatewayCustomer } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getGateway } from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";

import type { GatewayClient } from "@workspace/gateway-client/server";

/**
 * The organization's gateway customer, created on first use. Two requests
 * racing to create it both ask the gateway; the one that loses the insert
 * deletes its customer again.
 */
export const ensureGatewayCustomer = async (
  organizationId: string,
  gateway: GatewayClient = getGateway(),
) => {
  const [existing] = await db
    .select({ customerId: gatewayCustomer.customerId })
    .from(gatewayCustomer)
    .where(eq(gatewayCustomer.organizationId, organizationId));
  if (existing) {
    return existing.customerId;
  }

  // named by organization id, so an operator can find it in the gateway
  const created = await gateway.createCustomer(organizationId);
  const [inserted] = await db
    .insert(gatewayCustomer)
    .values({ organizationId, customerId: created.id })
    .onConflictDoNothing({ target: gatewayCustomer.organizationId })
    .returning({ customerId: gatewayCustomer.customerId });
  if (inserted) {
    return inserted.customerId;
  }

  await gateway.deleteCustomer(created.id).catch((error: unknown) =>
    logger.error("gateway customer left behind after a lost race", {
      organizationId,
      customerId: created.id,
      error,
    }),
  );
  const [winner] = await db
    .select({ customerId: gatewayCustomer.customerId })
    .from(gatewayCustomer)
    .where(eq(gatewayCustomer.organizationId, organizationId));
  if (!winner) {
    throw new Error(`no gateway customer for organization ${organizationId}`);
  }
  return winner.customerId;
};
