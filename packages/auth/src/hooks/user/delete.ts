import { APIError } from "better-auth/api";

import { deleteOrganizationForCustomer } from "../../lib/credit";
import { getPersonalOrganizationId } from "../../lib/personal";
import { getOrganizationsBlockingAccountDeletion } from "../../lib/server";
import { DatabaseHooks } from "../types";

/**
 * Refuses an account deletion that must not happen, and deletes the personal
 * account, which goes with its user (ADR 0020), from the database and the
 * gateway (ADR 0004). Run this before anything of the user is deleted: Better
 * Auth removes the user's sessions and sign-in accounts before the user row's
 * own delete hook runs, so a refusal there would leave a user who can no
 * longer sign in, and a personal account that could not be deleted after its
 * user (a request in flight) would be left with no one. Safe to repeat.
 */
export const prepareAccountDeletion = async (userId: string) => {
  const blockingOrganizations = await getOrganizationsBlockingAccountDeletion({
    userId,
  });
  if (blockingOrganizations.length > 0) {
    throw new APIError("FORBIDDEN", {
      message:
        "You cannot delete your account because you are the sole owner of one or more organizations.",
    });
  }

  const personalOrganizationId = await getPersonalOrganizationId(userId);
  if (personalOrganizationId) {
    await deleteOrganizationForCustomer(personalOrganizationId);
  }
};

export const deleteUser = {
  // the last net: every known way to delete a user has already run this
  before: async (user) => {
    await prepareAccountDeletion(user.id);
  },
} satisfies NonNullable<DatabaseHooks["user"]>["delete"];
