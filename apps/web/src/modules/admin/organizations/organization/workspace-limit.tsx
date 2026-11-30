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

/** The most a limit may be, as the API's (MAX_PLAN_WORKSPACES). */
const MAX_WORKSPACES = 100_000;

/**
 * How many workspaces the organization may have, Default included (PLANS-04):
 * its plan's limit, or one of its own that staff set here and that replaces it.
 */
export const OrganizationWorkspaceLimit = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const canUpdate = useStaffPermission({ organizations: ["update"] });
  const queryKey = [
    "admin",
    "organizations",
    organizationId,
    "workspace-limit",
  ];
  const [draft, setDraft] = useState<string | null>(null);

  const current = useQuery({
    queryKey,
    queryFn: () =>
      handle(api.admin.organizations[":id"]["workspace-limit"].$get)({
        param: { id: organizationId },
      }),
  });
  const done = async (title: string) => {
    setDraft(null);
    await queryClient.invalidateQueries({ queryKey });
    toast.add({ title, type: "success" });
  };
  const save = useMutation({
    mutationFn: (maxWorkspaces: number | null) =>
      handle(api.admin.organizations[":id"]["workspace-limit"].$put)({
        param: { id: organizationId },
        json: { maxWorkspaces },
      }),
    onSuccess: () =>
      done(t("admin:organizations.organization.workspaceLimit.saved")),
  });
  const remove = useMutation({
    mutationFn: () =>
      handle(api.admin.organizations[":id"]["workspace-limit"].$delete)({
        param: { id: organizationId },
      }),
    onSuccess: () =>
      done(t("admin:organizations.organization.workspaceLimit.removed")),
  });

  if (current.isPending) {
    return <Skeleton className="h-20 w-full" />;
  }
  if (!current.data) {
    return (
      <p className="text-destructive text-sm">{t("common:error.general")}</p>
    );
  }

  const { own, plan, maxWorkspaces } = current.data;
  const number = (value: number | null) =>
    value === null
      ? t("admin:organizations.organization.workspaceLimit.none")
      : new Intl.NumberFormat(i18n.language).format(value);
  const typed = draft === null || draft.trim() === "" ? null : Number(draft);
  const isValid =
    typed === null ||
    (Number.isInteger(typed) && typed >= 1 && typed <= MAX_WORKSPACES);
  const isBusy = save.isPending || remove.isPending;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <Badge variant="outline" className="w-fit">
          {own
            ? t("admin:organizations.organization.workspaceLimit.own")
            : t("admin:organizations.organization.workspaceLimit.fromPlan", {
                plan: plan.name,
              })}
        </Badge>
        <dl>
          <dt className="text-muted-foreground text-sm">
            {t("admin:organizations.organization.workspaceLimit.label")}
          </dt>
          <dd className="text-xl font-semibold tabular-nums">
            {number(maxWorkspaces)}
          </dd>
        </dl>
        {own && (
          <FieldDescription>
            {t("admin:organizations.organization.workspaceLimit.planHas", {
              plan: plan.name,
              limit: number(plan.maxWorkspaces),
            })}
          </FieldDescription>
        )}
        <FieldDescription>
          {t("admin:organizations.organization.workspaceLimit.description")}
        </FieldDescription>
      </div>

      {canUpdate && draft === null && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="h-10 sm:h-9"
            disabled={isBusy}
            onClick={() => setDraft(maxWorkspaces?.toString() ?? "")}
          >
            {own
              ? t("common:edit")
              : t("admin:organizations.organization.workspaceLimit.setOwn")}
          </Button>
          {own && (
            <Button
              variant="ghost"
              className="h-10 sm:h-9"
              disabled={isBusy}
              onClick={() => remove.mutate()}
            >
              {t("admin:organizations.organization.workspaceLimit.usePlan")}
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
              save.mutate(typed);
            }
          }}
        >
          <Field className="sm:max-w-xs">
            <FieldLabel htmlFor="admin-workspace-limit">
              {t("admin:organizations.organization.workspaceLimit.label")}
            </FieldLabel>
            <Input
              id="admin-workspace-limit"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_WORKSPACES}
              step={1}
              placeholder={t(
                "admin:organizations.organization.workspaceLimit.none",
              )}
              value={draft}
              disabled={isBusy}
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
          <FieldDescription>
            {isValid
              ? t("admin:organizations.organization.workspaceLimit.ownHelp")
              : t("admin:organizations.organization.workspaceLimit.invalid")}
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
