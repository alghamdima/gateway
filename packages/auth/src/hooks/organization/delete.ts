import { removeOrganizationFromGateway } from "@workspace/gateway-client/server";

import { refuseDeletionInFlight } from "../../lib/credit";
import { refuseIfPersonal } from "../../lib/personal";
import { OrganizationHooks } from "./types";

export const { beforeDeleteOrganization } = {
  beforeDeleteOrganization: async ({ organization }) => {
    await refuseIfPersonal(organization.id);
    await refuseDeletionInFlight(organization.id);

    await removeOrganizationFromGateway(organization.id);
  },
} satisfies OrganizationHooks;
