import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { NotificationsPage } from "~/modules/notifications/notifications-page";

export const generateMetadata = getMetadata({
  title: "organization:notifications.title",
  description: "organization:notifications.description",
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

  return <NotificationsPage organizationId={activeOrganization.id} />;
}
