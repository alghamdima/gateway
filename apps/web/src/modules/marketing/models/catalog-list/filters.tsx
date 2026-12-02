"use client";

import {
  parseAsBoolean,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import type { CatalogListData } from "./types";
import type { Icon } from "@workspace/ui-web/icons";
import type { ReactNode } from "react";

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
const NO_FILTERS = {
  input: null,
  provider: null,
  author: null,
  minContext: null,
  maxPrice: null,
  region: null,
  zeroRetention: null,
  noTraining: null,
  free: null,
};

/** How many filters are on. */
export const useCatalogFilterCount = () => {
  const [query] = useCatalogQuery();
  return [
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
};

/**
 * The catalog's filters as collapsible sections, in the order of OpenRouter's
 * models page, then our own (owner, 2026-12-02; CAT-01, CAT-02, CAT-05). One
 * implementation: the desktop sidebar and the sheet below `lg` both show it.
 */
export const CatalogFilters = ({
  data,
  onClose,
}: {
  readonly data: CatalogListData;
  /** Given by the sheet, which has a close button. */
  readonly onClose?: () => void;
}) => {
  const { t, i18n } = useTranslation("marketing");
  const [query, setQuery] = useCatalogQuery();
  const filterCount = useCatalogFilterCount();

  const compact = (value: number) =>
    new Intl.NumberFormat(i18n.language, { notation: "compact" }).format(value);
  const sar = (value: number) =>
    new Intl.NumberFormat(i18n.language, {
      style: "currency",
      currency: "SAR",
      maximumFractionDigits: 0,
    }).format(value);

  const choose = (
    label: string,
    value: string | number | null,
    onChange: (value: string | null) => void,
    options: readonly { value: string; label: string }[],
  ) => {
    const items = [
      { value: ALL, label: t("models.list.filters.any") },
      ...options,
    ];
    return (
      <Select
        items={items}
        value={value === null ? ALL : String(value)}
        onValueChange={(next) => onChange(next === ALL ? null : next)}
      >
        <SelectTrigger className="w-full" aria-label={label}>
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
    );
  };
  const toggle = (
    key: "zeroRetention" | "noTraining" | "free",
    label: string,
  ) =>
    check(
      label,
      query[key] === true,
      (isChecked) => void setQuery({ [key]: isChecked ? true : null }),
    );

  const inputTitle = t("models.list.filters.input");
  const contextTitle = t("models.list.filters.minContext");
  const priceTitle = t("models.list.filters.maxPrice");
  const providerTitle = t("models.list.filters.provider");
  const authorTitle = t("models.list.filters.author");
  const regionTitle = t("models.list.filters.region");

  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-9 items-center gap-2">
        <span className="font-medium">{t("models.list.filters.title")}</span>
        {filterCount > 0 && (
          <>
            <Badge variant="secondary">{filterCount}</Badge>
            <Button
              variant="ghost"
              size="sm"
              className="ms-auto"
              onClick={() => void setQuery(NO_FILTERS)}
            >
              {t("models.list.filters.clear")}
            </Button>
          </>
        )}
        {onClose && (
          <Button
            variant="ghost"
            size="icon"
            className={filterCount > 0 ? undefined : "ms-auto"}
            aria-label={t("models.list.filters.close")}
            onClick={onClose}
          >
            <Icons.X className="size-4" />
          </Button>
        )}
      </div>

      <Section icon={Icons.LogIn} title={inputTitle}>
        {/* one at a time: ticking one unticks the other */}
        {CATALOG_INPUT_MODALITIES.map((modality) =>
          check(
            t(`models.list.modality.${modality}`),
            query.input === modality,
            (isChecked) =>
              void setQuery({ input: isChecked ? modality : null }),
          ),
        )}
      </Section>
      <Section icon={Icons.Layers} title={contextTitle}>
        {choose(
          contextTitle,
          query.minContext,
          (value) =>
            void setQuery({
              minContext: value === null ? null : Number(value),
            }),
          CONTEXTS.map((value) => ({
            value: String(value),
            label: t("models.list.filters.atLeast", { value: compact(value) }),
          })),
        )}
      </Section>
      <Section icon={Icons.HandCoins} title={priceTitle}>
        {choose(
          priceTitle,
          query.maxPrice,
          (value) =>
            void setQuery({ maxPrice: value === null ? null : Number(value) }),
          PRICES.map((value) => ({
            value: String(value),
            label: t("models.list.filters.atMost", { value: sar(value) }),
          })),
        )}
      </Section>
      <Section icon={Icons.Building} title={providerTitle}>
        {choose(
          providerTitle,
          query.provider,
          (provider) => void setQuery({ provider }),
          data.providers.map((p) => ({ value: p, label: p })),
        )}
      </Section>
      <Section icon={Icons.UsersRound} title={authorTitle}>
        {choose(
          authorTitle,
          query.author,
          (author) => void setQuery({ author }),
          data.authors.map((a) => ({ value: a, label: a })),
        )}
      </Section>

      {/* our own filters, which OpenRouter's page does not have */}
      <div className="mt-2 flex flex-col gap-1 border-t pt-2">
        <Section icon={Icons.Globe2} title={regionTitle}>
          {choose(
            regionTitle,
            query.region,
            (value) =>
              void setQuery({
                region: PROVIDER_REGIONS.find((r) => r === value) ?? null,
              }),
            PROVIDER_REGIONS.map((r) => ({
              value: r,
              label: t(`models.list.region.${r}`),
            })),
          )}
        </Section>
        <Section
          icon={Icons.EyeOff}
          title={t("models.list.filters.zeroRetentionTitle")}
        >
          {toggle("zeroRetention", t("models.list.filters.zeroRetention"))}
        </Section>
        <Section
          icon={Icons.Lock}
          title={t("models.list.filters.noTrainingTitle")}
        >
          {toggle("noTraining", t("models.list.filters.noTraining"))}
        </Section>
        <Section icon={Icons.Gift} title={t("models.list.filters.freeTitle")}>
          {toggle("free", t("models.list.filters.free"))}
        </Section>
      </div>
    </div>
  );
};

const check = (
  label: string,
  isChecked: boolean,
  onChange: (isChecked: boolean) => void,
) => (
  <label
    key={label}
    className="flex min-h-10 items-center gap-2.5 text-sm lg:min-h-8"
  >
    <Checkbox checked={isChecked} onCheckedChange={onChange} />
    {label}
  </label>
);

/** One filter: its icon, its title and a chevron that folds it; open at first. */
const Section = ({
  icon: SectionIcon,
  title,
  children,
}: {
  readonly icon: Icon;
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <details open className="group">
    <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
      <SectionIcon className="text-muted-foreground size-4" />
      <span className="min-w-0 flex-1">{title}</span>
      <Icons.ChevronDown className="text-muted-foreground size-4 transition-transform group-open:rotate-180" />
    </summary>
    <div className="flex flex-col gap-1 pt-1 pb-3">{children}</div>
  </details>
);
