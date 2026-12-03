import { APIError } from "better-auth/api";

import { and, eq, isNull } from "@workspace/db";
import { creditAccount, creditReservation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getTranslation } from "@workspace/i18n/server";
import { formatMicroSar } from "@workspace/shared/utils";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The money an organization or a personal account still holds: a balance that is not zero, a held
 * amount or an open hold. Null when it holds none. What holds money is not deleted, by its owner
 * or by staff: its credit account would cascade away while its ledger entries stay (they are never
 * deleted), the credit would be lost and the daily reconciliation would report it for ever.
 *
 * It locks the account's row: inside the transaction that deletes, no credit arrives and no hold
 * opens between this check and the delete.
 */
export const getMoneyHeld = async (
  organizationId: string,
  tx: Transaction | typeof db = db,
) => {
  const [account] = await tx
    .select({ balance: creditAccount.balance, held: creditAccount.held })
    .from(creditAccount)
    .where(eq(creditAccount.organizationId, organizationId))
    .for("update");
  const [openHold] = await tx
    .select({ id: creditReservation.id })
    .from(creditReservation)
    .where(
      and(
        eq(creditReservation.organizationId, organizationId),
        isNull(creditReservation.settledAt),
      ),
    )
    .limit(1);
  const balance = account?.balance ?? 0;
  return balance !== 0 || account?.held || openHold ? { balance } : null;
};

const REFUSAL = {
  organization: {
    credit: "organization:delete.blocker.credit",
    unsettled: "organization:delete.blocker.unsettled",
  },
  account: {
    credit: "auth:account.delete.blocker.credit",
    unsettled: "auth:account.delete.blocker.unsettled",
  },
} as const;

/** Refuses a customer's deletion of what still holds money, and says how much and what to do. */
export const refuseDeletionWithMoney = async (
  organizationId: string,
  subject: keyof typeof REFUSAL,
) => {
  const money = await getMoneyHeld(organizationId);
  if (!money) {
    return;
  }
  const { t, i18n } = await getTranslation();
  // an APIError, so the customer is shown the reason
  throw new APIError("CONFLICT", {
    message: t(REFUSAL[subject][money.balance > 0 ? "credit" : "unsettled"], {
      amount: formatMicroSar(money.balance, i18n.language, {
        maximumFractionDigits: 6,
      }),
    }),
  });
};
