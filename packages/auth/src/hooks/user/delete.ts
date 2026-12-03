import { APIError } from "better-auth/api";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { removeOrganizationFromGateway } from "@workspace/gateway-client/server";

import { refuseDeletionInFlight } from "../../lib/credit";
import { getPersonalOrganizationId } from "../../lib/personal";
import { getOrganizationsBlockingAccountDeletion } from "../../lib/server";
import { DatabaseHooks } from "../types";

const personalOrganizationIdByDeletedUser = new WeakMap<object, string>();

/**
 * Refuses an account deletion that must not happen, and takes the personal
 * account out of the gateway (ADR 0004, ADR 0020). Run this before anything is
 * deleted: Better Auth removes the user's sessions and sign-in accounts
 * before the user row's own delete hook runs, so a refusal there would leave
 * a user who can no longer sign in. Safe to repeat.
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

  // the personal account goes with its user, unless a request of it is in
  // flight: its keys and customer leave the gateway first, and a gateway
  // failure stops the deletion, as it does for an organization
  const personalOrganizationId = await getPersonalOrganizationId(userId);
  if (personalOrganizationId) {
    await refuseDeletionInFlight(personalOrganizationId);
    await removeOrganizationFromGateway(personalOrganizationId);
  }
  return { personalOrganizationId };
};

export const deleteUser = {
  before: async (user) => {
    // the last net: every known way to delete a user has already run this
    const { personalOrganizationId } = await prepareAccountDeletion(user.id);
    if (personalOrganizationId) {
      personalOrganizationIdByDeletedUser.set(user, personalOrganizationId);
    }
  },
  after: async (user) => {
    const personalOrganizationId =
      personalOrganizationIdByDeletedUser.get(user);
    personalOrganizationIdByDeletedUser.delete(user);
    if (personalOrganizationId) {
      await db
        .delete(organization)
        .where(eq(organization.id, personalOrganizationId));
    }
  },
} satisfies NonNullable<DatabaseHooks["user"]>["delete"];
