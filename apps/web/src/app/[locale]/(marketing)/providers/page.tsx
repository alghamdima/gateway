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
import { ProvidersList } from "~/modules/marketing/providers/providers-list";

import type { ProviderListData } from "~/modules/marketing/providers/providers-list";

export const generateMetadata = getMetadata({
  title: "marketing:providers.title",
  description: "marketing:providers.description",
  canonical: pathsConfig.marketing.providers.index,
});

/** Read on every visit: providers come and go with the models staff publish. */
export const dynamic = "force-dynamic";

/** The providers (SPEC C10, docs/platform/plans/providers.md), as OpenRouter's /providers. */
export default async function ProvidersPage() {
  const { t } = await getTranslation({ ns: "marketing" });
  const response = await api.catalog.providers.$get();
  const data: ProviderListData | null = response.ok
    ? await response.json()
    : null;

  return (
    <Section>
      <SectionHeader>
        <SectionTitle>{t("providers.title")}</SectionTitle>
        <SectionDescription>{t("providers.description")}</SectionDescription>
      </SectionHeader>
      {data === null ? (
        <p role="alert" className="text-muted-foreground">
          {t("models.unavailable")}
        </p>
      ) : (
        <div className="w-full max-w-5xl">
          <ProvidersList data={data} />
        </div>
      )}
    </Section>
  );
}
