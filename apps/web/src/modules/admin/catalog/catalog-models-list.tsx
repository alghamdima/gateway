"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { CATALOG_MODEL_STATUSES } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { TurboLink } from "~/modules/common/turbo-link";

type Status = (typeof CATALOG_MODEL_STATUSES)[number];
const ALL = "all";

export const STATUS_VARIANT = {
  draft: "default",
  published: "secondary",
  hidden: "outline",
} as const satisfies Record<Status, "default" | "secondary" | "outline">;

/**
 * The catalog's models (SPEC B1): new models first, as they are neither listed
 * nor served until staff describe and publish them.
 */
export const CatalogModelsList = () => {
  const { t } = useTranslation(["common", "admin"]);
  const [status, setStatus] = useState<Status | typeof ALL>(ALL);
  const models = useQuery(
    admin.queries.catalogModels.list(status === ALL ? {} : { status }),
  );
  const drafts = models.data?.filter((model) => model.status === "draft");

  const statuses = [
    { value: ALL, label: t("admin:catalog.models.list.allStatuses") },
    ...CATALOG_MODEL_STATUSES.map((value) => ({
      value,
      label: t(`admin:catalog.models.status.${value}`),
    })),
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:catalog.models.header.title")}</CardTitle>
        <CardDescription>
          {t("admin:catalog.models.header.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {status === ALL && drafts && (
          <p className="text-sm font-medium">
            {drafts.length === 0
              ? t("admin:catalog.models.waitingNone")
              : t("admin:catalog.models.waiting", { count: drafts.length })}
          </p>
        )}
        <Select
          items={statuses}
          value={status}
          onValueChange={(value) =>
            setStatus(
              CATALOG_MODEL_STATUSES.find((item) => item === value) ?? ALL,
            )
          }
        >
          <SelectTrigger
            className="w-48"
            aria-label={t("admin:catalog.models.list.status")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statuses.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {models.isPending && <Skeleton className="h-32 w-full" />}
        {models.data?.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("admin:catalog.models.list.empty")}
          </p>
        )}
        {models.data && models.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("admin:catalog.models.list.model")}</TableHead>
                <TableHead>{t("admin:catalog.models.list.id")}</TableHead>
                <TableHead>{t("admin:catalog.models.list.served")}</TableHead>
                <TableHead>{t("admin:catalog.models.list.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {models.data.map((model) => (
                <TableRow key={model.id}>
                  <TableCell>
                    <TurboLink
                      href={pathsConfig.admin.catalog.model(model.id)}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {model.name}
                    </TurboLink>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {model.id}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-xs">
                    {model.endpoints
                      .map(
                        (endpoint) =>
                          `${endpoint.provider}/${endpoint.providerModel}`,
                      )
                      .join(", ")}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[model.status]}>
                      {t(`admin:catalog.models.status.${model.status}`)}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};
