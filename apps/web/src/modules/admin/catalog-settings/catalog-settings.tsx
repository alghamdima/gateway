"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  MAX_MIN_CALLS_FOR_STATS,
  MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND,
  MAX_BATCH_HOLD_HOURS,
  MAX_BATCH_REQUESTS,
  MAX_BATCH_KEEP_DAYS,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { toast } from "@workspace/ui-web/toast";

import { OrganizationLimitForm } from "~/modules/admin/account-settings/organization-limit-form";
import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
import { useTimeZoneName } from "~/modules/common/time-zone";

/**
 * What the catalog's figures need before they are shown, and whether traffic
 * volume is public (CAT-11), with the history of both.
 */
export const CatalogSettings = () => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const settings = useQuery(admin.queries.catalogSettings.get());
  const changes = useQuery(admin.queries.catalogSettings.getChanges());
  const canEdit = useStaffPermission({ pricing: ["update"] });

  // every save sends both values: the one changed over the stored other
  const current = {
    minCallsForStats: settings.data?.minCallsForStats ?? 1,
    isTrafficPublic: settings.data?.isTrafficPublic ?? false,
    isFreeModelsEnabled: settings.data?.isFreeModelsEnabled ?? true,
    freeDailyRequests: settings.data?.freeDailyRequests ?? 50,
    freeDailyRequestsBought: settings.data?.freeDailyRequestsBought ?? 1000,
    freeRequestsPerMinute: settings.data?.freeRequestsPerMinute ?? 20,
    freeBoughtThresholdMicroSar:
      settings.data?.freeBoughtThresholdMicroSar ?? 37_500_000,
    freeMaxOutputTokens: settings.data?.freeMaxOutputTokens ?? 4096,
    freeMaxInputTokens: settings.data?.freeMaxInputTokens ?? 8192,
    transcriptionMinBytesPerSecond:
      settings.data?.transcriptionMinBytesPerSecond ?? 750,
    batchHoldHours: settings.data?.batchHoldHours ?? 48,
    batchMaxRequests: settings.data?.batchMaxRequests ?? 50_000,
    batchKeepDays: settings.data?.batchKeepDays ?? 30,
    videoHoldHours: settings.data?.videoHoldHours ?? 24,
  };
  const save = useMutation({
    ...admin.mutations.catalogSettings.update,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: admin.queries.catalogSettings.get().queryKey,
      });
      toast.add({ title: t("admin:catalogSettings.saved"), type: "success" });
    },
  });

  const describe = (values: Record<string, unknown>) =>
    [
      typeof values.minCallsForStats === "number"
        ? `${t("admin:catalogSettings.changes.fields.minCallsForStats")}: ${values.minCallsForStats}`
        : null,
      typeof values.isTrafficPublic === "boolean"
        ? `${t("admin:catalogSettings.changes.fields.isTrafficPublic")}: ${t(values.isTrafficPublic ? "admin:catalogSettings.changes.public" : "admin:catalogSettings.changes.hidden")}`
        : null,
      // free models (SPEC C3): shown once a change recorded them
      typeof values.isFreeModelsEnabled === "boolean"
        ? `${t("admin:catalogSettings.changes.fields.isFreeModelsEnabled")}: ${t(values.isFreeModelsEnabled ? "admin:catalogSettings.changes.on" : "admin:catalogSettings.changes.off")}`
        : null,
      typeof values.freeDailyRequests === "number"
        ? `${t("admin:catalogSettings.changes.fields.freeDailyRequests")}: ${values.freeDailyRequests}`
        : null,
      typeof values.freeDailyRequestsBought === "number"
        ? `${t("admin:catalogSettings.changes.fields.freeDailyRequestsBought")}: ${values.freeDailyRequestsBought}`
        : null,
      typeof values.freeRequestsPerMinute === "number"
        ? `${t("admin:catalogSettings.changes.fields.freeRequestsPerMinute")}: ${values.freeRequestsPerMinute}`
        : null,
      typeof values.freeBoughtThresholdMicroSar === "number"
        ? `${t("admin:catalogSettings.changes.fields.freeBoughtThresholdMicroSar")}: SAR ${values.freeBoughtThresholdMicroSar / 1_000_000}`
        : null,
      typeof values.freeMaxOutputTokens === "number"
        ? `${t("admin:catalogSettings.changes.fields.freeMaxOutputTokens")}: ${values.freeMaxOutputTokens}`
        : null,
      typeof values.freeMaxInputTokens === "number"
        ? `${t("admin:catalogSettings.changes.fields.freeMaxInputTokens")}: ${values.freeMaxInputTokens}`
        : null,
      typeof values.transcriptionMinBytesPerSecond === "number"
        ? `${t("admin:catalogSettings.changes.fields.transcriptionMinBytesPerSecond")}: ${values.transcriptionMinBytesPerSecond}`
        : null,
      // batches (C8)
      typeof values.batchHoldHours === "number"
        ? `${t("admin:catalogSettings.changes.fields.batchHoldHours")}: ${values.batchHoldHours}`
        : null,
      typeof values.batchMaxRequests === "number"
        ? `${t("admin:catalogSettings.changes.fields.batchMaxRequests")}: ${values.batchMaxRequests}`
        : null,
      typeof values.batchKeepDays === "number"
        ? `${t("admin:catalogSettings.changes.fields.batchKeepDays")}: ${values.batchKeepDays}`
        : null,
      typeof values.videoHoldHours === "number"
        ? `${t("admin:catalogSettings.changes.fields.videoHoldHours")}: ${values.videoHoldHours}`
        : null,
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <div className="@container flex w-full flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:catalogSettings.minCalls.title")}</CardTitle>
          <CardDescription>
            {t("admin:catalogSettings.minCalls.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {settings.data ? (
            <div className="flex flex-col gap-6">
              <p className="text-xl font-semibold tabular-nums">
                {settings.data.minCallsForStats}
              </p>
              {canEdit && (
                <OrganizationLimitForm
                  id="admin-catalog-min-calls-form"
                  value={settings.data.minCallsForStats}
                  label={t("admin:catalogSettings.minCalls.label")}
                  max={MAX_MIN_CALLS_FOR_STATS}
                  invalidMessage={t("admin:catalogSettings.minCalls.invalid")}
                  description={t("admin:catalogSettings.minCalls.help")}
                  onSave={(value) =>
                    save.mutateAsync({
                      ...current,
                      minCallsForStats: Math.max(1, value ?? 1),
                    })
                  }
                />
              )}
            </div>
          ) : (
            <Skeleton className="h-24 w-full" />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:catalogSettings.traffic.title")}</CardTitle>
          <CardDescription>
            {t("admin:catalogSettings.traffic.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {settings.data ? (
            <div className="flex items-center gap-3">
              <Switch
                id="admin-catalog-traffic-public"
                checked={settings.data.isTrafficPublic}
                disabled={!canEdit || save.isPending}
                onCheckedChange={(checked) =>
                  save.mutate({ ...current, isTrafficPublic: checked })
                }
              />
              <Label htmlFor="admin-catalog-traffic-public">
                {t("admin:catalogSettings.traffic.label")}
              </Label>
            </div>
          ) : (
            <Skeleton className="h-8 w-full" />
          )}
        </CardContent>
      </Card>
      {settings.data && (
        <FreeModelsCard
          key={settings.data.updatedAt}
          current={current}
          canEdit={canEdit}
          isSaving={save.isPending}
          onSave={(values) => save.mutate({ ...current, ...values })}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            {t("admin:catalogSettings.transcription.title")}
          </CardTitle>
          <CardDescription>
            {t("admin:catalogSettings.transcription.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {settings.data ? (
            <div className="flex flex-col gap-6">
              <p className="text-xl font-semibold tabular-nums">
                {settings.data.transcriptionMinBytesPerSecond.toLocaleString()}
              </p>
              {canEdit && (
                <OrganizationLimitForm
                  id="admin-catalog-transcription-form"
                  value={settings.data.transcriptionMinBytesPerSecond}
                  label={t("admin:catalogSettings.transcription.label")}
                  max={MAX_TRANSCRIPTION_MIN_BYTES_PER_SECOND}
                  invalidMessage={t(
                    "admin:catalogSettings.transcription.invalid",
                  )}
                  description={t("admin:catalogSettings.transcription.help")}
                  onSave={(value) =>
                    save.mutateAsync({
                      ...current,
                      transcriptionMinBytesPerSecond: Math.max(1, value ?? 1),
                    })
                  }
                />
              )}
            </div>
          ) : (
            <Skeleton className="h-24 w-full" />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:catalogSettings.batches.title")}</CardTitle>
          <CardDescription>
            {t("admin:catalogSettings.batches.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {settings.data ? (
            <div className="flex flex-col gap-6">
              <p className="text-muted-foreground text-sm tabular-nums">
                {t("admin:catalogSettings.batches.summary", {
                  hours: settings.data.batchHoldHours,
                  requests: settings.data.batchMaxRequests.toLocaleString(),
                  days: settings.data.batchKeepDays,
                })}
              </p>
              {canEdit && (
                <>
                  <OrganizationLimitForm
                    id="admin-catalog-batch-hold-form"
                    value={settings.data.batchHoldHours}
                    label={t("admin:catalogSettings.batches.holdHours")}
                    max={MAX_BATCH_HOLD_HOURS}
                    invalidMessage={t(
                      "admin:catalogSettings.batches.holdInvalid",
                    )}
                    description={t("admin:catalogSettings.batches.holdHelp")}
                    onSave={(value) =>
                      save.mutateAsync({
                        ...current,
                        batchHoldHours: Math.max(25, value ?? 25),
                      })
                    }
                  />
                  <OrganizationLimitForm
                    id="admin-catalog-batch-requests-form"
                    value={settings.data.batchMaxRequests}
                    label={t("admin:catalogSettings.batches.maxRequests")}
                    max={MAX_BATCH_REQUESTS}
                    invalidMessage={t(
                      "admin:catalogSettings.batches.maxRequestsInvalid",
                    )}
                    description={t(
                      "admin:catalogSettings.batches.maxRequestsHelp",
                    )}
                    onSave={(value) =>
                      save.mutateAsync({
                        ...current,
                        batchMaxRequests: Math.max(1, value ?? 1),
                      })
                    }
                  />
                  <OrganizationLimitForm
                    id="admin-catalog-batch-keep-form"
                    value={settings.data.batchKeepDays}
                    label={t("admin:catalogSettings.batches.keepDays")}
                    max={MAX_BATCH_KEEP_DAYS}
                    invalidMessage={t(
                      "admin:catalogSettings.batches.keepInvalid",
                    )}
                    description={t("admin:catalogSettings.batches.keepHelp")}
                    onSave={(value) =>
                      save.mutateAsync({
                        ...current,
                        batchKeepDays: Math.max(1, value ?? 1),
                      })
                    }
                  />
                  <OrganizationLimitForm
                    id="admin-catalog-video-hold-form"
                    value={settings.data.videoHoldHours}
                    label={t("admin:catalogSettings.batches.videoHoldHours")}
                    max={MAX_BATCH_HOLD_HOURS}
                    invalidMessage={t(
                      "admin:catalogSettings.batches.videoHoldInvalid",
                    )}
                    description={t(
                      "admin:catalogSettings.batches.videoHoldHelp",
                    )}
                    onSave={(value) =>
                      save.mutateAsync({
                        ...current,
                        videoHoldHours: Math.max(1, value ?? 1),
                      })
                    }
                  />
                </>
              )}
            </div>
          ) : (
            <Skeleton className="h-24 w-full" />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:catalogSettings.changes.title")}</CardTitle>
          <CardDescription>
            {t("admin:catalogSettings.changes.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!changes.data && <Skeleton className="h-24 w-full" />}
          {changes.data?.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t("admin:catalogSettings.changes.empty")}
            </p>
          )}
          {changes.data && changes.data.length > 0 && (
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
                {changes.data.map((change) => (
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
          )}
        </CardContent>
      </Card>
    </div>
  );
};

interface FreeModelFields {
  isFreeModelsEnabled: boolean;
  freeDailyRequests: number;
  freeDailyRequestsBought: number;
  freeRequestsPerMinute: number;
  freeBoughtThresholdMicroSar: number;
  freeMaxOutputTokens: number;
  freeMaxInputTokens: number;
}

/** Free models (SPEC C3, D8): on or off, the daily limits, and the most a free reply may hold. */
const FreeModelsCard = ({
  current,
  canEdit,
  isSaving,
  onSave,
}: {
  readonly current: FreeModelFields;
  readonly canEdit: boolean;
  readonly isSaving: boolean;
  readonly onSave: (values: FreeModelFields) => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const zoneName = useTimeZoneName();
  const [draft, setDraft] = useState({
    isFreeModelsEnabled: current.isFreeModelsEnabled,
    freeDailyRequests: String(current.freeDailyRequests),
    freeDailyRequestsBought: String(current.freeDailyRequestsBought),
    freeRequestsPerMinute: String(current.freeRequestsPerMinute),
    freeBoughtThresholdSar: String(
      current.freeBoughtThresholdMicroSar / 1_000_000,
    ),
    freeMaxOutputTokens: String(current.freeMaxOutputTokens),
    freeMaxInputTokens: String(current.freeMaxInputTokens),
  });
  const daily = Number(draft.freeDailyRequests);
  const dailyBought = Number(draft.freeDailyRequestsBought);
  const perMinute = Number(draft.freeRequestsPerMinute);
  const thresholdSar = Number(draft.freeBoughtThresholdSar);
  const maxTokens = Number(draft.freeMaxOutputTokens);
  const maxInput = Number(draft.freeMaxInputTokens);
  const isValid =
    Number.isInteger(daily) &&
    daily >= 0 &&
    Number.isInteger(dailyBought) &&
    dailyBought >= daily &&
    Number.isInteger(perMinute) &&
    perMinute >= 1 &&
    Number.isFinite(thresholdSar) &&
    thresholdSar >= 0 &&
    Number.isInteger(maxTokens) &&
    maxTokens >= 1 &&
    Number.isInteger(maxInput) &&
    maxInput >= 1;
  const field = (
    key: Exclude<keyof typeof draft, "isFreeModelsEnabled">,
    step: number,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`admin-free-${key}`}>
        {t(`admin:catalogSettings.free.${key}`)}
      </Label>
      <Input
        id={`admin-free-${key}`}
        type="number"
        inputMode="decimal"
        min={0}
        step={step}
        value={draft[key]}
        disabled={!canEdit}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </div>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:catalogSettings.free.title")}</CardTitle>
        <CardDescription>
          {t("admin:catalogSettings.free.description", { zone: zoneName })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Switch
            id="admin-free-enabled"
            checked={draft.isFreeModelsEnabled}
            disabled={!canEdit}
            onCheckedChange={(checked) =>
              setDraft({ ...draft, isFreeModelsEnabled: checked })
            }
          />
          <Label htmlFor="admin-free-enabled">
            {t("admin:catalogSettings.free.enabled")}
          </Label>
        </div>
        <div className="grid gap-4 @lg:grid-cols-2">
          {field("freeDailyRequests", 1)}
          {field("freeDailyRequestsBought", 1)}
          {field("freeRequestsPerMinute", 1)}
          {field("freeBoughtThresholdSar", 0.01)}
          {field("freeMaxOutputTokens", 1)}
          {field("freeMaxInputTokens", 1)}
        </div>
        {!isValid && (
          <p className="text-destructive text-sm">
            {t("admin:catalogSettings.free.invalid")}
          </p>
        )}
        {canEdit && (
          <Button
            className="self-start"
            disabled={!isValid || isSaving}
            onClick={() =>
              onSave({
                isFreeModelsEnabled: draft.isFreeModelsEnabled,
                freeDailyRequests: daily,
                freeDailyRequestsBought: dailyBought,
                freeRequestsPerMinute: perMinute,
                // whole halalas
                freeBoughtThresholdMicroSar:
                  Math.round(thresholdSar * 100) * 10_000,
                freeMaxOutputTokens: maxTokens,
                freeMaxInputTokens: maxInput,
              })
            }
          >
            {t("save")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
};
