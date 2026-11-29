"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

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
import { Input } from "@workspace/ui-web/input";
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

import { admin } from "~/modules/admin/lib/api";

const STATUS_VARIANT = {
  pending: "default",
  approved: "secondary",
  hidden: "outline",
} as const;

/**
 * The apps that call models (model page stage 8): staff approve each under a
 * public name, or hide it. Nothing reaches a model page before approval.
 */
export const CatalogAppsList = () => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const apps = useQuery(admin.queries.catalogApps.list());
  // the names staff typed, per origin; until they type, the stored name shows
  const [names, setNames] = useState<Record<string, string>>({});
  const change = useMutation({
    ...admin.mutations.catalogApps.change,
    onSuccess: async (_, { origin, status }) => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "catalog-apps"],
      });
      setNames(({ [origin]: _typed, ...rest }) => rest);
      toast.add({
        title: t(`admin:catalog.apps.changed.${status ?? "renamed"}`),
        type: "success",
      });
    },
  });
  const number = new Intl.NumberFormat(i18n.language);
  const waiting = apps.data?.filter((app) => app.status === "pending");

  return (
    <Card className="w-full min-w-0">
      <CardHeader>
        <CardTitle>{t("admin:catalog.apps.header.title")}</CardTitle>
        <CardDescription>
          {t("admin:catalog.apps.header.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {waiting && (
          <p className="text-sm font-medium">
            {waiting.length === 0
              ? t("admin:catalog.apps.waitingNone")
              : t("admin:catalog.apps.waiting", { count: waiting.length })}
          </p>
        )}
        {apps.isPending && <Skeleton className="h-32 w-full" />}
        {apps.data?.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("admin:catalog.apps.empty")}
          </p>
        )}
        {apps.data && apps.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("admin:catalog.apps.list.app")}</TableHead>
                <TableHead>{t("admin:catalog.apps.list.name")}</TableHead>
                <TableHead className="text-end">
                  {t("admin:catalog.apps.list.use")}
                </TableHead>
                <TableHead>{t("admin:catalog.apps.list.status")}</TableHead>
                <TableHead>{t("admin:catalog.apps.list.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {apps.data.map((app) => {
                const typed = names[app.origin];
                const name = typed ?? app.displayName ?? app.suggestedTitle;
                const isBusy =
                  change.isPending && change.variables.origin === app.origin;
                return (
                  <TableRow key={app.origin}>
                    <TableCell>
                      <div className="font-mono text-xs">{app.origin}</div>
                      {app.suggestedTitle && (
                        <div className="text-muted-foreground text-xs">
                          {t("admin:catalog.apps.list.suggested")}:{" "}
                          {app.suggestedTitle}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Input
                        className="w-40"
                        value={name}
                        maxLength={80}
                        placeholder={t("admin:catalog.apps.namePlaceholder")}
                        aria-label={t("admin:catalog.apps.list.name")}
                        onChange={(event) =>
                          setNames((current) => ({
                            ...current,
                            [app.origin]: event.target.value,
                          }))
                        }
                      />
                    </TableCell>
                    <TableCell className="text-end text-xs tabular-nums">
                      <div>
                        {t("admin:catalog.apps.list.calls", {
                          count: app.requests,
                          value: number.format(app.requests),
                        })}
                      </div>
                      <div className="text-muted-foreground">
                        {t("admin:catalog.apps.list.tokens", {
                          value: number.format(app.tokens),
                        })}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[app.status]}>
                        {t(`admin:catalog.apps.status.${app.status}`)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-2">
                        {app.status !== "approved" && (
                          <Button
                            size="sm"
                            disabled={isBusy || !name.trim()}
                            onClick={() =>
                              change.mutate({
                                origin: app.origin,
                                status: "approved",
                                displayName: name.trim(),
                              })
                            }
                          >
                            {t("admin:catalog.apps.approve")}
                          </Button>
                        )}
                        {app.status === "approved" &&
                          typed !== undefined &&
                          typed.trim() &&
                          typed.trim() !== app.displayName && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isBusy}
                              onClick={() =>
                                change.mutate({
                                  origin: app.origin,
                                  displayName: typed.trim(),
                                })
                              }
                            >
                              {t("admin:catalog.apps.rename")}
                            </Button>
                          )}
                        {app.status !== "hidden" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() =>
                              change.mutate({
                                origin: app.origin,
                                status: "hidden",
                              })
                            }
                          >
                            {t("admin:catalog.apps.hide")}
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};
