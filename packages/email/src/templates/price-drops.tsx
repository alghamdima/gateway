import * as React from "react";
import { Column, Heading, Preview, Row, Section, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.PRICE_DROPS] &
  CommonEmailProps;

/**
 * The daily digest of price drops on endpoints the account used recently
 * (CAT-15), as OpenRouter's: the busiest first with old and new prices per
 * million tokens, the rest by name on one line.
 */
export const PriceDrops = async ({
  url,
  organization,
  drops,
  others,
  locale,
}: Props) => {
  const { t } = await getTranslation({ locale, ns: "organization" });

  return (
    <Layout origin={getOrigin(url)} locale={locale}>
      <Preview>
        {t("notifications.email.priceDrops.preview", {
          count: drops.length + others.length,
        })}
      </Preview>
      <Heading className="leading-tight tracking-tight">
        {t("notifications.email.priceDrops.subject")}
      </Heading>
      <Text>{t("notifications.email.priceDrops.body", { organization })}</Text>
      <Section>
        {drops.map((drop) => (
          <Row
            key={`${drop.provider}/${drop.model}`}
            className="border-border border-b"
          >
            <Column className="py-2 align-top">
              <Text className="m-0 font-medium">{drop.model}</Text>
              <Text className="text-muted-foreground m-0 text-xs">
                {drop.provider}
              </Text>
              {drop.input && (
                <Text className="m-0 text-sm">
                  {t("notifications.email.priceDrops.input", drop.input)}
                </Text>
              )}
              {drop.output && (
                <Text className="m-0 text-sm">
                  {t("notifications.email.priceDrops.output", drop.output)}
                </Text>
              )}
            </Column>
          </Row>
        ))}
      </Section>
      {others.length > 0 && (
        <Text className="text-sm">
          {t("notifications.email.priceDrops.others", {
            models: others.join(", "),
          })}
        </Text>
      )}
      <Button href={url}>{t("notifications.email.priceDrops.cta")}</Button>
      <Text className="text-muted-foreground text-xs">
        {t("notifications.email.footer")}
      </Text>
    </Layout>
  );
};

PriceDrops.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "organization" });
  return t("notifications.email.priceDrops.subject");
};

PriceDrops.PreviewProps = {
  url: "https://example.com/models",
  organization: "Acme",
  drops: [
    {
      model: "openai/gpt-6.1-terra",
      provider: "openai",
      input: { before: "$2.50", after: "$2.00" },
      output: null,
    },
  ],
  others: ["anthropic/claude-opus-5-5"],
};

export default PriceDrops;
