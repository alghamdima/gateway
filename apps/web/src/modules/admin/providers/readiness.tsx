"use client";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

export type ProviderReadiness = InferResponseType<
  typeof api.admin.providers.readiness.$get
>[number];
type Step = ProviderReadiness["steps"][number];

/** Where a step is done, when it is done on another page: the others are on the provider's own. */
const pageOf = (step: Step["id"], provider: string) => {
  switch (step) {
    case "prices": {
      return {
        href: `${pathsConfig.admin.modelPrices.index}?provider=${encodeURIComponent(provider)}`,
        label: "admin:providers.readiness.step.prices.action",
      } as const;
    }
    case "published": {
      return {
        href: pathsConfig.admin.catalog.index,
        label: "admin:providers.readiness.step.published.action",
      } as const;
    }
    default: {
      return undefined;
    }
  }
};

/** Ready, or the first thing still to do, in a word and a colour. */
export const ReadinessBadge = ({
  readiness,
}: {
  readonly readiness: ProviderReadiness | undefined;
}) => {
  const { t } = useTranslation(["common", "admin"]);

  if (!readiness) {
    return null;
  }
  return readiness.next === null ? (
    <Badge variant="success">{t("admin:providers.readiness.ready")}</Badge>
  ) : (
    <Badge variant="secondary">
      {t("admin:providers.readiness.next", {
        step: t(`admin:providers.readiness.step.${readiness.next}.short`),
      })}
    </Badge>
  );
};

/** Done, to do, or for a step it can serve without, recommended. */
const StepState = ({ step }: { readonly step: Step }) => {
  const { t } = useTranslation(["common", "admin"]);

  if (step.isDone) {
    return (
      <Badge variant="success">{t("admin:providers.readiness.done")}</Badge>
    );
  }
  return step.isNeeded ? (
    <Badge variant="secondary">{t("admin:providers.readiness.todo")}</Badge>
  ) : (
    <Badge variant="outline">
      {t("admin:providers.readiness.recommended")}
    </Badge>
  );
};

/**
 * What a provider still needs before its models can be served (ADR 0021):
 * the steps in the order they are done, each with its state and where to do it.
 */
export const ReadinessList = ({
  provider,
  readiness,
}: {
  readonly provider: string;
  readonly readiness: ProviderReadiness;
}) => {
  const { t } = useTranslation(["common", "admin"]);

  return (
    <ol className="flex flex-col gap-2">
      {readiness.steps.map((step) => {
        const page = pageOf(step.id, provider);
        return (
          <li
            key={step.id}
            className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center"
            data-step={step.id}
            data-done={step.isDone}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {t(`admin:providers.readiness.step.${step.id}.title`)}
                </span>
                <StepState step={step} />
              </div>
              <p className="text-muted-foreground text-xs">
                {t(`admin:providers.readiness.step.${step.id}.detail`, {
                  count: step.count,
                  total: step.total ?? 0,
                })}
              </p>
            </div>
            {page && (
              <TurboLink
                href={page.href}
                className={buttonVariants({
                  variant: "outline",
                  size: "sm",
                  className: "h-10 sm:h-9",
                })}
              >
                {t(page.label)}
              </TurboLink>
            )}
          </li>
        );
      })}
    </ol>
  );
};
