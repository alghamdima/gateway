"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import {
  formatMicroSar,
  MICRO_SAR,
  sarToMicroSar,
} from "@workspace/shared/utils";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { Destinations } from "~/modules/notifications/destinations";
import { LockedFeature } from "~/modules/plans/locked-feature";
import { usePlan } from "~/modules/plans/use-plan";

import type { InferResponseType } from "hono/client";

type Settings = InferResponseType<
  (typeof api.notifications)[":organizationId"]["$get"],
  200
>;

/**
 * "80, 100" to whole percents from 1 to 100: null when empty (the platform's
 * default applies), undefined when a part is not one.
 */
const parseShares = (value: string) => {
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) return null;
  const isValid =
    parts.length <= 5 &&
    parts.every(
      (part) =>
        /^\d{1,3}$/.test(part) && Number(part) >= 1 && Number(part) <= 100,
    );
  return isValid ? parts.map(Number) : undefined;
};

/** The owner, in the address select. */
const OWNER = "owner";

/**
 * The account's notifications (docs/platform/plans/notifications.md), as
 * OpenRouter's Settings → Notifications: each alert on or off, what triggers
 * it and who receives it. For the owner and admins.
 */
export const NotificationsPage = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const { plan } = usePlan(organizationId);
  const settings = useQuery({
    queryKey: ["notifications", organizationId],
    queryFn: () =>
      handle(api.notifications[":organizationId"].$get)({
        param: { organizationId },
      }),
  });

  return (
    <div className="flex w-full flex-col gap-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("organization:notifications.title")}
        </h1>
        <p className="text-muted-foreground">
          {t("organization:notifications.description")}
        </p>
      </div>
      {settings.isPending && <Skeleton className="h-56 w-full" />}
      {settings.isError && (
        <p className="text-destructive text-sm">
          {t("organization:notifications.error.load")}
        </p>
      )}
      {settings.data && (
        <>
          <LowBalanceCard
            organizationId={organizationId}
            settings={settings.data}
          />
          {settings.data.alerts
            .filter((alert) => alert.isAllowed)
            .map((alert) => (
              <AlertCard
                key={alert.alert}
                organizationId={organizationId}
                alert={alert}
                members={settings.data.members}
                defaultShares={settings.data.defaultSharesPercent}
              />
            ))}
          {plan?.features.advancedNotifications && (
            <Destinations organizationId={organizationId} />
          )}
          {/* what the plan does not have: said once, then each alert by name */}
          {plan && settings.data.alerts.some((alert) => !alert.isAllowed) && (
            <LockedFeature plan={plan} feature="advancedNotifications" />
          )}
          {settings.data.alerts
            .filter((alert) => !alert.isAllowed)
            .map((alert) => (
              <AlertCard
                key={alert.alert}
                organizationId={organizationId}
                alert={alert}
                members={settings.data.members}
                defaultShares={settings.data.defaultSharesPercent}
              />
            ))}
        </>
      )}
    </div>
  );
};

