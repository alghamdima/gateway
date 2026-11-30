import * as React from "react";
import { Heading, Link, Preview, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.MODEL_DEPRECATION] &
  CommonEmailProps;

/** A model the account used recently is scheduled to be retired (CAT-15): the model, when, and what to move to. */
export const ModelDeprecation = async ({
  url,
  organization,
  modelId,
  modelName,
  retiresOn,
  replacementId,
  replacementUrl,
  locale,
}: Props) => {
  const { t } = await getTranslation({ locale, ns: "organization" });

  return (
    <Layout origin={getOrigin(url)} locale={locale}>
      <Preview>
        {t("notifications.email.deprecation.preview", { modelName, retiresOn })}
      </Preview>
      <Heading className="leading-tight tracking-tight">
        {t("notifications.email.deprecation.subject", { modelName })}
      </Heading>
      <Text>
        {t("notifications.email.deprecation.body", {
          organization,
          modelName,
          modelId,
          retiresOn,
        })}
      </Text>
      {replacementId && replacementUrl ? (
        <Text>
          {t("notifications.email.deprecation.replacement")}{" "}
          <Link href={replacementUrl}>{replacementId}</Link>
        </Text>
      ) : (
        <Text>{t("notifications.email.deprecation.noReplacement")}</Text>
      )}
      <Button href={url}>{t("notifications.email.deprecation.cta")}</Button>
      <Text className="text-muted-foreground text-xs">
        {t("notifications.email.footer")}
      </Text>
    </Layout>
  );
};

ModelDeprecation.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "organization" });
  return t("notifications.email.deprecation.subjectShort");
};

ModelDeprecation.PreviewProps = {
  url: "https://example.com/models/openai/gpt-4o",
  organization: "Acme",
  modelId: "openai/gpt-4o",
  modelName: "GPT-4o",
  retiresOn: "March 1, 2027",
  replacementId: "openai/gpt-6.1-terra",
  replacementUrl: "https://example.com/models/openai/gpt-6.1-terra",
};

export default ModelDeprecation;
