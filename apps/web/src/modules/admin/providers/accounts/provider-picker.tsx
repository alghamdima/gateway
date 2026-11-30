"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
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
import { Switch } from "@workspace/ui-web/switch";

import { admin } from "~/modules/admin/lib/api";
import { ProviderLogo } from "~/modules/common/provider-logo";

import { fieldsOf } from "./key-schema";
import { onError, useChanged, useFreshDialog } from "./shared";

import type { ProviderKinds } from "./types";

interface PickerProps {
  kinds: ProviderKinds;
  /** The names of the providers the gateway already holds. */
  added: readonly string[];
  /** Each provider's logo from its catalog profile, by name. */
  logos: ReadonlyMap<string, string | null>;
}

/**
 * Adds a provider. The list is the gateway's own: every provider this build
 * supports, so nothing is typed from memory. A provider of our own (an
 * address that speaks another provider's protocol) is the last choice.
 */
export const ProviderPicker = (props: PickerProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const { isOpen, opening, onOpenChange, close } = useFreshDialog();

  return (
    <Modal open={isOpen} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      <ModalTrigger
        render={
          <Button type="button" className="w-full sm:w-auto">
            {t("admin:providers.accounts.addProvider")}
          </Button>
        }
      />
      <ModalContent>
        {opening > 0 && <Picker key={opening} {...props} onDone={close} />}
      </ModalContent>
    </Modal>
  );
};

