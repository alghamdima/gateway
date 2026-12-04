"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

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
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";

interface Defaults {
  lowBalanceThresholdMicroSar: number;
  lowBalanceRearmMarginMicroSar: number;
  recentUseDays: number;
  sharesPercent: number[];
  destinationMaxFailures: number;
  staffAlertEmails: string[];
  reconciliationToleranceMicroUsd: number;
  reconciliationToleranceRatioPpm: number;
  providerLimitAlertPercent: number;
}

const FIELDS = [
  "lowBalanceThresholdMicroSar",
  "lowBalanceRearmMarginMicroSar",
  "recentUseDays",
  "sharesPercent",
  "destinationMaxFailures",
  "staffAlertEmails",
  "reconciliationToleranceMicroUsd",
  "reconciliationToleranceRatioPpm",
  "providerLimitAlertPercent",
] as const;

/** "a@x.com, b@y.com" to addresses; null when a part is not one, or there are more than ten. */
const parseEmails = (value: string) => {
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return parts.length <= 10 &&
    parts.every((part) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(part))
    ? parts
    : null;
};

/** A whole number from `min` to `max`. */
const isWhole = (value: string, min: number, max: number) =>
  /^\d{1,7}$/.test(value.trim()) &&
  Number(value) >= min &&
  Number(value) <= max;

/** Riyals with at most two decimals. */
const isRiyals = (value: string, allowZero: boolean) =>
  /^\d+(\.\d{1,2})?$/.test(value.trim()) && (allowZero || Number(value) > 0);

/** "80, 100" to whole percents from 1 to 100; null when a part is not one. */
const parseShares = (value: string) => {
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (
    parts.length === 0 ||
    parts.length > 5 ||
    !parts.every(
      (part) =>
        /^\d{1,3}$/.test(part) && Number(part) >= 1 && Number(part) <= 100,
    )
  ) {
    return null;
  }
  return parts.map(Number);
};

/**
 * The notification defaults (ADMIN-14): what every account starts from before
 * it chooses its own, with the history of each change.
 */
export const NotificationDefaults = () => {
  const { t } = useTranslation(["common", "admin"]);
  const defaults = useQuery(admin.queries.notificationDefaults.get());
  const changes = useQuery(admin.queries.notificationDefaults.getChanges());
  const canEdit = useStaffPermission({ pricing: ["update"] });

  return (
    <div className="@container flex w-full flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:notificationDefaults.form.title")}</CardTitle>
          <CardDescription>
            {t("admin:notificationDefaults.form.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {defaults.data ? (
            <DefaultsForm defaults={defaults.data} canEdit={canEdit} />
          ) : (
            <Skeleton className="h-48 w-full" />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:notificationDefaults.changes.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          {changes.data ? (
            <ChangesTable changes={changes.data} />
          ) : (
            <Skeleton className="h-24 w-full" />
          )}
        </CardContent>
      </Card>
    </div>
  );
};

