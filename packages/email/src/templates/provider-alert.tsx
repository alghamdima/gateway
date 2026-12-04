import * as React from "react";
import { Heading, Preview, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.PROVIDER_ALERT] &
  CommonEmailProps;

/** To staff: a limit of ours with a provider is nearly used up, or a provider refuses our account (ADR 0023). */
export const ProviderAlert = async ({ url, lines, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "admin" });

  return (
    <Layout origin={getOrigin(url)} locale={locale}>
      <Preview>{t("providers.alert.preview", { count: lines.length })}</Preview>
      <Heading className="leading-tight tracking-tight">
        {t("providers.alert.subject")}
      </Heading>
      <Text>{t("providers.alert.body")}</Text>
      {lines.map((line) => (
        <Text key={line} className="m-0">
          • {line}
        </Text>
      ))}
      <Button href={url} className="mt-4">
        {t("providers.alert.cta")}
      </Button>
    </Layout>
  );
};

ProviderAlert.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "admin" });
  return t("providers.alert.subject");
};

ProviderAlert.PreviewProps = {
  url: "https://example.com/admin/providers",
  lines: [
    "openai, key main: requests for gpt-6.1-terra at 4% left (200 of 5,000)",
  ],
};

export default ProviderAlert;
