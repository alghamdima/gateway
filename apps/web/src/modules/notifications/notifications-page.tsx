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
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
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

import type { InferResponseType } from "hono/client";

type Settings = InferResponseType<
  (typeof api.notifications)[":organizationId"]["$get"],
  200
>;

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
        <LowBalanceCard
          organizationId={organizationId}
          settings={settings.data}
        />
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
