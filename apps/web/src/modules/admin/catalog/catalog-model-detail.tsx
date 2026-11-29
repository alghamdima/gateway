"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  CATALOG_MODEL_STATUSES,
  CATALOG_INPUT_MODALITIES,
  CATALOG_OUTPUT_MODALITIES,
  CATALOG_PRICE_UNITS,
  MAX_CATALOG_MODEL_DESCRIPTION_LENGTH,
  MAX_CATALOG_MODEL_NAME_LENGTH,
} from "@workspace/api/schema";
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
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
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

import { pathsConfig } from "~/config/paths";
import { STATUS_VARIANT } from "~/modules/admin/catalog/catalog-models-list";
import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
import { TurboLink } from "~/modules/common/turbo-link";

type InputModality = (typeof CATALOG_INPUT_MODALITIES)[number];
type OutputModality = (typeof CATALOG_OUTPUT_MODALITIES)[number];
type PriceUnit = (typeof CATALOG_PRICE_UNITS)[number];

interface Draft {
  name?: string;
  description?: string;
  inputModalities?: InputModality[];
  outputModalities?: OutputModality[];
  releasedOn?: string;
  priceUnit?: PriceUnit;
  isFree?: boolean;
}

/** The fields of a record a change can touch, other than its status. */
const RECORD_FIELDS = [
  "name",
  "description",
  "inputModalities",
  "outputModalities",
  "releasedOn",
  "priceUnit",
  "isFree",
] as const;

const statusOf = (value: unknown) =>
  CATALOG_MODEL_STATUSES.find((status) => status === value);

const toggle = <T extends string>(list: T[], value: T, on: boolean): T[] =>
  on ? [...new Set([...list, value])] : list.filter((item) => item !== value);

/**
 * One catalog model (SPEC B1): what staff write about it, whether it is on
 * offer, which gateway models serve it, and every change made to it. A
 * published model is served within 30 seconds; a draft or hidden one is
 * refused by the gateway and left out of /api/v1/models.
 */
