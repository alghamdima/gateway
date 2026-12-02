import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { ProviderLogo } from "~/modules/common/provider-logo";
import { TurboLink } from "~/modules/common/turbo-link";

import { formatValue } from "./format";
import { CodeTabs, CopyButton, SectionNav } from "./parts";
import { PricingSection } from "./pricing-section";
import { SeriesChart } from "./series-chart";

import type { PricingEndpoint } from "./pricing-section";
import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

export type ModelPageData = InferResponseType<
  (typeof api.catalog.models)[":author"][":slug"]["$get"],
  200
>;
type Endpoint = ModelPageData["endpoints"][number];

/** A price per token, as a decimal string, to a price per 1M tokens. */
const perMillion = (perToken: string | undefined) =>
  perToken === undefined ? null : Number(perToken) * 1_000_000;

/** A section's heading, the anchor the section menu scrolls to, and its explanation. */
const sectionTitle = (id: string, title: string, description: string) => (
  <header className="space-y-1">
    <h2 id={id} className="scroll-mt-32 text-xl font-semibold tracking-tight">
      {title}
    </h2>
    <p className="text-muted-foreground text-sm text-pretty">{description}</p>
  </header>
);

const labelOf = (endpoint: Endpoint) =>
  endpoint.serviceTier
    ? `${endpoint.provider} (${endpoint.serviceTier})`
    : endpoint.provider;
const keyOf = (endpoint: Endpoint, index: number) => `e${index}`;

/**
 * A model's page, as OpenRouter's (docs/platform/plans/model-page.md, stage 2;
 * SPEC CAT-08, CAT-09, CAT-11, CAT-12): what it is, who serves it at what
 * price, how it performed, and how to call it. Every figure is from the
 * statistics or the price table; below the staff's minimum of calls it says
 * so. No button for what is not built (Try, Compare, routing modes).
 */
