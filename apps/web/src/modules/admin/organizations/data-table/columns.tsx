"use client";

import { useTranslation } from "@workspace/i18n";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { DataTableColumnHeader } from "@workspace/ui-web/data-table/data-table-column-header";

import { pathsConfig } from "~/config/paths";
import { usePlatformTimeZone } from "~/modules/common/time-zone";
import { TurboLink } from "~/modules/common/turbo-link";

import type { ColumnDef } from "@tanstack/react-table";
import type { GetOrganizationsResponse } from "@workspace/api/schema";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

type Row = GetOrganizationsResponse["data"][number];

export const useColumns = (options?: {
  max?: { members: number };
}): ColumnDef<DataTableFeatures, Row>[] => {
  const { t, i18n } = useTranslation("common");
  // in the platform's zone, so the server and the browser render the same text
  const timeZone = usePlatformTimeZone();

  return [
    {
      id: "q",
      accessorKey: "q",
      meta: {
        placeholder: `${t("search")}...`,
        variant: "text",
      },
      enableHiding: false,
      enableColumnFilter: true,
    },
    {
      id: "name",
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("name")} />
      ),
      cell: ({ row }) => {
        return (
          <TurboLink
            href={pathsConfig.admin.organizations.organization(row.original.id)}
            className="group flex items-center gap-3"
          >
            <Avatar>
              <AvatarImage
                src={row.original.logo ?? undefined}
                alt={row.original.name}
              />
              <AvatarFallback>
                <span className="text-muted-foreground text-sm uppercase">
                  {row.original.name.charAt(0)}
                </span>
              </AvatarFallback>
            </Avatar>
            <span className="group-hover:text-primary truncate font-medium underline underline-offset-4">
              {row.original.name}
            </span>
            {row.original.personalOwnerEmail && (
              <span className="text-muted-foreground truncate text-sm">
                {row.original.personalOwnerEmail}
              </span>
            )}
          </TurboLink>
        );
      },
      enableHiding: false,
    },
    {
      id: "slug",
      accessorKey: "slug",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("slug")} />
      ),
      cell: ({ row }) => <span>/{row.original.slug}</span>,
      meta: {
        label: "Slug",
      },
    },
    {
      id: "members",
      accessorKey: "members",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("members")} />
      ),
      cell: ({ row }) => {
        return <span>{row.original.members}</span>;
      },
      meta: {
        label: t("members"),
        variant: "range",
        range: [0, options?.max?.members ?? 100],
      },
      enableColumnFilter: true,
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
            {row.original.createdAt.toLocaleDateString(i18n.language, {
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
  ];
};
