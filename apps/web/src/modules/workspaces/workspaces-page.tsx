"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { toMemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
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
import { TurboLink } from "~/modules/common/turbo-link";
import { formatMicroSar } from "~/modules/keys/money";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { LockedFeature } from "~/modules/plans/locked-feature";
import { usePlan } from "~/modules/plans/use-plan";
import { workspaces } from "~/modules/workspaces/lib/api";
import { WorkspaceForm } from "~/modules/workspaces/workspace-form";

import type { WorkspaceFields } from "~/modules/workspaces/lib/api";

interface WorkspacesPageProps {
  readonly organizationId: string;
  readonly organizationSlug: string;
}

/** Whether the viewer is the owner or an admin, who manage workspaces; the API checks the same. */
export const useCanManageWorkspaces = () => {
  const { activeMember } = useActiveOrganization();
  return authClient.organization.checkRolePermission({
    permissions: { workspace: ["create"] },
    role: toMemberRole(activeMember?.role),
  });
};

/**
 * The organization's workspaces (SPEC B2, ORG-14): groups of keys with their
 * own members and budgets. Admins see and make every one; a member sees the
 * ones they belong to.
 */
export const WorkspacesPage = ({
  organizationId,
  organizationSlug,
}: WorkspacesPageProps) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const list = useQuery(workspaces.queries.list(organizationId));
  const canManage = useCanManageWorkspaces();
  const { plan, allows } = usePlan(organizationId);
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const [isCreating, setIsCreating] = useState(false);

  const create = useMutation({
    ...workspaces.mutations.create,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: workspaces.queries.list(organizationId).queryKey,
      }),
  });

  const handleCreate = async (values: WorkspaceFields) => {
    await create.mutateAsync({ organizationId, ...values });
    setIsCreating(false);
    toast.add({
      title: t("organization:workspaces.create.success"),
      type: "success",
    });
  };

  return (
    <Card className="w-full">
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>{t("organization:workspaces.title")}</CardTitle>
          <CardDescription>
            {t("organization:workspaces.description")}
          </CardDescription>
        </div>
        {canManage && allows("workspaces") && (
          <Button onClick={() => setIsCreating(true)}>
            <Icons.Plus className="size-4" />
            {t("organization:workspaces.create.cta")}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {canManage && plan && !allows("workspaces") && (
          <LockedFeature plan={plan} feature="workspaces" />
        )}
        {list.isPending && <Skeleton className="h-32 w-full" />}
        {list.data && list.data.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("organization:workspaces.list.empty")}
          </p>
        )}
        {list.data && list.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("organization:workspaces.list.name")}</TableHead>
                <TableHead className="text-right">
                  {t("organization:workspaces.list.members")}
                </TableHead>
                <TableHead className="text-right">
                  {t("organization:workspaces.list.keys")}
                </TableHead>
                <TableHead>
                  {t("organization:workspaces.list.budgets")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <TurboLink
                        href={paths.workspace(row.id)}
                        className="font-medium hover:underline"
                      >
                        {row.name}
                      </TurboLink>
                      {row.isDefault && (
                        <Badge variant="outline">
                          {t("organization:workspaces.default")}
                        </Badge>
                      )}
                    </div>
                    {row.description && (
                      <div className="text-muted-foreground line-clamp-1 text-xs">
                        {row.description}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.members}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.keys}
                  </TableCell>
                  <TableCell>
                    {row.budgets.length === 0 ? (
                      <span className="text-muted-foreground">
                        {t("organization:workspaces.list.noBudget")}
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {row.budgets.map((budget) => (
                          <Badge key={budget.window} variant="outline">
                            {formatMicroSar(
                              budget.limitMicroSar,
                              i18n.language,
                            )}{" "}
                            ·{" "}
                            {t(
                              `organization:workspaces.budgets.window.${budget.window}`,
                            )}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Modal
        open={isCreating}
        drawer={{ onOpenChange: setIsCreating }}
        dialog={{ onOpenChange: setIsCreating }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>{t("organization:workspaces.create.title")}</ModalTitle>
            <ModalDescription>
              {t("organization:workspaces.create.description")}
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <WorkspaceForm id="workspace-create-form" onSubmit={handleCreate} />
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
              form="workspace-create-form"
              disabled={create.isPending}
            >
              {t("organization:workspaces.create.cta")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Card>
  );
};
