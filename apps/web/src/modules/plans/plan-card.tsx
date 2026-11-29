"use client";

import { useTranslation } from "@workspace/i18n";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { usePlan } from "~/modules/plans/use-plan";

import type { PlanFeature } from "~/modules/plans/use-plan";

/** The account's plan and what it includes (SPEC B3). Changing plan is through us until C3. */
export const PlanCard = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  const { plan } = usePlan(organizationId);
  if (!plan) {
    return null;
  }
  const features = Object.entries(plan.features) as [PlanFeature, boolean][];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("plans.card.title", { plan: plan.name })}</CardTitle>
        {plan.description && (
          <CardDescription>{plan.description}</CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {features.map(([feature, isIncluded]) => (
            <li key={feature} className="flex items-center gap-2">
              {isIncluded ? (
                <Icons.Check className="size-4 text-green-600 dark:text-green-400" />
              ) : (
                <Icons.X className="text-muted-foreground size-4" />
              )}
              <span
                className={isIncluded ? undefined : "text-muted-foreground"}
              >
                {t(`plans.feature.${feature}`)}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground flex flex-wrap gap-x-4 text-sm">
          <TurboLink href={pathsConfig.marketing.pricing} className="underline">
            {t("plans.card.compare")}
          </TurboLink>
          <TurboLink href={pathsConfig.marketing.contact} className="underline">
            {t("plans.locked.contact")}
          </TurboLink>
        </p>
      </CardContent>
    </Card>
  );
};
