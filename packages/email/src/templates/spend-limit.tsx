import * as React from "react";
import { Heading, Preview, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.SPEND_LIMIT] &
  CommonEmailProps;

/**
 * A workspace's budget, a member's budget or a key's own limit has reached a
 * share of itself (ORG-09): what, how much of how much, and in which window.
 */
export const SpendLimit = async ({
  url,
  organization,
  kind,
  subject,
  share,
  spent,
  limit,
  window,
  locale,
}: Props) => {
  const { t } = await getTranslation({ locale, ns: "organization" });
  const what = t(`notifications.email.spend.kind.${kind}`, { subject });
  const period = t(`notifications.email.spend.window.${window}`);

  return (
    <Layout origin={getOrigin(url)} locale={locale}>
      <Preview>
        {t("notifications.email.spend.preview", { what, share })}
      </Preview>
      <Heading className="leading-tight tracking-tight">
        {share >= 100
          ? t("notifications.email.spend.reached", { what })
          : t("notifications.email.spend.near", { what, share })}
      </Heading>
      <Text>
        {t("notifications.email.spend.body", {
          organization,
          what,
          spent,
          limit,
          period,
        })}
      </Text>
      {share >= 100 && <Text>{t("notifications.email.spend.refused")}</Text>}
      <Button href={url}>{t(`notifications.email.spend.cta.${kind}`)}</Button>
      <Text className="text-muted-foreground text-xs">
        {t("notifications.email.footer")}
      </Text>
    </Layout>
  );
};

SpendLimit.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "organization" });
  return t("notifications.email.spend.subjectShort");
};

SpendLimit.PreviewProps = {
  url: "https://example.com/dashboard/acme/workspaces/w1",
  organization: "Acme",
  kind: "workspace",
  subject: "Production",
  share: 80,
  spent: "SAR 80.00",
  limit: "SAR 100.00",
  window: "monthly",
};

export default SpendLimit;
