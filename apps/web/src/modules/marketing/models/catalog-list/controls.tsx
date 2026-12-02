"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { CATALOG_SORTS } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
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

import {
  CatalogFilters,
  useCatalogFilterCount,
  useCatalogQuery,
} from "./filters";
import { useCatalogView } from "./results";

import type { CatalogListData } from "./types";
import type { CatalogListTab } from "@workspace/api/schema";
import type { Icon } from "@workspace/ui-web/icons";

const ALL = "all";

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
  "-mb-px flex h-10 min-w-10 shrink-0 items-center justify-center gap-1 border-b-2 px-1.5 text-sm sm:gap-1.5 sm:px-3";
const TAB_ACTIVE = "border-primary text-foreground font-medium";
const TAB_IDLE =
  "text-muted-foreground hover:text-foreground border-transparent";

/**
 * The toolbar and the type tabs with their counts, laid out as OpenRouter's
 * models page (owner, 2026-12-02), and below `lg` the pill that opens the
 * filters as a sheet (CAT-01, CAT-03, CAT-06). On desktop the filters are the
 * page's sidebar.
 */
export const CatalogControls = ({
  data,
}: {
  readonly data: CatalogListData;
}) => {
  const { t } = useTranslation("marketing");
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

  const sorts = CATALOG_SORTS.map((sort) => ({
    value: sort,
    label: t(`models.list.sort.${sort}`),
  }));
  const filterCount = useCatalogFilterCount();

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
                className="max-sm:h-10"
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
      </div>
      {/* below the desktop sidebar's width the filters open from a pill, above the phone's bottom bar */}
      <Button
        variant="outline"
        className="bg-background fixed end-4 bottom-20 z-40 rounded-full shadow-md sm:bottom-6 lg:hidden"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        <Icons.Filter className="size-4" />
        {t("models.list.filter")}
        {filterCount > 0 && <Badge variant="secondary">{filterCount}</Badge>}
      </Button>
      {isOpen && (
        <div className="bg-card fixed inset-x-0 bottom-0 z-50 max-h-[80dvh] overflow-y-auto rounded-t-xl border p-4 shadow-lg lg:hidden">
          <CatalogFilters data={data} onClose={() => setIsOpen(false)} />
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
