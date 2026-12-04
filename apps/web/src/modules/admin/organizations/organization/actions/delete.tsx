import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Modal,
  ModalBody,
  ModalTrigger,
  ModalContent,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalFooter,
  ModalClose,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { admin } from "~/modules/admin/lib/api";
import { formatMicroSar } from "~/modules/keys/money";

interface DeleteProps {
  readonly id: string;
}

export const Delete = ({ id }: DeleteProps) => {
  const { t } = useTranslation("common");

  const [mutation] = useMutationState({
    filters: {
      mutationKey: admin.mutations.organizations.delete.mutationKey,
    },
    select: (mutation) => ({
      status: mutation.state.status,
      variables: mutation.state.variables as { id: string },
    }),
  });

  const isPending =
    mutation?.status === "pending" && mutation.variables.id === id;

  return (
    <ConfirmModal
      organizationId={id}
      render={
        <Button variant="destructive" disabled={isPending}>
          {isPending ? <Spinner /> : <Icons.Trash />}
          {t("delete")}
        </Button>
      }
    />
  );
};

const ConfirmModal = ({
  render,
  organizationId,
}: {
  render: React.ReactElement;
  organizationId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const router = useRouter();

  const { data: organization } = useQuery(
    admin.queries.organizations.get({ id: organizationId }),
  );
  // the credit left goes with the organization (ADR 0020): say how much
  const credit = useQuery({
    queryKey: ["admin", "organizations", organizationId, "credits"],
    queryFn: () =>
      handle(api.admin.organizations[":id"].credits.$get)({
        param: { id: organizationId },
      }),
  });
  // no deletion before the warning could be shown: the button waits for this to have loaded
  const creditLeft = credit.data?.balance ?? 0;

  const deleteOrganization = useMutation({
    ...admin.mutations.organizations.delete,
    onSuccess: () => {
      toast.add({
        title: t("organizations.organization.delete.success"),
        type: "success",
      });
      router.back();
    },
  });

  const handleDelete = () => {
    deleteOrganization.mutate({ id: organizationId });
  };

  const isPending =
    deleteOrganization.isPending &&
    deleteOrganization.variables.id === organizationId;

  return (
    <Modal>
      <ModalTrigger render={render} />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("organizations.organization.delete.title", {
              name: organization?.name,
            })}
          </ModalTitle>
          <ModalDescription className="whitespace-pre-line">
            {t("organizations.organization.delete.disclaimer")}
          </ModalDescription>
        </ModalHeader>
        {creditLeft > 0 && (
          <ModalBody>
            <Alert variant="destructive">
              <Icons.AlertTriangle />
              <AlertTitle>
                {t("organizations.organization.delete.credit.title", {
                  amount: formatMicroSar(creditLeft, i18n.language),
                })}
              </AlertTitle>
              <AlertDescription>
                {t("organizations.organization.delete.credit.description")}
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
            render={
              <Button variant="outline" type="button">
                {t("cancel")}
              </Button>
            }
          />
          <Button
            onClick={handleDelete}
            variant="destructive"
            disabled={isPending || !credit.isSuccess}
          >
            {isPending ? <Spinner /> : t("delete")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
