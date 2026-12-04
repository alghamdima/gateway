import { completeOnboarding, refuseIfPersonal } from "../../lib/personal";
import { OrganizationHooks } from "./types";

export const { beforeAddMember, afterAcceptInvitation } = {
  beforeAddMember: async ({ organization }) => {
    await refuseIfPersonal(organization.id);
  },
  afterAcceptInvitation: async ({ user }) => {
    // someone who joins by invitation is there for the organization and is
    // not shown the welcome wizard (ONB-13)
    await completeOnboarding(user.id, "organization");
  },
} satisfies OrganizationHooks;
