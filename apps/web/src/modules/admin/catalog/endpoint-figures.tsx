"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  MAX_IMAGE_OUTPUT_TOKENS,
  MAX_SPEECH_SECONDS_PER_1K_CHARS,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";

/**
 * The figures staff set on an endpoint so the credits plugin can hold for what a request may cost
 * before the call (C8): the most tokens of an image, the most speech output per 1,000 characters,
 * the most tokens a minute of audio makes. One form for all of them, each set of fields with its
 * own texts under `textKey`.
 */
export const EndpointFigures = <K extends string>({
  endpoint,
  canEdit,
  fields,
  texts,
  required,
  onSave,
}: {
  readonly endpoint: { provider: string; providerModel: string } & Record<
    K,
    number | null
  >;
  readonly canEdit: boolean;
  /** The figures, in the order the form shows them, each with its ceiling against a typo. */
  readonly fields: readonly { key: K; max: number }[];
  /** The form's words, translated by the caller. */
  readonly texts: {
    label: string;
    help: string;
    saved: string;
    unset?: string;
    fields: Record<K, string>;
  };
  /** The figure without which the model is refused: read-only, its absence is said plainly. */
  readonly required?: K;
  /** Saves the figures, the form's empty fields as null. */
  readonly onSave: (values: Record<K, number | null>) => Promise<unknown>;
}) => {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<K, string>>(
    () =>
      Object.fromEntries(
        fields.map(({ key }) => [key, endpoint[key]?.toString() ?? ""]),
      ) as Record<K, string>,
  );
  const save = useMutation({
    mutationFn: onSave,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "catalog-models"],
      });
      toast.add({ title: texts.saved, type: "success" });
    },
  });
  const parsed = (key: K) =>
    values[key].trim() === "" ? null : Number(values[key]);
  const isValid = fields.every(({ key, max }) => {
    const value = parsed(key);
    return (
      value === null || (Number.isInteger(value) && value >= 1 && value <= max)
    );
  });
  const isChanged = fields.some(({ key }) => parsed(key) !== endpoint[key]);

  if (!canEdit) {
    return (
      <p className="text-muted-foreground text-xs">
        {required && endpoint[required] === null && texts.unset
          ? texts.unset
          : fields
              .map(
                ({ key }) =>
                  `${texts.fields[key]}: ${endpoint[key]?.toLocaleString() ?? "—"}`,
              )
              .join(" · ")}
      </p>
    );
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-xs font-medium">{texts.label}</legend>
      <div
        className={
          fields.length > 3
            ? "grid grid-cols-1 gap-2 sm:grid-cols-2"
            : fields.length > 2
              ? "grid grid-cols-1 gap-2 sm:grid-cols-3"
              : "grid grid-cols-1 gap-2 sm:grid-cols-2"
        }
      >
        {fields.map(({ key, max }) => {
          const inputId = `${key}-${endpoint.provider}-${endpoint.providerModel}`;
          return (
            <div key={key} className="flex flex-col gap-1">
              <Label htmlFor={inputId} className="text-xs">
                {texts.fields[key]}
              </Label>
              <Input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={max}
                className="h-8"
                value={values[key]}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [key]: event.target.value,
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
            save.mutate(
              Object.fromEntries(
                fields.map(({ key }) => [key, parsed(key)]),
              ) as Record<K, number | null>,
            )
          }
        >
          {t("save")}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">{texts.help}</p>
    </fieldset>
  );
};

type Endpoint = { provider: string; providerModel: string } & Record<
  string,
  unknown
>;

/** The most output tokens of one image, for low, medium and any other quality. */
export const IMAGE_TOKEN_FIELDS = [
  { key: "imageOutputTokensLow", max: MAX_IMAGE_OUTPUT_TOKENS },
  { key: "imageOutputTokensMedium", max: MAX_IMAGE_OUTPUT_TOKENS },
  { key: "imageOutputTokensMax", max: MAX_IMAGE_OUTPUT_TOKENS },
  { key: "imageInputTokensMax", max: MAX_IMAGE_OUTPUT_TOKENS },
] as const;

/** The most speech output per 1,000 characters, as audio tokens and as seconds. */
export const SPEECH_FIELDS = [
  { key: "speechOutputTokensPer1kChars", max: MAX_IMAGE_OUTPUT_TOKENS },
  { key: "speechSecondsPer1kChars", max: MAX_SPEECH_SECONDS_PER_1K_CHARS },
] as const;

/** The most audio input and text output tokens a minute of audio makes. */
export const TRANSCRIPTION_FIELDS = [
  { key: "transcriptionAudioTokensPerMinute", max: MAX_IMAGE_OUTPUT_TOKENS },
  { key: "transcriptionOutputTokensPerMinute", max: MAX_IMAGE_OUTPUT_TOKENS },
] as const;

/** The figures an endpoint's model needs, by what it makes and reads. */
export const ModelFigures = ({
  endpoint,
  canEdit,
  makesImages,
  makesSpeech,
  transcribes,
}: {
  readonly endpoint: Endpoint & {
    imageOutputTokensMax: number | null;
    imageOutputTokensLow: number | null;
    imageOutputTokensMedium: number | null;
    imageInputTokensMax: number | null;
    speechOutputTokensPer1kChars: number | null;
    speechSecondsPer1kChars: number | null;
    transcriptionAudioTokensPerMinute: number | null;
    transcriptionOutputTokensPerMinute: number | null;
  };
  readonly canEdit: boolean;
  readonly makesImages: boolean;
  readonly makesSpeech: boolean;
  readonly transcribes: boolean;
}) => {
  const { t } = useTranslation("admin");
  const pair = {
    provider: endpoint.provider,
    providerModel: endpoint.providerModel,
  };
  const images = useMutation(admin.mutations.catalogModels.setImageTokens);
  const speech = useMutation(admin.mutations.catalogModels.setSpeechFigures);
  const transcription = useMutation(
    admin.mutations.catalogModels.setTranscriptionFigures,
  );
  return (
    <>
      {makesImages && (
        <EndpointFigures
          endpoint={endpoint}
          canEdit={canEdit}
          fields={IMAGE_TOKEN_FIELDS}
          texts={{
            label: t("catalog.models.detail.imageTokens.label"),
            help: t("catalog.models.detail.imageTokens.help"),
            saved: t("catalog.models.detail.imageTokens.saved"),
            unset: t("catalog.models.detail.imageTokens.unset"),
            fields: {
              imageOutputTokensLow: t(
                "catalog.models.detail.imageTokens.imageOutputTokensLow",
              ),
              imageOutputTokensMedium: t(
                "catalog.models.detail.imageTokens.imageOutputTokensMedium",
              ),
              imageOutputTokensMax: t(
                "catalog.models.detail.imageTokens.imageOutputTokensMax",
              ),
              imageInputTokensMax: t(
                "catalog.models.detail.imageTokens.imageInputTokensMax",
              ),
            },
          }}
          required="imageOutputTokensMax"
          onSave={(values) => images.mutateAsync({ ...pair, ...values })}
        />
      )}
      {makesSpeech && (
        <EndpointFigures
          endpoint={endpoint}
          canEdit={canEdit}
          fields={SPEECH_FIELDS}
          texts={{
            label: t("catalog.models.detail.speechFigures.label"),
            help: t("catalog.models.detail.speechFigures.help"),
            saved: t("catalog.models.detail.speechFigures.saved"),
            fields: {
              speechOutputTokensPer1kChars: t(
                "catalog.models.detail.speechFigures.speechOutputTokensPer1kChars",
              ),
              speechSecondsPer1kChars: t(
                "catalog.models.detail.speechFigures.speechSecondsPer1kChars",
              ),
            },
          }}
          onSave={(values) => speech.mutateAsync({ ...pair, ...values })}
        />
      )}
      {transcribes && (
        <EndpointFigures
          endpoint={endpoint}
          canEdit={canEdit}
          fields={TRANSCRIPTION_FIELDS}
          texts={{
            label: t("catalog.models.detail.transcriptionFigures.label"),
            help: t("catalog.models.detail.transcriptionFigures.help"),
            saved: t("catalog.models.detail.transcriptionFigures.saved"),
            fields: {
              transcriptionAudioTokensPerMinute: t(
                "catalog.models.detail.transcriptionFigures.transcriptionAudioTokensPerMinute",
              ),
              transcriptionOutputTokensPerMinute: t(
                "catalog.models.detail.transcriptionFigures.transcriptionOutputTokensPerMinute",
              ),
            },
          }}
          onSave={(values) => transcription.mutateAsync({ ...pair, ...values })}
        />
      )}
    </>
  );
};
