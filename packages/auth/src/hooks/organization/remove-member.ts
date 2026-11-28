import { refuseIfPersonal } from "../../lib/personal";
import { OrganizationHooks } from "./types";

export const { beforeRemoveMember } = {
  beforeRemoveMember: async ({ organization }) => {
    await refuseIfPersonal(organization.id);
  },
} satisfies OrganizationHooks;
