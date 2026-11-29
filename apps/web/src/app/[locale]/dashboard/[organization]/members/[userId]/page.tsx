import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import {
  getOrganization,
  getPersonalAccountForSession,
} from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { MemberProfile } from "~/modules/members/member-profile";

export const generateMetadata = getMetadata({
  title: "organization:members.profile.title",
  description: "organization:members.profile.description",
});

/** One member's profile (SPEC ORG-07): usage, keys, workspaces, budgets and model access. */
export default async function Page({
  params,
}: {
  params: Promise<{ organization: string; userId: string }>;
}) {
  const { organization, userId } = await params;
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  // a personal account has no members (ADR 0020)
  if ((await getPersonalAccountForSession())?.id === activeOrganization.id) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  return (
    <MemberProfile
      organizationId={activeOrganization.id}
      organizationSlug={organization}
      userId={decodeURIComponent(userId)}
    />
  );
}
