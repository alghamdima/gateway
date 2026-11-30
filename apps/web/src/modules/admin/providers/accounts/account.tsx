"use client";

import { useMutation } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";

import { admin } from "~/modules/admin/lib/api";
import { ProviderLogo } from "~/modules/common/provider-logo";

import { DeleteProviderDialog } from "./delete-provider-dialog";
import { KeyDialog } from "./key-dialog";
import { KeyRow } from "./key-row";
import { ModelsDialog } from "./models-dialog";
import { onError, ROW_BUTTON, useChanged } from "./shared";

import type { ProviderAccount, ProviderKind } from "./types";
import type { ProviderReadiness } from "~/modules/admin/providers/readiness";

/** One provider the gateway holds, with its keys. */
export const Account = ({
  account,
  kind,
  logoUrl,
  modelModes,
  readiness,
  canEdit,
}: {
  account: ProviderAccount;
  kind: ProviderKind | undefined;
  /** The modes the gateway prices a model under, for a model's definition. */
  modelModes: readonly string[];
  /** What the provider still needs, for what its deletion would take down. */
  readiness: ProviderReadiness | undefined;
  /** From the provider's catalog profile; without one its initial is shown. */
  logoUrl: string | null;
  canEdit: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();
  const provider = account.name;

  const refresh = useMutation({
    ...admin.mutations.providers.refreshModels,
    onSuccess: () => changed(t("admin:providers.accounts.refreshed")),
    onError,
  });
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border p-4"
      data-provider={provider}
    >
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ProviderLogo url={logoUrl} name={provider} size={32} />
          <div className="flex min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-mono font-medium [overflow-wrap:anywhere]">
                {provider}
              </h3>
              {account.baseProvider && (
                <Badge variant="secondary">
                  {t("admin:providers.accounts.custom", {
                    base: account.baseProvider,
                  })}
                </Badge>
              )}
            </div>
            {account.baseUrl && (
              <span className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                {account.baseUrl}
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ModelsDialog
            provider={provider}
            modes={modelModes}
            canEdit={canEdit}
          />
          {canEdit && (
            <>
              <Button
                variant="outline"
                size="sm"
                type="button"
                className={ROW_BUTTON}
                disabled={refresh.isPending}
                onClick={() => refresh.mutate({ provider })}
              >
                {t("admin:providers.accounts.refresh")}
              </Button>
              <DeleteProviderDialog
                account={account}
                published={
                  readiness?.steps.find((step) => step.id === "published")
                    ?.count ?? 0
                }
              />
            </>
          )}
        </div>
      </header>

      {account.keys.length === 0 && (
        <p className="text-muted-foreground text-sm">
          {t("admin:providers.accounts.noKeys")}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {account.keys.map((key) => (
          <KeyRow
            key={key.id}
            provider={provider}
            kind={kind}
            value={key}
            canEdit={canEdit}
          />
        ))}
      </ul>

      {canEdit && (
        <KeyDialog
          provider={provider}
          kind={kind}
          render={
            <Button
              variant="outline"
              size="sm"
              type="button"
              className={`${ROW_BUTTON} w-full sm:w-auto sm:self-start`}
              // what the key needs is the gateway's to say: no form before it has
              disabled={!kind}
            >
              {t("admin:providers.accounts.addKey")}
            </Button>
          }
        />
      )}
    </section>
  );
};
