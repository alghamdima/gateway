import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { canSeeCredits } from "~/modules/credits/can-see-credits";
import { CreditsNotYours } from "~/modules/credits/credits-not-yours";
import { CreditsPage } from "~/modules/credits/credits-page";

export const generateMetadata = getMetadata({
  title: "organization:credits.title",
  description: "organization:credits.description",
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

  // a member does not see credits (SPEC B2): say so rather than fail to load
  if (!(await canSeeCredits(activeOrganization.id))) {
    return <CreditsNotYours />;
  }

  return <CreditsPage organizationId={activeOrganization.id} />;
}
