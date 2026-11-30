import * as React from "react";
import { Heading, Link, Preview, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.NEW_MODELS] & CommonEmailProps;

/** New models the account can use (ORG-09): every model published since the last alert, in one email. */
export const NewModels = async ({
  url,
  organization,
  models,
  locale,
}: Props) => {
  const { t } = await getTranslation({ locale, ns: "organization" });

  return (
    <Layout origin={getOrigin(url)} locale={locale}>
      <Preview>
        {t("notifications.email.newModels.preview", { count: models.length })}
      </Preview>
      <Heading className="leading-tight tracking-tight">
        {t("notifications.email.newModels.subject", { count: models.length })}
      </Heading>
      <Text>{t("notifications.email.newModels.body", { organization })}</Text>
      {models.map((model) => (
        <Text key={model.id} className="m-0">
          <Link href={model.url}>{model.name}</Link>{" "}
          <span className="text-muted-foreground text-xs">{model.id}</span>
        </Text>
      ))}
      <Button href={url} className="mt-4">
        {t("notifications.email.newModels.cta")}
      </Button>
      <Text className="text-muted-foreground text-xs">
        {t("notifications.email.footer")}
      </Text>
    </Layout>
  );
};

NewModels.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "organization" });
  return t("notifications.email.newModels.subjectShort");
};

NewModels.PreviewProps = {
  url: "https://example.com/models",
  organization: "Acme",
  models: [
    {
      id: "openai/gpt-6.1-terra",
      name: "GPT-6.1 Terra",
      url: "https://example.com/models/openai/gpt-6.1-terra",
    },
  ],
};

export default NewModels;