const LowBalanceCard = ({
  organizationId,
  settings,
}: {
  readonly organizationId: string;
  readonly settings: Settings;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const { lowBalance, members } = settings;
  const [isEnabled, setIsEnabled] = useState(lowBalance.isEnabled);
  const [amount, setAmount] = useState(
    lowBalance.thresholdMicroSar === null
      ? ""
      : String(lowBalance.thresholdMicroSar / MICRO_SAR),
  );
  const [recipient, setRecipient] = useState(
    lowBalance.recipientUserId ?? OWNER,
  );
  const isAmountValid =
    amount.trim() === "" ||
    (/^\d+(\.\d{1,2})?$/.test(amount.trim()) && Number(amount) > 0);

  const save = useMutation({
    mutationFn: () =>
      handle(api.notifications[":organizationId"]["low-balance"].$put)({
        param: { organizationId },
        json: {
          isEnabled,
          thresholdMicroSar:
            amount.trim() === "" ? null : sarToMicroSar(Number(amount)),
          recipientUserId: recipient === OWNER ? null : recipient,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["notifications", organizationId],
      });
      await queryClient.invalidateQueries({
        queryKey: ["low-balance-status", organizationId],
      });
      toast.add({
        title: t("organization:notifications.saved"),
        type: "success",
      });
    },
    onError: () =>
      toast.add({ title: t("common:error.general"), type: "error" }),
  });

  const ownerName =
    lowBalance.recipientUserId === null
      ? lowBalance.recipient?.name
      : undefined;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1.5">
          <CardTitle>
            {t("organization:notifications.lowBalance.title")}
          </CardTitle>
          <CardDescription>
            {t("organization:notifications.lowBalance.description")}
          </CardDescription>
        </div>
        <Switch
          checked={isEnabled}
          onCheckedChange={setIsEnabled}
          aria-label={t("organization:notifications.lowBalance.title")}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        <Field data-invalid={!isAmountValid}>
          <FieldLabel htmlFor="low-balance-amount">
            {t("organization:notifications.lowBalance.amount")}
          </FieldLabel>
          <div className="flex max-w-xs items-center gap-2">
            <span className="text-muted-foreground">SAR</span>
            <Input
              id="low-balance-amount"
              inputMode="decimal"
              value={amount}
              disabled={!isEnabled}
              placeholder={String(
                lowBalance.defaultThresholdMicroSar / MICRO_SAR,
              )}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          <FieldDescription>
            {t("organization:notifications.lowBalance.amountHint", {
              amount: formatMicroSar(
                lowBalance.defaultThresholdMicroSar,
                i18n.language,
              ),
            })}
          </FieldDescription>
          {!isAmountValid && (
            <FieldError>
              {t("organization:notifications.lowBalance.invalid")}
            </FieldError>
          )}
        </Field>
        <Field>
          <FieldLabel>
            {t("organization:notifications.lowBalance.recipient")}
          </FieldLabel>
          <Select
            items={[
              {
                value: OWNER,
                label: t("organization:notifications.lowBalance.owner", {
                  name: ownerName ?? "",
                }),
              },
              ...members.map((item) => ({
                value: item.userId,
                label: `${item.name} (${item.email})`,
              })),
            ]}
            value={recipient}
            disabled={!isEnabled}
            onValueChange={(value) => value && setRecipient(value)}
          >
            <SelectTrigger className="w-full max-w-md">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={OWNER}>
                {t("organization:notifications.lowBalance.owner", {
                  name: ownerName ?? "",
                })}
              </SelectItem>
              {members.map((item) => (
                <SelectItem key={item.userId} value={item.userId}>
                  {`${item.name} (${item.email})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            {t("organization:notifications.lowBalance.recipientHint")}
          </FieldDescription>
        </Field>
        <Button
          onClick={() => save.mutate()}
          disabled={!isAmountValid || save.isPending}
        >
          {save.isPending ? <Spinner /> : t("common:save")}
        </Button>
      </CardContent>
    </Card>
  );
};

/**
 * One alert: on or off, whether the owner and admins receive it, and the
 * members named on top (OpenRouter: roles, plus specific people of the
 * organization). An advanced alert is locked on a plan without it.
 */
const AlertCard = ({
  organizationId,
  alert,
  members,
  defaultShares,
}: {
  readonly organizationId: string;
  readonly alert: Settings["alerts"][number];
  readonly members: Settings["members"];
  readonly defaultShares: number[];
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const [isEnabled, setIsEnabled] = useState(alert.isEnabled);
  const [toAdmins, setToAdmins] = useState(alert.toAdmins);
  const [named, setNamed] = useState<string[]>(alert.namedUserIds);
  const [shares, setShares] = useState(alert.sharesPercent?.join(", ") ?? "");
  const parsedShares = parseShares(shares);
  const areSharesValid = !alert.hasShares || parsedShares !== undefined;
  const isLocked = !alert.isAllowed;
  const reachesNoOne = isEnabled && !toAdmins && named.length === 0;

  const save = useMutation({
    mutationFn: () =>
      handle(api.notifications[":organizationId"].alerts[":alert"].$put)({
        param: { organizationId, alert: alert.alert },
        json: {
          isEnabled,
          toAdmins,
          recipientUserIds: named,
          ...(alert.hasShares ? { sharesPercent: parsedShares ?? null } : {}),
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["notifications", organizationId],
      });
      toast.add({
        title: t("organization:notifications.saved"),
        type: "success",
      });
    },
    onError: () =>
      toast.add({ title: t("common:error.general"), type: "error" }),
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1.5">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t(`organization:notifications.alerts.${alert.alert}.title`)}
            {!alert.isBasic && (
              <Badge variant="outline">
                {t("organization:notifications.advanced")}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            {t(`organization:notifications.alerts.${alert.alert}.description`)}
          </CardDescription>
        </div>
        <Switch
          checked={isEnabled && !isLocked}
          disabled={isLocked}
          onCheckedChange={setIsEnabled}
          aria-label={t(
            `organization:notifications.alerts.${alert.alert}.title`,
          )}
        />
      </CardHeader>
      {!isLocked && (
        <CardContent className="space-y-4">
          {alert.hasShares && (
            <Field data-invalid={!areSharesValid}>
              <FieldLabel htmlFor={`${alert.alert}-shares`}>
                {t("organization:notifications.shares.label")}
              </FieldLabel>
              <Input
                id={`${alert.alert}-shares`}
                className="max-w-xs"
                inputMode="numeric"
                value={shares}
                disabled={!isEnabled}
                placeholder={defaultShares.join(", ")}
                onChange={(event) => setShares(event.target.value)}
              />
              <FieldDescription>
                {t("organization:notifications.shares.hint", {
                  shares: defaultShares.map((share) => `${share}%`).join(", "),
                })}
              </FieldDescription>
              {!areSharesValid && (
                <FieldError>
                  {t("organization:notifications.shares.invalid")}
                </FieldError>
              )}
            </Field>
          )}
          <label
            htmlFor={`${alert.alert}-admins`}
            className="flex items-center gap-3 text-sm"
          >
            <Checkbox
              id={`${alert.alert}-admins`}
              checked={toAdmins}
              disabled={!isEnabled}
              onCheckedChange={setToAdmins}
            />
            {t("organization:notifications.recipients.admins")}
          </label>
          <fieldset className="space-y-2" disabled={!isEnabled}>
            <legend className="text-sm font-medium">
              {t("organization:notifications.recipients.named")}
            </legend>
            <ul className="grid gap-2 sm:grid-cols-2">
              {members.map((member) => (
                <li key={member.userId}>
                  <label
                    htmlFor={`${alert.alert}-${member.userId}`}
                    className="flex items-start gap-3 text-sm"
                  >
                    <Checkbox
                      id={`${alert.alert}-${member.userId}`}
                      className="mt-0.5"
                      checked={named.includes(member.userId)}
                      disabled={!isEnabled}
                      onCheckedChange={(checked) =>
                        setNamed(
                          checked
                            ? [...named, member.userId]
                            : named.filter((id) => id !== member.userId),
                        )
                      }
                    />
                    <span className="min-w-0">
                      <span className="block [overflow-wrap:anywhere]">
                        {member.name}
                      </span>
                      <span className="text-muted-foreground block text-xs [overflow-wrap:anywhere]">
                        {member.email}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          {reachesNoOne && (
            <p className="text-destructive text-sm">
              {t("organization:notifications.recipients.none")}
            </p>
          )}
          <Button
            onClick={() => save.mutate()}
            disabled={save.isPending || reachesNoOne || !areSharesValid}
          >
            {save.isPending ? <Spinner /> : t("common:save")}
          </Button>
        </CardContent>
      )}
    </Card>
  );
};
