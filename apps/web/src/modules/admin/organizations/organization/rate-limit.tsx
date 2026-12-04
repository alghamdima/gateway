"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";

/** The three limits and the most each may be, as the API's (ADR 0022). */
const FIELDS = [
  { key: "requestsPerSecond", max: 10_000 },
  { key: "requestsPerMinute", max: 600_000 },
  { key: "tokensPerMinute", max: 10_000_000_000 },
] as const;
type Key = (typeof FIELDS)[number]["key"];
type Draft = Record<Key, string>;

/** A typed number, or null when left empty. */
const typed = (value: string) => (value.trim() === "" ? null : Number(value));

interface OrganizationRateLimitProps {
  readonly organizationId: string;
}

/**
 * What the organization may send across all its keys (ADR 0022): its plan's
 * limits, or limits of its own that staff set here.
 */
export const OrganizationRateLimit = ({
  organizationId,
}: OrganizationRateLimitProps) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const canUpdate = useStaffPermission({ organizations: ["update"] });
  const queryKey = ["admin", "organizations", organizationId, "rate-limit"];
  const [draft, setDraft] = useState<Draft | null>(null);

  const current = useQuery({
    queryKey,
    queryFn: () =>
      handle(api.admin.organizations[":id"]["rate-limit"].$get)({
        param: { id: organizationId },
      }),
  });

  const done = async (title: string) => {
    setDraft(null);
    await queryClient.invalidateQueries({ queryKey });
    toast.add({ title, type: "success" });
  };
  const save = useMutation({
    mutationFn: (json: Record<Key, number | null>) =>
      handle(api.admin.organizations[":id"]["rate-limit"].$put)({
        param: { id: organizationId },
        json,
      }),
    onSuccess: () =>
      done(t("admin:organizations.organization.rateLimit.saved")),
  });
  const remove = useMutation({
    mutationFn: () =>
      handle(api.admin.organizations[":id"]["rate-limit"].$delete)({
        param: { id: organizationId },
      }),
    onSuccess: () =>
      done(t("admin:organizations.organization.rateLimit.removed")),
  });

  if (current.isPending) {
    return <Skeleton className="h-24 w-full" />;
  }
  if (!current.data) {
    return (
      <p className="text-destructive text-sm">{t("common:error.general")}</p>
    );
  }

  const { own, plan } = current.data;
  const inForce = own ?? plan;
  const number = (value: number | null) =>
    value === null
      ? t("admin:organizations.organization.rateLimit.none")
      : new Intl.NumberFormat(i18n.language).format(value);
  const isValid =
    draft !== null &&
    FIELDS.every(({ key, max }) => {
      const value = typed(draft[key]);
      return (
        value === null ||
        (Number.isInteger(value) && value >= 1 && value <= max)
      );
    });
  const isBusy = save.isPending || remove.isPending;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <Badge variant="outline" className="w-fit">
          {own
            ? t("admin:organizations.organization.rateLimit.own")
            : t("admin:organizations.organization.rateLimit.fromPlan", {
                plan: plan.name,
              })}
        </Badge>
        <dl className="grid gap-4 sm:grid-cols-3">
          {FIELDS.map(({ key }) => (
            <div key={key}>
              <dt className="text-muted-foreground text-sm">
                {t(`admin:organizations.organization.rateLimit.${key}`)}
              </dt>
              <dd className="text-xl font-semibold tabular-nums">
                {number(inForce[key])}
              </dd>
            </div>
          ))}
        </dl>
        <FieldDescription>
          {t("admin:organizations.organization.rateLimit.description")}
        </FieldDescription>
      </div>

      {canUpdate && draft === null && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="h-10 sm:h-9"
            disabled={isBusy}
            onClick={() =>
              setDraft({
                requestsPerSecond: inForce.requestsPerSecond?.toString() ?? "",
                requestsPerMinute: inForce.requestsPerMinute?.toString() ?? "",
                tokensPerMinute: inForce.tokensPerMinute?.toString() ?? "",
              })
            }
          >
            {own
              ? t("common:edit")
              : t("admin:organizations.organization.rateLimit.setOwn")}
          </Button>
          {own && (
            <Button
              variant="ghost"
              className="h-10 sm:h-9"
              disabled={isBusy}
              onClick={() => remove.mutate()}
            >
              {t("admin:organizations.organization.rateLimit.usePlan")}
            </Button>
          )}
        </div>
      )}

      {canUpdate && draft !== null && (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (isValid) {
              save.mutate({
                requestsPerSecond: typed(draft.requestsPerSecond),
                requestsPerMinute: typed(draft.requestsPerMinute),
                tokensPerMinute: typed(draft.tokensPerMinute),
              });
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            {FIELDS.map(({ key, max }) => (
              <Field key={key}>
                <FieldLabel htmlFor={`admin-rate-limit-${key}`}>
                  {t(`admin:organizations.organization.rateLimit.${key}`)}
                </FieldLabel>
                <Input
                  id={`admin-rate-limit-${key}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={max}
                  step={1}
                  placeholder={t(
                    "admin:organizations.organization.rateLimit.none",
                  )}
                  value={draft[key]}
                  disabled={isBusy}
                  onChange={(event) =>
                    setDraft({ ...draft, [key]: event.target.value })
                  }
                />
              </Field>
            ))}
          </div>
          <FieldDescription>
            {isValid
              ? t("admin:organizations.organization.rateLimit.ownHelp")
              : t("admin:organizations.organization.rateLimit.invalid")}
          </FieldDescription>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              className="h-10 sm:h-9"
              disabled={!isValid || isBusy}
            >
              {t("common:save")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-10 sm:h-9"
              disabled={isBusy}
              onClick={() => setDraft(null)}
            >
              {t("common:cancel")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
};
