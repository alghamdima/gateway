"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
import { ProviderLogo } from "~/modules/common/provider-logo";
import { TurboLink } from "~/modules/common/turbo-link";

import { Account } from "./accounts/account";
import { kindOfAccount } from "./accounts/types";
import { ProviderLimits } from "./limits";
import { ProfileEditor } from "./profiles";
import { ReadinessBadge, ReadinessList } from "./readiness";
import { TermsCard } from "./terms-card";

/**
 * One provider, everything about it in one place (ADR 0021): what it still
 * needs before its models can be served, its keys and models, the data terms
 * of its keys, and how it appears in the catalog.
 */
export const ProviderPage = ({ provider }: { readonly provider: string }) => {
  const { t } = useTranslation(["common", "admin"]);
  const accounts = useQuery(admin.queries.providers.getAccounts());
  const kinds = useQuery(admin.queries.providers.getKinds());
  const readiness = useQuery(admin.queries.providers.getReadiness());
  const profiles = useQuery(admin.queries.providers.getProfiles());
  const canEdit = useStaffPermission({ providers: ["update"] });

  const account = accounts.data?.find((item) => item.name === provider);
  const own = readiness.data?.find((item) => item.provider === provider);
  const logoUrl =
    profiles.data?.find((profile) => profile.id === provider)?.logoUrl ?? null;

  return (
    <div className="@container flex w-full flex-col gap-6">
      <TurboLink
        href={pathsConfig.admin.providers.index}
        className="text-muted-foreground hover:text-foreground text-sm"
      >
        {t("admin:providers.page.back")}
      </TurboLink>

      <header className="flex min-w-0 items-center gap-3">
        <ProviderLogo url={logoUrl} name={provider} size={40} />
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="font-mono text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">
            {provider}
          </h1>
          {account?.baseProvider && (
            <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
              {t("admin:providers.accounts.custom", {
                base: account.baseProvider,
              })}
              {account.baseUrl ? ` · ${account.baseUrl}` : ""}
            </p>
          )}
        </div>
      </header>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1.5">
            <CardTitle>{t("admin:providers.readiness.title")}</CardTitle>
            <CardDescription>
              {t("admin:providers.readiness.description")}
            </CardDescription>
          </div>
          <ReadinessBadge readiness={own} />
        </CardHeader>
        <CardContent>
          {readiness.isPending && <Skeleton className="h-40 w-full" />}
          {readiness.isError && (
            <p className="text-destructive text-sm">
              {t("admin:providers.unavailable")}
            </p>
          )}
          {own && <ReadinessList provider={provider} readiness={own} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("admin:providers.page.keys")}</CardTitle>
          <CardDescription>
            {t("admin:providers.page.keysDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {accounts.isPending && <Skeleton className="h-24 w-full" />}
          {accounts.isError && (
            <p className="text-destructive text-sm">
              {t("admin:providers.unavailable")}
            </p>
          )}
          {accounts.data && !account && (
            <p className="text-muted-foreground text-sm">
              {t("admin:providers.page.gone")}
            </p>
          )}
          {account && (
            <Account
              account={account}
              kind={kindOfAccount(kinds.data, account)}
              logoUrl={logoUrl}
              modelModes={kinds.data?.modelModes ?? []}
              canEdit={canEdit}
              readiness={own}
            />
          )}
        </CardContent>
      </Card>

      <ProviderLimits provider={provider} />

      <TermsCard provider={provider} />

      <Card>
        <CardHeader>
          <CardTitle>{t("admin:providers.page.profile")}</CardTitle>
          <CardDescription>
            {t("admin:providers.profile.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ProfileEditor provider={provider} />
        </CardContent>
      </Card>
    </div>
  );
};
