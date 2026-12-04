"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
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

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";

import { onError, ROW_BUTTON, useChanged, useFreshDialog } from "./shared";

import type { ProviderAccount } from "./types";

/**
 * Deleting a provider cannot be undone, and its name is what customers send:
 * the dialog says what goes with it and what is left without a provider, and
 * asks for the name to be typed (ADR 0021).
 */
export const DeleteProviderDialog = ({
  account,
  published,
}: {
  account: ProviderAccount;
  /** How many published models this provider serves. */
  published: number;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const { isOpen, opening, onOpenChange } = useFreshDialog();

  return (
    <Modal open={isOpen} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      <ModalTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            type="button"
            className={ROW_BUTTON}
          >
            {t("admin:providers.accounts.delete")}
          </Button>
        }
      />
      <ModalContent>
        {opening > 0 && (
          <Confirm key={opening} account={account} published={published} />
        )}
      </ModalContent>
    </Modal>
  );
};

const Confirm = ({
  account,
  published,
}: {
  account: ProviderAccount;
  published: number;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const router = useRouter();
  const changed = useChanged();
  const id = useId();
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    ...admin.mutations.providers.deleteAccount,
    onSuccess: async () => {
      await changed(t("admin:providers.accounts.deleted"));
      router.push(pathsConfig.admin.providers.index);
    },
    onError,
  });

  return (
    <form
      className="flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        remove.mutate({ provider: account.name });
      }}
    >
      <ModalHeader>
        <ModalTitle>
          {t("admin:providers.delete.title", { provider: account.name })}
        </ModalTitle>
        <ModalDescription>
          {t("admin:providers.delete.description")}
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4 py-4">
        <ul className="text-muted-foreground flex list-disc flex-col gap-1 ps-5 text-sm">
          <li>
            {t("admin:providers.delete.keys", { count: account.keys.length })}
          </li>
          <li>{t("admin:providers.delete.definitions")}</li>
          <li>{t("admin:providers.delete.published", { count: published })}</li>
          <li>{t("admin:providers.delete.kept")}</li>
        </ul>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id}>
            {t("admin:providers.delete.type", { provider: account.name })}
          </Label>
          <Input
            id={id}
            className="font-mono"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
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
        <Button
          variant="destructive"
          type="submit"
          disabled={remove.isPending || typed !== account.name}
        >
          {t("admin:providers.delete.confirm")}
        </Button>
      </ModalFooter>
    </form>
  );
};
