"use client";

import { useMutation } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";

import { admin } from "~/modules/admin/lib/api";

import { KeyDialog } from "./key-dialog";
import { ConfirmButton, onError, ROW_BUTTON, useChanged } from "./shared";

import type { ProviderKey, ProviderKind } from "./types";

/** How the gateway's last try of the key went, in a word and a colour. */
const KeyStatus = ({ value: key }: { value: ProviderKey }) => {
  const { t } = useTranslation(["common", "admin"]);

  if (!key.isEnabled) {
    return (
      <Badge variant="outline">{t("admin:providers.accounts.disabled")}</Badge>
    );
  }
  if (key.status === "list_models_failed") {
    return (
      <Badge variant="destructive">{t("admin:providers.key.failed")}</Badge>
    );
  }
  if (key.status === "success") {
    return <Badge variant="success">{t("admin:providers.key.working")}</Badge>;
  }
  return (
    <Badge variant="secondary">{t("admin:providers.key.notChecked")}</Badge>
  );
};

export const KeyRow = ({
  provider,
  kind,
  value: key,
  canEdit,
}: {
  provider: string;
  kind: ProviderKind | undefined;
  value: ProviderKey;
  canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();

  const update = useMutation({
    ...admin.mutations.providers.updateKey,
    onSuccess: () => changed(t("admin:providers.accounts.keySaved")),
    onError,
  });
  const remove = useMutation({
    ...admin.mutations.providers.deleteKey,
    onSuccess: () => changed(t("admin:providers.accounts.keyDeleted")),
    onError,
  });
  const hasFailed = key.isEnabled && key.status === "list_models_failed";

  return (
    <li
      className="flex flex-col gap-2 rounded-md border p-3 text-sm sm:flex-row sm:items-center"
      data-key={key.name}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium [overflow-wrap:anywhere]">
            {key.name}
          </span>
          <KeyStatus value={key} />
        </div>
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
          {[key.maskedValue, key.models.join(", ")].filter(Boolean).join(" · ")}
        </p>
        {hasFailed && key.statusMessage && (
          <p className="text-destructive text-xs [overflow-wrap:anywhere]">
            {key.statusMessage}
          </p>
        )}
      </div>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <KeyDialog
            provider={provider}
            kind={kind}
            stored={key}
            render={
              <Button
                variant="outline"
                size="sm"
                type="button"
                className={ROW_BUTTON}
                disabled={!kind}
              >
                {t("admin:providers.key.edit")}
              </Button>
            }
          />
          <Button
            variant="ghost"
            size="sm"
            type="button"
            className={ROW_BUTTON}
            disabled={update.isPending}
            onClick={() =>
              update.mutate({
                provider,
                keyId: key.id,
                isEnabled: !key.isEnabled,
              })
            }
          >
            {key.isEnabled
              ? t("admin:providers.accounts.disable")
              : t("admin:providers.accounts.enable")}
          </Button>
          <ConfirmButton
            label={t("admin:providers.accounts.delete")}
            isPending={remove.isPending}
            onConfirm={() => remove.mutate({ provider, keyId: key.id })}
          />
        </div>
      )}
    </li>
  );
};
