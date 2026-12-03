import { useMutation, useQueryClient } from "@tanstack/react-query";
import React, { useState } from "react";

import { SocialProvider } from "@workspace/auth";
import { isKey, useTranslation } from "@workspace/i18n";
import { capitalize } from "@workspace/shared/utils";
import { Button } from "@workspace/ui-web/button";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
import { SetPasswordModal } from "~/modules/admin/users/user/accounts/set-password";
import { SocialIcons } from "~/modules/auth/form/social-providers";
import { usePlatformTimeZone } from "~/modules/common/time-zone";

import type { ColumnDef } from "@tanstack/react-table";
import type { GetUserAccountsResponse } from "@workspace/api/schema";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

const useSetPasswordAction = (userId: string) => {
  const { t } = useTranslation("auth");
  const [open, setOpen] = useState(false);

  const Trigger = () => {
    return (
      <DropdownMenuItem closeOnClick={false} onClick={() => setOpen(true)}>
        {t("account.password.update.cta")}
      </DropdownMenuItem>
    );
  };

  const Modal = () => {
    return <SetPasswordModal id={userId} open={open} onOpenChange={setOpen} />;
  };

  return { Trigger, Modal };
};

export const AccountActions = ({
  account,
}: {
  account: GetUserAccountsResponse["data"][number];
}) => {
  const { t } = useTranslation(["common", "auth", "admin"]);
  const queryClient = useQueryClient();

  const SetPassword = useSetPasswordAction(account.userId);
  const canSetPassword = useStaffPermission({ user: ["set-password"] });
  const canDeleteAccount = useStaffPermission({ user: ["update"] });

  const deleteAccount = useMutation({
    ...admin.mutations.users.accounts.delete,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.users.getAccounts({
          id: account.userId,
        }),
      );
      toast.add({
        title: t("users.user.accounts.delete.success"),
        type: "success",
      });
    },
  });

  const groups = [
    account.providerId === "credential" && canSetPassword
      ? [<SetPassword.Trigger key="set-password" />]
      : null,
    canDeleteAccount
      ? [
          [
            (() => {
              const isPending =
                deleteAccount.isPending &&
                deleteAccount.variables.accountId === account.id;

              return (
                <DropdownMenuItem
                  variant="destructive"
                  key="delete"
                  onClick={() =>
                    deleteAccount.mutate({
                      accountId: account.id,
                      id: account.userId,
                    })
                  }
                >
                  {t("delete")}
                  {isPending && <Spinner className="ml-auto text-current" />}
                </DropdownMenuItem>
              );
            })(),
          ],
        ]
      : null,
  ].filter((group) => group?.filter(Boolean).length);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon">
              <span className="sr-only">{t("actions")}</span>
              <Icons.Ellipsis className="size-4" />
            </Button>
          }
        />

        <DropdownMenuContent align="end" className="w-40">
          {groups.flatMap((group, idx, array) =>
            idx < array.length - 1
              ? [group, <DropdownMenuSeparator key={`sep-${idx}`} />]
              : [group],
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <SetPassword.Modal />
    </>
  );
};

export const useColumns = (): ColumnDef<
  DataTableFeatures,
  GetUserAccountsResponse["data"][number]
>[] => {
  const { t, i18n } = useTranslation("common");
  // in the platform's zone, so the server and the browser render the same text
  const timeZone = usePlatformTimeZone();

  return [
    {
      id: "providerId",
      accessorKey: "providerId",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("provider")} />
      ),
      cell: ({ row }) => {
        return (
          <div className="flex items-center gap-2">
            {row.original.providerId in SocialIcons ? (
              (() => {
                const Icon =
                  SocialIcons[row.original.providerId as SocialProvider];
                return (
                  <>
                    <Icon className="size-4" />
                    <span className="capitalize">
                      {row.original.providerId}
                    </span>
                  </>
                );
              })()
            ) : (
              <>
                <Icons.Lock className="size-4" />
                <span>{t("credential")}</span>
              </>
            )}
          </div>
        );
      },
      meta: {
        label: t("provider"),
        variant: "multiSelect",
        options: ["credential", ...Object.values(SocialProvider)].map(
          (provider) => ({
            label: isKey(provider, i18n, "common")
              ? t(provider)
              : capitalize(provider),
            value: provider,
          }),
        ),
      },
      enableColumnFilter: true,
      enableHiding: false,
    },
    {
      id: "createdAt",
      accessorKey: "createdAt",
      header: ({ column }) => (
        <div className="ml-auto w-fit">
          <DataTableColumnHeader column={column} title={t("createdAt")} />
        </div>
      ),
      cell: ({ row }) => {
        return (
          <div className="ml-auto text-right">
            {new Date(row.original.createdAt).toLocaleString(i18n.language, {
              timeZone,
            })}
          </div>
        );
      },
      meta: {
        label: t("createdAt"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    {
      id: "updatedAt",
      accessorKey: "updatedAt",
      header: ({ column }) => (
        <div className="ml-auto w-fit">
          <DataTableColumnHeader column={column} title={t("updatedAt")} />
        </div>
      ),
      cell: ({ row }) => {
        return (
          <div className="ml-auto text-right">
            {new Date(row.original.createdAt).toLocaleString(i18n.language, {
              timeZone,
            })}
          </div>
        );
      },
      meta: {
        label: t("updatedAt"),
        variant: "dateRange",
      },
      enableColumnFilter: true,
    },
    {
      id: "actions",
      cell: ({ row }) => (
        <div className="ml-auto w-fit">
          <AccountActions account={row.original} />
        </div>
      ),
      enableHiding: false,
    },
  ];
};
