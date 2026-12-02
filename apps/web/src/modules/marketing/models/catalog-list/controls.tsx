"use client";

import {
  parseAsBoolean,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_SORTS,
  PROVIDER_REGIONS,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import { useCatalogView } from "./results";

import type { CatalogListData } from "./types";
import type { CatalogListTab } from "@workspace/api/schema";
import type { Icon } from "@workspace/ui-web/icons";

/** The catalog's URL state (CAT-01): a filtered list can be shared, and the server answers it. */
const parsers = {
  q: parseAsString,
  output: parseAsString,
  sort: parseAsStringLiteral(CATALOG_SORTS),
  input: parseAsStringLiteral(CATALOG_INPUT_MODALITIES),
  provider: parseAsString,
  author: parseAsString,
  minContext: parseAsInteger,
  maxPrice: parseAsInteger,
  region: parseAsStringLiteral(PROVIDER_REGIONS),
  zeroRetention: parseAsBoolean,
  noTraining: parseAsBoolean,
  free: parseAsBoolean,
  pinned: parseAsBoolean,
};

export const useCatalogQuery = () =>
  useQueryStates(parsers, { shallow: false });

const ALL = "all";
const CONTEXTS = [8_000, 32_000, 128_000, 1_000_000] as const;
const PRICES = [1, 5, 20, 100] as const;

const TAB_ICONS: Record<CatalogListTab, Icon> = {
  text: Icons.Type,
  image: Icons.Image,
  video: Icons.Video,
  speech: Icons.AudioLines,
  decisions: Icons.Gavel,
  embeddings: Icons.Boxes,
  rerank: Icons.ArrowUpDown,
  transcription: Icons.Mic,
  audio: Icons.AudioWaveform,
};

const TAB =
  "-mb-px flex h-10 shrink-0 items-center gap-1 border-b-2 px-1.5 text-sm sm:gap-1.5 sm:px-3";
const TAB_ACTIVE = "border-primary text-foreground font-medium";
const TAB_IDLE =
  "text-muted-foreground hover:text-foreground border-transparent";

/**
 * The toolbar and the type tabs with their counts, laid out as OpenRouter's
 * models page (owner, 2026-12-02), and the filters (CAT-01, CAT-02, CAT-03,
 * CAT-05, CAT-06).
 */
export const CatalogControls = ({
  data,
}: {
  readonly data: CatalogListData;
}) => {
  const { t, i18n } = useTranslation("marketing");
  const [query, setQuery] = useCatalogQuery();
  const [search, setSearch] = useState(query.q ?? "");
  const [isOpen, setIsOpen] = useState(false);
  const [view, setView] = useCatalogView();

  // the search reaches the URL once typing pauses
  useEffect(() => {
    const timer = setTimeout(() => {
      if ((query.q ?? "") !== search) void setQuery({ q: search || null });
    }, 300);
    return () => clearTimeout(timer);
  }, [search, query.q, setQuery]);

  const compact = (value: number) =>
    new Intl.NumberFormat(i18n.language, { notation: "compact" }).format(value);
  const sar = (value: number) =>
    new Intl.NumberFormat(i18n.language, {
      style: "currency",
      currency: "SAR",
      maximumFractionDigits: 0,
    }).format(value);
  const sorts = CATALOG_SORTS.map((sort) => ({
    value: sort,
    label: t(`models.list.sort.${sort}`),
  }));
  const filterCount = [
    query.input,
    query.provider,
    query.author,
    query.minContext,
    query.maxPrice,
    query.region,
    query.zeroRetention,
    query.noTraining,
    query.free,
  ].filter((value) => value !== null && value !== false).length;

  const choose = (
    key: "input" | "provider" | "author" | "region",
    label: string,
    options: readonly { value: string; label: string }[],
  ) => {
    const items = [
      { value: ALL, label: t("models.list.filters.any") },
      ...options,
    ];
    return (
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium">{label}</span>
        <Select
          items={items}
          value={query[key] ?? ALL}
          onValueChange={(value) =>
            void setQuery({ [key]: value === ALL ? null : value })
          }
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
    );
  };
  const atLeast = (
    key: "minContext" | "maxPrice",
    label: string,
    values: readonly number[],
    show: (value: number) => string,
  ) => {
    const items = [
      { value: ALL, label: t("models.list.filters.any") },
      ...values.map((value) => ({ value: String(value), label: show(value) })),
    ];
    return (
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium">{label}</span>
        <Select
          items={items}
          value={query[key] === null ? ALL : String(query[key])}
          onValueChange={(value) =>
            void setQuery({ [key]: value === ALL ? null : Number(value) })
          }
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
    );
  };
  const toggle = (
    key: "zeroRetention" | "noTraining" | "free",
    label: string,
  ) => (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox
        checked={query[key] === true}
        onCheckedChange={(checked) =>
          void setQuery({ [key]: checked ? true : null })
        }
      />
      {label}
    </label>
  );

  const variants = [{ value: ALL, label: t("models.list.allVariants") }];
  const tabs = data.outputs.map(({ output }) => output);
  const activeTab = tabs.findIndex((output) => output === query.output);
  // The row takes as many tabs as fit its width, on any screen; only the ones that do not fit go
  // under "More", and "More" is not there when all fit. Every tab is laid out (the ones that do
  // not fit invisibly), so the row can be measured again when its width changes.
  const tabsRow = useRef<HTMLElement>(null);
  const [fits, setFits] = useState(tabs.length);
  useLayoutEffect(() => {
    const row = tabsRow.current;
    if (!row) return;
    const measure = () => {
      const widths = [...row.querySelectorAll<HTMLElement>("[data-tab]")].map(
        (tab) => tab.offsetWidth,
      );
      const all =
        row.querySelector<HTMLElement>("[data-all]")?.offsetWidth ?? 0;
      const more =
        row.querySelector<HTMLElement>("[data-more]")?.offsetWidth ?? 0;
      const total = widths.reduce((sum, width) => sum + width, all);
      if (total <= row.clientWidth) return setFits(widths.length);
      let used = all + more;
      let count = 0;
      for (const width of widths) {
        if (used + width > row.clientWidth) break;
        used += width;
        count++;
      }
      setFits(count);
    };
    measure();
    // the row's width changes with the screen, a tab's with its count
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const tab of row.querySelectorAll("[data-tab]")) observer.observe(tab);
    return () => observer.disconnect();
  }, []);
  const tabText = (output: CatalogListTab) => {
    const TabIcon = TAB_ICONS[output];
    return (
      <>
        <TabIcon className="size-4" />
        {t(`models.list.output.${output}`)}
        <span className="tabular-nums">{data.counts.byOutput[output]}</span>
      </>
    );
  };
  const filtersButton = (className: string) => (
    <Button
      variant="outline"
      className={className}
      aria-expanded={isOpen}
      onClick={() => setIsOpen((open) => !open)}
    >
      <Icons.Filter className="size-4" />
      <span className="max-sm:hidden">{t("models.list.filters.title")}</span>
      <span className="sm:hidden">{t("models.list.filter")}</span>
      {filterCount > 0 && <Badge variant="secondary">{filterCount}</Badge>}
    </Button>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative order-1 min-w-0 flex-1 sm:min-w-40">
          <Icons.Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            type="search"
            className="pl-9"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("models.list.search")}
            aria-label={t("models.list.search")}
          />
        </div>
        <div className="bg-muted order-2 flex shrink-0 rounded-md p-0.5 sm:order-6">
          {(["list", "table"] as const).map((option) => {
            const ViewIcon = option === "list" ? Icons.List : Icons.Table;
            return (
              <Button
                key={option}
                variant={view === option ? "outline" : "ghost"}
                size="sm"
                aria-label={t(
                  option === "list"
                    ? "models.list.viewList"
                    : "models.list.viewTable",
                )}
                aria-pressed={view === option}
                onClick={() => setView(option)}
              >
                <ViewIcon className="size-4" />
                <span className="max-sm:hidden">
                  {t(`models.list.${option}`)}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="order-3 basis-full sm:hidden" />
        <Select
          items={sorts}
          value={query.sort ?? "newest"}
          onValueChange={(value) =>
            void setQuery({
              sort:
                value === "newest"
                  ? null
                  : (value as (typeof CATALOG_SORTS)[number]),
            })
          }
        >
          <SelectTrigger
            className="order-4 min-w-0 flex-1 sm:w-44 sm:flex-none"
            aria-label={t("models.list.sortLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sorts.map((sort) => (
              <SelectItem key={sort.value} value={sort.value}>
                {sort.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* one choice for now: our models have no variants yet */}
        <Select items={variants} value={ALL}>
          <SelectTrigger
            className="text-muted-foreground order-4 min-w-0 flex-1 sm:w-40 sm:flex-none"
            aria-label={t("models.list.variantsLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("models.list.allVariants")}</SelectItem>
          </SelectContent>
        </Select>
        {data.isSignedIn ? (
          <Button
            variant="outline"
            className="order-5 max-sm:w-10 max-sm:px-0"
            aria-pressed={query.pinned === true}
            onClick={() =>
              void setQuery({ pinned: query.pinned ? null : true })
            }
          >
            <Icons.Star
              className={query.pinned ? "size-4 fill-current" : "size-4"}
            />
            <span className="max-sm:sr-only">{t("models.list.pinned")}</span>
          </Button>
        ) : (
          // signed out: a pin needs an account
          <TurboLink
            href={pathsConfig.auth.login}
            className={cn(
              buttonVariants({ variant: "outline" }),
              "order-5 max-sm:w-10 max-sm:px-0",
            )}
          >
            <Icons.Star className="size-4" />
            <span className="max-sm:sr-only">{t("models.list.pinned")}</span>
          </TurboLink>
        )}
        {filtersButton("order-5 max-sm:hidden")}
      </div>
      {/* on a phone the filters open from a pill above the bottom bar */}
      {filtersButton(
        "bg-background fixed end-4 bottom-20 z-40 rounded-full shadow-md sm:hidden",
      )}

      {isOpen && (
        <div className="bg-card grid gap-4 border p-4 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-50 max-sm:max-h-[80dvh] max-sm:overflow-y-auto max-sm:rounded-t-xl max-sm:shadow-lg sm:grid-cols-2 sm:rounded-xl lg:grid-cols-3">
          <div className="flex items-center justify-between sm:hidden">
            <span className="font-medium">
              {t("models.list.filters.title")}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("models.list.filters.close")}
              onClick={() => setIsOpen(false)}
            >
              <Icons.X className="size-4" />
            </Button>
          </div>
          {choose(
            "input",
            t("models.list.filters.input"),
            CATALOG_INPUT_MODALITIES.map((m) => ({
              value: m,
              label: t(`models.list.modality.${m}`),
            })),
          )}
          {choose(
            "provider",
            t("models.list.filters.provider"),
            data.providers.map((p) => ({ value: p, label: p })),
          )}
          {choose(
            "author",
            t("models.list.filters.author"),
            data.authors.map((a) => ({ value: a, label: a })),
          )}
          {atLeast(
            "minContext",
            t("models.list.filters.minContext"),
            CONTEXTS,
            (v) => t("models.list.filters.atLeast", { value: compact(v) }),
          )}
          {atLeast("maxPrice", t("models.list.filters.maxPrice"), PRICES, (v) =>
            t("models.list.filters.atMost", { value: sar(v) }),
          )}
          {choose(
            "region",
            t("models.list.filters.region"),
            PROVIDER_REGIONS.map((r) => ({
              value: r,
              label: t(`models.list.region.${r}`),
            })),
          )}
          <div className="flex flex-col gap-2 sm:col-span-2 lg:col-span-3">
            {toggle("zeroRetention", t("models.list.filters.zeroRetention"))}
            {toggle("noTraining", t("models.list.filters.noTraining"))}
            {toggle("free", t("models.list.filters.free"))}
          </div>
          {filterCount > 0 && (
            <Button
              variant="ghost"
              className="justify-self-start"
              onClick={() =>
                void setQuery({
                  input: null,
                  provider: null,
                  author: null,
                  minContext: null,
                  maxPrice: null,
                  region: null,
                  zeroRetention: null,
                  noTraining: null,
                  free: null,
                })
              }
            >
              {t("models.list.filters.clear")}
            </Button>
          )}
        </div>
      )}

      <nav
        ref={tabsRow}
        className="relative flex overflow-hidden border-b"
        aria-label={t("models.list.tabs")}
      >
        <button
          type="button"
          data-all
          onClick={() => void setQuery({ output: null })}
          aria-current={query.output ? undefined : "page"}
          className={cn(TAB, query.output ? TAB_IDLE : TAB_ACTIVE)}
        >
          {t("models.list.all")}
        </button>
        {tabs.map((output, index) => (
          <button
            key={output}
            type="button"
            data-tab
            onClick={() => void setQuery({ output })}
            aria-current={query.output === output ? "page" : undefined}
            // one that does not fit stays laid out for measuring, out of sight and out of reach
            aria-hidden={index >= fits}
            tabIndex={index >= fits ? -1 : undefined}
            className={cn(
              TAB,
              query.output === output ? TAB_ACTIVE : TAB_IDLE,
              index >= fits && "pointer-events-none invisible absolute",
            )}
          >
            {tabText(output)}
          </button>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                data-more
                aria-hidden={fits >= tabs.length}
                tabIndex={fits >= tabs.length ? -1 : undefined}
                className={cn(
                  TAB,
                  activeTab >= fits ? TAB_ACTIVE : TAB_IDLE,
                  fits >= tabs.length &&
                    "pointer-events-none invisible absolute",
                )}
              >
                {t("models.list.more")}
                <Icons.ChevronDown className="size-4" />
              </button>
            }
          />
          <DropdownMenuContent align="end" className="min-w-48">
            {tabs.slice(fits).map((output) => (
              <DropdownMenuItem
                key={output}
                className={cn(
                  "min-h-10",
                  query.output === output && "font-medium",
                )}
                onClick={() => void setQuery({ output })}
              >
                {tabText(output)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </nav>
    </div>
  );
};
