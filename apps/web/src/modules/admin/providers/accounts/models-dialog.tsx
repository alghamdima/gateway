"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import {
  CATALOG_INPUT_MODALITIES,
  CATALOG_OUTPUT_MODALITIES,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { admin } from "~/modules/admin/lib/api";

import {
  ConfirmButton,
  onError,
  ROW_BUTTON,
  useChanged,
  useFreshDialog,
} from "./shared";

import type { ProviderModel } from "./types";

type InputModality = (typeof CATALOG_INPUT_MODALITIES)[number];
type OutputModality = (typeof CATALOG_OUTPUT_MODALITIES)[number];

const toggled = <T,>(values: T[], value: T, isOn: boolean) =>
  isOn ? [...new Set([...values, value])] : values.filter((v) => v !== value);

const known = <T extends string>(values: string[], all: readonly T[]) =>
  all.filter((value) => values.includes(value));

/**
 * A provider's models and where each stands with the gateway's datasheet
 * (ADR 0021). A model the datasheet does not know is refused as unpriced
 * until staff define it here: its mode, its limits and its modalities. The
 * price is set on the model prices page, as for every model.
 */
export const ModelsDialog = ({
  provider,
  modes,
  canEdit,
}: {
  provider: string;
  /** The modes the gateway prices a model under. */
  modes: readonly string[];
  canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const { isOpen, opening, onOpenChange } = useFreshDialog();

  return (
    <Modal open={isOpen} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      <ModalTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            type="button"
            className={ROW_BUTTON}
          >
            {t("admin:providers.models.open")}
          </Button>
        }
      />
      <ModalContent>
        {opening > 0 && (
          <Models
            key={opening}
            provider={provider}
            modes={modes}
            canEdit={canEdit}
          />
        )}
      </ModalContent>
    </Modal>
  );
};

const Models = ({
  provider,
  modes,
  canEdit,
}: {
  provider: string;
  modes: readonly string[];
  canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const models = useQuery(admin.queries.providers.getModels(provider));
  const [editing, setEditing] = useState<ProviderModel>();

  if (editing) {
    return (
      <DefinitionForm
        provider={provider}
        modes={modes}
        model={editing}
        onDone={() => setEditing(undefined)}
      />
    );
  }

  // the ones the datasheet knows need nothing: they are counted, not listed
  const ours = (models.data ?? []).filter((model) => model.state !== "known");
  const knownCount = (models.data?.length ?? 0) - ours.length;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          {t("admin:providers.models.title", { provider })}
        </ModalTitle>
        <ModalDescription>
          {t("admin:providers.models.description")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex max-h-[60dvh] flex-col gap-3 overflow-y-auto py-4">
        {models.isPending && <Skeleton className="h-20 w-full" />}
        {models.isError && (
          <p className="text-destructive text-sm">
            {t("admin:providers.unavailable")}
          </p>
        )}
        {models.data && ours.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {models.data.length === 0
              ? t("admin:providers.models.noneListed")
              : t("admin:providers.models.nothingToDefine")}
          </p>
        )}
        <ul className="flex flex-col gap-2">
          {ours.map((model) => (
            <ModelRow
              key={model.model}
              provider={provider}
              model={model}
              canEdit={canEdit}
              onEdit={() => setEditing(model)}
            />
          ))}
        </ul>
        {knownCount > 0 && (
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.models.known", { count: knownCount })}
          </p>
        )}
        {canEdit && models.data && (
          <UnlistedModel
            taken={models.data.map((model) => model.model)}
            onDefine={setEditing}
          />
        )}
      </ModalBody>
    </>
  );
};

const ModelRow = ({
  provider,
  model,
  canEdit,
  onEdit,
}: {
  provider: string;
  model: ProviderModel;
  canEdit: boolean;
  onEdit: () => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();
  const remove = useMutation({
    ...admin.mutations.providers.removeModelDefinition,
    onSuccess: () => changed(t("admin:providers.models.removed")),
    onError,
  });
  const isDefined = model.state === "defined";

  return (
    <li
      className="flex flex-col gap-2 rounded-md border p-3 text-sm sm:flex-row sm:items-center"
      data-model={model.model}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono [overflow-wrap:anywhere]">
            {model.model}
          </span>
          <Badge variant={isDefined ? "success" : "destructive"}>
            {isDefined
              ? t("admin:providers.models.defined")
              : t("admin:providers.models.undefined")}
          </Badge>
        </div>
        <p className="text-muted-foreground text-xs">
          {isDefined
            ? t("admin:providers.models.summary", {
                mode: model.mode,
                output: model.maxOutputTokens?.toLocaleString("en-US"),
              })
            : t("admin:providers.models.refused")}
        </p>
      </div>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            type="button"
            className={ROW_BUTTON}
            onClick={onEdit}
          >
            {isDefined
              ? t("admin:providers.key.edit")
              : t("admin:providers.models.define")}
          </Button>
          {isDefined && (
            <ConfirmButton
              label={t("admin:providers.models.remove")}
              isPending={remove.isPending}
              onConfirm={() => remove.mutate({ provider, model: model.model })}
            />
          )}
        </div>
      )}
    </li>
  );
};

