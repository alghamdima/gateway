import * as React from "react";
import { Heading, Preview, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.PROVIDER_PRICE_CHANGES] &
  CommonEmailProps;

/** To staff: prices that followed their providers by themselves (ADR 0018, amendment 2026-12-02). */
export const ProviderPriceChanges = async ({ url, lines, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "admin" });

  return (
    <Layout origin={getOrigin(url)} locale={locale}>
      <Preview>
        {t("modelPrices.changes.preview", { count: lines.length })}
      </Preview>
      <Heading className="leading-tight tracking-tight">
        {t("modelPrices.changes.subject")}
      </Heading>
      <Text>{t("modelPrices.changes.body")}</Text>
      {lines.map((line) => (
        <Text key={line} className="m-0">
          • {line}
        </Text>
      ))}
      <Button href={url} className="mt-4">
        {t("modelPrices.changes.cta")}
      </Button>
    </Layout>
  );
};

ProviderPriceChanges.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "admin" });
  return t("modelPrices.changes.subject");
};

ProviderPriceChanges.PreviewProps = {
  url: "https://example.com/admin/model-prices",
  lines: [
    "anthropic, claude-fable-5.2: input 3 to 4, output 15 to 20 USD per million tokens",
  ],
};

export default ProviderPriceChanges;
