import { notFound } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";
import { ProviderPage } from "~/modules/marketing/providers/provider-page";

import type { ProviderPageData } from "~/modules/marketing/providers/provider-page";

interface PageProps {
  params: Promise<{ id: string; locale: string }>;
}

/** Read on every visit: models and figures change. */
export const dynamic = "force-dynamic";

const load = async (
  id: string,
): Promise<ProviderPageData | "missing" | "unavailable"> => {
  const response = await api.catalog.providers[":id"].$get({ param: { id } });
  if (response.status === 404 || response.status === 400) {
    return "missing";
  }
  if (!response.ok) {
    return "unavailable";
  }
  return response.json();
};

export async function generateMetadata({ params }: PageProps) {
  const id = decodeURIComponent((await params).id);
  const data = await load(id);
  return getMetadata({
    title: typeof data === "string" ? id : data.name,
    description: "marketing:providers.description",
    canonical: pathsConfig.marketing.providers.provider(id),
  })({ params });
}

/** A provider's page (SPEC C10); a provider with no model on offer is not found. */
export default async function Page({ params }: PageProps) {
  const id = decodeURIComponent((await params).id);
  const data = await load(id);
  if (data === "missing") {
    return notFound();
  }
  if (data === "unavailable") {
    const { t } = await getTranslation({ ns: "marketing" });
    return (
      <Section>
        <SectionHeader>
          <SectionTitle>{id}</SectionTitle>
          <SectionDescription>{t("models.unavailable")}</SectionDescription>
        </SectionHeader>
      </Section>
    );
  }
  return <ProviderPage data={data} />;
}
