"use client";

import {
  parseAsBoolean,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";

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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { ProviderLogo } from "~/modules/common/provider-logo";
import { TurboLink } from "~/modules/common/turbo-link";

import { Modalities } from "./modalities";
import { countryName, retentionOf, termTone, trainingOf } from "./terms";

import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

export type ProviderListData = InferResponseType<
  typeof api.catalog.providers.$get,
  200
>;
type Provider = ProviderListData["providers"][number];

const TRAINING = ["no", "yes", "unknown"] as const;
const RETENTION = ["zero", "limited", "unknown"] as const;
const VIEWS = ["list", "table"] as const;
const ALL = "all";

/** The list's state, in the URL so a filtered list can be shared. */
const parsers = {
  q: parseAsString,
  training: parseAsStringLiteral(TRAINING),
  retention: parseAsStringLiteral(RETENTION),
  terms: parseAsBoolean,
  privacy: parseAsBoolean,
  hq: parseAsString,
  view: parseAsStringLiteral(VIEWS),
};

/**
 * The providers (SPEC C10), as OpenRouter's /providers: a card or a row per
 * provider with its logo, data terms, headquarters, links, tokens and model
 * count, searched and filtered here (the list is small).
 */
export const ProvidersList = ({
  data,
}: {
  readonly data: ProviderListData;
}) => {
  const { t, i18n } = useTranslation("marketing");
  const [query, setQuery] = useQueryStates(parsers);
  const search = (query.q ?? "").trim().toLowerCase();
  const shown = data.providers.filter(
    (p) =>
      (!search ||
        p.name.toLowerCase().includes(search) ||
        p.id.toLowerCase().includes(search)) &&
      (!query.training || trainingOf(p.trainsOnData) === query.training) &&
      (!query.retention || retentionOf(p.retentionDays) === query.retention) &&
      (!query.terms || p.termsUrl) &&
      (!query.privacy || p.privacyUrl) &&
      (!query.hq || p.headquarters === query.hq),
  );
  const headquarters = [
    ...new Set(data.providers.flatMap((p) => p.headquarters ?? [])),
  ].sort();
  const count = (match: (p: Provider) => boolean) =>
    data.providers.filter(match).length;
  const view = query.view ?? "list";
  const modalityLabels = {
    text: t("providers.modalities.text"),
    image: t("providers.modalities.image"),
    audio: t("providers.modalities.audio"),
    video: t("providers.modalities.video"),
    file: t("providers.modalities.file"),
    embeddings: t("providers.modalities.embeddings"),
  };
  const compact = (value: number | null) =>
    value === null
      ? "—"
      : new Intl.NumberFormat(i18n.language, { notation: "compact" }).format(
          value,
        );

  const choice = (
    key: "training" | "retention",
    all: string,
    options: readonly { value: string; label: string; count: number }[],
  ) => {
    const items = [
      { value: ALL, label: all },
      ...options.map((option) => ({
        value: option.value,
        label: `${option.label} (${option.count})`,
      })),
    ];
    return (
      <Select
        items={items}
        value={query[key] ?? ALL}
        onValueChange={(value) =>
          void setQuery({ [key]: value === ALL ? null : value })
        }
      >
        <SelectTrigger
          className="w-48"
          aria-label={t(`providers.filters.${key}.label`)}
        >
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

  return (
    <div className="flex w-full flex-col gap-4">
      <Input
        placeholder={t("providers.search")}
        aria-label={t("providers.search")}
        value={query.q ?? ""}
        onChange={(event) => void setQuery({ q: event.target.value || null })}
      />
      <div className="flex flex-wrap items-center gap-3">
        {choice(
          "training",
          t("providers.filters.training.all"),
          TRAINING.map((value) => ({
            value,
            label: t(`providers.filters.training.${value}`),
            count: count((p) => trainingOf(p.trainsOnData) === value),
          })),
        )}
        {choice(
          "retention",
          t("providers.filters.retention.all"),
          RETENTION.map((value) => ({
            value,
            label: t(`providers.filters.retention.${value}`),
            count: count((p) => retentionOf(p.retentionDays) === value),
          })),
        )}
        {headquarters.length > 0 && (
          <Select
            items={[
              { value: ALL, label: t("providers.filters.hq.all") },
              ...headquarters.map((code) => ({
                value: code,
                label: countryName(code, i18n.language) ?? code,
              })),
            ]}
            value={query.hq ?? ALL}
            onValueChange={(value) =>
              void setQuery({ hq: value === ALL ? null : value })
            }
          >
            <SelectTrigger
              className="w-48"
              aria-label={t("providers.filters.hq.label")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                {t("providers.filters.hq.all")}
              </SelectItem>
              {headquarters.map((code) => (
                <SelectItem key={code} value={code}>
                  {countryName(code, i18n.language)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {(["terms", "privacy"] as const).map((key) => (
          <label key={key} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={query[key] ?? false}
              onCheckedChange={(checked) =>
                void setQuery({ [key]: checked || null })
              }
            />
            {t(`providers.filters.${key}`)}
          </label>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <p className="text-muted-foreground text-sm">
          {t("providers.count", {
            shown: shown.length,
            count: data.providers.length,
          })}
        </p>
        <div className="flex gap-1">
          {VIEWS.map((value) => (
            <Button
              key={value}
              size="sm"
              variant={view === value ? "secondary" : "ghost"}
              aria-pressed={view === value}
              onClick={() =>
                void setQuery({ view: value === "list" ? null : value })
              }
            >
              {value === "list" ? (
                <Icons.List className="size-4" />
              ) : (
                <Icons.Table className="size-4" />
              )}
              <span className="sr-only">{t(`providers.view.${value}`)}</span>
            </Button>
          ))}
        </div>
      </div>

      {data.providers.length === 0 && (
        <p className="text-muted-foreground">{t("providers.empty")}</p>
      )}

      {view === "list" ? (
        <ul className="flex flex-col gap-3">
          {shown.map((p) => (
            <li key={p.id} className="rounded-xl border p-4">
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-wrap items-center gap-2">
                  <TurboLink
                    href={pathsConfig.marketing.providers.provider(p.id)}
                    className="flex items-center gap-2 font-medium underline-offset-4 hover:underline"
                  >
                    <ProviderLogo url={p.logoUrl} name={p.name} />
                    {p.name}
                  </TurboLink>
                  <Modalities
                    values={[...p.inputModalities, ...p.outputModalities]}
                    labels={modalityLabels}
                  />
                </span>
                <span className="text-muted-foreground shrink-0 text-sm">
                  {t("providers.models", { count: p.modelCount })}
                </span>
              </div>
              <TermBadges provider={p} />
              <p className="text-muted-foreground mt-3 flex flex-wrap gap-x-3 gap-y-1 text-sm">
                <span>{countryName(p.headquarters, i18n.language) ?? "—"}</span>
                {data.isTrafficPublic && (
                  <>
                    <span>
                      {t("providers.daily")}: {compact(p.dailyTokens)}
                    </span>
                    <span>
                      {t("providers.monthly")}: {compact(p.monthlyTokens)}
                    </span>
                  </>
                )}
                {p.termsUrl && (
                  <a
                    href={p.termsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {t("providers.terms")}
                  </a>
                )}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("providers.columns.provider")}</TableHead>
              <TableHead>{t("providers.columns.trains")}</TableHead>
              <TableHead>{t("providers.columns.retention")}</TableHead>
              <TableHead>{t("providers.columns.headquarters")}</TableHead>
              <TableHead>{t("providers.columns.terms")}</TableHead>
              <TableHead>{t("providers.columns.privacy")}</TableHead>
              {data.isTrafficPublic && (
                <>
                  <TableHead>{t("providers.daily")}</TableHead>
                  <TableHead>{t("providers.monthly")}</TableHead>
                </>
              )}
              <TableHead>{t("providers.columns.models")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((p) => (
              <TableRow key={p.id}>
                <TableCell>
                  <TurboLink
                    href={pathsConfig.marketing.providers.provider(p.id)}
                    className="flex items-center gap-2 font-medium underline-offset-4 hover:underline"
                  >
                    <ProviderLogo url={p.logoUrl} size={20} name={p.name} />
                    {p.name}
                  </TurboLink>
                </TableCell>
                <TableCell>
                  {t(`providers.trainsShort.${trainingOf(p.trainsOnData)}`)}
                </TableCell>
                <TableCell>
                  {t(`providers.retention.${retentionOf(p.retentionDays)}`, {
                    count: p.retentionDays ?? 0,
                  })}
                </TableCell>
                <TableCell>
                  {countryName(p.headquarters, i18n.language) ?? "—"}
                </TableCell>
                <TableCell>
                  <ExternalLink url={p.termsUrl} label={t("providers.terms")} />
                </TableCell>
                <TableCell>
                  <ExternalLink
                    url={p.privacyUrl}
                    label={t("providers.privacy")}
                  />
                </TableCell>
                {data.isTrafficPublic && (
                  <>
                    <TableCell>{compact(p.dailyTokens)}</TableCell>
                    <TableCell>{compact(p.monthlyTokens)}</TableCell>
                  </>
                )}
                <TableCell>{p.modelCount}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
};

/** A provider's training and retention, the good case green. */
export const TermBadges = ({
  provider,
}: {
  readonly provider: Pick<Provider, "trainsOnData" | "retentionDays">;
}) => {
  const { t } = useTranslation("marketing");
  const training = trainingOf(provider.trainsOnData);
  const retention = retentionOf(provider.retentionDays);
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <Badge variant="outline" className={termTone(training === "no")}>
        {t(`providers.training.${training}`)}
      </Badge>
      <Badge variant="outline" className={termTone(retention === "zero")}>
        {t(`providers.retention.${retention}`, {
          count: provider.retentionDays ?? 0,
        })}
      </Badge>
    </div>
  );
};

const ExternalLink = ({
  url,
  label,
}: {
  readonly url: string | null;
  readonly label: string;
}) =>
  url ? (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
    >
      {label}
    </a>
  ) : (
    <>—</>
  );
