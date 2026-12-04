"use client";

import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { formatMicroSar, formatUsd } from "@workspace/shared/utils";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { api } from "~/lib/api/client";

import { ledgerFindings, sectionsOf } from "./findings";

import type { Findings } from "./findings";

const STATUS_VARIANT = {
  ok: "outline",
  mismatch: "destructive",
  error: "destructive",
} as const;

/** The daily gateway/ledger comparisons (step 10.1), newest first. */
export const ReconciliationRuns = () => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const [openId, setOpenId] = useState<string | null>(null);
  const runs = useQuery({
    queryKey: ["admin", "reconciliation"],
    queryFn: () => handle(api.admin.reconciliation.$get)(),
  });
  const format = {
    usd: (value: number) =>
      formatUsd(value, i18n.language, { maximumFractionDigits: 6 }),
    sar: (microSar: number) =>
      formatMicroSar(microSar, i18n.language, { maximumFractionDigits: 6 }),
  };

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>{t("admin:reconciliation.title")}</CardTitle>
        <CardDescription>
          {t("admin:reconciliation.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {runs.isPending && <Skeleton className="h-40 w-full" />}
        {!runs.isPending && (runs.data ?? []).length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("admin:reconciliation.empty")}
          </p>
        )}
        {(runs.data ?? []).length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("admin:reconciliation.period")}</TableHead>
                <TableHead>{t("admin:reconciliation.status")}</TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t("admin:reconciliation.organizations")}
                </TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t("admin:reconciliation.reaped")}
                </TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t("admin:reconciliation.unattributed")}
                </TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t("admin:reconciliation.carried")}
                </TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t("admin:reconciliation.overHold.title")}
                </TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t("admin:reconciliation.ledger")}
                </TableHead>
                <TableHead>
                  <span className="sr-only">
                    {t("admin:reconciliation.details")}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(runs.data ?? []).map((run) => {
                const findings = run.findings as Findings;
                const status = run.status as keyof typeof STATUS_VARIANT;
                const unattributed = (findings.unattributed ?? []).reduce(
                  (sum, u) => sum + u.costUsd,
                  0,
                );
                const carried = (findings.carried ?? []).reduce(
                  (sum, c) => sum + c.costUsd,
                  0,
                );
                const overHold = findings.overHold ?? [];
                const organizations = findings.organizations ?? [];
                const sections = sectionsOf(findings, format);
                return (
                  <Fragment key={run.id}>
                    <TableRow>
                      <TableCell className="whitespace-nowrap">
                        {run.periodStart.slice(0, 10)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[status] ?? "outline"}>
                          {status === "ok"
                            ? t("admin:reconciliation.statuses.ok")
                            : status === "mismatch"
                              ? t("admin:reconciliation.statuses.mismatch")
                              : t("admin:reconciliation.statuses.error")}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {organizations.length}
                        {organizations.length > 0 &&
                          ` · ${format.usd(
                            organizations.reduce(
                              (sum, o) => sum + Math.abs(o.differenceUsd),
                              0,
                            ),
                          )}`}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {(findings.reapedHolds ?? []).reduce(
                          (sum, r) => sum + r.holds,
                          0,
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {format.usd(unattributed)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {format.usd(carried)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {overHold.reduce((sum, o) => sum + o.attempts, 0)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {ledgerFindings(findings)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-expanded={openId === run.id}
                          onClick={() =>
                            setOpenId(openId === run.id ? null : run.id)
                          }
                        >
                          {t("admin:reconciliation.details")}
                        </Button>
                      </TableCell>
                    </TableRow>
                    {openId === run.id && (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={9} className="whitespace-normal">
                          <div className="flex flex-col gap-4 py-2">
                            {findings.error && (
                              <p className="text-destructive text-sm">
                                {findings.error}
                              </p>
                            )}
                            {!findings.error && sections.length === 0 && (
                              <p className="text-muted-foreground text-sm">
                                {t("admin:reconciliation.nothing")}
                              </p>
                            )}
                            {sections.map((section) => (
                              <div
                                key={section.key}
                                className="flex flex-col gap-1"
                              >
                                <p className="text-sm font-medium">
                                  {t(
                                    `admin:reconciliation.sections.${section.key}`,
                                  )}
                                </p>
                                <Table>
                                  <TableHeader>
                                    <TableRow>
                                      {section.columns.map((column, index) => (
                                        <TableHead
                                          key={column}
                                          className={
                                            index > 0 ? "text-right" : undefined
                                          }
                                        >
                                          {t(
                                            `admin:reconciliation.columns.${column}`,
                                          )}
                                        </TableHead>
                                      ))}
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {section.rows.map((row) => (
                                      <TableRow key={row.join(":")}>
                                        {row.map((cell, index) => (
                                          <TableCell
                                            key={section.columns[index]}
                                            className={
                                              index > 0
                                                ? "text-right tabular-nums"
                                                : "font-mono text-xs"
                                            }
                                          >
                                            {cell}
                                          </TableCell>
                                        ))}
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                              </div>
                            ))}
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};
