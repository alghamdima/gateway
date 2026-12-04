import { and, eq, sql } from "@workspace/db";
import { member, organization, personalAccount } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { MemberRole } from "../types";

export const getOrganizationsBlockingAccountDeletion = ({
  userId,
}: {
  userId: string;
}) => {
  return db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
    })
    .from(organization)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, organization.id),
        eq(member.userId, userId),
        eq(member.role, MemberRole.OWNER),
      ),
    )
    .where(
      and(
        eq(
          sql<number>`(
          select count(*)
          from ${member} as owners
          where owners.organization_id = ${organization.id}
            and owners.role = ${MemberRole.OWNER}
        )`,
          1,
        ),
        // the personal account is deleted with its user (ADR 0020)
        sql`not exists (
          select 1 from ${personalAccount}
          where ${personalAccount.organizationId} = ${organization.id}
        )`,
      ),
    );
};

export const canLeaveOrganization = async ({
  organizationId,
  userId,
}: {
  organizationId: string;
  userId: string;
}) => {
  const otherOwners = await db.query.member.findMany({
    where: (member, { eq, and, not }) =>
      and(
        eq(member.organizationId, organizationId),
        eq(member.role, MemberRole.OWNER),
        not(eq(member.userId, userId)),
      ),
  });

  return otherOwners.length > 0;
};
