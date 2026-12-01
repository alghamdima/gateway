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
  MAX_IMAGE_OUTPUT_TOKENS,
  MAX_SPEECH_SECONDS_PER_1K_CHARS,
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
  retiresOn?: string;
  replacementModelId?: string;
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
  "retiresOn",
  "replacementModelId",
] as const;

/** A list of strings in a recorded change (the endpoints before and after); null when it is not one. */
const listOf = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : null;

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
  const retiresOn = draft.retiresOn ?? data.retiresOn ?? "";
  const replacementModelId =
    draft.replacementModelId ?? data.replacementModelId ?? "";
  // what every save sends: no date clears the replacement too
  const retirement = {
    retiresOn: retiresOn || null,
    replacementModelId: retiresOn ? replacementModelId.trim() || null : null,
  };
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
    // attaching or detaching a provider (SPEC C10) records the endpoints before and after
    const endpointsBefore = listOf(before.endpoints);
    const endpointsAfter = listOf(after.endpoints);
    if (endpointsBefore && endpointsAfter) {
      parts.push(
        `${t("admin:catalog.models.detail.history.endpoints")}: ${endpointsBefore.join(", ") || "—"} → ${endpointsAfter.join(", ") || "—"}`,
      );
    }
    // the most tokens of one image an endpoint makes, by quality (C8)
    const tokensAfter = after.imageOutputTokens;
    if (tokensAfter && typeof tokensAfter === "object") {
      for (const [endpoint, value] of Object.entries(tokensAfter)) {
        const figures =
          value && typeof value === "object"
            ? IMAGE_TOKEN_FIELDS.map((field) => {
                const n = (value as Record<string, unknown>)[field];
                return typeof n === "number" ? n.toLocaleString() : "—";
              }).join(" / ")
            : "—";
        parts.push(
          `${t("admin:catalog.models.detail.history.imageTokens", { endpoint })}: ${figures}`,
        );
      }
    }
    // the most output audio per 1,000 characters (C8)
    const speechAfter = after.speechFigures;
    if (speechAfter && typeof speechAfter === "object") {
      for (const [endpoint, value] of Object.entries(speechAfter)) {
        const figures =
          value && typeof value === "object"
            ? SPEECH_FIELDS.map((field) => {
                const n = (value as Record<string, unknown>)[field];
                return typeof n === "number" ? n.toLocaleString() : "—";
              }).join(" / ")
            : "—";
        parts.push(
          `${t("admin:catalog.models.detail.history.speechFigures", { endpoint })}: ${figures}`,
        );
      }
    }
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
            <ModelEndpoints
              modelId={data.id}
              endpoints={data.endpoints}
              canEdit={canEdit}
              makesImages={data.outputModalities.includes("image")}
              makesSpeech={
                data.outputModalities.includes("audio") &&
                !data.outputModalities.includes("text")
              }
            />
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
          {/* modalities follow the providers unless staff set them (owner, 2026-11-29) */}
          <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
            {data.modalitiesByStaff
              ? t("admin:catalog.models.detail.record.modalitiesByStaff")
              : t("admin:catalog.models.detail.record.modalitiesFromProvider")}
            {canEdit && data.modalitiesByStaff && (
              <Button
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() => {
                  setDraft({
                    ...draft,
                    inputModalities: undefined,
                    outputModalities: undefined,
                  });
                  save.mutate({
                    id,
                    name,
                    description,
                    inputModalities,
                    outputModalities,
                    releasedOn: releasedOn || null,
                    priceUnit,
                    isFree,
                    ...retirement,
                    modalitiesFromProvider: true,
                  });
                }}
              >
                {t("admin:catalog.models.detail.record.followProvider")}
              </Button>
            )}
          </div>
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
          <div className="grid gap-4 @md:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="catalog-model-retires">
                {t("admin:catalog.models.detail.record.retiresOn")}
              </Label>
              <Input
                id="catalog-model-retires"
                type="date"
                value={retiresOn}
                disabled={!canEdit}
                onChange={(event) =>
                  setDraft({ ...draft, retiresOn: event.target.value })
                }
              />
              <p className="text-muted-foreground text-xs">
                {t("admin:catalog.models.detail.record.retiresOnHelp")}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="catalog-model-replacement">
                {t("admin:catalog.models.detail.record.replacement")}
              </Label>
              <Input
                id="catalog-model-replacement"
                dir="ltr"
                autoComplete="off"
                spellCheck={false}
                placeholder="openai/gpt-6.1-terra"
                value={replacementModelId}
                disabled={!canEdit || !retiresOn}
                onChange={(event) =>
                  setDraft({ ...draft, replacementModelId: event.target.value })
                }
              />
              <p className="text-muted-foreground text-xs">
                {t("admin:catalog.models.detail.record.replacementHelp")}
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
                  ...retirement,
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

/**
 * The providers that serve a model (SPEC C10): staff attach another
 * provider's model to it, or detach one back to a draft of its own.
 */
