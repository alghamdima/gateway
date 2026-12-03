import { getMoneyHeld } from "@workspace/auth/credit";
import { auth, isPersonalOrganization } from "@workspace/auth/server";
import { and, eq } from "@workspace/db";
import { invitation, member, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { removeOrganizationFromGateway } from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import type {
  UpdateMemberPayload,
  UpdateOrganizationPayload,
} from "@workspace/auth";

// A personal account has one member, its owner, and goes when the user's
// account is deleted (ADR 0020): staff cannot rename it, delete it on its own
// or change its membership either.
const refusePersonalAccount = async (organizationId: string) => {
  if (await isPersonalOrganization(organizationId)) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      message:
        "This is a user's personal account: it cannot be renamed, deleted or given members. Delete the user's account to remove it.",
    });
  }
};

/**
 * An organization that holds money is not deleted: its credit account would go with it while its
 * ledger entries stay (they are never deleted), and the daily reconciliation would report it for
 * ever. Staff bring it to zero first, with an adjustment or a refund, each audited.
 */
const refuseWhileItHoldsMoney = async (
  ...check: Parameters<typeof getMoneyHeld>
) => {
  if (await getMoneyHeld(...check)) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      message:
        "This organization still has a balance or an open hold. Bring its balance to zero with a credit adjustment or a refund, wait for its open requests to settle, then delete it.",
    });
  }
};

/**
 * Its keys and customer leave the gateway first (ADR 0004); a gateway failure stops the deletion.
 * One transaction: the account's row stays locked from the check to the delete, so no credit
 * arrives in between.
 */
export const deleteOrganization = async ({ id }: { id: string }) => {
  await refusePersonalAccount(id);
  return db.transaction(async (tx) => {
    await refuseWhileItHoldsMoney(id, tx);
    await removeOrganizationFromGateway(id);
    return tx.delete(organization).where(eq(organization.id, id));
  });
};

export const updateOrganization = async ({
  id,
  data,
}: {
  id: string;
  data: UpdateOrganizationPayload;
}) => {
  await refusePersonalAccount(id);
  if (typeof data.slug === "string") {
    const current = await db.query.organization.findFirst({
      where: eq(organization.id, id),
      columns: { slug: true },
    });

    if (current?.slug !== data.slug) {
      let check: { status: boolean };
      try {
        check = await auth.api.checkOrganizationSlug({
          body: { slug: data.slug },
        });
      } catch {
        check = { status: false };
      }

      if (!check.status) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "organization:error.slugNotAvailable",
        });
      }
    }
  }

  return db.update(organization).set(data).where(eq(organization.id, id));
};

export const deleteOrganizationInvitation = async ({
  id,
  organizationId,
}: {
  id: string;
  organizationId: string;
}) =>
  db
    .delete(invitation)
    .where(
      and(eq(invitation.id, id), eq(invitation.organizationId, organizationId)),
    );

export const deleteOrganizationMember = async ({
  id,
  organizationId,
}: {
  id: string;
  organizationId: string;
}) => {
  await refusePersonalAccount(organizationId);
  return db
    .delete(member)
    .where(and(eq(member.id, id), eq(member.organizationId, organizationId)));
};

export const updateOrganizationMember = async ({
  id,
  organizationId,
  data,
}: {
  id: string;
  organizationId: string;
  data: UpdateMemberPayload;
}) => {
  await refusePersonalAccount(organizationId);
  return db
    .update(member)
    .set(data)
    .where(and(eq(member.id, id), eq(member.organizationId, organizationId)));
};
