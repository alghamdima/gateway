"use client";

import { useParams } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { AccountPlan, PlanFeature } from "~/modules/plans/use-plan";

/**
 * A feature the account's plan does not include (SPEC B3): what it is, the
 * plans that include it, and where to change plan (the credits page, C3), or
 * to ask us when only Enterprise has it.
 */
export const LockedFeature = ({
  plan,
  feature,
}: {
  readonly plan: AccountPlan;
  readonly feature: PlanFeature;
}) => {
  const { t } = useTranslation("organization");
  const slug = useParams<{ organization?: string }>().organization;
  const plans = plan.includedIn[feature].map((item) => item.name);
  // a plan the account may move to itself includes it: change it where the plan is shown
  const canChoose = plan.includedIn[feature].some((item) =>
    (plan.change.choices as string[]).includes(item.id),
  );
  return (
    <Alert>
      <Icons.Lock className="size-4" />
      <AlertTitle className="line-clamp-none">
        {t("plans.locked.title", {
          feature: t(`plans.feature.${feature}`),
          plan: plan.name,
        })}
      </AlertTitle>
      <AlertDescription>
        {plans.length > 0
          ? t("plans.locked.includedIn", { plans: plans.join(", ") })
          : t("plans.locked.nowhere")}{" "}
        {canChoose && slug ? (
          <TurboLink
            href={pathsConfig.dashboard.organization(slug).credits}
            className="underline"
          >
            {t("plans.locked.change")}
          </TurboLink>
        ) : (
          <TurboLink href={pathsConfig.marketing.contact} className="underline">
            {t("plans.locked.contact")}
          </TurboLink>
        )}
      </AlertDescription>
    </Alert>
  );
};
