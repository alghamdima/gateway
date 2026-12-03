"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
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
import { authClient } from "~/lib/auth/client";
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardTitle,
  SettingsCardDescription,
  SettingsCardFooter,
} from "~/modules/common/layout/dashboard/settings-card";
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
  const { t } = useTranslation(["common", "organization"]);
  const router = useRouter();
  // why the deletion was refused (credit left, requests in progress), in the server's words
  const [refusal, setRefusal] = useState<string>();

  const deleteOrganization = useMutation({
    ...organization.mutations.delete,
    onError: (error) => setRefusal(refusalOf(error)),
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
        {refusal && (
          <ModalBody>
            <Alert variant="destructive">
              <Icons.AlertTriangle />
              <AlertDescription>{refusal}</AlertDescription>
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
            disabled={deleteOrganization.isPending}
          >
            {deleteOrganization.isPending ? <Spinner /> : t("common:delete")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

/** The reason the server gave: Better Auth's client keeps the answer's body on the error. */
const refusalOf = (error: Error) => {
  const body: unknown = "error" in error ? error.error : undefined;
  return body instanceof Object &&
    "message" in body &&
    typeof body.message === "string"
    ? body.message
    : error.message;
};
