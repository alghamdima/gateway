"use client";

import { useQuery } from "@tanstack/react-query";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { formatMicroSar } from "@workspace/shared/utils";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { TurboLink } from "~/modules/common/turbo-link";

/**
 * The banner in the app while an account is below its low-balance amount
 * (BILL-09), for those who see its credits; gone once the balance is back up
 * or the alert is turned off.
 */
export const LowBalanceBanner = ({
  organizationId,
  organizationSlug,
}: {
  readonly organizationId: string;
  readonly organizationSlug: string;
}) => {
  const { t, i18n } = useTranslation("organization");
  const status = useQuery({
    queryKey: ["low-balance-status", organizationId],
    queryFn: () =>
      handle(api.notifications[":organizationId"]["low-balance"].status.$get)({
        param: { organizationId },
      }),
    staleTime: 60_000,
  });
  if (!status.data?.isLow) {
    return null;
  }
  return (
    <Alert className="border-amber-500/40 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
      <Icons.AlertTriangle className="size-4" />
      <AlertTitle className="line-clamp-none">
        {t("notifications.banner.title")}
      </AlertTitle>
      <AlertDescription>
        {t("notifications.banner.description", {
          available: formatMicroSar(
            status.data.availableMicroSar,
            i18n.language,
          ),
          threshold: formatMicroSar(
            status.data.thresholdMicroSar,
            i18n.language,
          ),
        })}{" "}
        <TurboLink
          href={pathsConfig.dashboard.organization(organizationSlug).credits}
          className="font-medium underline"
        >
          {t("notifications.banner.cta")}
        </TurboLink>
      </AlertDescription>
    </Alert>
  );
};