const ModelEndpoints = ({
  modelId,
  endpoints,
  canEdit,
  makesImages,
  makesSpeech,
}: {
  readonly modelId: string;
  readonly endpoints: readonly {
    provider: string;
    providerModel: string;
    imageOutputTokensMax: number | null;
    imageOutputTokensLow: number | null;
    imageOutputTokensMedium: number | null;
    speechOutputTokensPer1kChars: number | null;
    speechSecondsPer1kChars: number | null;
  }[];
  readonly canEdit: boolean;
  readonly makesImages: boolean;
  readonly makesSpeech: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const all = useQuery({
    ...admin.queries.catalogModels.list({}),
    enabled: canEdit,
  });
  const [choice, setChoice] = useState("");
  const refresh = async (title: string) => {
    await queryClient.invalidateQueries({
      queryKey: ["admin", "catalog-models"],
    });
    toast.add({ title, type: "success" });
  };
  const attach = useMutation({
    ...admin.mutations.catalogModels.attachEndpoint,
    onSuccess: async () => {
      setChoice("");
      await refresh(t("admin:catalog.models.detail.endpoints.attached"));
    },
  });
  const detach = useMutation({
    ...admin.mutations.catalogModels.detachEndpoint,
    onSuccess: () =>
      refresh(t("admin:catalog.models.detail.endpoints.detached")),
  });
  const providers = new Set(endpoints.map((e) => e.provider));
  // another provider's model, from any other catalog record
  const candidates = (all.data ?? [])
    .filter((model) => model.id !== modelId)
    .flatMap((model) =>
      model.endpoints
        .filter((e) => !providers.has(e.provider))
        .map((e) => ({
          provider: e.provider,
          providerModel: e.providerModel,
          label: `${e.provider}/${e.providerModel} (${model.name}, ${t(`admin:catalog.models.status.${model.status}`)})`,
        })),
    );

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1">
        {endpoints.map((endpoint) => {
          const id = `${endpoint.provider}/${endpoint.providerModel}`;
          return (
            <li key={id} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs">{id}</span>
                {canEdit && endpoints.length > 1 && id !== modelId && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={detach.isPending}
                    onClick={() => detach.mutate(endpoint)}
                  >
                    {t("admin:catalog.models.detail.endpoints.detach")}
                  </Button>
                )}
              </div>
              {makesImages && (
                <EndpointImageTokens endpoint={endpoint} canEdit={canEdit} />
              )}
              {makesSpeech && (
                <EndpointSpeechFigures endpoint={endpoint} canEdit={canEdit} />
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && candidates.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t("admin:catalog.models.detail.endpoints.choose")}
            className="border-input bg-background h-8 max-w-full rounded-md border px-2 text-xs"
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
          >
            <option value="">
              {t("admin:catalog.models.detail.endpoints.choose")}
            </option>
            {candidates.map((c, index) => (
              <option key={`${c.provider}/${c.providerModel}`} value={index}>
                {c.label}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            disabled={!choice || attach.isPending}
            onClick={() => {
              const picked = candidates[Number(choice)];
              if (picked) {
                attach.mutate({
                  modelId,
                  provider: picked.provider,
                  providerModel: picked.providerModel,
                });
              }
            }}
          >
            {t("admin:catalog.models.detail.endpoints.attach")}
          </Button>
        </div>
      )}
      {canEdit && (
        <p className="text-muted-foreground text-xs">
          {t("admin:catalog.models.detail.endpoints.help")}
        </p>
      )}
    </div>
  );
};

/** The three figures staff set, in the order the form shows them. */
const IMAGE_TOKEN_FIELDS = [
  "imageOutputTokensLow",
  "imageOutputTokensMedium",
  "imageOutputTokensMax",
] as const;
type ImageTokenField = (typeof IMAGE_TOKEN_FIELDS)[number];

/**
 * The most output tokens one image an endpoint makes can be (C8), for a low and a medium quality
 * request and for any other: what a request for images is held for when the provider prices them
 * by tokens. Without the last, the model's images are refused.
 */
const EndpointImageTokens = ({
  endpoint,
  canEdit,
}: {
  readonly endpoint: {
    provider: string;
    providerModel: string;
  } & Record<ImageTokenField, number | null>;
  readonly canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<ImageTokenField, string>>(
    () =>
      Object.fromEntries(
        IMAGE_TOKEN_FIELDS.map((field) => [
          field,
          endpoint[field]?.toString() ?? "",
        ]),
      ) as Record<ImageTokenField, string>,
  );
  const save = useMutation({
    ...admin.mutations.catalogModels.setImageTokens,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "catalog-models"],
      });
      toast.add({
        title: t("admin:catalog.models.detail.imageTokens.saved"),
        type: "success",
      });
    },
  });
  const parsed = (field: ImageTokenField) =>
    values[field].trim() === "" ? null : Number(values[field]);
  const isValid = IMAGE_TOKEN_FIELDS.every((field) => {
    const value = parsed(field);
    return (
      value === null ||
      (Number.isInteger(value) &&
        value >= 1 &&
        value <= MAX_IMAGE_OUTPUT_TOKENS)
    );
  });
  const isChanged = IMAGE_TOKEN_FIELDS.some(
    (field) => parsed(field) !== endpoint[field],
  );

  if (!canEdit) {
    return (
      <p className="text-muted-foreground text-xs">
        {endpoint.imageOutputTokensMax
          ? IMAGE_TOKEN_FIELDS.map(
              (field) =>
                `${t(`admin:catalog.models.detail.imageTokens.${field}`)}: ${endpoint[field]?.toLocaleString() ?? "—"}`,
            ).join(" · ")
          : t("admin:catalog.models.detail.imageTokens.unset")}
      </p>
    );
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-xs font-medium">
        {t("admin:catalog.models.detail.imageTokens.label")}
      </legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {IMAGE_TOKEN_FIELDS.map((field) => {
          const inputId = `${field}-${endpoint.provider}-${endpoint.providerModel}`;
          return (
            <div key={field} className="flex flex-col gap-1">
              <Label htmlFor={inputId} className="text-xs">
                {t(`admin:catalog.models.detail.imageTokens.${field}`)}
              </Label>
              <Input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_IMAGE_OUTPUT_TOKENS}
                className="h-8"
                value={values[field]}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [field]: event.target.value,
                  }))
                }
              />
            </div>
          );
        })}
      </div>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={!isValid || !isChanged || save.isPending}
          onClick={() =>
            save.mutate({
              provider: endpoint.provider,
              providerModel: endpoint.providerModel,
              imageOutputTokensLow: parsed("imageOutputTokensLow"),
              imageOutputTokensMedium: parsed("imageOutputTokensMedium"),
              imageOutputTokensMax: parsed("imageOutputTokensMax"),
            })
          }
        >
          {t("common:save")}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("admin:catalog.models.detail.imageTokens.help")}
      </p>
    </fieldset>
  );
};

