"use client";

import { useState } from "react";

import { MEMBER_SPEND_PERIODS } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableSkeleton } from "@workspace/ui-web/data-table/data-table-skeleton";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { useDataTable } from "~/modules/common/hooks/use-data-table";
import { formatMicroSar } from "~/modules/keys/money";
import { organization } from "~/modules/organization/lib/api";

import { useColumns } from "./columns";

interface MembersDataTableProps {
  readonly organizationId: string;
}

type Period = (typeof MEMBER_SPEND_PERIODS)[number];

export const MembersDataTable = ({ organizationId }: MembersDataTableProps) => {
  const { t, i18n } = useTranslation("organization");
  const columns = useColumns();
  // the spend column's window (owner, 2026-11-29): 30 days by default
  const [period, setPeriod] = useState<Period>("30");
  const periods = MEMBER_SPEND_PERIODS.map((value) => ({
    value,
    label: t(`members.figures.period.${value}`),
  }));
  const { table, query } = useDataTable({
    persistance: "local",
    columns,
    initialState: {
      sorting: [
        {
          id: "user.name",
          desc: false,
        },
      ],
      columnVisibility: {
        q: false,
      },
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      organization.queries.members.getAll({
        id: organizationId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        period,
        ...pickBy(filters, Boolean),
      }),
  });

  if (query.isLoading) {
    return (
      <DataTableSkeleton
        columnCount={5}
        filterCount={3}
        cellWidths={["20rem", "10rem", "7rem", "4rem", "2.5rem"]}
        shrinkZero
      />
    );
  }

  const unattributed = query.data?.unattributedSpend;

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <DataTableToolbar table={table} />
        <Select
          items={periods}
          value={period}
          onValueChange={(value) =>
            setPeriod(
              MEMBER_SPEND_PERIODS.find((item) => item === value) ?? "30",
            )
          }
        >
          <SelectTrigger
            className="w-44"
            aria-label={t("members.figures.periodLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {periods.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <DataTable table={table} />
      {unattributed ? (
        <p className="text-muted-foreground text-sm">
          {t("members.figures.unattributed", {
            amount: formatMicroSar(unattributed, i18n.language),
          })}
        </p>
      ) : null}
    </div>
  );
};
