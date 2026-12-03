import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { GuardrailsPage } from "~/modules/guardrails/guardrails-page";

export const generateMetadata = getMetadata({
  title: "organization:guardrails.title",
  description: "organization:guardrails.description",
});

/** A workspace's guardrails: the models and providers its members and keys may use. */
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
    <GuardrailsPage
      organizationId={activeOrganization.id}
      organizationSlug={organization}
      workspaceId={workspaceId}
    />
  );
}