export const ModelPage = async ({ data }: { readonly data: ModelPageData }) => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });
  const locale = i18n.language;
  const { model, media } = data;
  const sar = (value: number | null) =>
    value === null ? "—" : formatValue(value, "sar", locale);
  const usd = (value: number | null) =>
    value === null
      ? null
      : new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: 4,
        }).format(value);
  const count = (value: number | null) =>
    value === null
      ? "—"
      : new Intl.NumberFormat(locale, { notation: "compact" }).format(value);
  const figure = (value: number | null, format: "ms" | "tps" | "percent") =>
    value === null ? "—" : formatValue(value, format, locale);

  const inputSar = perMillion(model.pricing_sar.prompt);
  const outputSar = perMillion(model.pricing_sar.completion);
  const inputUsd = perMillion(model.pricing.prompt);
  const outputUsd = perMillion(model.pricing.completion);
  const released = data.releasedOn
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(`${data.releasedOn}T00:00:00Z`))
    : model.created
      ? new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeZone: "UTC",
        }).format(new Date(model.created * 1000))
      : "—";

  const providerOf = new Map(data.providers.map((p) => [p.id, p]));
  // a speech, transcription or video model has no token prices and no token figures to chart
  const sections = [
    ...(media
      ? []
      : [
          { id: "providers", label: t("models.page.providers.title") },
          { id: "pricing", label: t("models.page.pricing.title") },
          { id: "performance", label: t("models.page.performance.title") },
          { id: "uptime", label: t("models.page.uptime.title") },
        ]),
    ...(data.activity && !media
      ? [{ id: "activity", label: t("models.page.activity.title") }]
      : []),
    ...(data.apps.length
      ? [{ id: "apps", label: t("models.page.apps.title") }]
      : []),
    { id: "api", label: t("models.page.api.title") },
  ];

  const series = (pick: (day: Endpoint["days"][number]) => number | null) =>
    data.endpoints.map((endpoint, index) => ({
      key: keyOf(endpoint, index),
      label: labelOf(endpoint),
      points: endpoint.days.map(pick),
    }));
  const pricingEndpoints: PricingEndpoint[] = data.endpoints.map(
    (endpoint, index) => ({
      key: keyOf(endpoint, index),
      label: labelOf(endpoint),
      listed: {
        input: endpoint.pricing.inputSarPerMillion,
        output: endpoint.pricing.outputSarPerMillion,
        inputUsd: endpoint.pricing.inputUsdPerMillion,
        outputUsd: endpoint.pricing.outputUsdPerMillion,
      },
      days: endpoint.days.map((day) => ({
        listedInput: day.listedInputSarPerMillion,
        listedOutput: day.listedOutputSarPerMillion,
        effectiveInput: day.effectiveInputSarPerMillion,
        effectiveOutput: day.effectiveOutputSarPerMillion,
        tokens: day.promptTokens + day.completionTokens,
      })),
    }),
  );

  const apiUrl = `${appConfig.url}/api/v1`;
  const curl = (path: string, lines: string[]) => ({
    id: "curl",
    label: "cURL",
    code: [
      `curl ${apiUrl}${path}`,
      '  -H "Authorization: Bearer $LEMRU_API_KEY"',
      ...lines,
    ].join(" \\\n"),
  });
  /** The first request of a speech, transcription or video model, each at its own route. */
  const mediaSnippets = {
    speech: curl("/audio/speech", [
      '  -H "Content-Type: application/json"',
      `  -d '{ "model": "${model.id}", "input": "Hello", "voice": "<VOICE>" }'`,
      "  --output speech.mp3",
    ]),
    transcription: curl("/audio/transcriptions", [
      `  -F model="${model.id}"`,
      '  -F file="@audio.mp3"',
    ]),
    video: curl("/videos", [
      '  -H "Content-Type: application/json"',
      `  -d '{ "model": "${model.id}", "prompt": "A falcon over the desert at sunrise" }'`,
    ]),
  };
  const snippets = media
    ? [mediaSnippets[media.kind]]
    : [
        {
          id: "python",
          label: "Python",
          code: `from openai import OpenAI

client = OpenAI(
    base_url="${apiUrl}",
    api_key="<LEMRU_API_KEY>",
    # optional: your app's address and name, to be listed on model pages once we review it
    default_headers={
        "HTTP-Referer": "<YOUR_SITE_URL>",
        "X-Title": "<YOUR_APP_NAME>",
    },
)

completion = client.chat.completions.create(
    model="${model.id}",
    messages=[{"role": "user", "content": "Hello"}],
)
print(completion.choices[0].message.content)`,
        },
        {
          id: "typescript",
          label: "TypeScript",
          code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${apiUrl}",
  apiKey: process.env.LEMRU_API_KEY,
  // optional: your app's address and name, to be listed on model pages once we review it
  defaultHeaders: {
    "HTTP-Referer": "<YOUR_SITE_URL>",
    "X-Title": "<YOUR_APP_NAME>",
  },
});

