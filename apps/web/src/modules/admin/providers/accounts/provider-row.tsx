"use client";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";

import { pathsConfig } from "~/config/paths";
import { ReadinessBadge } from "~/modules/admin/providers/readiness";
import { ProviderLogo } from "~/modules/common/provider-logo";
import { TurboLink } from "~/modules/common/turbo-link";

import type { ProviderAccount } from "./types";
import type { ProviderReadiness } from "~/modules/admin/providers/readiness";

/** One provider in the list: who it is and whether it is ready. The row opens its page. */
export const ProviderRow = ({
  account,
  logoUrl,
  readiness,
}: {
  account: ProviderAccount;
  logoUrl: string | null;
  readiness: ProviderReadiness | undefined;
}) => {
  const { t } = useTranslation(["common", "admin"]);

  return (
    <li data-provider={account.name}>
      <TurboLink
        href={pathsConfig.admin.providers.provider(account.name)}
        className="hover:bg-accent flex min-h-14 items-center gap-3 rounded-lg border p-3"
      >
        <ProviderLogo url={logoUrl} name={account.name} size={32} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-medium [overflow-wrap:anywhere]">
              {account.name}
            </span>
            {account.baseProvider && (
              <Badge variant="outline">
                {t("admin:providers.accounts.custom", {
                  base: account.baseProvider,
                })}
              </Badge>
            )}
          </div>
          <span className="text-muted-foreground text-xs">
            {t("admin:providers.accounts.keyCount", {
              count: account.keys.length,
            })}
          </span>
        </div>
        <ReadinessBadge readiness={readiness} />
      </TurboLink>
    </li>
  );
};
