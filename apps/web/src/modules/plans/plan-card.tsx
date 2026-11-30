"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  accountPlanQuery,
  myAccountPlansQuery,
  usePlan,
} from "~/modules/plans/use-plan";
import { useCanManageWorkspaces } from "~/modules/workspaces/workspaces-page";

import type { AccountPlan, PlanFeature } from "~/modules/plans/use-plan";

/**
 * The account's plan and what it includes (SPEC B3), and changing it (C3):
 * the owner or an admin picks Free, Standard or Business; Enterprise is
 * through us. A plan is one account's, so the card names the account it is
 * showing and lists where the user's other accounts stand: without that, a
 * change made in an organization looks unsaved from the personal account.
 */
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
        <CardTitle className="[overflow-wrap:anywhere]">
          {plan.account.isPersonal
            ? t("plans.card.titlePersonal", { plan: plan.name })
            : t("plans.card.titleOrganization", {
                account: plan.account.name,
                plan: plan.name,
              })}
        </CardTitle>
        {plan.description && (
          <CardDescription>{plan.description}</CardDescription>
        )}
        <CardDescription>
          {plan.account.isPersonal
            ? t("plans.card.scopePersonal")
            : t("plans.card.scopeOrganization", {
                account: plan.account.name,
              })}
        </CardDescription>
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
        <ChangePlan organizationId={organizationId} plan={plan} />
        <OtherAccounts organizationId={organizationId} />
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

/** The user's other accounts and the plan each is on, each a link to that account's own page. */
const OtherAccounts = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  const mine = useQuery(myAccountPlansQuery());
  const others = (mine.data ?? []).filter(
    (account) => account.organizationId !== organizationId,
  );
  if (others.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-4">
      <h3 className="text-sm font-medium">{t("plans.card.others")}</h3>
      <ul className="flex flex-col">
        {others.map((account) => (
          <li key={account.organizationId}>
            <TurboLink
              href={pathsConfig.dashboard.organization(account.slug).credits}
              className="hover:bg-muted/60 -mx-2 flex min-h-10 items-center justify-between gap-3 rounded-md px-2 text-sm"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {account.isPersonal ? t("plans.card.personal") : account.name}
              </span>
              <Badge variant="outline">{account.planName}</Badge>
            </TurboLink>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The owner's or an admin's choice of plan, with what changes and when it may change again. */
const ChangePlan = ({
  organizationId,
  plan,
}: {
  readonly organizationId: string;
  readonly plan: AccountPlan;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const canManage = useCanManageWorkspaces();
  const choices = plan.plans.filter(
    (item) =>
      item.id !== plan.id &&
      (plan.change.choices as string[]).includes(item.id),
  );
  const [target, setTarget] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (planId: AccountPlan["id"]) =>
      handle(api.plans[":organizationId"].$post)({
        param: { organizationId },
        json: { planId },
      }),
    onSuccess: async () => {
      setTarget(null);
      await queryClient.invalidateQueries({
        queryKey: accountPlanQuery(organizationId).queryKey,
      });
      toast.add({
        title: t("organization:plans.change.done"),
        type: "success",
      });
    },
  });
  if (!canManage) {
    return null;
  }
  if (plan.change.choices.length === 0) {
    return (
      <p className="text-sm">
        {t("organization:plans.change.throughUs")}{" "}
        <TurboLink href={pathsConfig.marketing.contact} className="underline">
          {t("organization:plans.locked.contact")}
        </TurboLink>
      </p>
    );
  }
  const date = (value: string | Date) =>
    new Date(value).toLocaleDateString(i18n.language);
  const chosen = choices.find((item) => item.id === target);
  const percent = (bps: number | null) =>
    bps === null
      ? t("organization:plans.change.defaultFee")
      : `${new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(bps / 100)}%`;
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p className="text-sm font-medium">
        {t("organization:plans.change.title")}
      </p>
      {plan.change.nextAt ? (
        <p className="text-muted-foreground text-sm">
          {t("organization:plans.change.nextAt", {
            date: date(plan.change.nextAt),
          })}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={choices.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            value={target}
            onValueChange={(value) => setTarget(value)}
          >
            <SelectTrigger
              className="w-48"
              aria-label={t("organization:plans.change.title")}
            >
              <SelectValue
                placeholder={t("organization:plans.change.choose")}
              />
            </SelectTrigger>
            <SelectContent>
              {choices.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {chosen && (
            <Button
              disabled={change.isPending}
              onClick={() => change.mutate(chosen.id)}
            >
              {t("organization:plans.change.confirm", { plan: chosen.name })}
            </Button>
          )}
        </div>
      )}
      {chosen && (
        <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-sm">
          {chosen.id === "free" ? (
            <li>{t("organization:plans.change.freeTerms")}</li>
          ) : (
            <li>
              {t("organization:plans.change.fee", {
                fee: percent(chosen.topupFeeBps),
              })}
            </li>
          )}
          <li>
            {chosen.maxWorkspaces === null
              ? t("organization:plans.change.noWorkspaceLimit")
              : t("organization:plans.change.workspaces", {
                  count: chosen.maxWorkspaces,
                })}
          </li>
          {plan.change.waitDays > 0 && (
            <li>
              {t("organization:plans.change.wait", {
                count: plan.change.waitDays,
              })}
            </li>
          )}
        </ul>
      )}
    </div>
  );
};
