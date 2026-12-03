import { APIError } from "better-auth/api";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  gatewayResourcesOf,
  removeOrganizationFromGateway,
} from "@workspace/gateway-client/server";
import { getTranslation } from "@workspace/i18n/server";

/** What the trigger on credit_account raises while a request is in flight (migration 0095). */
const REQUEST_IN_FLIGHT = "23001";

/** Whether a deletion failed because a request of the account is in flight. */
export const isRequestInFlight = (error: unknown): boolean =>
  error instanceof Error &&
  (("code" in error && error.code === REQUEST_IN_FLIGHT) ||
    isRequestInFlight(error.cause));

/**
 * Deletes an organization or a personal account, the one way for every path. The database goes
 * first: with the row its credit account goes, where the trigger refuses while a request is in
 * flight and otherwise closes the ledger of the credit left (migration 0095). Only then do its
 * keys and customer leave the gateway (ADR 0004), and only then is the delete committed: a refusal
 * has touched nothing, and a gateway failure takes the delete back, so no key outlives its
 * organization and a retry is clean.
 *
 * What it has in the gateway is read before the delete, in the transaction, under a lock on the
 * organization's row: afterwards the rows that say it are gone, and until the commit no new key
 * can be made for it (a key's row refers to the organization, which the lock holds).
 */
export const deleteOrganizationEverywhere = (organizationId: string) =>
  db.transaction(async (tx) => {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    const resources = await gatewayResourcesOf(organizationId, tx);
    await tx.delete(organization).where(eq(organization.id, organizationId));
    await removeOrganizationFromGateway(resources);
  });

/** The same for a customer's own deletion: a request in flight is a 409 they are shown. */
export const deleteOrganizationForCustomer = async (organizationId: string) => {
  try {
    await deleteOrganizationEverywhere(organizationId);
  } catch (error) {
    if (!isRequestInFlight(error)) {
      throw error;
    }
    const { t } = await getTranslation();
    throw new APIError("CONFLICT", {
      message: t("organization:delete.blocker.requestInFlight"),
    });
  }
};
