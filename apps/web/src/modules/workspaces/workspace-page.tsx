"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { WORKSPACE_BUDGET_WINDOWS } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { MICRO_SAR_PER_HALALA } from "@workspace/shared/utils";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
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
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useTimeZoneName } from "~/modules/common/time-zone";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatMicroSar, MICRO_SAR } from "~/modules/keys/money";
import { LockedFeature } from "~/modules/plans/locked-feature";
import { usePlan } from "~/modules/plans/use-plan";
import { workspaces } from "~/modules/workspaces/lib/api";
import { WorkspaceForm } from "~/modules/workspaces/workspace-form";
import { useCanManageWorkspaces } from "~/modules/workspaces/workspaces-page";

import type {
  WorkspaceDetail,
  WorkspaceFields,
} from "~/modules/workspaces/lib/api";

interface WorkspacePageProps {
  readonly organizationId: string;
  readonly organizationSlug: string;
  readonly workspaceId: string;
}

type BudgetWindow = (typeof WORKSPACE_BUDGET_WINDOWS)[number];

/**
 * One workspace (SPEC B2, ORG-14): its members, its budgets, and for the
 * owner and admins its settings, its history and deleting it.
 */
export const WorkspacePage = ({
  organizationId,
  organizationSlug,
  workspaceId,
}: WorkspacePageProps) => {
  const { t } = useTranslation(["common", "organization"]);
  const detail = useQuery(
    workspaces.queries.detail(organizationId, workspaceId),
  );
  const canManage = useCanManageWorkspaces();
  const paths = pathsConfig.dashboard.organization(organizationSlug);

  if (detail.isPending) {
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
  const props = { organizationId, workspace, canManage };

  return (
    <div className="w-full space-y-6">
      <div className="space-y-1">
        <TurboLink
          href={paths.workspaces}
          className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline"
        >
          <Icons.ChevronLeft className="size-4 rtl:rotate-180" />
          {t("organization:workspaces.title")}
        </TurboLink>
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold">{workspace.name}</h1>
          {workspace.isDefault && (
            <Badge variant="outline">
              {t("organization:workspaces.default")}
            </Badge>
          )}
        </div>
        {workspace.description && (
          <p className="text-muted-foreground text-sm">
            {workspace.description}
          </p>
        )}
        <p className="text-muted-foreground text-sm">
          {t("organization:workspaces.keyCount", { count: workspace.keys })}
        </p>
      </div>
      <BudgetsCard {...props} />
      {canManage && (
        <Card>
          <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1.5">
              <CardTitle>{t("organization:guardrails.title")}</CardTitle>
              <CardDescription>
                {t("organization:guardrails.description")}
              </CardDescription>
            </div>
            <TurboLink
              href={paths.guardrails(workspace.id)}
              className={buttonVariants({
                variant: "outline",
                className: "w-full sm:w-auto",
              })}
            >
              {t("organization:guardrails.open")}
            </TurboLink>
          </CardHeader>
        </Card>
      )}
      <MembersCard {...props} />
      {canManage && (
        <>
          <SettingsCard {...props} />
          <HistoryCard workspace={workspace} />
          {!workspace.isDefault && (
            <DeleteCard {...props} organizationSlug={organizationSlug} />
          )}
        </>
      )}
    </div>
  );
};

interface SectionProps {
  readonly organizationId: string;
  readonly workspace: WorkspaceDetail;
  readonly canManage: boolean;
}

/** Refetches the workspace and the list after a change. */
const useRefresh = (organizationId: string) => {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: workspaces.queries.list(organizationId).queryKey,
    });
};

