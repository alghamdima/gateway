"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";

import { useTranslation } from "@workspace/i18n";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@workspace/ui-web/chart";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { formatValue } from "./format";

import type { SeriesFormat } from "./format";
import type { ChartConfig } from "@workspace/ui-web/chart";

export interface Series {
  key: string;
  label: string;
  /** One value per day, null where there were too few calls to show one. */
  points: (number | null)[];
}

const RANGES = [3, 7, 30] as const;
type Range = (typeof RANGES)[number];

const COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

/** The mean of the days that have a value; null when none has. */
const average = (points: (number | null)[]) => {
  const values = points.filter((p): p is number => p !== null);
  return values.length
    ? values.reduce((sum, v) => sum + v, 0) / values.length
    : null;
};

/**
 * One chart of the model page (stage 2): a line per endpoint, or stacked bars,
 * over the last 3, 7 or 30 days, with each line's average. A day under the
 * staff's minimum of calls is a gap, never a guess; with no day to show, the
 * chart says so.
 */
export const SeriesChart = ({
  title,
  days,
  series,
  format,
  kind = "line",
  defaultRange = 7,
}: {
  readonly title: string;
  readonly days: readonly string[];
  readonly series: readonly Series[];
  readonly format: SeriesFormat;
  readonly kind?: "line" | "stacked";
  readonly defaultRange?: Range;
}) => {
  const { t, i18n } = useTranslation("marketing");
  const [range, setRange] = useState<Range>(defaultRange);
  const from = Math.max(0, days.length - range);
  const shown = days.slice(from);
  const data = shown.map((day, i) => ({
    day,
    ...Object.fromEntries(
      series.map((s) => [s.key, s.points[from + i] ?? null]),
    ),
  }));
  const hasData = series.some((s) =>
    s.points.slice(from).some((point) => point !== null),
  );
  const config = Object.fromEntries(
    series.map((s, i) => [
      s.key,
      { label: s.label, color: COLORS[i % COLORS.length] },
    ]),
  ) satisfies ChartConfig;
  const dayLabel = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const show = (value: number) => formatValue(value, format, i18n.language);
  const ranges = RANGES.map((value) => ({
    value: String(value),
    label: t("models.page.range", { count: value }),
  }));

  return (
    <div className="bg-card rounded-xl border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        <Select
          items={ranges}
          value={String(range)}
          onValueChange={(value) => {
            const next = RANGES.find((r) => String(r) === value);
            if (next) setRange(next);
          }}
        >
          <SelectTrigger
            className="h-8 w-28"
            aria-label={t("models.page.rangeLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ranges.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {hasData ? (
        <>
          <ChartContainer config={config} className="h-48 w-full">
            {kind === "stacked" ? (
              <BarChart accessibilityLayer data={data}>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                  tickFormatter={(v: string) => dayLabel.format(new Date(v))}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={56}
                  tickFormatter={(v: number) => show(v)}
                />
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      labelFormatter={(v) =>
                        dayLabel.format(new Date(String(v)))
                      }
                      formatter={(v, name) =>
                        `${config[String(name)]?.label ?? name}: ${show(Number(v))}`
                      }
                    />
                  }
                />
                {series.map((s) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    stackId="a"
                    fill={`var(--color-${s.key})`}
                  />
                ))}
              </BarChart>
            ) : (
              <LineChart accessibilityLayer data={data}>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                  tickFormatter={(v: string) => dayLabel.format(new Date(v))}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={64}
                  // a share is always 0 to 100%, even when every day is 0
                  domain={format === "percent" ? [0, 1] : undefined}
                  tickFormatter={(v: number) => show(v)}
                />
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      labelFormatter={(v) =>
                        dayLabel.format(new Date(String(v)))
                      }
                      formatter={(v, name) =>
                        `${config[String(name)]?.label ?? name}: ${show(Number(v))}`
                      }
                    />
                  }
                />
                {series.map((s) => (
                  <Line
                    key={s.key}
                    dataKey={s.key}
                    type="monotone"
                    stroke={`var(--color-${s.key})`}
                    strokeWidth={2}
                    dot={false}
                    connectNulls={false}
                  />
                ))}
              </LineChart>
            )}
          </ChartContainer>
          <ul className="mt-3 space-y-1 text-sm">
            {series.map((s, i) => {
              const avg = average(s.points.slice(from));
              return (
                <li
                  key={s.key}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="size-2.5 rounded-full"
                      style={{ background: COLORS[i % COLORS.length] }}
                    />
                    {s.label}
                  </span>
                  {avg !== null && (
                    <span className="tabular-nums">
                      <span className="text-muted-foreground me-1">
                        {t("models.page.average")}
                      </span>
                      {show(avg)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <div className="text-muted-foreground flex h-48 flex-col items-center justify-center gap-2 text-sm">
          <Icons.Info className="size-5" />
          {t("models.page.notEnoughData")}
        </div>
      )}
    </div>
  );
};
