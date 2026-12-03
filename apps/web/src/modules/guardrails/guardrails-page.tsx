"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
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
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { BudgetPolicies } from "~/modules/guardrails/budget-policies";
import { accessPolicies } from "~/modules/guardrails/lib/api";
import { PolicyForm } from "~/modules/guardrails/policy-form";
import {
  KEY,
  MEMBER,
  PolicyItem,
  WORKSPACE,
} from "~/modules/guardrails/policy-item";
import { keys } from "~/modules/keys/lib/api";
import { LockedFeature } from "~/modules/plans/locked-feature";
import { usePlan } from "~/modules/plans/use-plan";
import { workspaces } from "~/modules/workspaces/lib/api";
import { useCanManageWorkspaces } from "~/modules/workspaces/workspaces-page";

import type {
  AccessPolicy,
  AccessPolicyFields,
} from "~/modules/guardrails/lib/api";
import type { SubjectOption } from "~/modules/guardrails/policy-item";

interface GuardrailsPageProps {
  readonly organizationId: string;
  readonly organizationSlug: string;
  readonly workspaceId: string;
}

/**
 * A workspace's guardrails (docs/platform/plans/governance-and-broadcast.md,
 * stages 1 and 2): its budget policies, and its access policies, each a list
 * of models and of providers, and who each is on. The owner and admins manage
 * them.
 */
export const GuardrailsPage = ({
  organizationId,
  organizationSlug,
  workspaceId,
}: GuardrailsPageProps) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const canManage = useCanManageWorkspaces();
  const scope = { organizationId, workspaceId };
  const detail = useQuery(
    workspaces.queries.detail(organizationId, workspaceId),
  );
  const list = useQuery({
    ...accessPolicies.queries.list(scope),
    enabled: canManage,
  });
  const keyList = useQuery({
    ...keys.queries.list(organizationId),
    enabled: canManage,
  });
  /** The policy being edited, "new" for one being made, or nothing open. */
  const [editing, setEditing] = useState<AccessPolicy | "new" | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: accessPolicies.queries.list(scope).queryKey,
    });
  // a change the gateway did not take is saved all the same: show it, with the notice
  const create = useMutation({
    ...accessPolicies.mutations.create,
    onSettled: refresh,
  });
  const update = useMutation({
    ...accessPolicies.mutations.update,
    onSettled: refresh,
  });
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  // a plan without guardrails keeps the policies it applied: they are taken off or deleted, not
  // made, changed or applied
  const { plan, allows } = usePlan(organizationId);
  const isAllowed = allows("guardrails");

  if (detail.isPending || (canManage && list.isPending)) {
    return <Skeleton className="h-64 w-full" />;
  }
  if (!detail.data) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("organization:workspaces.notFound")}
      </p>
    );
  }
  const workspace = detail.data;

  const subjects: SubjectOption[] = [
    { value: WORKSPACE, label: t("organization:guardrails.subject.workspace") },
    ...workspace.members.map((member) => ({
      value: `${MEMBER}${member.userId}`,
      label: t("organization:guardrails.subject.member", { name: member.name }),
    })),
    ...(keyList.data ?? [])
      .filter((key) => key.workspaceId === workspaceId)
      .map((key) => ({
        value: `${KEY}${key.id}`,
        label: t("organization:guardrails.subject.key", { name: key.name }),
      })),
  ];

  const handleSave = async (values: AccessPolicyFields) => {
    await (editing === "new" || editing === null
      ? create.mutateAsync({ ...scope, ...values })
      : update.mutateAsync({ ...scope, policyId: editing.id, ...values }));
    setEditing(null);
    toast.add({ title: t("organization:guardrails.saved"), type: "success" });
  };

  return (
    <div className="w-full space-y-6">
      <div className="space-y-1">
        <TurboLink
          href={paths.workspace(workspaceId)}
          className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline"
        >
          <Icons.ChevronLeft className="size-4 rtl:rotate-180" />
          {workspace.name}
        </TurboLink>
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("organization:guardrails.title")}
        </h1>
        <p className="text-muted-foreground text-sm">
          {t("organization:guardrails.description")}
        </p>
      </div>
      {canManage && (
        <BudgetPolicies
          organizationId={organizationId}
          workspaceId={workspaceId}
          subjects={subjects}
        />
      )}
      {!canManage ? (
        <p className="text-muted-foreground text-sm">
          {t("organization:guardrails.readOnly")}
        </p>
      ) : !list.data ? (
        <p role="alert" className="text-destructive text-sm">
          {t("organization:guardrails.unavailable")}
        </p>
      ) : (
        <Card>
          <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1.5">
              <CardTitle>{t("organization:guardrails.access.title")}</CardTitle>
              <CardDescription>
                {t("organization:guardrails.access.description")}
              </CardDescription>
            </div>
            {isAllowed && (
              <Button
                className="w-full sm:w-auto"
                onClick={() => setEditing("new")}
              >
                {t("organization:guardrails.create")}
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {!isAllowed && plan && (
              <>
                <LockedFeature plan={plan} feature="guardrails" />
                {list.data.policies.length > 0 && (
                  <p className="text-muted-foreground text-sm">
                    {t("organization:guardrails.lockedHint")}
                  </p>
                )}
              </>
            )}
            {!list.data.isApplied && (
              <p role="alert" className="text-destructive text-sm">
                {t("organization:guardrails.notApplied")}
              </p>
            )}
            {list.data.policies.length === 0 ? (
              isAllowed && (
                <p className="text-muted-foreground text-sm">
                  {t("organization:guardrails.empty")}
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
                    summary={`${
                      policy.allowedModels
                        ? t("organization:guardrails.models", {
                            count: policy.allowedModels.length,
                          })
                        : t("organization:guardrails.allModels")
                    } · ${
                      policy.allowedProviders
                        ? t("organization:guardrails.providers", {
                            count: policy.allowedProviders.length,
                          })
                        : t("organization:guardrails.allProviders")
                    }`}
                    texts="organization:guardrails"
                    mutations={accessPolicies.mutations}
                    subjects={subjects}
                    canChange={isAllowed}
                    onEdit={() => setEditing(policy)}
                    onChanged={refresh}
                  />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
      <Modal
        open={editing !== null}
        drawer={{ onOpenChange: (isOpen) => !isOpen && setEditing(null) }}
        dialog={{ onOpenChange: (isOpen) => !isOpen && setEditing(null) }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              {editing === "new"
                ? t("organization:guardrails.create")
                : t("organization:guardrails.edit")}
            </ModalTitle>
            <ModalDescription>
              {t("organization:guardrails.form.description")}
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            {editing !== null && (
              <PolicyForm
                id="access-policy-form"
                organizationId={organizationId}
                workspaceId={workspaceId}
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
            <Button
              type="submit"
              form="access-policy-form"
              disabled={create.isPending || update.isPending}
            >
              {create.isPending || update.isPending ? <Spinner /> : t("save")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
};
