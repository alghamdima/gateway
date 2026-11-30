import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { ManagementKeysPage } from "~/modules/management-keys/management-keys-page";

export const generateMetadata = getMetadata({
  title: "organization:managementKeys.title",
  description: "organization:managementKeys.description",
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

  return <ManagementKeysPage organizationId={activeOrganization.id} />;
}
