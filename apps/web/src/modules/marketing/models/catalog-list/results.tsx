"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useMemo, useSyncExternalStore } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { ProviderLogo } from "~/modules/common/provider-logo";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatValue } from "~/modules/marketing/models/model-page/format";

import type { CatalogListData, CatalogModel } from "./types";

const COLUMNS = [
  "input",
  "output",
  "cacheRead",
  "context",
  "latency",
  "throughput",
  "released",
  "tokens",
] as const;
type Column = (typeof COLUMNS)[number];
const DEFAULT_COLUMNS: Column[] = [
  "input",
  "output",
  "context",
  "latency",
  "throughput",
  "released",
];
const VIEW_KEY = "lemru.catalog.view";
const COLUMNS_KEY = "lemru.catalog.columns";

/** Tells this tab's readers that a stored value changed (the "storage" event only reaches other tabs). */
const STORED_EVENT = "lemru-stored";

const subscribe = (onChange: () => void) => {
  window.addEventListener("storage", onChange);
  window.addEventListener(STORED_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(STORED_EVENT, onChange);
  };
};

/**
 * A value kept in this browser (CAT-04). Read through useSyncExternalStore: the
 * server and the first render use the default, so the HTML matches, and the
 * stored value follows at once.
 */
const useStored = <T,>(
  key: string,
  fallback: T,
  isValid: (v: unknown) => v is T,
) => {
  const raw = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key),
    () => null,
  );
  const value = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(raw ?? "null");
      return isValid(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }, [raw, isValid, fallback]);
  const save = (next: T) => {
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new Event(STORED_EVENT));
  };
  return [value, save] as const;
};
const isView = (v: unknown): v is "list" | "table" =>
  v === "list" || v === "table";
const isColumns = (v: unknown): v is Column[] =>
  Array.isArray(v) && v.every((c) => COLUMNS.includes(c as Column));

/**
 * The catalog's models as a list or a table (CAT-04) with a pin on each
 * (CAT-06). The table shows SAR per 1M tokens with the USD price beside it.
 */