/** A model the provider serves but does not list: defined by its name. */
const UnlistedModel = ({
  taken,
  onDefine,
}: {
  taken: readonly string[];
  onDefine: (model: ProviderModel) => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const id = useId();
  const [name, setName] = useState("");
  const wanted = name.trim();

  return (
    <form
      className="flex flex-col gap-1.5 border-t pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        onDefine({
          model: wanted,
          state: "undefined",
          isListed: false,
          mode: null,
          contextLength: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          inputModalities: [],
          outputModalities: [],
        });
      }}
    >
      <Label htmlFor={id}>{t("admin:providers.models.unlisted")}</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id={id}
          className="min-w-0 flex-1 font-mono"
          value={name}
          maxLength={200}
          onChange={(event) => setName(event.target.value)}
          required
        />
        <Button
          variant="outline"
          type="submit"
          disabled={
            !wanted ||
            taken.some((model) => model.toLowerCase() === wanted.toLowerCase())
          }
        >
          {t("admin:providers.models.define")}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("admin:providers.models.unlistedHint")}
      </p>
    </form>
  );
};

const numberOrNothing = (text: string) =>
  text.trim() === "" ? undefined : Number(text);

const DefinitionForm = ({
  provider,
  modes,
  model,
  onDone,
}: {
  provider: string;
  modes: readonly string[];
  model: ProviderModel;
  onDone: () => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();
  const ids = {
    mode: useId(),
    output: useId(),
    context: useId(),
    input: useId(),
  };
  // most models are chat models: start there, not at the first mode in the alphabet
  const [mode, setMode] = useState(
    model.mode ?? (modes.includes("chat") ? "chat" : (modes[0] ?? "")),
  );
  const [maxOutput, setMaxOutput] = useState(
    String(model.maxOutputTokens ?? ""),
  );
  const [context, setContext] = useState(String(model.contextLength ?? ""));
  const [maxInput, setMaxInput] = useState(String(model.maxInputTokens ?? ""));
  const [inputs, setInputs] = useState<InputModality[]>(
    model.state === "defined"
      ? known(model.inputModalities, CATALOG_INPUT_MODALITIES)
      : ["text"],
  );
  const [outputs, setOutputs] = useState<OutputModality[]>(
    model.state === "defined"
      ? known(model.outputModalities, CATALOG_OUTPUT_MODALITIES)
      : ["text"],
  );

  const define = useMutation({
    ...admin.mutations.providers.defineModel,
    onSuccess: async () => {
      onDone();
      await changed(t("admin:providers.models.saved"));
    },
    onError,
  });
  const modeItems = modes.map((value) => ({ value, label: value }));

  return (
    <form
      className="flex max-h-[80dvh] min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        define.mutate({
          provider,
          model: model.model,
          mode,
          maxOutputTokens: Number(maxOutput),
          contextLength: numberOrNothing(context),
          maxInputTokens: numberOrNothing(maxInput),
          inputModalities: inputs,
          outputModalities: outputs,
        });
      }}
    >
      <ModalHeader>
        <ModalTitle className="[overflow-wrap:anywhere]">
          {t("admin:providers.models.defineTitle", { model: model.model })}
        </ModalTitle>
        <ModalDescription>
          {t("admin:providers.models.defineDescription")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4 overflow-y-auto py-4 md:-mx-1 md:px-1">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.mode}>{t("admin:providers.models.mode")}</Label>
          <Select
            items={modeItems}
            value={mode}
            onValueChange={(value) =>
              setMode(typeof value === "string" ? value : mode)
            }
          >
            <SelectTrigger id={ids.mode}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {modeItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.models.modeHint")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.output}>
            {t("admin:providers.models.maxOutput")}
          </Label>
          <Input
            id={ids.output}
            type="number"
            min={1}
            value={maxOutput}
            onChange={(event) => setMaxOutput(event.target.value)}
            required
          />
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.models.maxOutputHint")}
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.context}>
              {t("admin:providers.models.context")}
            </Label>
            <Input
              id={ids.context}
              type="number"
              min={1}
              value={context}
              onChange={(event) => setContext(event.target.value)}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.input}>
              {t("admin:providers.models.maxInput")}
            </Label>
            <Input
              id={ids.input}
              type="number"
              min={1}
              value={maxInput}
              onChange={(event) => setMaxInput(event.target.value)}
            />
          </div>
        </div>
        <Modalities
          legend={t("admin:providers.models.inputs")}
          all={CATALOG_INPUT_MODALITIES}
          chosen={inputs}
          onChange={setInputs}
        />
        <Modalities
          legend={t("admin:providers.models.outputs")}
          all={CATALOG_OUTPUT_MODALITIES}
          chosen={outputs}
          onChange={setOutputs}
        />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" type="button" onClick={onDone}>
            {t("admin:providers.picker.back")}
          </Button>
          <Button
            type="submit"
            disabled={
              define.isPending || inputs.length === 0 || outputs.length === 0
            }
          >
            {t("admin:providers.models.save")}
          </Button>
        </div>
      </ModalBody>
    </form>
  );
};

const Modalities = <T extends InputModality | OutputModality>({
  legend,
  all,
  chosen,
  onChange,
}: {
  legend: string;
  all: readonly T[];
  chosen: T[];
  onChange: (chosen: T[]) => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-3">
        {all.map((value) => (
          <Label key={value} className="flex items-center gap-2 font-normal">
            <Checkbox
              checked={chosen.includes(value)}
              onCheckedChange={(isOn) => onChange(toggled(chosen, value, isOn))}
            />
            {t(`admin:catalog.models.modality.${value}`)}
          </Label>
        ))}
      </div>
    </fieldset>
  );
};