const DefaultsForm = ({
  defaults,
  canEdit,
}: {
  readonly defaults: Defaults;
  readonly canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const [threshold, setThreshold] = useState(
    String(defaults.lowBalanceThresholdMicroSar / MICRO_SAR),
  );
  const [margin, setMargin] = useState(
    String(defaults.lowBalanceRearmMarginMicroSar / MICRO_SAR),
  );
  const [days, setDays] = useState(String(defaults.recentUseDays));
  const [shares, setShares] = useState(defaults.sharesPercent.join(", "));
  const [failures, setFailures] = useState(
    String(defaults.destinationMaxFailures),
  );
  const [emails, setEmails] = useState(defaults.staffAlertEmails.join(", "));
  const [toleranceUsd, setToleranceUsd] = useState(
    String(defaults.reconciliationToleranceMicroUsd),
  );
  const [tolerancePpm, setTolerancePpm] = useState(
    String(defaults.reconciliationToleranceRatioPpm),
  );
  const [limitPercent, setLimitPercent] = useState(
    String(defaults.providerLimitAlertPercent),
  );
  const parsedEmails = parseEmails(emails);
  const isToleranceUsdValid = isWhole(toleranceUsd, 0, 1_000_000);
  const isTolerancePpmValid = isWhole(tolerancePpm, 0, 1_000_000);
  const isLimitPercentValid = isWhole(limitPercent, 1, 100);
  const isFailuresValid =
    /^\d{1,3}$/.test(failures.trim()) &&
    Number(failures) >= 1 &&
    Number(failures) <= 100;

  const isThresholdValid = isRiyals(threshold, false);
  const isMarginValid = isRiyals(margin, true);
  const isDaysValid =
    /^\d{1,3}$/.test(days.trim()) && Number(days) >= 1 && Number(days) <= 365;
  const parsedShares = parseShares(shares);
  const isValid =
    isThresholdValid &&
    isMarginValid &&
    isDaysValid &&
    parsedShares !== null &&
    isFailuresValid &&
    parsedEmails !== null &&
    isToleranceUsdValid &&
    isTolerancePpmValid &&
    isLimitPercentValid;

  const save = useMutation({
    ...admin.mutations.notificationDefaults.update,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "notification-defaults"],
      });
      toast.add({
        title: t("admin:notificationDefaults.form.saved"),
        type: "success",
      });
    },
    onError: () =>
      toast.add({ title: t("common:error.general"), type: "error" }),
  });

  return (
    <form
      className="grid gap-4 @lg:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isValid || parsedShares === null || parsedEmails === null) return;
        save.mutate({
          lowBalanceThresholdMicroSar: sarToMicroSar(Number(threshold)),
          lowBalanceRearmMarginMicroSar: sarToMicroSar(Number(margin)),
          recentUseDays: Number(days),
          sharesPercent: parsedShares,
          destinationMaxFailures: Number(failures),
          staffAlertEmails: parsedEmails,
          reconciliationToleranceMicroUsd: Number(toleranceUsd),
          reconciliationToleranceRatioPpm: Number(tolerancePpm),
          providerLimitAlertPercent: Number(limitPercent),
        });
      }}
    >
      <Field data-invalid={!isThresholdValid}>
        <FieldLabel htmlFor="nd-threshold">
          {t("admin:notificationDefaults.form.threshold.label")}
        </FieldLabel>
        <Input
          id="nd-threshold"
          inputMode="decimal"
          value={threshold}
          disabled={!canEdit}
          onChange={(e) => setThreshold(e.target.value)}
        />
        <FieldDescription>
          {t("admin:notificationDefaults.form.threshold.description")}
        </FieldDescription>
        {!isThresholdValid && (
          <FieldError>
            {t("admin:notificationDefaults.form.invalidAmount")}
          </FieldError>
        )}
      </Field>
      <Field data-invalid={!isMarginValid}>
        <FieldLabel htmlFor="nd-margin">
          {t("admin:notificationDefaults.form.margin.label")}
        </FieldLabel>
        <Input
          id="nd-margin"
          inputMode="decimal"
          value={margin}
          disabled={!canEdit}
          onChange={(e) => setMargin(e.target.value)}
        />
        <FieldDescription>
          {t("admin:notificationDefaults.form.margin.description")}
        </FieldDescription>
        {!isMarginValid && (
          <FieldError>
            {t("admin:notificationDefaults.form.invalidAmount")}
          </FieldError>
        )}
      </Field>
      <Field data-invalid={!isDaysValid}>
        <FieldLabel htmlFor="nd-days">
          {t("admin:notificationDefaults.form.recentUse.label")}
        </FieldLabel>
        <Input
          id="nd-days"
          inputMode="numeric"
          value={days}
          disabled={!canEdit}
          onChange={(e) => setDays(e.target.value)}
        />
        <FieldDescription>
          {t("admin:notificationDefaults.form.recentUse.description")}
        </FieldDescription>
        {!isDaysValid && (
          <FieldError>
            {t("admin:notificationDefaults.form.recentUse.invalid")}
          </FieldError>
        )}
      </Field>
      <Field data-invalid={parsedShares === null}>
        <FieldLabel htmlFor="nd-shares">
          {t("admin:notificationDefaults.form.shares.label")}
        </FieldLabel>
        <Input
          id="nd-shares"
          value={shares}
          disabled={!canEdit}
          onChange={(e) => setShares(e.target.value)}
        />
        <FieldDescription>
          {t("admin:notificationDefaults.form.shares.description")}
        </FieldDescription>
        {parsedShares === null && (
          <FieldError>
            {t("admin:notificationDefaults.form.shares.invalid")}
          </FieldError>
        )}
      </Field>
      <Field data-invalid={!isFailuresValid}>
        <FieldLabel htmlFor="nd-failures">
          {t("admin:notificationDefaults.form.failures.label")}
        </FieldLabel>
        <Input
          id="nd-failures"
          inputMode="numeric"
          value={failures}
          disabled={!canEdit}
          onChange={(e) => setFailures(e.target.value)}
        />
        <FieldDescription>
          {t("admin:notificationDefaults.form.failures.description")}
        </FieldDescription>
        {!isFailuresValid && (
          <FieldError>
            {t("admin:notificationDefaults.form.failures.invalid")}
          </FieldError>
        )}
      </Field>
      <h3 className="pt-2 text-sm font-semibold @lg:col-span-2">
        {t("admin:notificationDefaults.form.staff.title")}
      </h3>
      <Field data-invalid={parsedEmails === null} className="@lg:col-span-2">
        <FieldLabel htmlFor="nd-emails">
          {t("admin:notificationDefaults.form.staff.emails.label")}
        </FieldLabel>
        <Input
          id="nd-emails"
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          value={emails}
          disabled={!canEdit}
          onChange={(e) => setEmails(e.target.value)}
        />
        <FieldDescription>
          {t("admin:notificationDefaults.form.staff.emails.description")}
        </FieldDescription>
        {parsedEmails === null && (
          <FieldError>
            {t("admin:notificationDefaults.form.staff.emails.invalid")}
          </FieldError>
        )}
      </Field>
      {(
        [
          ["toleranceUsd", toleranceUsd, setToleranceUsd, isToleranceUsdValid],
          ["tolerancePpm", tolerancePpm, setTolerancePpm, isTolerancePpmValid],
          ["limitPercent", limitPercent, setLimitPercent, isLimitPercentValid],
        ] as const
      ).map(([name, value, set, isFieldValid]) => (
        <Field key={name} data-invalid={!isFieldValid}>
          <FieldLabel htmlFor={`nd-${name}`}>
            {t(`admin:notificationDefaults.form.staff.${name}.label`)}
          </FieldLabel>
          <Input
            id={`nd-${name}`}
            inputMode="numeric"
            value={value}
            disabled={!canEdit}
            onChange={(e) => set(e.target.value)}
          />
          <FieldDescription>
            {t(`admin:notificationDefaults.form.staff.${name}.description`)}
          </FieldDescription>
          {!isFieldValid && (
            <FieldError>
              {t("admin:notificationDefaults.form.staff.invalidNumber")}
            </FieldError>
          )}
        </Field>
      ))}
      {canEdit && (
        <div className="@lg:col-span-2">
          <Button type="submit" disabled={!isValid || save.isPending}>
            {save.isPending ? <Spinner /> : t("common:save")}
          </Button>
        </div>
      )}
    </form>
  );
};

