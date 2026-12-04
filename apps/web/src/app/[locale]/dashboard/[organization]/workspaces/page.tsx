import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { WorkspacesPage } from "~/modules/workspaces/workspaces-page";

export const generateMetadata = getMetadata({
  title: "organization:workspaces.title",
  description: "organization:workspaces.description",
});

export default async function Page({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });

  if (!activeOrganization) {
    return notFound();
  }

  return (
    <WorkspacesPage
      organizationId={activeOrganization.id}
      organizationSlug={organization}
    />
  );
}