const completion = await client.chat.completions.create({
  model: "${model.id}",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(completion.choices[0].message.content);`,
        },
        {
          id: "curl",
          label: "cURL",
          code: `curl ${apiUrl}/chat/completions \\
  -H "Authorization: Bearer $LEMRU_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "HTTP-Referer: <YOUR_SITE_URL>" \\
  -H "X-Title: <YOUR_APP_NAME>" \\
  -d '{
    "model": "${model.id}",
    "messages": [{ "role": "user", "content": "Hello" }]
  }'`,
        },
      ];

  return (
    <div className="mx-auto w-full max-w-4xl space-y-10 px-4 py-10">
      {/* header */}
      <div className="space-y-4">
        <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight text-balance">
          {model.name}
          {model.is_free && (
            <Badge variant="secondary">{t("models.free")}</Badge>
          )}
        </h1>
        <div className="flex items-center gap-2">
          <code dir="ltr" className="text-muted-foreground text-sm break-all">
            {model.id}
          </code>
          <CopyButton text={model.id} label={t("models.page.copyId")} />
        </div>
        {model.expiration_date && (
          <Alert className="border-amber-500/40 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
            <Icons.AlertTriangle className="size-4" />
            <AlertTitle className="line-clamp-none">
              {t("models.page.retiring.title", {
                date: new Intl.DateTimeFormat(locale, {
                  dateStyle: "long",
                  timeZone: "UTC",
                }).format(new Date(`${model.expiration_date}T00:00:00Z`)),
              })}
            </AlertTitle>
            <AlertDescription>
              {model.replacement_model ? (
                <>
                  {t("models.page.retiring.moveTo")}{" "}
                  <TurboLink
                    href={pathsConfig.marketing.models.model(
                      model.replacement_model,
                    )}
                    className="font-medium underline"
                  >
                    <span dir="ltr">{model.replacement_model}</span>
                  </TurboLink>
                </>
              ) : (
                t("models.page.retiring.noReplacement")
              )}
            </AlertDescription>
          </Alert>
        )}
        {model.description && (
          <details className="group text-pretty">
            <summary className="line-clamp-3 cursor-pointer list-none group-open:line-clamp-none">
              {model.description}
            </summary>
          </details>
        )}
        <dl className="grid grid-cols-2 gap-3">
          <div className="bg-card rounded-xl border p-4">
            <dt className="text-muted-foreground text-sm">
              {t("models.page.modalities")}
            </dt>
            <dd className="mt-1 text-sm">
              {model.architecture.input_modalities.join(", ") || "—"} →{" "}
              {model.architecture.output_modalities.join(", ") || "—"}
            </dd>
          </div>
          {media ? (
            <>
              <div className="bg-card rounded-xl border p-4">
                <dt className="text-muted-foreground text-sm">
                  {t("models.page.rates")}
                </dt>
                {media.rates.map((r) => (
                  <dd
                    key={`${r.rate}:${r.variant}`}
                    className="mt-1 font-medium tabular-nums"
                  >
                    {t(`models.list.price.${r.rate}`, { price: sar(r.sar) })}
                    {r.variant && ` (${r.variant})`}
                    <span className="text-muted-foreground block text-xs font-normal">
                      ({usd(r.usd)})
                    </span>
                  </dd>
                ))}
              </div>
              <div className="bg-card rounded-xl border p-4">
                <dt className="text-muted-foreground text-sm">
                  {t("models.page.providers.provider")}
                </dt>
                {data.providers.map((p) => (
                  <dd key={p.id} className="mt-1 font-medium">
                    <TurboLink
                      href={pathsConfig.marketing.providers.provider(p.id)}
                      className="flex items-center gap-2 underline-offset-4 hover:underline"
                    >
                      <ProviderLogo url={p.logoUrl} size={20} name={p.name} />
                      {p.name}
                    </TurboLink>
                  </dd>
                ))}
              </div>
              {media.durations.length > 0 && (
                <div className="bg-card rounded-xl border p-4">
                  <dt className="text-muted-foreground text-sm">
                    {t("models.page.durations")}
                  </dt>
                  <dd className="mt-1 font-medium tabular-nums">
                    {media.durations.join(", ")}
                  </dd>
                </div>
              )}
              {media.sizes.length > 0 && (
                <div className="bg-card rounded-xl border p-4">
                  <dt className="text-muted-foreground text-sm">
                    {t("models.page.sizes")}
                  </dt>
                  <dd dir="ltr" className="mt-1 font-medium tabular-nums">
                    {media.sizes.join(", ")}
                  </dd>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="bg-card rounded-xl border p-4">
                <dt className="text-muted-foreground text-sm">
                  {t("models.page.price")}
                </dt>
                <dd className="mt-1 font-medium tabular-nums">
                  {sar(inputSar)} / {sar(outputSar)}{" "}
                  <span className="text-muted-foreground text-sm font-normal">
                    {t("models.page.perMillion")}
                  </span>
                  {usd(inputUsd) && usd(outputUsd) && (
                    <span className="text-muted-foreground block text-xs font-normal">
                      ({usd(inputUsd)} / {usd(outputUsd)})
                    </span>
                  )}
                </dd>
              </div>
              {/* an image model has no context length */}
              {model.context_length !== null && (
                <div className="bg-card rounded-xl border p-4">
                  <dt className="text-muted-foreground text-sm">
                    {t("models.page.context")}
                  </dt>
                  <dd className="mt-1 font-medium tabular-nums">
                    {count(model.context_length)}
                  </dd>
                </div>
              )}
            </>
          )}
          {(!media || released !== "—") && (
            <div className="bg-card rounded-xl border p-4">
              <dt className="text-muted-foreground text-sm">
                {t("models.page.released")}
              </dt>
              <dd className="mt-1 font-medium">{released}</dd>
            </div>
          )}
        </dl>
      </div>

      {sections.length > 1 && (
        <SectionNav name={model.name} sections={sections} />
      )}

      {!media && (
        <>
          {/* providers */}
          <section className="space-y-4">
            {sectionTitle(
              "providers",
              t("models.page.providers.title"),
              t("models.page.providers.description"),
            )}
            <ul className="bg-card divide-y rounded-xl border">
              {data.endpoints.map((endpoint, index) => (
                <li key={keyOf(endpoint, index)} className="space-y-3 p-4">
                  <div className="flex items-center gap-2 font-medium">
                    <TurboLink
                      href={pathsConfig.marketing.providers.provider(
                        endpoint.provider,
                      )}
                      className="flex items-center gap-2 underline-offset-4 hover:underline"
                    >
                      <ProviderLogo
                        url={providerOf.get(endpoint.provider)?.logoUrl ?? null}
                        size={20}
                        name={
                          providerOf.get(endpoint.provider)?.name ??
                          endpoint.provider
                        }
                      />
                      {providerOf.get(endpoint.provider)?.name ??
                        endpoint.provider}
                    </TurboLink>
                    {endpoint.serviceTier && (
                      <Badge variant="outline">{endpoint.serviceTier}</Badge>
                    )}
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
                    {[
                      [
                        t("models.page.providers.input"),
                        sar(endpoint.pricing.inputSarPerMillion),
                      ],
                      [
                        t("models.page.providers.output"),
                        sar(endpoint.pricing.outputSarPerMillion),
                      ],
                      [
                        t("models.page.providers.cacheRead"),
                        sar(endpoint.pricing.cacheReadSarPerMillion),
                      ],
                      [
                        t("models.page.providers.latency"),
                        figure(endpoint.summary.latencyMs, "ms"),
                      ],
                      [
                        t("models.page.providers.throughput"),
                        figure(endpoint.summary.throughput, "tps"),
                      ],
                      [
                        t("models.page.providers.uptime"),
                        figure(endpoint.summary.uptime, "percent"),
                      ],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground text-xs">
              {t("models.page.providers.note", { count: data.minCalls })}
            </p>
          </section>

          {/* pricing */}
          <section className="space-y-4">
            {sectionTitle(
              "pricing",
              t("models.page.pricing.title"),
              t("models.page.pricing.description"),
            )}
            <PricingSection days={data.days} endpoints={pricingEndpoints} />
          </section>

          {/* performance */}
          <section className="space-y-4">
            {sectionTitle(
              "performance",
              t("models.page.performance.title"),
              t("models.page.performance.description"),
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <SeriesChart
                title={t("models.page.performance.throughput")}
                days={data.days}
                series={series((day) => day.throughput)}
                format="tps"
              />
              <SeriesChart
                title={t("models.page.performance.latency")}
                days={data.days}
                series={series((day) => day.latencyMs)}
                format="ms"
              />
              <SeriesChart
                title={t("models.page.performance.endToEnd")}
                days={data.days}
                series={series((day) => day.endToEndMs)}
                format="ms"
              />
              <SeriesChart
                title={t("models.page.performance.cacheHitRate")}
                days={data.days}
                series={series((day) => day.cacheHitRate)}
                format="percent"
              />
              <SeriesChart
                title={t("models.page.performance.toolCallErrors")}
                days={data.days}
                series={series((day) => day.toolCallErrorRate)}
                format="percent"
              />
              <SeriesChart
                title={t("models.page.performance.structuredOutputErrors")}
                days={data.days}
                series={series((day) => day.structuredOutputErrorRate)}
                format="percent"
              />
            </div>
          </section>

          {/* uptime */}
          <section className="space-y-4">
            {sectionTitle(
              "uptime",
              t("models.page.uptime.title"),
              t("models.page.uptime.description"),
            )}
            <SeriesChart
              title={t("models.page.uptime.chart")}
              days={data.days}
              series={series((day) => day.uptime)}
              format="percent"
              defaultRange={3}
            />
          </section>
        </>
      )}

      {/* activity, only when staff make traffic public */}
      {data.activity && !media && (
        <section className="space-y-4">
          {sectionTitle(
            "activity",
            t("models.page.activity.title"),
            t("models.page.activity.description"),
          )}
          <SeriesChart
            title={t("models.page.activity.chart")}
            days={data.days}
            kind="stacked"
            format="tokens"
            defaultRange={30}
            series={[
              {
                key: "prompt",
                label: t("models.page.activity.prompt"),
                points: data.activity.map((day) => day.promptTokens),
              },
              {
                key: "reasoning",
                label: t("models.page.activity.reasoning"),
                points: data.activity.map((day) => day.reasoningTokens),
              },
              {
                key: "completion",
                label: t("models.page.activity.completion"),
                points: data.activity.map((day) => day.completionTokens),
              },
            ]}
          />
        </section>
      )}

      {/* apps, only those staff approved (stage 8) */}
      {data.apps.length > 0 && (
        <section className="space-y-4">
          {sectionTitle(
            "apps",
            t("models.page.apps.title"),
            t("models.page.apps.description"),
          )}
          <ol className="divide-y rounded-lg border">
            {data.apps.map((app, index) => (
              <li
                key={app.origin}
                className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
              >
                <span className="flex items-center gap-3">
                  <span className="text-muted-foreground w-6 tabular-nums">
                    {index + 1}.
                  </span>
                  <a
                    href={app.origin}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {app.name}
                  </a>
                </span>
                {app.tokens !== null && (
                  <span className="text-muted-foreground tabular-nums">
                    {t("models.page.apps.tokens", {
                      tokens: new Intl.NumberFormat(locale, {
                        notation: "compact",
                      }).format(app.tokens),
                    })}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* api */}
      <section className="space-y-4">
        {sectionTitle(
          "api",
          t("models.page.api.title"),
          t("models.page.api.description"),
        )}
        <ol className="space-y-6">
          <li className="space-y-3">
            <h3 className="font-medium">{t("models.page.api.step1")}</h3>
            <p className="text-muted-foreground text-sm">
              {t("models.page.api.step1Description")}
            </p>
            <TurboLink
              href={pathsConfig.dashboard.user.index}
              className={buttonVariants({ size: "sm" })}
            >
              {t("models.page.api.getKey")}
            </TurboLink>
          </li>
          <li className="space-y-3">
            <h3 className="font-medium">{t("models.page.api.step2")}</h3>
            <p className="text-muted-foreground text-sm">
              {t("models.page.api.step2Description", { id: model.id })}
            </p>
            <CodeTabs snippets={snippets} />
            {!media && (
              <p className="text-muted-foreground text-sm">
                {t("models.page.api.appHeaders")}
              </p>
            )}
          </li>
        </ol>
      </section>

      <TurboLink
        href={pathsConfig.marketing.models.index}
        className="text-sm underline underline-offset-4"
      >
        {t("models.detail.back")}
      </TurboLink>
    </div>
  );
};
