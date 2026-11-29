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
import { Textarea } from "@workspace/ui-web/textarea";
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
      {plan.id === "enterprise" && (
        <EnterpriseTerms
          organizationId={organizationId}
          canUpdate={canUpdate}
        />
      )}
      <PlanHistory changes={changes} plans={plans} />
    </div>
  );
};

const TERM_FIELDS = ["paymentTerms", "supportContact", "serviceLevel"] as const;

/** An Enterprise account's terms as agreed (SPEC C3, PLANS-08); each save is in the audit log. */
const EnterpriseTerms = ({
  organizationId,
  canUpdate,
}: {
  readonly organizationId: string;
  readonly canUpdate: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const queryKey = ["admin", "plans", "accounts", organizationId, "terms"];
  const terms = useQuery({
    queryKey,
    queryFn: () =>
      handle(api.admin.plans.accounts[":organizationId"].terms.$get)({
        param: { organizationId },
      }),
  });
  const [draft, setDraft] = useState<{
    paymentTerms: string;
    supportContact: string;
    serviceLevel: string;
    notes: string;
  } | null>(null);
  const save = useMutation({
    mutationFn: (json: NonNullable<typeof draft>) =>
      handle(api.admin.plans.accounts[":organizationId"].terms.$put)({
        param: { organizationId },
        json,
      }),
    onSuccess: async () => {
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey });
      toast.add({ title: t("admin:plans.terms.saved"), type: "success" });
    },
  });
  if (!terms.data) {
    return <Skeleton className="h-32 w-full" />;
  }
  const values = draft ?? {
    paymentTerms: terms.data.paymentTerms,
    supportContact: terms.data.supportContact,
    serviceLevel: terms.data.serviceLevel,
    notes: terms.data.notes,
  };
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p className="text-sm font-medium">{t("admin:plans.terms.title")}</p>
      <p className="text-muted-foreground text-xs">
        {t("admin:plans.terms.description")}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {TERM_FIELDS.map((field) => (
          <Field key={field}>
            <FieldLabel htmlFor={`admin-terms-${field}`}>
              {t(`admin:plans.terms.${field}`)}
            </FieldLabel>
            <Input
              id={`admin-terms-${field}`}
              value={values[field]}
              maxLength={500}
              disabled={!canUpdate}
              onChange={(event) =>
                setDraft({ ...values, [field]: event.target.value })
              }
            />
          </Field>
        ))}
      </div>
      <Field>
        <FieldLabel htmlFor="admin-terms-notes">
          {t("admin:plans.terms.notes")}
        </FieldLabel>
        <Textarea
          id="admin-terms-notes"
          rows={3}
          maxLength={2000}
          value={values.notes}
          disabled={!canUpdate}
          onChange={(event) =>
            setDraft({ ...values, notes: event.target.value })
          }
        />
      </Field>
      {canUpdate && draft !== null && (
        <Button disabled={save.isPending} onClick={() => save.mutate(values)}>
          {t("save")}
        </Button>
      )}
    </div>
  );
};
