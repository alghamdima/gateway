import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";

import { getTranslation } from "~/lib/i18n";

/** What a member sees on the credits page: who manages them (SPEC B2, ORG-02). */
export const CreditsNotYours = async () => {
  const { t } = await getTranslation({ ns: "organization" });
  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>{t("credits.notYours.title")}</CardTitle>
        <CardDescription>{t("credits.notYours.description")}</CardDescription>
      </CardHeader>
    </Card>
  );
};
