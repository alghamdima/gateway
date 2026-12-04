"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { handle } from "@workspace/api/utils";
import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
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
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { authClient } from "~/lib/auth/client";
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardTitle,
  SettingsCardDescription,
  SettingsCardFooter,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatMicroSar } from "~/modules/keys/money";
import { organization } from "~/modules/organization/lib/api";

import { useActiveOrganization } from "../hooks/use-active-organization";

export const DeleteOrganization = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  const { activeMember } = useActiveOrganization();

  const { data: activeOrganization } = useQuery(
    organization.queries.get({ id: organizationId }),
  );

  const hasDeletePermission = authClient.organization.checkRolePermission({
    permissions: {
      organization: ["delete"],
    },
    role: activeMember?.role ?? MemberRole.MEMBER,
  });

  if (!activeOrganization) {
    return null;
  }

  return (
    <SettingsCard variant="destructive" disabled={!hasDeletePermission}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("delete.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("delete.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardFooter>
        {hasDeletePermission ? (
          <ConfirmModal
            organizationId={activeOrganization.id}
            render={
              <Button size="sm" className="ml-auto" variant="destructive">
                {t("delete.cta")}
              </Button>
            }
          />
        ) : (
          t("delete.blocker.missingPermission")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
};

const ConfirmModal = ({
  render,
  organizationId,
}: {
  render: React.ReactElement;
  organizationId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const router = useRouter();
  // the credit left goes with the organization (ADR 0020): say how much
  const credit = useQuery({
    queryKey: ["credits", organizationId, "balance"],
    queryFn: () =>
      handle(api.credits[":organizationId"].$get)({
        param: { organizationId },
      }),
  });
  // no deletion before the warning could be shown: the button waits for this to have loaded
  const creditLeft = credit.data?.balance ?? 0;

  const deleteOrganization = useMutation({
    ...organization.mutations.delete,
    onSuccess: () => {
      toast.add({ title: t("delete.success"), type: "success" });
      router.replace(pathsConfig.dashboard.user.index);
    },
  });

  const handleDelete = () => {
    deleteOrganization.mutate({ organizationId });
  };

  return (
    <Modal>
      <ModalTrigger render={render} />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{t("delete.title")}</ModalTitle>
          <ModalDescription className="whitespace-pre-line">
            {t("delete.disclaimer")}
          </ModalDescription>
        </ModalHeader>
        {creditLeft > 0 && (
          <ModalBody>
            <Alert variant="destructive">
              <Icons.AlertTriangle />
              <AlertTitle>
                {t("organization:delete.credit.title", {
                  amount: formatMicroSar(creditLeft, i18n.language),
                })}
              </AlertTitle>
              <AlertDescription>
                {t("organization:delete.credit.description")}
              </AlertDescription>
            </Alert>
          </ModalBody>
        )}
        {credit.isError && (
          <ModalBody>
            <Alert variant="destructive">
              <Icons.AlertTriangle />
              <AlertDescription>
                {t("common:error.creditNotRead")}
              </AlertDescription>
            </Alert>
          </ModalBody>
        )}
        <ModalFooter>
          <ModalClose
            render={<Button variant="outline">{t("cancel")}</Button>}
          />
          <Button
            onClick={handleDelete}
            variant="destructive"
            disabled={deleteOrganization.isPending || !credit.isSuccess}
          >
            {deleteOrganization.isPending ? <Spinner /> : t("common:delete")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
