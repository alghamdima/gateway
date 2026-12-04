import { getMetadata } from "~/lib/metadata";
import { ProviderPage } from "~/modules/admin/providers/provider-page";

export const generateMetadata = getMetadata({
  title: "admin:providers.accounts.title",
  description: "admin:providers.readiness.description",
});

export default async function AdminProviderPage({
  params,
}: {
  params: Promise<{ provider: string }>;
}) {
  const { provider } = await params;
  return <ProviderPage provider={decodeURIComponent(provider)} />;
}
