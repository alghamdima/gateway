import { deleteOrganizationForCustomer } from "../../lib/credit";
import { refuseIfPersonal } from "../../lib/personal";
import { OrganizationHooks } from "./types";

export const { beforeDeleteOrganization } = {
  // the organization is deleted here, in our order (the database, then the gateway, in one
  // transaction): Better Auth's own delete, which follows, finds nothing left to delete
  beforeDeleteOrganization: async ({ organization }) => {
    await refuseIfPersonal(organization.id);

    await deleteOrganizationForCustomer(organization.id);
  },
} satisfies OrganizationHooks;