/** One budget per window; every one must hold (the credits plugin refuses past any). */
const BudgetsCard = ({
  organizationId,
  workspace,
  canManage,
}: SectionProps) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const zoneName = useTimeZoneName();
  const refresh = useRefresh(organizationId);
  const set = useMutation({
    ...workspaces.mutations.setBudget,
    onSuccess: refresh,
  });
  const remove = useMutation({
    ...workspaces.mutations.removeBudget,
    onSuccess: refresh,
  });
  const [drafts, setDrafts] = useState<Partial<Record<BudgetWindow, string>>>(
    {},
  );
  // a plan without budgets keeps the ones set before; they can be removed, not set
  const { plan, allows } = usePlan(organizationId);
  const canSet = canManage && allows("workspaceBudgets");

  const handleSave = async (window: BudgetWindow) => {
    const sar = Number(drafts[window]);
    if (!Number.isFinite(sar) || sar <= 0) {
      toast.add({
        title: t("organization:workspaces.budgets.invalid"),
        type: "error",
      });
      return;
    }
    await set.mutateAsync({
      organizationId,
      workspaceId: workspace.id,
      window,
      // whole halalas, as the API requires
      limitMicroSar: Math.round(sar * 100) * MICRO_SAR_PER_HALALA,
    });
    setDrafts((current) => ({ ...current, [window]: undefined }));
    toast.add({
      title: t("organization:workspaces.budgets.saved"),
      type: "success",
    });
  };

  const handleRemove = async (window: BudgetWindow) => {
    await remove.mutateAsync({
      organizationId,
      workspaceId: workspace.id,
      window,
    });
    toast.add({
      title: t("organization:workspaces.budgets.removed"),
      type: "success",
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("organization:workspaces.budgets.title")}</CardTitle>
        <CardDescription>
          {t("organization:workspaces.budgets.description", { zone: zoneName })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {canManage && plan && !allows("workspaceBudgets") && (
          <LockedFeature plan={plan} feature="workspaceBudgets" />
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                {t("organization:workspaces.budgets.windowLabel")}
              </TableHead>
              <TableHead>
                {t("organization:workspaces.budgets.limit")}
              </TableHead>
              {canManage && <TableHead className="w-0" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {WORKSPACE_BUDGET_WINDOWS.map((window) => {
              const budget = workspace.budgets.find(
                (item) => item.window === window,
              );
              return (
                <TableRow key={window}>
                  <TableCell>
                    {t(`organization:workspaces.budgets.window.${window}`)}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {canSet ? (
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0.01}
                        step={0.01}
                        className="max-w-40 min-w-28"
                        aria-label={t(
                          `organization:workspaces.budgets.window.${window}`,
                        )}
                        placeholder={t("organization:workspaces.budgets.none")}
                        value={
                          drafts[window] ??
                          (budget
                            ? String(budget.limitMicroSar / MICRO_SAR)
                            : "")
                        }
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [window]: event.target.value,
                          }))
                        }
                      />
                    ) : budget ? (
                      formatMicroSar(budget.limitMicroSar, i18n.language)
                    ) : (
                      <span className="text-muted-foreground">
                        {t("organization:workspaces.budgets.none")}
                      </span>
                    )}
                  </TableCell>
                  {canManage && (
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {canSet && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={
                              set.isPending ||
                              drafts[window] === undefined ||
                              drafts[window] === ""
                            }
                            onClick={() => void handleSave(window)}
                          >
                            {t("save")}
                          </Button>
                        )}
                        {budget && (
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={t(
                              "organization:workspaces.budgets.remove",
                            )}
                            disabled={remove.isPending}
                            onClick={() => void handleRemove(window)}
                          >
                            <Icons.Trash className="size-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
};

/** Who may use the workspace. Every member of the organization is in Default. */
const MembersCard = ({
  organizationId,
  workspace,
  canManage,
}: SectionProps) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const refresh = useRefresh(organizationId);
  const add = useMutation({
    ...workspaces.mutations.addMember,
    onSuccess: refresh,
  });
  const remove = useMutation({
    ...workspaces.mutations.removeMember,
    onSuccess: refresh,
  });
  const [picked, setPicked] = useState<string | null>(null);

  // the organization's members, to add from: only the owner and admins add
  const organizationMembers = useQuery({
    queryKey: ["workspaces", organizationId, "organization-members"],
    enabled: canManage,
    queryFn: async () =>
      (
        await authClient.organization.listMembers({
          query: { organizationId, limit: 500 },
          fetchOptions: { throw: true },
        })
      ).members,
  });
  const inWorkspace = new Set(workspace.members.map((member) => member.userId));
  const candidates = (organizationMembers.data ?? [])
    .filter((member) => !inWorkspace.has(member.userId))
    .map((member) => ({
      value: member.userId,
      label: `${member.user.name} (${member.user.email})`,
    }));

  const handleAdd = async () => {
    if (!picked) return;
    await add.mutateAsync({
      organizationId,
      workspaceId: workspace.id,
      userId: picked,
    });
    setPicked(null);
    toast.add({
      title: t("organization:workspaces.members.added"),
      type: "success",
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("organization:workspaces.members.title")}</CardTitle>
        <CardDescription>
          {workspace.isDefault
            ? t("organization:workspaces.members.defaultDescription")
            : t("organization:workspaces.members.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {canManage && !workspace.isDefault && (
          <div className="flex max-w-xl gap-2">
            <Select
              items={candidates}
              value={picked}
              onValueChange={(value) => setPicked(value)}
            >
              <SelectTrigger
                className="w-full"
                aria-label={t("organization:workspaces.members.pick")}
              >
                <SelectValue
                  placeholder={t("organization:workspaces.members.pick")}
                />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              disabled={!picked || add.isPending}
              onClick={() => void handleAdd()}
            >
              {t("organization:workspaces.members.add")}
            </Button>
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("organization:workspaces.members.name")}</TableHead>
              <TableHead>
                {t("organization:workspaces.members.addedAt")}
              </TableHead>
              {canManage && !workspace.isDefault && (
                <TableHead className="w-0" />
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {workspace.members.map((member) => (
              <TableRow key={member.userId}>
                <TableCell>
                  <div className="font-medium">{member.name}</div>
                  <div className="text-muted-foreground text-xs">
                    {member.email}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {new Date(member.addedAt).toLocaleDateString(i18n.language, {
                    dateStyle: "medium",
                  })}
                </TableCell>
                {canManage && !workspace.isDefault && (
                  <TableCell>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("organization:workspaces.members.remove")}
                      disabled={remove.isPending}
                      onClick={() =>
                        void remove.mutateAsync({
                          organizationId,
                          workspaceId: workspace.id,
                          userId: member.userId,
                        })
                      }
                    >
                      <Icons.Trash className="size-4" />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
};

const SettingsCard = ({ organizationId, workspace }: SectionProps) => {
  const { t } = useTranslation(["common", "organization"]);
  const refresh = useRefresh(organizationId);
  const update = useMutation({
    ...workspaces.mutations.update,
    onSuccess: refresh,
  });

  const handleSave = async (values: WorkspaceFields) => {
    await update.mutateAsync({
      organizationId,
      workspaceId: workspace.id,
      ...values,
    });
    toast.add({
      title: t("organization:workspaces.settings.saved"),
      type: "success",
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("organization:workspaces.settings.title")}</CardTitle>
      </CardHeader>
      <CardContent className="max-w-xl">
        <WorkspaceForm
          id="workspace-settings-form"
          initial={{
            name: workspace.name,
            slug: workspace.slug,
            description: workspace.description,
          }}
          onSubmit={handleSave}
          submitLabel={t("save")}
        />
      </CardContent>
    </Card>
  );
};

/** Who changed what, newest first (every change is kept: SPEC rule on audited values). */
const HistoryCard = ({
  workspace,
}: {
  readonly workspace: WorkspaceDetail;
}) => {
  const { t, i18n } = useTranslation("organization");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("workspaces.history.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        {workspace.changes.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("workspaces.history.empty")}
          </p>
        ) : (
          <ul className="space-y-2 text-sm">
            {workspace.changes.map((change) => (
              <li key={change.id} className="flex flex-wrap gap-x-2">
                <span className="font-medium">
                  {t(`workspaces.history.kind.${change.kind}`)}
                </span>
                <span className="text-muted-foreground">
                  {change.changedByName ?? t("workspaces.history.system")} ·{" "}
                  {new Date(change.changedAt).toLocaleString(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
};

/** Only an empty workspace can go: its keys are moved out first. */
const DeleteCard = ({
  organizationId,
  organizationSlug,
  workspace,
}: SectionProps & { readonly organizationSlug: string }) => {
  const { t } = useTranslation(["common", "organization"]);
  const router = useRouter();
  const refresh = useRefresh(organizationId);
  const [isConfirming, setIsConfirming] = useState(false);
  const remove = useMutation({ ...workspaces.mutations.delete });

  const handleDelete = async () => {
    await remove.mutateAsync({ organizationId, workspaceId: workspace.id });
    await refresh();
    toast.add({
      title: t("organization:workspaces.delete.success"),
      type: "success",
    });
    router.push(
      pathsConfig.dashboard.organization(organizationSlug).workspaces,
    );
  };

  return (
    <Card className="border-destructive/50">
      <CardHeader>
        <CardTitle>{t("organization:workspaces.delete.title")}</CardTitle>
        <CardDescription>
          {workspace.keys > 0
            ? t("organization:workspaces.delete.hasKeys", {
                count: workspace.keys,
              })
            : t("organization:workspaces.delete.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button
          variant="destructive"
          disabled={workspace.keys > 0}
          onClick={() => setIsConfirming(true)}
        >
          {t("organization:workspaces.delete.cta")}
        </Button>
      </CardContent>
      <Modal
        open={isConfirming}
        drawer={{ onOpenChange: setIsConfirming }}
        dialog={{ onOpenChange: setIsConfirming }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>{t("organization:workspaces.delete.title")}</ModalTitle>
            <ModalDescription>
              {t("organization:workspaces.delete.confirm", {
                name: workspace.name,
              })}
            </ModalDescription>
          </ModalHeader>
          <ModalFooter>
            <ModalClose
              render={
                <Button variant="outline" type="button">
                  {t("cancel")}
                </Button>
              }
            />
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => void handleDelete()}
            >
              {remove.isPending ? (
                <Spinner />
              ) : (
                t("organization:workspaces.delete.cta")
              )}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Card>
  );
};