const ChangesTable = ({
  changes,
}: {
  readonly changes: {
    id: number;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    changedAt: string;
    changedByName: string | null;
    changedByEmail: string | null;
  }[];
}) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const show = (field: (typeof FIELDS)[number], value: unknown) => {
    if (Array.isArray(value)) {
      return field === "staffAlertEmails"
        ? value.map(String).join(", ") || "—"
        : value.map((item) => `${String(item)}%`).join(" / ");
    }
    if (typeof value !== "number") return "—";
    if (
      field === "destinationMaxFailures" ||
      field === "reconciliationToleranceMicroUsd" ||
      field === "reconciliationToleranceRatioPpm"
    ) {
      return String(value);
    }
    if (field === "providerLimitAlertPercent") return `${value}%`;
    return field === "recentUseDays"
      ? t("admin:notificationDefaults.changes.days", { count: value })
      : formatMicroSar(value, i18n.language);
  };
  const describe = (values: Record<string, unknown>) =>
    FIELDS.filter((field) => field in values)
      .map(
        (field) =>
          `${t(`admin:notificationDefaults.changes.fields.${field}`)}: ${show(field, values[field])}`,
      )
      .join(", ");
  if (changes.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("admin:notificationDefaults.changes.empty")}
      </p>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("admin:keySettings.changes.when")}</TableHead>
          <TableHead>{t("admin:keySettings.changes.who")}</TableHead>
          <TableHead>{t("admin:keySettings.changes.before")}</TableHead>
          <TableHead>{t("admin:keySettings.changes.after")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {changes.map((change) => (
          <TableRow key={change.id}>
            <TableCell className="text-muted-foreground whitespace-nowrap">
              {new Date(change.changedAt).toLocaleString(i18n.language)}
            </TableCell>
            <TableCell>
              {change.changedByName ?? change.changedByEmail ?? "—"}
            </TableCell>
            <TableCell className="text-sm whitespace-normal">
              {describe(change.before)}
            </TableCell>
            <TableCell className="text-sm whitespace-normal">
              {describe(change.after)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};
