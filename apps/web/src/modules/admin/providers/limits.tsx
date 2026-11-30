"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Progress } from "@workspace/ui-web/progress";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { admin } from "~/modules/admin/lib/api";

import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

type Limits = InferResponseType<typeof api.admin.providers.limits.$get>;
type KeyLimits = Limits["keys"][number];
type ModelLimits = KeyLimits["models"][number];
type Limit = ModelLimits["limits"][number];
type Refusal = KeyLimits["refusals"][number];

/** The limits providers name that have a label of ours; any other is shown as the provider names it. */
const NAMED_LIMITS = [
  "requests",
  "tokens",
  "input-tokens",
  "output-tokens",
] as const;
type NamedLimit = (typeof NAMED_LIMITS)[number];
const isNamedLimit = (name: string): name is NamedLimit =>
  (NAMED_LIMITS as readonly string[]).includes(name);

/**
 * What each provider says of our account's rate limits, per key and model, and
 * the refusals each key met (ADR 0023). Facts only: what is left, the lowest it
 * came to in the window, when it refills, and how often and when a provider
 * refused. A provider bills all our customers against the same account, so
 * this is where a limit shows before customers meet it. Every provider, or one.
 */
export const ProviderLimits = ({
  provider,
}: {
  readonly provider?: string;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const limits = useQuery(admin.queries.providers.getLimits());
  // times are shown against when the readings were fetched, which the query refreshes
  const now = limits.dataUpdatedAt;
  const keys = (limits.data?.keys ?? []).filter(
    (key) => provider === undefined || key.provider === provider,
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:providers.limits.title")}</CardTitle>
        <CardDescription>
          {t("admin:providers.limits.description", {
            minutes: limits.data?.windowMinutes ?? 60,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {limits.isPending && <Skeleton className="h-32 w-full" />}
        {limits.isError && (
          <p className="text-destructive text-sm">
            {t("admin:providers.unavailable")}
          </p>
        )}
        {limits.data && keys.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("admin:providers.limits.empty")}
          </p>
        )}
        {keys.map((key) => (
          <KeySection
            key={`${key.provider}/${key.keyId}`}
            entry={key}
            showProvider={provider === undefined}
            windowMinutes={limits.data?.windowMinutes ?? 60}
            now={now}
          />
        ))}
        {limits.data && (
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.limits.spendNote")}
          </p>
        )}
      </CardContent>
    </Card>
  );
};

const KeySection = ({
  entry,
  showProvider,
  windowMinutes,
  now,
}: {
  readonly entry: KeyLimits;
  readonly showProvider: boolean;
  readonly windowMinutes: number;
  readonly now: number;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  return (
    <section className="flex min-w-0 flex-col gap-3 border-b pb-6 last:border-b-0 last:pb-0">
      <header className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="min-w-0 font-medium [overflow-wrap:anywhere]">
          {showProvider && (
            <span className="font-mono">{entry.provider} · </span>
          )}
          {entry.keyName || (
            <span className="text-muted-foreground">
              {t("admin:providers.limits.keyGone")}
            </span>
          )}
        </h3>
        <div className="flex flex-wrap gap-2">
          {entry.refusals.map((refusal) => (
            <RefusalBadge
              key={refusal.class}
              refusal={refusal}
              windowMinutes={windowMinutes}
            />
          ))}
        </div>
      </header>
      {entry.models.length === 0 && (
        <p className="text-muted-foreground text-sm">
          {t("admin:providers.limits.noAnswer")}
        </p>
      )}
      {entry.models.map((model) => (
        <ModelSection key={model.model} model={model} now={now} />
      ))}
    </section>
  );
};

const RefusalBadge = ({
  refusal,
  windowMinutes,
}: {
  readonly refusal: Refusal;
  readonly windowMinutes: number;
}) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const at = refusal.lastAt
    ? new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(
        new Date(refusal.lastAt),
      )
    : "";
  return (
    <Badge
      variant={refusal.class === "rate_limit" ? "secondary" : "destructive"}
      title={t(`admin:providers.limits.refusal.${refusal.class}.help`)}
    >
      {t(`admin:providers.limits.refusal.${refusal.class}.label`, {
        count: refusal.inWindow,
        minutes: windowMinutes,
        at,
      })}
    </Badge>
  );
};

const ModelSection = ({
  model,
  now,
}: {
  readonly model: ModelLimits;
  readonly now: number;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const ago = useRelative(model.observedAt, now);
  return (
    <div className="bg-muted/40 flex min-w-0 flex-col gap-3 rounded-lg p-3">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-mono text-sm [overflow-wrap:anywhere]">
          {model.model}
        </span>
        <span className="text-muted-foreground text-xs">
          {t("admin:providers.limits.updated", { ago })}
        </span>
      </div>
      {!model.reportsLimits && (
        <p className="text-muted-foreground text-sm">
          {t("admin:providers.limits.notReported")}
        </p>
      )}
      {model.limits.map((limit) => (
        <LimitRow key={limit.name} limit={limit} now={now} />
      ))}
    </div>
  );
};

const LimitRow = ({
  limit,
  now,
}: {
  readonly limit: Limit;
  readonly now: number;
}) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const number = (value: number) =>
    new Intl.NumberFormat(i18n.language).format(value);
  const time = (value: string) =>
    new Intl.DateTimeFormat(i18n.language, { timeStyle: "short" }).format(
      new Date(value),
    );
  const refills = useRefill(limit.resetsAt, now);
  const label = isNamedLimit(limit.name)
    ? t(`admin:providers.limits.name.${limit.name}`)
    : limit.name.replaceAll("-", " ");
  const hasShare =
    limit.limit !== null && limit.remaining !== null && limit.limit > 0;
  const isUsedUp =
    limit.remaining === 0 &&
    limit.resetsAt !== null &&
    new Date(limit.resetsAt).getTime() > now;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">
          {hasShare
            ? t("admin:providers.limits.left", {
                remaining: number(limit.remaining ?? 0),
                limit: number(limit.limit ?? 0),
              })
            : limit.remaining !== null
              ? t("admin:providers.limits.leftOnly", {
                  remaining: number(limit.remaining),
                })
              : t("admin:providers.limits.unknown")}
        </span>
      </div>
      {hasShare && (
        <Progress
          value={((limit.remaining ?? 0) / (limit.limit ?? 1)) * 100}
          aria-label={label}
        />
      )}
      <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {isUsedUp && (
          <Badge variant="destructive">
            {t("admin:providers.limits.usedUp")}
          </Badge>
        )}
        {refills && <span>{refills}</span>}
        {!refills && limit.resetRaw && (
          <span>
            {t("admin:providers.limits.resetRaw", { value: limit.resetRaw })}
          </span>
        )}
        {limit.lowestRemaining !== null && limit.lowestAt && (
          <span>
            {t("admin:providers.limits.lowest", {
              remaining: number(limit.lowestRemaining),
              limit: number(limit.lowestLimit ?? limit.limit ?? 0),
              at: time(limit.lowestAt),
            })}
          </span>
        )}
      </div>
    </div>
  );
};

/** "8 seconds ago", from the reading's time, against when the readings were fetched. */
const useRelative = (at: string, now: number) => {
  const { i18n } = useTranslation();
  const seconds = Math.min(
    0,
    Math.round((new Date(at).getTime() - now) / 1000),
  );
  const format = new Intl.RelativeTimeFormat(i18n.language, {
    numeric: "auto",
  });
  if (Math.abs(seconds) < 60) {
    return format.format(seconds, "second");
  }
  if (Math.abs(seconds) < 3600) {
    return format.format(Math.round(seconds / 60), "minute");
  }
  return format.format(Math.round(seconds / 3600), "hour");
};

/** When a limit refills: within a second, at a time, or already since this reading. */
const useRefill = (resetsAt: string | null, now: number) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  if (resetsAt === null) {
    return null;
  }
  const at = new Date(resetsAt).getTime();
  const wait = at - now;
  if (wait <= 0) {
    return t("admin:providers.limits.refilled");
  }
  if (wait < 1000) {
    return t("admin:providers.limits.refillsNow");
  }
  return t("admin:providers.limits.refillsAt", {
    at: new Intl.DateTimeFormat(i18n.language, { timeStyle: "medium" }).format(
      at,
    ),
  });
};
