import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { CatalogControls } from "~/modules/marketing/models/catalog-list/controls";
import { CatalogFilters } from "~/modules/marketing/models/catalog-list/filters";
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
  "maxOutputPrice",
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

  // neither feature exists yet: shown, as OpenRouter's page has them, and switched off
  const actions = (className: string) => (
    <>
      <Button variant="outline" className={className} disabled aria-disabled>
        <Icons.Scale className="size-4" />
        {t("models.list.compare")}
      </Button>
      <Button variant="outline" className={className} disabled aria-disabled>
        {t("models.list.discover")}
      </Button>
    </>
  );

  return (
    <section
      className={cn(
        "mx-auto w-full max-w-7xl px-4 pt-6 pb-24 sm:px-6 sm:py-10",
        data && "lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-8",
      )}
    >
      {/* on desktop the filters are a sidebar at the left, as on OpenRouter's page */}
      {data && (
        <aside className="sticky top-20 max-h-[calc(100dvh-6rem)] self-start overflow-y-auto pe-1 max-lg:hidden">
          <CatalogFilters data={data} />
        </aside>
      )}
      <div className="min-w-0 space-y-4">
        <header className="flex items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("models.title")}
          </h1>
          <div className="flex gap-2 max-sm:hidden">{actions("")}</div>
        </header>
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
      </div>
      {/* on a phone the two actions sit in a bar at the bottom of the screen */}
      <div className="bg-background fixed inset-x-0 bottom-0 z-40 flex gap-2 border-t p-3 sm:hidden">
        {actions("min-w-0 flex-1")}
      </div>
    </section>
  );
}
