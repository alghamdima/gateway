"use client";

import {
  parseAsBoolean,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { useEffect, useState } from "react";

import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_SORTS,
  PROVIDER_REGIONS,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import type { CatalogListData } from "./types";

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

/**
 * Search, sort, the type tabs with their counts, and the filters (CAT-01,
 * CAT-02, CAT-03, CAT-05, CAT-06). Types not switched on yet are shown as
 * coming, never as usable.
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
    query.pinned,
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
    key: "zeroRetention" | "noTraining" | "free" | "pinned",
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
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
            className="w-48"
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
        <Button variant="outline" onClick={() => setIsOpen((open) => !open)}>
          <Icons.Filter className="size-4" />
          {t("models.list.filters.title")}
          {filterCount > 0 && <Badge variant="secondary">{filterCount}</Badge>}
        </Button>
      </div>

      {isOpen && (
        <div className="bg-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-3">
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
            {data.isSignedIn &&
              toggle("pinned", t("models.list.filters.pinned"))}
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
                  pinned: null,
                })
              }
            >
              {t("models.list.filters.clear")}
            </Button>
          )}
        </div>
      )}

      <nav
        className="flex gap-1 overflow-x-auto border-b"
        aria-label={t("models.list.tabs")}
      >
        <TabLink
          isActive={!query.output}
          onClick={() => void setQuery({ output: null })}
          label={t("models.list.all")}
          count={data.counts.all}
        />
        {data.outputs.map(({ output, isEnabled }) =>
          isEnabled ? (
            <TabLink
              key={output}
              isActive={query.output === output}
              onClick={() => void setQuery({ output })}
              label={t(`models.list.output.${output}`)}
              count={data.counts.byOutput[output]}
            />
          ) : (
            <span
              key={output}
              className="text-muted-foreground flex shrink-0 items-center gap-1.5 px-3 py-2 text-sm"
            >
              {t(`models.list.output.${output}`)}
              <Badge variant="outline">{t("models.list.coming")}</Badge>
            </span>
          ),
        )}
      </nav>
    </div>
  );
};

const TabLink = ({
  isActive,
  onClick,
  label,
  count,
}: {
  readonly isActive: boolean;
  readonly onClick: () => void;
  readonly label: string;
  readonly count: number;
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-current={isActive ? "page" : undefined}
    className={
      isActive
        ? "border-primary text-foreground -mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium"
        : "text-muted-foreground hover:text-foreground shrink-0 px-3 py-2 text-sm"
    }
  >
    {label} <span className="tabular-nums">{count}</span>
  </button>
);