/** The two figures staff set for speech, in the order the form shows them. */
const SPEECH_FIELDS = [
  "speechOutputTokensPer1kChars",
  "speechSecondsPer1kChars",
] as const;
type SpeechField = (typeof SPEECH_FIELDS)[number];
const SPEECH_MAX: Record<SpeechField, number> = {
  speechOutputTokensPer1kChars: MAX_IMAGE_OUTPUT_TOKENS,
  speechSecondsPer1kChars: MAX_SPEECH_SECONDS_PER_1K_CHARS,
};

/**
 * The most output audio 1,000 characters of input make (C8), for a speech model whose provider
 * prices its output: as audio tokens, or as seconds. A model priced per character needs neither.
 */
const EndpointSpeechFigures = ({
  endpoint,
  canEdit,
}: {
  readonly endpoint: {
    provider: string;
    providerModel: string;
  } & Record<SpeechField, number | null>;
  readonly canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<SpeechField, string>>(
    () =>
      Object.fromEntries(
        SPEECH_FIELDS.map((field) => [
          field,
          endpoint[field]?.toString() ?? "",
        ]),
      ) as Record<SpeechField, string>,
  );
  const save = useMutation({
    ...admin.mutations.catalogModels.setSpeechFigures,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "catalog-models"],
      });
      toast.add({
        title: t("admin:catalog.models.detail.speechFigures.saved"),
        type: "success",
      });
    },
  });
  const parsed = (field: SpeechField) =>
    values[field].trim() === "" ? null : Number(values[field]);
  const isValid = SPEECH_FIELDS.every((field) => {
    const value = parsed(field);
    return (
      value === null ||
      (Number.isInteger(value) && value >= 1 && value <= SPEECH_MAX[field])
    );
  });
  const isChanged = SPEECH_FIELDS.some(
    (field) => parsed(field) !== endpoint[field],
  );

  if (!canEdit) {
    return (
      <p className="text-muted-foreground text-xs">
        {SPEECH_FIELDS.map(
          (field) =>
            `${t(`admin:catalog.models.detail.speechFigures.${field}`)}: ${endpoint[field]?.toLocaleString() ?? "—"}`,
        ).join(" · ")}
      </p>
    );
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-xs font-medium">
        {t("admin:catalog.models.detail.speechFigures.label")}
      </legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {SPEECH_FIELDS.map((field) => {
          const inputId = `${field}-${endpoint.provider}-${endpoint.providerModel}`;
          return (
            <div key={field} className="flex flex-col gap-1">
              <Label htmlFor={inputId} className="text-xs">
                {t(`admin:catalog.models.detail.speechFigures.${field}`)}
              </Label>
              <Input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={SPEECH_MAX[field]}
                className="h-8"
                value={values[field]}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [field]: event.target.value,
                  }))
                }
              />
            </div>
          );
        })}
      </div>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={!isValid || !isChanged || save.isPending}
          onClick={() =>
            save.mutate({
              provider: endpoint.provider,
              providerModel: endpoint.providerModel,
              speechOutputTokensPer1kChars: parsed(
                "speechOutputTokensPer1kChars",
              ),
              speechSecondsPer1kChars: parsed("speechSecondsPer1kChars"),
            })
          }
        >
          {t("common:save")}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("admin:catalog.models.detail.speechFigures.help")}
      </p>
    </fieldset>
  );
};
