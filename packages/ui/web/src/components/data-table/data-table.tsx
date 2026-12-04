import { FlexRender } from "@tanstack/react-table";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#components/table";

import { DataTablePagination } from "./data-table-pagination";

import type { DataTableFeatures } from "./data-table-features";
import type { ReactTable, RowData } from "@tanstack/react-table";
import type * as React from "react";

interface DataTableProps<
  TData extends RowData,
> extends React.ComponentProps<"div"> {
  table: ReactTable<DataTableFeatures, TData>;
}

export function DataTable<TData extends RowData>({
  table,
  children,
  className,
  ...props
}: DataTableProps<TData>) {
  const { t } = useTranslation("common");
  return (
    <div
      className={cn("flex w-full flex-col gap-2.5 overflow-auto", className)}
      {...props}
    >
      {children}
      {/* a phone gets a card per row: the first column as its title, the others as label and
          value, so nothing is cut off at the side (lemru-design); wider screens keep the table */}
      <ul className="flex flex-col gap-2 sm:hidden">
        {table.getRowModel().rows.length ? (
          table.getRowModel().rows.map((row) => {
            const [first, ...others] = row.getVisibleCells();
            const headerOf = new Map(
              table
                .getHeaderGroups()
                .flatMap((group) => group.headers)
                .map((header) => [header.column.id, header]),
            );
            return (
              <li
                key={row.id}
                data-state={row.getIsSelected() && "selected"}
                className="bg-card flex flex-col gap-2 rounded-md border p-3 text-sm"
              >
                {first && (
                  <div className="min-w-0 font-medium [overflow-wrap:anywhere]">
                    <FlexRender cell={first} />
                  </div>
                )}
                {others.length > 0 && (
                  <dl className="flex flex-col gap-1.5">
                    {others.map((cell) => {
                      const header = headerOf.get(cell.column.id);
                      return (
                        <div
                          key={cell.id}
                          className="flex items-start justify-between gap-3"
                        >
                          <dt className="text-muted-foreground shrink-0 text-xs [&_button]:h-auto [&_button]:px-0 [&_button]:text-xs [&_button]:font-normal">
                            {header && !header.isPlaceholder ? (
                              <FlexRender header={header} />
                            ) : null}
                          </dt>
                          <dd className="min-w-0 text-end [overflow-wrap:anywhere]">
                            <FlexRender cell={cell} />
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )}
              </li>
            );
          })
        ) : (
          <li className="text-muted-foreground rounded-md border p-6 text-center text-sm">
            {t("noResults")}.
          </li>
        )}
      </ul>
      <div className="hidden w-full rounded-md border sm:block">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id} colSpan={header.colSpan}>
                    {header.isPlaceholder ? null : (
                      <FlexRender header={header} />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.length ? (
              table.getRowModel().rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      <FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={table.getAllColumns().length}
                  className="h-24 text-center"
                >
                  {t("noResults")}.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <DataTablePagination table={table} />
    </div>
  );
}
