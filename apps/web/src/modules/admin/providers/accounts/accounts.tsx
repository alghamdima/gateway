"use client";

import { useMutation, useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";

import { ProviderPicker } from "./provider-picker";
import { ProviderRow } from "./provider-row";
import { onError, useChanged } from "./shared";

/**
 * The providers the gateway holds, each with what it still needs before its
 * models can be served. Staff add one here from the gateway's own list; a
 * provider's keys, models, terms and profile are on its page (ADR 0021).
 */
export const ProviderAccounts = () => {
  const { t } = useTranslation(["common", "admin"]);
  const accounts = useQuery(admin.queries.providers.getAccounts());
  const kinds = useQuery(admin.queries.providers.getKinds());
  const profiles = useQuery(admin.queries.providers.getProfiles());
  const readiness = useQuery(admin.queries.providers.getReadiness());
  const canEdit = useStaffPermission({ providers: ["update"] });
  const logos = new Map(
    (profiles.data ?? []).map((profile) => [profile.id, profile.logoUrl]),
  );

  return (
    <Card>
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <CardTitle>{t("admin:providers.accounts.title")}</CardTitle>
          <CardDescription>
            {t("admin:providers.accounts.description")}
          </CardDescription>
        </div>
        {canEdit && kinds.data && accounts.data && (
          <ProviderPicker
            kinds={kinds.data}
            added={accounts.data.map((account) => account.name)}
            logos={logos}
          />
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {(accounts.isError || kinds.isError) && (
          <p className="text-destructive text-sm">
            {t("admin:providers.unavailable")}
          </p>
        )}
        {accounts.isPending && <Skeleton className="h-24 w-full" />}
        {accounts.data?.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("admin:providers.accounts.empty")}
          </p>
        )}
        <ul className="flex flex-col gap-2">
          {accounts.data?.map((account) => (
            <ProviderRow
              key={account.name}
              account={account}
              logoUrl={logos.get(account.name) ?? null}
              readiness={readiness.data?.find(
                (item) => item.provider === account.name,
              )}
            />
          ))}
        </ul>
        {canEdit && <PriceSync />}
      </CardContent>
    </Card>
  );
};

/** The gateway reads its price list on a schedule; this reads it now. */
const PriceSync = () => {
  const { t } = useTranslation(["common", "admin"]);
  const changed = useChanged();
  const sync = useMutation({
    ...admin.mutations.providers.syncPrices,
    onSuccess: () => changed(t("admin:providers.accounts.pricesSynced")),
    onError,
  });

  return (
    <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center">
      <Button
        variant="outline"
        size="sm"
        type="button"
        disabled={sync.isPending}
        onClick={() => sync.mutate()}
      >
        {t("admin:providers.accounts.syncPrices")}
      </Button>
      <p className="text-muted-foreground text-xs">
        {t("admin:providers.accounts.syncPricesHint")}
      </p>
    </div>
  );
};
