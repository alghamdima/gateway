import { toMemberRole } from "@workspace/auth";

import { authClient } from "~/lib/auth/client";
import { getMemberByUserId, getSession } from "~/lib/auth/server";

/**
 * Whether the signed-in user may see the account's credits: the owner and
 * admins (billing: read), not a member (SPEC B2, ORG-02). The API refuses the
 * rest either way; this lets a page say so instead of loading forever.
 */
export const canSeeCredits = async (organizationId: string) => {
  const session = await getSession();
  if (!session?.user) {
    return false;
  }
  const member = await getMemberByUserId({
    organizationId,
    userId: session.user.id,
  });
  return authClient.organization.checkRolePermission({
    permissions: { billing: ["read"] },
    role: toMemberRole(member?.role),
  });
};
