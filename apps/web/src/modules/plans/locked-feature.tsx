"use client";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { AccountPlan, PlanFeature } from "~/modules/plans/use-plan";

/**
 * A feature the account's plan does not include (SPEC B3): what it is, the
 * plans that include it, and who to ask. Upgrading from the dashboard comes
 * with C3.
 */
export const LockedFeature = ({
  plan,
  feature,
}: {
  readonly plan: AccountPlan;
  readonly feature: PlanFeature;
}) => {
  const { t } = useTranslation("organization");
  const plans = plan.includedIn[feature].map((item) => item.name);
  return (
    <Alert>
      <Icons.Lock className="size-4" />
      <AlertTitle>
        {t("plans.locked.title", {
          feature: t(`plans.feature.${feature}`),
          plan: plan.name,
        })}
      </AlertTitle>
      <AlertDescription>
        {plans.length > 0
          ? t("plans.locked.includedIn", { plans: plans.join(", ") })
          : t("plans.locked.nowhere")}{" "}
        <TurboLink href={pathsConfig.marketing.contact} className="underline">
          {t("plans.locked.contact")}
        </TurboLink>
      </AlertDescription>
    </Alert>
  );
};
