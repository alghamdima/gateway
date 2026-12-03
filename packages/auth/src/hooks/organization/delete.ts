import { removeOrganizationFromGateway } from "@workspace/gateway-client/server";

import { refuseDeletionWithMoney } from "../../lib/credit";
import { refuseIfPersonal } from "../../lib/personal";
import { OrganizationHooks } from "./types";

export const { beforeDeleteOrganization } = {
  beforeDeleteOrganization: async ({ organization }) => {
    await refuseIfPersonal(organization.id);
    await refuseDeletionWithMoney(organization.id, "organization");

    await removeOrganizationFromGateway(organization.id);
  },
} satisfies OrganizationHooks;
