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

import { admin } from "~/modules/admin/lib/api";
import { ProviderLogo } from "~/modules/common/provider-logo";

import { fieldsOf } from "./key-schema";
import { onError, useChanged } from "./shared";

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
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Modal
      open={isOpen}
      drawer={{ onOpenChange: setIsOpen }}
      dialog={{ onOpenChange: setIsOpen }}
    >
      <ModalTrigger
        render={
          <Button type="button" className="w-full sm:w-auto">
            {t("admin:providers.accounts.addProvider")}
          </Button>
        }
      />
      <ModalContent>
        {isOpen && <Picker {...props} onDone={() => setIsOpen(false)} />}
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

/** A provider of our own: a name we choose and the address it answers at. */
const OwnProvider = ({
  isPending,
  maxNameLength,
  onBack,
  onCreate,
}: {
  isPending: boolean;
  maxNameLength: number;
  onBack: () => void;
  onCreate: (input: {
    name: string;
    baseProvider: string;
    baseUrl: string;
  }) => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const ids = { name: useId(), url: useId() };
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");

  return (
    <form
      className="flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        // it speaks the OpenAI protocol: the other protocols come with the custom provider form
        onCreate({
          name: name.trim(),
          baseProvider: "openai",
          baseUrl: baseUrl.trim(),
        });
      }}
    >
      <ModalHeader>
        <ModalTitle>{t("admin:providers.picker.ownTitle")}</ModalTitle>
        <ModalDescription>
          {t("admin:providers.picker.ownDescription")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.name}>
            {t("admin:providers.picker.ownName")}
          </Label>
          <Input
            id={ids.name}
            value={name}
            maxLength={maxNameLength || undefined}
            pattern="[a-z0-9][a-z0-9_-]*"
            onChange={(event) => setName(event.target.value)}
            required
          />
          <p className="text-muted-foreground text-xs">
            {t("admin:providers.picker.ownNameHint")}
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
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" type="button" onClick={onBack}>
            {t("admin:providers.picker.back")}
          </Button>
          <Button type="submit" disabled={isPending}>
            {t("admin:providers.accounts.addProvider")}
          </Button>
        </div>
      </ModalBody>
    </form>
  );
};
