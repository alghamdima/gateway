"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
import { PlanHistory } from "~/modules/admin/plans/plans";

const PLAN_IDS = ["free", "standard", "business", "enterprise"] as const;
type PlanId = (typeof PLAN_IDS)[number];

/** The plan this account is on, moving it to another with a note, and its plan history (SPEC B3). */
export const OrganizationPlan = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const canUpdate = useStaffPermission({ organizations: ["update"] });
  const queryKey = ["admin", "plans", "accounts", organizationId];
  const current = useQuery({
    queryKey,
    queryFn: () =>
      handle(api.admin.plans.accounts[":organizationId"].$get)({
        param: { organizationId },
      }),
  });
  const [planId, setPlanId] = useState<PlanId | null>(null);
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: (json: { planId: PlanId; note: string }) =>
      handle(api.admin.plans.accounts[":organizationId"].$put)({
        param: { organizationId },
        json,
      }),
    onSuccess: async () => {
      setPlanId(null);
      setNote("");
      await queryClient.invalidateQueries({ queryKey });
      toast.add({ title: t("admin:plans.account.saved"), type: "success" });
    },
  });

  if (!current.data) {
    return <Skeleton className="h-24 w-full" />;
  }
  const { plan, plans, changes } = current.data;
  const chosen = planId ?? plan.id;
  const items = plans.map((item) => ({ value: item.id, label: item.name }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end gap-3">
        <Field className="w-56">
          <FieldLabel htmlFor="admin-organization-plan">
            {t("admin:plans.account.plan")}
          </FieldLabel>
          <Select
            items={items}
            value={chosen}
            onValueChange={(value) => {
              const id = PLAN_IDS.find((item) => item === value);
              if (id) setPlanId(id);
            }}
            disabled={!canUpdate || save.isPending}
          >
            <SelectTrigger id="admin-organization-plan" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {canUpdate && planId !== null && planId !== plan.id && (
          <>
            <Field className="min-w-64 flex-1">
              <FieldLabel htmlFor="admin-organization-plan-note">
                {t("admin:plans.account.note")}
              </FieldLabel>
              <Input
                id="admin-organization-plan-note"
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            <Button
              disabled={save.isPending}
              onClick={() => save.mutate({ planId, note })}
            >
              {t("save")}
            </Button>
          </>
        )}
      </div>
      {plan.note && (
        <p className="text-muted-foreground text-sm">“{plan.note}”</p>
      )}
      <PlanHistory changes={changes} plans={plans} />
    </div>
  );
};
