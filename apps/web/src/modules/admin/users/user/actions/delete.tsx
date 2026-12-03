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
      mutationKey: admin.mutations.users.delete.mutationKey,
    },
    select: (mutation) => ({
      status: mutation.state.status,
      variables: mutation.state.variables as { userId: string },
    }),
  });

  const isPending =
    mutation?.status === "pending" && mutation.variables.userId === id;

  return (
    <ConfirmModal
      userId={id}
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
  userId,
}: {
  render: React.ReactElement;
  userId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const router = useRouter();

  const { data: user } = useQuery(admin.queries.users.get({ id: userId }));
  // the personal account's credit goes with the user (ADR 0020): say how much
  const credit = useQuery({
    queryKey: ["admin", "users", userId, "personal-credit"],
    queryFn: () =>
      handle(api.admin.users[":id"]["personal-credit"].$get)({
        param: { id: userId },
      }),
  });
  // no deletion before the warning could be shown: the button waits for this to have loaded
  const creditLeft = credit.data?.balance ?? 0;

  const deleteUser = useMutation({
    ...admin.mutations.users.delete,
    onSuccess: () => {
      toast.add({ title: t("users.user.delete.success"), type: "success" });
      router.back();
    },
  });

  const handleDelete = () => {
    deleteUser.mutate({ userId });
  };

  const isPending =
    deleteUser.isPending && deleteUser.variables.userId === userId;

  return (
    <Modal>
      <ModalTrigger render={render} />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("users.user.delete.title", { name: user?.name })}
          </ModalTitle>
          <ModalDescription className="whitespace-pre-line">
            {t("users.user.delete.disclaimer")}
          </ModalDescription>
        </ModalHeader>
        {creditLeft > 0 && (
          <ModalBody>
            <Alert variant="destructive">
              <Icons.AlertTriangle />
              <AlertTitle>
                {t("users.user.delete.credit.title", {
                  amount: formatMicroSar(creditLeft, i18n.language),
                })}
              </AlertTitle>
              <AlertDescription>
                {t("users.user.delete.credit.description")}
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
            disabled={isPending || !credit.isSuccess}
          >
            {isPending ? <Spinner /> : t("delete")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
