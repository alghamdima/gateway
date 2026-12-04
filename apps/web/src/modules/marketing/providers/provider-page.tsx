import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { ProviderLogo } from "~/modules/common/provider-logo";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionDescription,
  SectionHeader,
} from "~/modules/marketing/layout/section";
import { SeriesChart } from "~/modules/marketing/models/model-page/series-chart";

import { Modalities } from "./modalities";
import { TermBadges } from "./providers-list";
import { countryName } from "./terms";

import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

export type ProviderPageData = InferResponseType<
  (typeof api.catalog.providers)[":id"]["$get"],
  200
>;

/**
 * One provider's page (SPEC C10), as OpenRouter's /provider/<slug>: its logo,
 * name and links, its data terms, the tokens it processed by day (when
 * traffic is public) and the models it serves at its own prices.
 */
export const ProviderPage = async ({
  data,
}: {
  readonly data: ProviderPageData;
}) => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });
  const locale = i18n.language;
  const sar = (value: number | null) =>
    value === null
      ? "—"
      : new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "SAR",
          maximumFractionDigits: 4,
        }).format(value);
  const compact = (value: number | null) =>
    value === null
      ? "—"
      : new Intl.NumberFormat(locale, { notation: "compact" }).format(value);
  const headquarters = countryName(data.headquarters, locale);

  return (
    <Section>
      <SectionHeader className="items-start text-start">
        <TurboLink
          href={pathsConfig.marketing.providers.index}
          className="text-muted-foreground text-sm underline-offset-4 hover:underline"
        >
          {t("providers.back")}
        </TurboLink>
        <h1 className="flex items-center gap-3 text-3xl font-semibold">
          <ProviderLogo url={data.logoUrl} size={40} name={data.name} />
          {data.name}
          <Modalities
            values={[...data.inputModalities, ...data.outputModalities]}
            labels={{
              text: t("providers.modalities.text"),
              image: t("providers.modalities.image"),
              audio: t("providers.modalities.audio"),
              video: t("providers.modalities.video"),
              file: t("providers.modalities.file"),
              embeddings: t("providers.modalities.embeddings"),
            }}
          />
        </h1>
        <SectionDescription className="text-start">
          {data.description || t("providers.page.intro", { name: data.name })}
        </SectionDescription>
      </SectionHeader>

      <div className="flex w-full max-w-5xl flex-col gap-8">
        <div className="flex flex-col gap-2">
          <TermBadges provider={data} />
          <p className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span>{t("providers.models", { count: data.modelCount })}</span>
            {headquarters && (
              <span>
                {t("providers.columns.headquarters")}: {headquarters}
              </span>
            )}
            {data.dailyTokens !== null && (
              <span>
                {t("providers.daily")}: {compact(data.dailyTokens)}
              </span>
            )}
            {data.monthlyTokens !== null && (
              <span>
                {t("providers.monthly")}: {compact(data.monthlyTokens)}
              </span>
            )}
            {data.termsUrl && (
              <a
                href={data.termsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {t("providers.terms")}
              </a>
            )}
            {data.privacyUrl && (
              <a
                href={data.privacyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {t("providers.privacy")}
              </a>
            )}
          </p>
        </div>

        {data.chart && (
          <SeriesChart
            title={t("providers.page.tokens")}
            days={data.chart.map((point) => point.day)}
            series={[
              {
                key: "tokens",
                label: t("providers.page.tokensLabel"),
                points: data.chart.map((point) => point.tokens),
              },
            ]}
            format="tokens"
            kind="stacked"
          />
        )}

        <section className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold">
            {t("providers.page.models", { name: data.name })}
          </h2>
          <ul className="flex flex-col divide-y rounded-xl border">
            {data.models.map((model) => (
              <li key={model.id} className="flex flex-col gap-1 p-4">
                <TurboLink
                  href={pathsConfig.marketing.models.model(model.id)}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {model.name}
                </TurboLink>
                {model.description && (
                  <p className="text-muted-foreground line-clamp-2 text-sm">
                    {model.description}
                  </p>
                )}
                <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
                  <span>
                    {t("providers.page.by", { author: model.author })}
                  </span>
                  {model.contextLength !== null && (
                    <span>
                      {t("providers.page.context", {
                        tokens: compact(model.contextLength),
                      })}
                    </span>
                  )}
                  {model.isFree ? (
                    <span>{t("providers.page.free")}</span>
                  ) : (
                    <>
                      <span>
                        {t("providers.page.input", {
                          price: sar(model.pricing.inputSar),
                        })}
                      </span>
                      <span>
                        {t("providers.page.output", {
                          price: sar(model.pricing.outputSar),
                        })}
                      </span>
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Section>
  );
};