export const CatalogModelDetail = ({ id }: { id: string }) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const model = useQuery(admin.queries.catalogModels.get(id));
  const canEdit = useStaffPermission({ pricing: ["update"] });
  // what staff typed; until they type, the stored values show
  const [draft, setDraft] = useState<Draft>({});

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["admin", "catalog-models"] });
  const save = useMutation({
    ...admin.mutations.catalogModels.update,
    onSuccess: async () => {
      await refresh();
      setDraft({});
      toast.add({
        title: t("admin:catalog.models.detail.saved"),
        type: "success",
      });
    },
  });
  const setStatus = useMutation({
    ...admin.mutations.catalogModels.setStatus,
    onSuccess: async (_, { status }) => {
      await refresh();
      toast.add({
        title: t(`admin:catalog.models.detail.statusChanged.${status}`),
        type: "success",
      });
    },
  });

  if (!model.data) {
    return <Skeleton className="h-64 w-full" />;
  }
  const data = model.data;
  const name = draft.name ?? data.name;
  const description = draft.description ?? data.description;
  const inputModalities = draft.inputModalities ?? data.inputModalities;
  const outputModalities = draft.outputModalities ?? data.outputModalities;
  const releasedOn = draft.releasedOn ?? data.releasedOn ?? "";
  const priceUnit = draft.priceUnit ?? data.priceUnit;
  const isFree = draft.isFree ?? data.isFree;
  const isValid =
    name.trim().length > 0 &&
    inputModalities.length > 0 &&
    outputModalities.length > 0;
  const priceUnits = CATALOG_PRICE_UNITS.map((value) => ({
    value,
    label: t(`admin:catalog.models.priceUnit.${value}`),
  }));
  const isBusy = save.isPending || setStatus.isPending;

  /** Which fields a change touched, in words: "Created", or "Status: New → Published". */
  const summarize = (
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ) => {
    if (!before) {
      return t("admin:catalog.models.detail.history.created");
    }
    const differs = (field: string) =>
      JSON.stringify(before[field]) !== JSON.stringify(after[field]);
    const parts = RECORD_FIELDS.filter(differs).map((field) =>
      t(`admin:catalog.models.detail.history.field.${field}`),
    );
    const from = statusOf(before.status);
    const to = statusOf(after.status);
    if (from && to && from !== to) {
      parts.push(
        `${t("admin:catalog.models.list.status")}: ${t(`admin:catalog.models.status.${from}`)} → ${t(`admin:catalog.models.status.${to}`)}`,
      );
    }
    return parts.length
      ? parts.join(" · ")
      : t("admin:catalog.models.detail.history.unchanged");
  };

  return (
    <div className="@container flex w-full flex-col gap-6">
      <TurboLink
        href={pathsConfig.admin.catalog.index}
        className="text-muted-foreground text-sm hover:underline"
      >
        ← {t("admin:catalog.models.detail.back")}
      </TurboLink>

      <Card>
        <CardHeader className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="flex flex-wrap items-center gap-2">
              {data.name}
              <Badge variant={STATUS_VARIANT[data.status]}>
                {t(`admin:catalog.models.status.${data.status}`)}
              </Badge>
            </CardTitle>
            <CardDescription className="font-mono">{data.id}</CardDescription>
          </div>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {data.status !== "published" && (
                <Button
                  disabled={isBusy}
                  onClick={() => setStatus.mutate({ id, status: "published" })}
                >
                  {t("admin:catalog.models.detail.publish")}
                </Button>
              )}
              {data.status === "published" && (
                <Button
                  variant="outline"
                  disabled={isBusy}
                  onClick={() => setStatus.mutate({ id, status: "hidden" })}
                >
                  {t("admin:catalog.models.detail.hide")}
                </Button>
              )}
            </div>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          <p className="text-muted-foreground">
            {t(`admin:catalog.models.detail.statusHelp.${data.status}`)}
          </p>
          <div className="flex flex-col gap-1">
            <span className="text-muted-foreground">
              {t("admin:catalog.models.detail.servedBy")}
            </span>
            <ul className="font-mono text-xs">
              {data.endpoints.map((endpoint) => (
                <li key={`${endpoint.provider}/${endpoint.providerModel}`}>
                  {endpoint.provider}/{endpoint.providerModel}
                </li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("admin:catalog.models.detail.record.title")}</CardTitle>
          <CardDescription>
            {t("admin:catalog.models.detail.record.description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="catalog-model-name">
              {t("admin:catalog.models.detail.record.name")}
            </Label>
            <Input
              id="catalog-model-name"
              value={name}
              disabled={!canEdit}
              maxLength={MAX_CATALOG_MODEL_NAME_LENGTH}
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="catalog-model-description">
              {t("admin:catalog.models.detail.record.descriptionField")}
            </Label>
            <Textarea
              id="catalog-model-description"
              value={description}
              disabled={!canEdit}
              rows={4}
              maxLength={MAX_CATALOG_MODEL_DESCRIPTION_LENGTH}
              onChange={(event) =>
                setDraft({ ...draft, description: event.target.value })
              }
            />
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">
              {t("admin:catalog.models.detail.record.input")}
            </legend>
            <div className="flex flex-wrap gap-4">
              {CATALOG_INPUT_MODALITIES.map((value) => (
                <Label
                  key={value}
                  className="flex items-center gap-2 font-normal"
                >
                  <Checkbox
                    checked={inputModalities.includes(value)}
                    disabled={!canEdit}
                    onCheckedChange={(checked) =>
                      setDraft({
                        ...draft,
                        inputModalities: toggle(
                          inputModalities,
                          value,
                          checked,
                        ),
                      })
                    }
                  />
                  {t(`admin:catalog.models.modality.${value}`)}
                </Label>
              ))}
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">
              {t("admin:catalog.models.detail.record.output")}
            </legend>
            <div className="flex flex-wrap gap-4">
              {CATALOG_OUTPUT_MODALITIES.map((value) => (
                <Label
                  key={value}
                  className="flex items-center gap-2 font-normal"
                >
                  <Checkbox
                    checked={outputModalities.includes(value)}
                    disabled={!canEdit}
                    onCheckedChange={(checked) =>
                      setDraft({
                        ...draft,
                        outputModalities: toggle(
                          outputModalities,
                          value,
                          checked,
                        ),
                      })
                    }
                  />
                  {t(`admin:catalog.models.modality.${value}`)}
                </Label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 @md:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="catalog-model-released">
                {t("admin:catalog.models.detail.record.released")}
              </Label>
              <Input
                id="catalog-model-released"
                type="date"
                value={releasedOn}
                disabled={!canEdit}
                onChange={(event) =>
                  setDraft({ ...draft, releasedOn: event.target.value })
                }
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="catalog-model-unit">
                {t("admin:catalog.models.detail.record.priceUnit")}
              </Label>
              <Select
                items={priceUnits}
                value={priceUnit}
                disabled={!canEdit}
                onValueChange={(value) =>
                  setDraft({
                    ...draft,
                    priceUnit:
                      CATALOG_PRICE_UNITS.find((item) => item === value) ??
                      priceUnit,
                  })
                }
              >
                <SelectTrigger id="catalog-model-unit" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {priceUnits.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <Switch
              id="catalog-model-free"
              checked={isFree}
              disabled={!canEdit}
              onCheckedChange={(checked) =>
                setDraft({ ...draft, isFree: checked })
              }
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="catalog-model-free">
                {t("admin:catalog.models.detail.record.isFree")}
              </Label>
              <p className="text-muted-foreground text-xs">
                {t("admin:catalog.models.detail.record.isFreeHelp")}
              </p>
            </div>
          </div>
          {canEdit && (
            <Button
              className="self-start"
              disabled={isBusy || !isValid}
              onClick={() =>
                save.mutate({
                  id,
                  name,
                  description,
                  inputModalities,
                  outputModalities,
                  releasedOn: releasedOn || null,
                  priceUnit,
                  isFree,
                })
              }
            >
              {t("admin:catalog.models.detail.save")}
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            {t("admin:catalog.models.detail.history.title")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-3 text-sm">
            {data.changes.map((change) => (
              <li key={change.id} className="flex flex-col gap-1">
                <span className="font-medium">
                  {new Date(change.changedAt).toLocaleString(i18n.language)} ·{" "}
                  {change.changedByEmail ??
                    change.changedBy ??
                    t("admin:catalog.models.detail.history.system")}
                </span>
                <span className="text-muted-foreground">
                  {summarize(change.before, change.after)}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
};
