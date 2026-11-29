import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { WorkspacePage } from "~/modules/workspaces/workspace-page";

export const generateMetadata = getMetadata({
  title: "organization:workspaces.title",
  description: "organization:workspaces.description",
});

/** One workspace's own page: its budgets, members, settings and history. */
export default async function Page({
  params,
}: {
  params: Promise<{ organization: string; workspaceId: string }>;
}) {
  const { organization, workspaceId } = await params;
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  return (
    <WorkspacePage
      organizationId={activeOrganization.id}
      organizationSlug={organization}
      workspaceId={workspaceId}
    />
  );
}