const Picker = ({
  kinds,
  added,
  logos,
  onDone,
}: PickerProps & { onDone: () => void }) => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [isOwn, setIsOwn] = useState(false);

  const create = useMutation({
    ...admin.mutations.providers.createAccount,
    onSuccess: async () => {
      onDone();
      await changed(t("admin:providers.accounts.created"));
    },
    onError,
  });
  const wanted = search.trim().toLowerCase();
  const shown = kinds.providers.filter((kind) => kind.name.includes(wanted));

  if (isOwn) {
    return (
      <OwnProvider
        isPending={create.isPending}
        bases={kinds.providers
          .filter((kind) => kind.isCustomBase)
          .map((kind) => kind.name)}
        maxNameLength={kinds.maxCustomNameLength}
        onBack={() => setIsOwn(false)}
        onCreate={(input) => create.mutate(input)}
      />
    );
  }

  return (
    <>
      <ModalHeader>
        <ModalTitle>{t("admin:providers.picker.title")}</ModalTitle>
        <ModalDescription>
          {t("admin:providers.picker.description")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex min-h-0 flex-col gap-3">
        <Label htmlFor={searchId} className="sr-only">
          {t("admin:providers.picker.search")}
        </Label>
        <Input
          id={searchId}
          type="search"
          value={search}
          placeholder={t("admin:providers.picker.search")}
          onChange={(event) => setSearch(event.target.value)}
        />
        <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          {shown.map((kind) => {
            const isAdded = added.includes(kind.name);
            return (
              <li key={kind.name}>
                <button
                  type="button"
                  className="hover:bg-accent flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-1.5 text-start text-sm disabled:opacity-60"
                  disabled={isAdded || create.isPending}
                  data-provider-choice={kind.name}
                  onClick={() => create.mutate({ name: kind.name })}
                >
                  <ProviderLogo
                    url={logos.get(kind.name) ?? null}
                    name={kind.name}
                    size={24}
                  />
                  <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">
                    {kind.name}
                  </span>
                  {isAdded ? (
                    <Badge variant="secondary">
                      {t("admin:providers.picker.added")}
                    </Badge>
                  ) : (
                    fieldsOf(kind.keySchema).length > 0 && (
                      <span className="text-muted-foreground text-xs">
                        {t("admin:providers.picker.needsSettings")}
                      </span>
                    )
                  )}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="text-muted-foreground px-2 py-3 text-sm">
              {t("admin:providers.picker.none")}
            </li>
          )}
        </ul>
        <Button
          variant="outline"
          type="button"
          className="w-full"
          onClick={() => setIsOwn(true)}
        >
          {t("admin:providers.picker.own")}
        </Button>
      </ModalBody>
    </>
  );
};

/** A provider of our own: a name we choose, the protocol it speaks and the address it answers at. */
const OwnProvider = ({
  isPending,
  bases,
  maxNameLength,
  onBack,
  onCreate,
}: {
  isPending: boolean;
  /** The providers whose protocol a provider of our own may speak. */
  bases: readonly string[];
  maxNameLength: number;
  onBack: () => void;
  onCreate: (input: {
    name: string;
    baseProvider: string;
    baseUrl: string;
    stream: { sendsNoDoneMarker: boolean; usageComesLast: boolean };
  }) => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const ids = {
    name: useId(),
    base: useId(),
    url: useId(),
    done: useId(),
    usage: useId(),
  };
  const [name, setName] = useState("");
  const [baseProvider, setBaseProvider] = useState(
    bases.includes("openai") ? "openai" : (bases[0] ?? ""),
  );
  const [baseUrl, setBaseUrl] = useState("");
  const [sendsNoDoneMarker, setSendsNoDoneMarker] = useState(false);
  const [usageComesLast, setUsageComesLast] = useState(false);
  const baseItems = bases.map((value) => ({ value, label: value }));

  return (
    <form
      className="flex max-h-[80dvh] min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate({
          name: name.trim(),
          baseProvider,
          baseUrl: baseUrl.trim(),
          stream: { sendsNoDoneMarker, usageComesLast },
        });
      }}
    >
      <ModalHeader>
        <ModalTitle>{t("admin:providers.picker.ownTitle")}</ModalTitle>
        <ModalDescription>
          {t("admin:providers.picker.ownDescription")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4 overflow-y-auto py-4 md:-mx-1 md:px-1">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.name}>
            {t("admin:providers.picker.ownName")}
          </Label>
          <Input
            id={ids.name}
            value={name}
            maxLength={maxNameLength || undefined}
            pattern="[a-z0-9][a-z0-9_\-]*"
            onChange={(event) => setName(event.target.value)}
            required
          />
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.picker.ownNameHint")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.base}>
            {t("admin:providers.picker.ownBase")}
          </Label>
          <Select
            items={baseItems}
            value={baseProvider}
            onValueChange={(value) =>
              setBaseProvider(typeof value === "string" ? value : baseProvider)
            }
          >
            <SelectTrigger id={ids.base}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {baseItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.picker.ownBaseHint")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.url}>{t("admin:providers.picker.ownUrl")}</Label>
          <Input
            id={ids.url}
            type="url"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            required
          />
        </div>
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {t("admin:providers.picker.stream")}
          </summary>
          <div className="flex flex-col gap-4 pt-3">
            <SwitchRow
              id={ids.done}
              label={t("admin:providers.picker.noDoneMarker")}
              hint={t("admin:providers.picker.noDoneMarkerHint")}
              isOn={sendsNoDoneMarker}
              onChange={(isOn) => {
                setSendsNoDoneMarker(isOn);
                // the gateway reads on for the usage only when there is no [DONE] line
                if (!isOn) {
                  setUsageComesLast(false);
                }
              }}
            />
            <SwitchRow
              id={ids.usage}
              label={t("admin:providers.picker.usageLast")}
              hint={t("admin:providers.picker.usageLastHint")}
              isOn={usageComesLast}
              isDisabled={!sendsNoDoneMarker}
              onChange={setUsageComesLast}
            />
          </div>
        </details>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" type="button" onClick={onBack}>
            {t("admin:providers.picker.back")}
          </Button>
          <Button type="submit" disabled={isPending || !baseProvider}>
            {t("admin:providers.accounts.addProvider")}
          </Button>
        </div>
      </ModalBody>
    </form>
  );
};

const SwitchRow = ({
  id,
  label,
  hint,
  isOn,
  isDisabled = false,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  isOn: boolean;
  isDisabled?: boolean;
  onChange: (isOn: boolean) => void;
}) => (
  <div className="flex min-w-0 items-start justify-between gap-3">
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <p className="text-muted-foreground text-xs">{hint}</p>
    </div>
    <Switch
      id={id}
      checked={isOn}
      disabled={isDisabled}
      onCheckedChange={onChange}
    />
  </div>
);
