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
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";

import type { InferResponseType } from "hono/client";

type PlansResponse = InferResponseType<(typeof api.admin.plans)["$get"], 200>;
type Plan = PlansResponse["plans"][number];
type Features = Plan["features"];

/** A plan's rate limits and the most each may be, as the API's (ADR 0022). */
const RATE_LIMIT_FIELDS = [
  { key: "requestsPerSecond", max: 10_000 },
  { key: "requestsPerMinute", max: 600_000 },
  { key: "tokensPerMinute", max: 10_000_000_000 },
] as const;

/** A typed number, or null when left empty. */
const asNumber = (text: string) =>
  text.trim() === "" ? null : Number(text.trim());

const QUERY_KEY = ["admin", "plans"];

/**
 * The four plans (SPEC B3): what each includes, which one new accounts start
 * on, and every change. Prices by plan come with C3.
 */
export const Plans = () => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const canEdit = useStaffPermission({ pricing: ["update"] });
  const data = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => handle(api.admin.plans.$get)(),
  });
  const starting = useMutation({
    mutationFn: (planId: Plan["id"]) =>
      handle(api.admin.plans.starting.$put)({ json: { planId } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.add({ title: t("admin:plans.starting.saved"), type: "success" });
    },
  });

  if (!data.data) {
    return <Skeleton className="h-64 w-full" />;
  }
  const { plans, changes } = data.data;
  const current = plans.find((plan) => plan.isDefault);
  const items = plans.map((plan) => ({ value: plan.id, label: plan.name }));

  return (
    <div className="flex w-full flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:plans.starting.title")}</CardTitle>
          <CardDescription>
            {t("admin:plans.starting.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Select
            items={items}
            value={current?.id ?? null}
            onValueChange={(value) => {
              const plan = plans.find((item) => item.id === value);
              if (plan && plan.id !== current?.id) starting.mutate(plan.id);
            }}
            disabled={!canEdit || starting.isPending}
          >
            <SelectTrigger
              className="w-64"
              aria-label={t("admin:plans.starting.title")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        {plans.map((plan) => (
          <PlanEditor key={plan.id} plan={plan} canEdit={canEdit} />
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("admin:plans.history.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <PlanHistory changes={changes} plans={plans} />
        </CardContent>
      </Card>
    </div>
  );
};

const PlanEditor = ({
  plan,
  canEdit,
}: {
  readonly plan: Plan;
  readonly canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin", "organization"]);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{
    name: string;
    description: string;
    features: Features;
    /** As typed; empty uses the platform default (fee) or means no limit (workspaces). */
    feePercent: string;
    feeMinSar: string;
    maxWorkspaces: string;
    /** As typed; empty means no limit of that kind. */
    requestsPerSecond: string;
    requestsPerMinute: string;
    tokensPerMinute: string;
  } | null>(null);
  const values = draft ?? {
    name: plan.name,
    description: plan.description,
    features: plan.features,
    feePercent: plan.topupFeeBps === null ? "" : String(plan.topupFeeBps / 100),
    feeMinSar:
      plan.topupFeeMinMicroSar === null
        ? ""
        : String(plan.topupFeeMinMicroSar / 1_000_000),
    maxWorkspaces:
      plan.maxWorkspaces === null ? "" : String(plan.maxWorkspaces),
    requestsPerSecond: plan.requestsPerSecond?.toString() ?? "",
    requestsPerMinute: plan.requestsPerMinute?.toString() ?? "",
    tokensPerMinute: plan.tokensPerMinute?.toString() ?? "",
  };
  const feePercent = asNumber(values.feePercent);
  const feeMinSar = asNumber(values.feeMinSar);
  const maxWorkspaces = asNumber(values.maxWorkspaces);
  const rateLimits = {
    requestsPerSecond: asNumber(values.requestsPerSecond),
    requestsPerMinute: asNumber(values.requestsPerMinute),
    tokensPerMinute: asNumber(values.tokensPerMinute),
  };
  const save = useMutation({
    mutationFn: () =>
      handle(api.admin.plans[":planId"].$put)({
        param: { planId: plan.id },
        json: {
          name: values.name,
          description: values.description,
          features: values.features,
          // basis points and whole halalas, as the API stores them
          topupFeeBps:
            feePercent === null ? null : Math.round(feePercent * 100),
          topupFeeMinMicroSar:
            feeMinSar === null ? null : Math.round(feeMinSar * 100) * 10_000,
          maxWorkspaces,
          ...rateLimits,
        },
      }),
    onSuccess: async () => {
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      toast.add({ title: t("admin:plans.saved"), type: "success" });
    },
  });
  const features = Object.keys(values.features) as (keyof Features)[];
  const isValid =
    values.name.trim().length > 0 &&
    (feePercent === null || (feePercent >= 0 && feePercent <= 100)) &&
    (feeMinSar === null || (feeMinSar >= 0 && feeMinSar <= 400)) &&
    (maxWorkspaces === null ||
      (Number.isInteger(maxWorkspaces) && maxWorkspaces >= 1)) &&
    RATE_LIMIT_FIELDS.every(({ key, max }) => {
      const value = rateLimits[key];
      return (
        value === null ||
        (Number.isInteger(value) && value >= 1 && value <= max)
      );
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {plan.name}
          {plan.isDefault && (
            <Badge variant="outline">{t("admin:plans.startingBadge")}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field>
          <FieldLabel htmlFor={`plan-${plan.id}-name`}>
            {t("admin:plans.name")}
          </FieldLabel>
          <Input
            id={`plan-${plan.id}-name`}
            value={values.name}
            maxLength={50}
            disabled={!canEdit}
            onChange={(event) =>
              setDraft({ ...values, name: event.target.value })
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`plan-${plan.id}-description`}>
            {t("admin:plans.description")}
          </FieldLabel>
          <Textarea
            id={`plan-${plan.id}-description`}
            rows={2}
            maxLength={500}
            value={values.description}
            disabled={!canEdit}
            onChange={(event) =>
              setDraft({ ...values, description: event.target.value })
            }
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor={`plan-${plan.id}-fee`}>
              {t("admin:plans.feePercent")}
            </FieldLabel>
            <Input
              id={`plan-${plan.id}-fee`}
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              step={0.01}
              placeholder={t("admin:plans.platformDefault")}
              value={values.feePercent}
              disabled={!canEdit}
              onChange={(event) =>
                setDraft({ ...values, feePercent: event.target.value })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`plan-${plan.id}-fee-min`}>
              {t("admin:plans.feeMinimum")}
            </FieldLabel>
            <Input
              id={`plan-${plan.id}-fee-min`}
              type="number"
              inputMode="decimal"
              min={0}
              step={0.01}
              placeholder={t("admin:plans.platformDefault")}
              value={values.feeMinSar}
              disabled={!canEdit}
              onChange={(event) =>
                setDraft({ ...values, feeMinSar: event.target.value })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`plan-${plan.id}-workspaces`}>
              {t("admin:plans.maxWorkspaces")}
            </FieldLabel>
            <Input
              id={`plan-${plan.id}-workspaces`}
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              placeholder={t("admin:plans.noLimit")}
              value={values.maxWorkspaces}
              disabled={!canEdit}
              onChange={(event) =>
                setDraft({ ...values, maxWorkspaces: event.target.value })
              }
            />
          </Field>
        </div>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">
            {t("admin:plans.rateLimits.title")}
          </legend>
          <div className="grid gap-3 sm:grid-cols-3">
            {RATE_LIMIT_FIELDS.map(({ key, max }) => (
              <Field key={key}>
                <FieldLabel htmlFor={`plan-${plan.id}-${key}`}>
                  {t(`admin:plans.rateLimits.${key}`)}
                </FieldLabel>
                <Input
                  id={`plan-${plan.id}-${key}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={max}
                  step={1}
                  placeholder={t("admin:plans.noLimit")}
                  value={values[key]}
                  disabled={!canEdit}
                  onChange={(event) =>
                    setDraft({ ...values, [key]: event.target.value })
                  }
                />
              </Field>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">
            {t("admin:plans.rateLimits.help")}
          </p>
        </fieldset>
        <div className="space-y-3">
          {features.map((feature) => (
            <div
              key={feature}
              className="flex items-center justify-between gap-4"
            >
              <label htmlFor={`plan-${plan.id}-${feature}`} className="text-sm">
                {t(`organization:plans.feature.${feature}`)}
              </label>
              <Switch
                id={`plan-${plan.id}-${feature}`}
                checked={values.features[feature]}
                disabled={!canEdit}
                onCheckedChange={(checked) =>
                  setDraft({
                    ...values,
                    features: { ...values.features, [feature]: checked },
                  })
                }
              />
            </div>
          ))}
        </div>
        {canEdit && draft !== null && (
          <div className="flex gap-2">
            <Button
              disabled={!isValid || save.isPending}
              onClick={() => save.mutate()}
            >
              {t("save")}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {t("cancel")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

/** Who changed what, newest first. */
export const PlanHistory = ({
  changes,
  plans,
}: {
  readonly changes: readonly {
    id: number;
    kind: "plan_updated" | "default_changed" | "account_moved";
    planId: string | null;
    changedByName: string | null;
    changedAt: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }[];
  readonly plans?: readonly { id: string; name: string }[];
}) => {
  const { t, i18n } = useTranslation("admin");
  if (changes.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("plans.history.empty")}
      </p>
    );
  }
  const nameOf = (id: unknown) =>
    typeof id === "string"
      ? (plans?.find((plan) => plan.id === id)?.name ?? id)
      : "";
  return (
    <ul className="space-y-2 text-sm">
      {changes.map((change) => (
        <li key={change.id} className="flex flex-wrap gap-x-2">
          <span className="font-medium">
            {t(`plans.history.kind.${change.kind}`, {
              plan: nameOf(change.planId),
              before: nameOf(
                change.before?.planId ?? change.before?.startingPlan,
              ),
            })}
          </span>
          {typeof change.after?.note === "string" && change.after.note && (
            <span>“{change.after.note}”</span>
          )}
          <span className="text-muted-foreground">
            {change.changedByName ?? t("plans.history.system")} ·{" "}
            {new Date(change.changedAt).toLocaleString(i18n.language, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </span>
        </li>
      ))}
    </ul>
  );
};
