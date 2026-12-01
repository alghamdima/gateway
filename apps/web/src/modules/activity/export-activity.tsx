"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";

const PERIODS = ["hour", "day", "month", "year"] as const;
const GROUPS = ["model", "key", "member"] as const;

/**
 * The activity export (ACT-10), as OpenRouter's "Export to CSV", for the
 * owner and admins: a period split into steps, grouped by model, key or
 * member, under the page's own workspace and member filters.
 */
export const ExportActivity = ({
  organizationId,
  filter,
}: {
  readonly organizationId: string;
  readonly filter: { workspace?: string; member?: string };
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>("month");
  const [groupBy, setGroupBy] = useState<(typeof GROUPS)[number]>("model");
  const [isDownloading, setIsDownloading] = useState(false);

  const download = async () => {
    setIsDownloading(true);
    try {
      const url = api.activity[":organizationId"].export.$url({
        param: { organizationId },
        query: { period, groupBy, ...filter },
      });
      const response = await fetch(url, { credentials: "include" });
      if (!response.ok) {
        throw new Error(String(response.status));
      }
      const name =
        /filename="([^"]+)"/.exec(
          response.headers.get("content-disposition") ?? "",
        )?.[1] ?? "activity.csv";
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = name;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch {
      toast.add({
        title: t("organization:activity.export.failed"),
        type: "error",
      });
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="bg-card flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{t("organization:activity.export.title")}</p>
        <p className="text-muted-foreground text-sm">
          {t("organization:activity.export.description")}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex">
        <Select
          items={PERIODS.map((value) => ({
            value,
            label: t(`organization:activity.export.period.${value}`),
          }))}
          value={period}
          onValueChange={(value) =>
            setPeriod(PERIODS.find((item) => item === value) ?? period)
          }
        >
          <SelectTrigger
            className="w-full sm:w-36"
            aria-label={t("organization:activity.export.periodLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`organization:activity.export.period.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={GROUPS.map((value) => ({
            value,
            label: t(`organization:activity.export.group.${value}`),
          }))}
          value={groupBy}
          onValueChange={(value) =>
            setGroupBy(GROUPS.find((item) => item === value) ?? groupBy)
          }
        >
          <SelectTrigger
            className="w-full sm:w-36"
            aria-label={t("organization:activity.export.groupLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GROUPS.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`organization:activity.export.group.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          className="col-span-2 sm:col-span-1"
          variant="outline"
          disabled={isDownloading}
          onClick={() => void download()}
        >
          {isDownloading ? <Spinner /> : <Icons.Download className="size-4" />}
          {t("organization:activity.export.cta")}
        </Button>
      </div>
    </div>
  );
};
