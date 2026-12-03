"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { CATALOG_MODEL_STATUSES } from "@workspace/api/schema";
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
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Input } from "@workspace/ui-web/input";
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
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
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
  const canEdit = useStaffPermission({ pricing: ["update"] });
  const queryClient = useQueryClient();
  // search, and the models picked for a status change at once (owner, 2026-11-29)
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const query = search.trim().toLowerCase();
  const shown = (models.data ?? []).filter(
    (model) =>
      !query ||
      model.name.toLowerCase().includes(query) ||
      model.id.toLowerCase().includes(query) ||
      model.endpoints.some((e) => e.provider.toLowerCase().includes(query)),
  );
  const pickedShown = shown.filter((model) => picked.has(model.id));
  const isAllPicked = shown.length > 0 && pickedShown.length === shown.length;
  const bulk = useMutation({
    ...admin.mutations.catalogModels.setStatusBulk,
    onSuccess: async ({ changed }, { status }) => {
      setPicked(new Set());
      await queryClient.invalidateQueries({
        queryKey: ["admin", "catalog-models"],
      });
      toast.add({
        title: t(`admin:catalog.models.bulk.done.${status}`, {
          count: changed.length,
        }),
        type: "success",
      });
    },
  });
  const pick = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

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

        <Input
          className="max-w-sm"
          placeholder={t("admin:catalog.models.list.search")}
          aria-label={t("admin:catalog.models.list.search")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {canEdit && pickedShown.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
            <span className="text-sm font-medium">
              {t("admin:catalog.models.bulk.picked", {
                count: pickedShown.length,
              })}
            </span>
            {CATALOG_MODEL_STATUSES.map((status) => (
              <Button
                key={status}
                size="sm"
                variant={status === "published" ? "default" : "outline"}
                disabled={bulk.isPending}
                onClick={() =>
                  bulk.mutate({
                    ids: pickedShown.map((model) => model.id),
                    status,
                  })
                }
              >
                {t(`admin:catalog.models.bulk.to.${status}`)}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPicked(new Set())}
            >
              {t("admin:catalog.models.bulk.clear")}
            </Button>
          </div>
        )}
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
                {canEdit && (
                  <TableHead className="w-0">
                    <Checkbox
                      aria-label={t("admin:catalog.models.bulk.pickAll")}
                      checked={isAllPicked}
                      onCheckedChange={(checked) =>
                        setPicked(
                          checked
                            ? new Set(shown.map((model) => model.id))
                            : new Set(),
                        )
                      }
                    />
                  </TableHead>
                )}
                <TableHead>{t("admin:catalog.models.list.model")}</TableHead>
                <TableHead>{t("admin:catalog.models.list.id")}</TableHead>
                <TableHead>{t("admin:catalog.models.list.served")}</TableHead>
                <TableHead>{t("admin:catalog.models.list.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((model) => (
                <TableRow key={model.id}>
                  {canEdit && (
                    <TableCell>
                      <Checkbox
                        aria-label={model.name}
                        checked={picked.has(model.id)}
                        onCheckedChange={(checked) => pick(model.id, checked)}
                      />
                    </TableCell>
                  )}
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
                    <div className="flex flex-wrap gap-1">
                      <Badge variant={STATUS_VARIANT[model.status]}>
                        {t(`admin:catalog.models.status.${model.status}`)}
                      </Badge>
                      {model.status === "published" &&
                        model.missing.length > 0 && (
                          <Badge variant="destructive">
                            {t("admin:catalog.models.list.notOffered")}
                          </Badge>
                        )}
                    </div>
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
