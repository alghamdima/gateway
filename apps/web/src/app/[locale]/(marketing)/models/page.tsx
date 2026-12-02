import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { CatalogControls } from "~/modules/marketing/models/catalog-list/controls";
import { CatalogResults } from "~/modules/marketing/models/catalog-list/results";

import type { CatalogListData } from "~/modules/marketing/models/catalog-list/types";

export const generateMetadata = getMetadata({
  title: "marketing:models.title",
  description: "marketing:models.description",
  canonical: pathsConfig.marketing.models.index,
});

/** Read on every visit: the list follows the search and filters in the URL. */
export const dynamic = "force-dynamic";

const QUERY_KEYS = [
  "q",
  "output",
  "sort",
  "input",
  "provider",
  "author",
  "minContext",
  "maxPrice",
  "region",
  "zeroRetention",
  "noTraining",
  "free",
  "pinned",
] as const;

/**
 * The model catalog (docs/platform/plans/model-page.md, stage 9; SPEC CAT-01
 * to CAT-06): searched, filtered and sorted by the API from the URL, so a
 * filtered list can be shared and works without scripts.
 */
export default async function ModelsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [searchParams, { t }] = await Promise.all([
    props.searchParams,
    getTranslation({ ns: "marketing" }),
  ]);
  const query = Object.fromEntries(
    QUERY_KEYS.flatMap((key) => {
      const value = searchParams[key];
      const first = Array.isArray(value) ? value[0] : value;
      return first ? [[key, first]] : [];
    }),
  );
  const response = await api.catalog.models.$get({ query });
  const data: CatalogListData | null = response.ok
    ? await response.json()
    : null;

  return (
    <section className="mx-auto w-full max-w-5xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
      {/* OpenRouter's Compare and Discover Models go here, and in a bar at the bottom on a phone,
          once those features exist (owner, 2026-12-02: hidden until then) */}
      <h1 className="text-2xl font-semibold tracking-tight">
        {t("models.title")}
      </h1>
      {data === null ? (
        <p role="alert" className="text-muted-foreground">
          {response.status === 400
            ? t("models.list.badQuery")
            : t("models.unavailable")}
        </p>
      ) : (
        <>
          <CatalogControls data={data} />
          <CatalogResults data={data} />
        </>
      )}
    </section>
  );
}
