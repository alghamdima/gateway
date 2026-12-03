"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  BUDGET_POLICY_RESET_INTERVALS,
  MAX_BUDGET_POLICY_MICRO_SAR,
  MAX_BUDGET_POLICY_NAME_LENGTH,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { MICRO_SAR_PER_HALALA } from "@workspace/shared/utils";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { useTimeZoneName } from "~/modules/common/time-zone";
import { budgetPolicies } from "~/modules/guardrails/lib/api";
import { PolicyItem } from "~/modules/guardrails/policy-item";
import { formatMicroSar, MICRO_SAR } from "~/modules/keys/money";
import { LockedFeature } from "~/modules/plans/locked-feature";
import { usePlan } from "~/modules/plans/use-plan";

import type {
  BudgetPolicy,
  BudgetPolicyFields,
} from "~/modules/guardrails/lib/api";
import type { SubjectOption } from "~/modules/guardrails/policy-item";

interface BudgetPoliciesProps {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly subjects: SubjectOption[];
}

const FORM_ID = "budget-policy-form";

/**
 * A workspace's budget policies (docs/platform/plans/governance-and-broadcast.md,
 * stage 2): a limit in SAR and the period it starts again in, and who each is
 * on. Made, edited and applied as its access policies are.
 */
export const BudgetPolicies = ({
  organizationId,
  workspaceId,
  subjects,
}: BudgetPoliciesProps) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const zone = useTimeZoneName();
  const scope = { organizationId, workspaceId };
  const list = useQuery(budgetPolicies.queries.list(scope));
  /** The policy being edited, "new" for one being made, or nothing open. */
  const [editing, setEditing] = useState<BudgetPolicy | "new" | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: budgetPolicies.queries.list(scope).queryKey,
    });
  const create = useMutation({
    ...budgetPolicies.mutations.create,
    onSettled: refresh,
  });
  const update = useMutation({
    ...budgetPolicies.mutations.update,
    onSettled: refresh,
  });
  // a plan without guardrails keeps the policies it applied: they are taken off or deleted, not
  // made, changed or applied
  const { plan, allows } = usePlan(organizationId);
  const isAllowed = allows("guardrails");
  const isSaving = create.isPending || update.isPending;

  const handleSave = async (values: BudgetPolicyFields) => {
    await (editing === "new" || editing === null
      ? create.mutateAsync({ ...scope, ...values })
      : update.mutateAsync({ ...scope, policyId: editing.id, ...values }));
    setEditing(null);
    toast.add({
      title: t("organization:guardrails.budget.saved"),
      type: "success",
    });
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>{t("organization:guardrails.budget.title")}</CardTitle>
          <CardDescription>
            {t("organization:guardrails.budget.description", { zone })}
          </CardDescription>
        </div>
        {isAllowed && (
          <Button
            className="w-full sm:w-auto"
            onClick={() => setEditing("new")}
          >
            {t("organization:guardrails.budget.create")}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!isAllowed && plan && (
          <>
            <LockedFeature plan={plan} feature="guardrails" />
            {(list.data?.policies.length ?? 0) > 0 && (
              <p className="text-muted-foreground text-sm">
                {t("organization:guardrails.lockedHint")}
              </p>
            )}
          </>
        )}
        {list.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {t("organization:guardrails.unavailable")}
          </p>
        ) : !list.data || list.data.policies.length === 0 ? (
          isAllowed &&
          list.data && (
            <p className="text-muted-foreground text-sm">
              {t("organization:guardrails.budget.empty")}
            </p>
          )
        ) : (
          <ul className="space-y-3">
            {list.data.policies.map((policy) => (
              <PolicyItem
                key={policy.id}
                organizationId={organizationId}
                workspaceId={workspaceId}
                policy={policy}
                summary={t("organization:guardrails.budget.summary", {
                  limit: formatMicroSar(policy.limitMicroSar, i18n.language),
                  interval: t(
                    `organization:guardrails.budget.interval.${policy.resetInterval}`,
                  ),
                })}
                texts="organization:guardrails.budget"
                mutations={budgetPolicies.mutations}
                subjects={subjects}
                canChange={isAllowed}
                onEdit={() => setEditing(policy)}
                onChanged={refresh}
              />
            ))}
          </ul>
        )}
      </CardContent>
      <Modal
        open={editing !== null}
        drawer={{ onOpenChange: (isOpen) => !isOpen && setEditing(null) }}
        dialog={{ onOpenChange: (isOpen) => !isOpen && setEditing(null) }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              {editing === "new"
                ? t("organization:guardrails.budget.create")
                : t("organization:guardrails.budget.edit")}
            </ModalTitle>
            <ModalDescription>
              {t("organization:guardrails.budget.form.description")}
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            {editing !== null && (
              <BudgetForm
                initial={editing === "new" ? undefined : editing}
                onSubmit={handleSave}
              />
            )}
          </ModalBody>
          <ModalFooter>
            <ModalClose
              render={
                <Button variant="outline" type="button">
                  {t("cancel")}
                </Button>
              }
            />
            <Button type="submit" form={FORM_ID} disabled={isSaving}>
              {isSaving ? <Spinner /> : t("save")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Card>
  );
};

interface BudgetFormProps {
  readonly initial?: BudgetPolicyFields;
  readonly onSubmit: (values: BudgetPolicyFields) => Promise<unknown>;
}

/** A budget policy's name, its limit in SAR and the period it starts again in. */
const BudgetForm = ({ initial, onSubmit }: BudgetFormProps) => {
  const { t } = useTranslation("organization");
  const [name, setName] = useState(initial?.name ?? "");
  const [limit, setLimit] = useState(
    initial ? String(initial.limitMicroSar / MICRO_SAR) : "",
  );
  const [interval, setInterval] = useState(initial?.resetInterval ?? "monthly");
  const intervals = BUDGET_POLICY_RESET_INTERVALS.map((value) => ({
    value,
    label: t(`guardrails.budget.interval.${value}`),
  }));

  return (
    <form
      id={FORM_ID}
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit({
          name: name.trim(),
          // whole halalas, as the API requires
          limitMicroSar: Math.round(Number(limit) * 100) * MICRO_SAR_PER_HALALA,
          resetInterval: interval,
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${FORM_ID}-name`}>
          {t("guardrails.form.name")}
        </FieldLabel>
        <Input
          id={`${FORM_ID}-name`}
          autoComplete="off"
          required
          maxLength={MAX_BUDGET_POLICY_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${FORM_ID}-limit`}>
          {t("guardrails.budget.form.limit")}
        </FieldLabel>
        <Input
          id={`${FORM_ID}-limit`}
          type="number"
          inputMode="decimal"
          required
          min={0}
          max={MAX_BUDGET_POLICY_MICRO_SAR / MICRO_SAR}
          step={0.01}
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
        />
        <FieldDescription>
          {t("guardrails.budget.form.limitHint")}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${FORM_ID}-interval`}>
          {t("guardrails.budget.form.interval")}
        </FieldLabel>
        <Select
          items={intervals}
          value={interval}
          onValueChange={(value) => value && setInterval(value)}
        >
          <SelectTrigger id={`${FORM_ID}-interval`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {intervals.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </form>
  );
};
