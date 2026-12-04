"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { withoutBlanks } from "@workspace/shared/utils";
import { Button } from "@workspace/ui-web/button";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";

import { KeyConfigFields } from "./key-config-fields";
import { fieldsOf } from "./key-schema";
import { onError, useChanged, useFreshDialog } from "./shared";

import type { ProviderKey, ProviderKind } from "./types";
import type { NestedRecord } from "@workspace/shared/utils";

const ALL_MODELS = "*";

const modelsOf = (text: string) =>
  text
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);

/** The blocks of the form that differ from what is stored: only those are sent. */
const changedBlocks = (config: NestedRecord, stored: NestedRecord) =>
  Object.fromEntries(
    Object.entries(config).filter(
      ([name, block]) => JSON.stringify(block) !== JSON.stringify(stored[name]),
    ),
  );

interface KeyDialogProps {
  provider: string;
  /** What the provider's keys need; undefined while the gateway has not said. */
  kind: ProviderKind | undefined;
  /** The key to change. Without it the dialog adds a key. */
  stored?: ProviderKey;
  /** The button that opens the dialog. */
  render: React.ReactElement;
}

/**
 * Adds a key or changes one. The fields beyond name and value come from the
 * gateway's description of the provider (ADR 0021). A secret is typed once
 * and never shown again; on a stored key, leaving it empty keeps it.
 */
export const KeyDialog = ({
  provider,
  kind,
  stored,
  render,
}: KeyDialogProps) => {
  const { isOpen, opening, onOpenChange, close } = useFreshDialog();

  return (
    <Modal open={isOpen} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      <ModalTrigger render={render} />
      <ModalContent>
        {opening > 0 && (
          <KeyForm
            key={opening}
            provider={provider}
            kind={kind}
            stored={stored}
            onDone={close}
          />
        )}
      </ModalContent>
    </Modal>
  );
};

const KeyForm = ({
  provider,
  kind,
  stored,
  onDone,
}: Omit<KeyDialogProps, "render"> & { onDone: () => void }) => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();
  const ids = {
    name: useId(),
    value: useId(),
    models: useId(),
    weight: useId(),
  };
  const storedConfig: NestedRecord = stored?.config ?? {};

  const [name, setName] = useState(stored?.name ?? "");
  const [value, setValue] = useState("");
  const [models, setModels] = useState(
    stored ? stored.models.join(", ") : ALL_MODELS,
  );
  const [weight, setWeight] = useState(String(stored?.weight ?? 1));
  const [config, setConfig] = useState<NestedRecord>(storedConfig);

  /** The gateway checks the key as it saves it: say how that went. */
  const onSaved = async (key: { status: string; statusMessage: string }) => {
    onDone();
    await changed(t("admin:providers.accounts.keySaved"));
    if (key.status === "list_models_failed") {
      toast.add({
        title: t("admin:providers.key.checkFailed"),
        description: key.statusMessage,
        type: "error",
      });
    }
  };
  const create = useMutation({
    ...admin.mutations.providers.createKey,
    onSuccess: onSaved,
    onError,
  });
  const update = useMutation({
    ...admin.mutations.providers.updateKey,
    onSuccess: onSaved,
    onError,
  });
  const isPending = create.isPending || update.isPending;
  const hasBlocks = kind ? fieldsOf(kind.keySchema).length > 0 : false;

  const submit = () => {
    const common = {
      provider,
      name: name.trim(),
      models: modelsOf(models),
      weight: Number(weight),
    };
    if (stored) {
      // blanks are left out of both sides: an empty field the gateway answered with is no change
      const blocks = changedBlocks(
        withoutBlanks(config),
        withoutBlanks(storedConfig),
      );
      update.mutate({
        ...common,
        keyId: stored.id,
        // an empty value keeps the stored one
        ...(value ? { value } : {}),
        ...(Object.keys(blocks).length > 0 ? { config: blocks } : {}),
      });
      return;
    }
    const blocks = withoutBlanks(config);
    create.mutate({
      ...common,
      ...(value ? { value } : {}),
      ...(Object.keys(blocks).length > 0 ? { config: blocks } : {}),
    });
  };

  return (
    <form
      className="flex max-h-[80dvh] min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <ModalHeader>
        <ModalTitle>
          {stored
            ? t("admin:providers.key.editTitle", { name: stored.name })
            : t("admin:providers.key.addTitle", { provider })}
        </ModalTitle>
        <ModalDescription>
          {t("admin:providers.key.description")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4 overflow-y-auto py-4 md:-mx-1 md:px-1">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.name}>
            {t("admin:providers.accounts.keyName")}
          </Label>
          <Input
            id={ids.name}
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.value}>
            {t("admin:providers.accounts.keyValue")}
          </Label>
          <Input
            id={ids.value}
            type="password"
            autoComplete="off"
            value={value}
            placeholder={
              stored?.maskedValue
                ? t("admin:providers.key.keepSecret")
                : undefined
            }
            onChange={(event) => setValue(event.target.value)}
            required={!stored && !kind?.isKeyValueOptional}
          />
          {stored?.maskedValue && (
            <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
              {t("admin:providers.key.stored", { masked: stored.maskedValue })}
            </p>
          )}
          {!stored && kind?.isKeyValueOptional && (
            <p className="text-muted-foreground text-xs">
              {t("admin:providers.key.valueOptional")}
            </p>
          )}
        </div>
        {kind && hasBlocks && (
          <KeyConfigFields
            node={kind.keySchema}
            path={[]}
            config={config}
            onChange={setConfig}
            secretFields={kind.secretFields}
            stored={stored ? storedConfig : undefined}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={ids.models}>
              {t("admin:providers.key.models")}
            </Label>
            <Input
              id={ids.models}
              value={models}
              onChange={(event) => setModels(event.target.value)}
              required
            />
            <p className="text-muted-foreground text-xs">
              {t("admin:providers.key.modelsHint")}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.weight}>
              {t("admin:providers.key.weight")}
            </Label>
            <Input
              id={ids.weight}
              type="number"
              min={0}
              max={100}
              step="any"
              value={weight}
              onChange={(event) => setWeight(event.target.value)}
              required
            />
          </div>
        </div>
      </ModalBody>
      <ModalFooter>
        <ModalClose
          render={
            <Button variant="outline" type="button">
              {t("cancel")}
            </Button>
          }
        />
        <Button type="submit" disabled={isPending}>
          {t("admin:providers.key.save")}
        </Button>
      </ModalFooter>
    </form>
  );
};
