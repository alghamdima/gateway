import { APIError } from "better-auth/api";

import { and, eq, isNull } from "@workspace/db";
import { creditAccount, creditReservation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getTranslation } from "@workspace/i18n/server";

/**
 * Whether a request of the organization (or personal account) is in flight: a held amount or an
 * open hold. Such an account is not deleted, by anyone: the request has yet to be charged. The
 * rule itself is the database's (the trigger on credit_account, migration 0095, which also closes
 * the ledger of what is deleted with credit left); this is the same question asked first, so the
 * refusal comes before the gateway forgets the organization and has a message.
 */
export const hasRequestInFlight = async (organizationId: string) => {
  const [[account], [openHold]] = await Promise.all([
    db
      .select({ held: creditAccount.held })
      .from(creditAccount)
      .where(eq(creditAccount.organizationId, organizationId)),
    db
      .select({ id: creditReservation.id })
      .from(creditReservation)
      .where(
        and(
          eq(creditReservation.organizationId, organizationId),
          isNull(creditReservation.settledAt),
        ),
      )
      .limit(1),
  ]);
  return !!account?.held || !!openHold;
};

/** Refuses a customer's deletion while a request is in flight (409). */
export const refuseDeletionInFlight = async (organizationId: string) => {
  if (await hasRequestInFlight(organizationId)) {
    const { t } = await getTranslation();
    // an APIError, so the customer is shown the reason
    throw new APIError("CONFLICT", {
      message: t("organization:delete.blocker.requestInFlight"),
    });
  }
};
