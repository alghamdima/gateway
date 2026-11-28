import { removeOrganizationFromGateway } from "@workspace/gateway-client/server";

import { refuseIfPersonal } from "../../lib/personal";
import { OrganizationHooks } from "./types";

export const { beforeDeleteOrganization } = {
  beforeDeleteOrganization: async ({ organization }) => {
    await refuseIfPersonal(organization.id);

    await removeOrganizationFromGateway(organization.id);
  },
} satisfies OrganizationHooks;
