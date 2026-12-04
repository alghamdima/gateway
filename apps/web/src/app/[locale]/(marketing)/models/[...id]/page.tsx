import { notFound } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";
import { ModelPage } from "~/modules/marketing/models/model-page/model-page";

import type { ModelPageData } from "~/modules/marketing/models/model-page/model-page";

interface PageProps {
  params: Promise<{ id: string[]; locale: string }>;
}

/** Read on every visit: prices and figures change by the hour. */
export const dynamic = "force-dynamic";

const idOf = (segments: string[]) =>
  segments.map((part) => decodeURIComponent(part));

/** The page's data, "missing" for a model not on offer, "unavailable" when the catalog cannot be read. */
const load = async (
  segments: string[],
): Promise<ModelPageData | "missing" | "unavailable"> => {
  const [author, slug, ...rest] = idOf(segments);
  if (!author || !slug || rest.length > 0) {
    return "missing";
  }
  const response = await api.catalog.models[":author"][":slug"].$get({
    param: { author, slug },
  });
  if (response.status === 404) {
    return "missing";
  }
  if (!response.ok) {
    return "unavailable";
  }
  return response.json();
};

export async function generateMetadata({ params }: PageProps) {
  const segments = (await params).id;
  const data = await load(segments);
  const id = idOf(segments).join("/");
  return getMetadata({
    title: typeof data === "string" ? id : data.model.name,
    description: "marketing:models.description",
    canonical: pathsConfig.marketing.models.model(id),
  })({ params });
}

export default async function Page({ params }: PageProps) {
  const segments = (await params).id;
  const data = await load(segments);
  if (data === "missing") {
    return notFound();
  }
  if (data === "unavailable") {
    const { t } = await getTranslation({ ns: "marketing" });
    return (
      <Section>
        <SectionHeader>
          <SectionTitle>{idOf(segments).join("/")}</SectionTitle>
          <SectionDescription>{t("models.unavailable")}</SectionDescription>
        </SectionHeader>
      </Section>
    );
  }
  return <ModelPage data={data} />;
}