export const CatalogResults = ({
  data,
}: {
  readonly data: CatalogListData;
}) => {
  const { t, i18n } = useTranslation("marketing");
  const router = useRouter();
  const [view, setView] = useStored(
    VIEW_KEY,
    "list" as "list" | "table",
    isView,
  );
  const [columns, setColumns] = useStored<Column[]>(
    COLUMNS_KEY,
    DEFAULT_COLUMNS,
    isColumns,
  );
  const pins = new Set(data.pins);
  const pin = useMutation({
    mutationFn: ({
      modelId,
      isPinned,
    }: {
      modelId: string;
      isPinned: boolean;
    }): Promise<{ isPinned: boolean }> =>
      isPinned
        ? handle(api.catalog.pins.$delete)({ json: { modelId } })
        : handle(api.catalog.pins.$put)({ json: { modelId } }),
    onSuccess: () => router.refresh(),
  });
  const locale = i18n.language;
  const sar = (v: number | null) =>
    v === null ? "—" : formatValue(v, "sar", locale);
  const usd = (v: number | null) =>
    v === null
      ? null
      : new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: 4,
        }).format(v);
  const compact = (v: number | null) =>
    v === null
      ? "—"
      : new Intl.NumberFormat(locale, { notation: "compact" }).format(v);
  const date = (m: CatalogModel) => {
    const at = m.releasedOn
      ? new Date(`${m.releasedOn}T00:00:00Z`)
      : m.created
        ? new Date(m.created * 1000)
        : null;
    return at
      ? new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeZone: "UTC",
        }).format(at)
      : "—";
  };
  const shownColumns = columns.filter(
    (c) => c !== "tokens" || data.isTrafficPublic,
  );
  const cell = (m: CatalogModel, column: Column) => {
    switch (column) {
      case "input":
        // a speech or transcription model has rates of its own, each in its unit
        return m.audio ? (
          <ul className="space-y-0.5">
            {m.audio.rates.map((r) => (
              <li key={r.rate}>
                <span className="text-muted-foreground text-xs">
                  {t(`models.list.audioRate.${r.rate}`)}
                </span>{" "}
                {sar(r.sar)}
              </li>
            ))}
          </ul>
        ) : (
          <Price sar={sar(m.pricing.inputSar)} usd={usd(m.pricing.inputUsd)} />
        );
      case "output":
        return (
          <Price
            sar={sar(m.pricing.outputSar)}
            usd={usd(m.pricing.outputUsd)}
          />
        );
      case "cacheRead":
        return (
          <Price
            sar={sar(m.pricing.cacheReadSar)}
            usd={usd(m.pricing.cacheReadUsd)}
          />
        );
      case "context":
        return compact(m.contextLength);
      case "latency":
        return m.latencyMs === null
          ? "—"
          : formatValue(m.latencyMs, "ms", locale);
      case "throughput":
        return m.throughput === null
          ? "—"
          : formatValue(m.throughput, "tps", locale);
      case "released":
        return date(m);
      case "tokens":
        return compact(m.weeklyTokens);
    }
  };

  const star = (m: CatalogModel) => {
    const isPinned = pins.has(m.id);
    const label = isPinned ? t("models.list.unpin") : t("models.list.pin");
    return data.isSignedIn ? (
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label={label}
        aria-pressed={isPinned}
        disabled={pin.isPending}
        onClick={() => pin.mutate({ modelId: m.id, isPinned })}
      >
        <Icons.Star className={isPinned ? "size-4 fill-current" : "size-4"} />
      </Button>
    ) : (
      // signed out: a pin needs an account
      <TurboLink
        href={pathsConfig.auth.login}
        aria-label={label}
        className="text-muted-foreground hover:text-foreground inline-flex size-7 items-center justify-center"
      >
        <Icons.Star className="size-4" />
      </TurboLink>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {t("models.count", { count: data.models.length })}
        </p>
        <div className="flex items-center gap-1">
          {view === "table" && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="outline" size="sm">
                    <Icons.Settings className="size-4" />
                    {t("models.list.columns")}
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                {COLUMNS.filter(
                  (c) => c !== "tokens" || data.isTrafficPublic,
                ).map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c}
                    checked={columns.includes(c)}
                    onCheckedChange={(checked) =>
                      setColumns(
                        checked
                          ? COLUMNS.filter(
                              (x) => x === c || columns.includes(x),
                            )
                          : columns.filter((x) => x !== c),
                      )
                    }
                  >
                    {t(`models.list.column.${c}`)}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant={view === "list" ? "secondary" : "ghost"}
            size="icon"
            aria-label={t("models.list.viewList")}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            <Icons.List className="size-4" />
          </Button>
          <Button
            variant={view === "table" ? "secondary" : "ghost"}
            size="icon"
            aria-label={t("models.list.viewTable")}
            aria-pressed={view === "table"}
            onClick={() => setView("table")}
          >
            <Icons.Table className="size-4" />
          </Button>
        </div>
      </div>

      {data.models.length === 0 ? (
        <div className="text-muted-foreground rounded-xl border p-10 text-center text-sm">
          {t("models.list.empty")}
        </div>
      ) : view === "list" ? (
        <ul className="space-y-3">
          {data.models.map((m) => (
            // the price is what people compare: it gets its own two boxes, not a line of small print
            <li
              key={m.id}
              className="bg-card hover:border-primary/40 flex flex-col gap-3 rounded-xl border p-4 transition-colors"
            >
              <div className="flex items-start gap-3">
                <ProviderLogo url={null} name={m.author} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {m.audio ? (
                        // a speech or transcription model has no page of its own yet
                        <span className="font-semibold [overflow-wrap:anywhere]">
                          {m.name}
                        </span>
                      ) : (
                        <TurboLink
                          href={pathsConfig.marketing.models.model(m.id)}
                          className="font-semibold [overflow-wrap:anywhere] hover:underline"
                        >
                          {m.name}
                        </TurboLink>
                      )}
                      {m.isFree && (
                        <Badge variant="secondary">{t("models.free")}</Badge>
                      )}
                      {m.audio && (
                        <Badge variant="outline">
                          {t(`models.list.audioKind.${m.audio.kind}`)}
                        </Badge>
                      )}
                    </div>
                    {star(m)}
                  </div>
                  <p className="text-muted-foreground mt-0.5 flex flex-wrap gap-x-2 text-xs">
                    <span>
                      {t("models.list.by")}{" "}
                      <span className="text-foreground">{m.author}</span>
                    </span>
                    {m.contextLength !== null && (
                      <span>
                        ·{" "}
                        {t("models.list.context", {
                          value: compact(m.contextLength),
                        })}
                      </span>
                    )}
                    {data.isTrafficPublic && m.weeklyTokens !== null && (
                      <span className="tabular-nums">
                        ·{" "}
                        {t("models.list.weeklyTokens", {
                          value: compact(m.weeklyTokens),
                        })}
                      </span>
                    )}
                  </p>
                </div>
              </div>
              {m.description && (
                <p className="text-muted-foreground line-clamp-2 text-sm">
                  {m.description}
                </p>
              )}
              <dl className="grid grid-cols-2 gap-2">
                {(m.audio
                  ? m.audio.rates.map(
                      (r) => [`audioRate.${r.rate}`, r.sar] as const,
                    )
                  : ([
                      ["inputPerMillion", m.pricing.inputSar],
                      ["outputPerMillion", m.pricing.outputSar],
                    ] as const)
                ).map(([label, value]) => (
                  <div key={label} className="bg-muted/60 rounded-lg px-3 py-2">
                    <dt className="text-muted-foreground text-xs">
                      {t(`models.list.${label}`)}
                    </dt>
                    <dd className="font-semibold tabular-nums">
                      {m.isFree ? t("models.free") : sar(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <Table className="min-w-[48rem]">
            <TableHeader>
              <TableRow>
                <TableHead>{t("models.columns.model")}</TableHead>
                {shownColumns.map((c) => (
                  <TableHead key={c} className="text-right">
                    {t(`models.list.column.${c}`)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.models.map((m) => (
                <TableRow key={m.id}>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      {m.audio ? (
                        // a speech or transcription model has no page of its own yet
                        <span className="font-medium">{m.name}</span>
                      ) : (
                        <TurboLink
                          href={pathsConfig.marketing.models.model(m.id)}
                          className="font-medium hover:underline"
                        >
                          {m.name}
                        </TurboLink>
                      )}
                      {m.isFree && (
                        <Badge variant="secondary">{t("models.free")}</Badge>
                      )}
                      {star(m)}
                    </div>
                    <code dir="ltr" className="text-muted-foreground text-xs">
                      {m.id}
                    </code>
                  </TableCell>
                  {shownColumns.map((c) => (
                    <TableCell
                      key={c}
                      className="text-right whitespace-nowrap tabular-nums"
                    >
                      {cell(m, c)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="text-muted-foreground text-xs">{t("models.priceNote")}</p>
    </div>
  );
};

/** "SAR 7.50" with "(USD 2.00)" beside it, as CAT-04 asks. */
const Price = ({
  sar,
  usd,
}: {
  readonly sar: string;
  readonly usd: string | null;
}) => (
  <span>
    {sar}
    {usd && (
      <span className="text-muted-foreground block text-xs">({usd})</span>
    )}
  </span>
);
