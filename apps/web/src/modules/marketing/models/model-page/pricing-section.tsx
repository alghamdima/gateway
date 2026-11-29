"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Progress } from "@workspace/ui-web/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { formatValue } from "./format";
import { SeriesChart } from "./series-chart";

export interface PricingEndpoint {
  key: string;
  label: string;
  listed: {
    input: number | null;
    output: number | null;
    inputUsd: number | null;
    outputUsd: number | null;
  };
  days: {
    listedInput: number | null;
    listedOutput: number | null;
    effectiveInput: number | null;
    effectiveOutput: number | null;
    tokens: number;
  }[];
}

type Mode = "listed" | "effective";
type Side = "input" | "output";

/**
 * The pricing section (CAT-12): the listed price each day or what customers
 * actually paid (cost over tokens), for input or output, and each endpoint's
 * price and share of the tokens over the last 30 days.
 */
export const PricingSection = ({
  days,
  endpoints,
}: {
  readonly days: readonly string[];
  readonly endpoints: readonly PricingEndpoint[];
}) => {
  const { t, i18n } = useTranslation("marketing");
  const [mode, setMode] = useState<Mode>("listed");
  const [side, setSide] = useState<Side>("input");
  const field = `${mode}${side === "input" ? "Input" : "Output"}` as const;
  const series = endpoints.map((e) => ({
    key: e.key,
    label: e.label,
    points: e.days.map((d) => d[field]),
  }));
  const totalTokens = endpoints.reduce(
    (sum, e) => sum + e.days.reduce((s, d) => s + d.tokens, 0),
    0,
  );
  const sar = (value: number | null) =>
    value === null ? "—" : formatValue(value, "sar", i18n.language);
  const usd = (value: number | null) =>
    value === null
      ? null
      : new Intl.NumberFormat(i18n.language, {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: 4,
        }).format(value);
  const modes = [
    { value: "listed", label: t("models.page.pricing.listed") },
    { value: "effective", label: t("models.page.pricing.effective") },
  ];
  const sides = [
    { value: "input", label: t("models.page.pricing.input") },
    { value: "output", label: t("models.page.pricing.output") },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Select
          items={modes}
          value={mode}
          onValueChange={(v) =>
            setMode(v === "effective" ? "effective" : "listed")
          }
        >
          <SelectTrigger
            className="h-9 w-40"
            aria-label={t("models.page.pricing.mode")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {modes.map((m) => (
              <SelectItem key={m.value} value={m.value}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={sides}
          value={side}
          onValueChange={(v) => setSide(v === "output" ? "output" : "input")}
        >
          <SelectTrigger
            className="h-9 w-32"
            aria-label={t("models.page.pricing.side")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sides.map((s) => (
              <SelectItem key={s.value} value={s.value}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <SeriesChart
        title={t("models.page.pricing.history")}
        days={days}
        series={series}
        format="sar"
      />
      <div className="bg-card overflow-hidden rounded-xl border">
        <div className="text-muted-foreground flex justify-between border-b px-4 py-2 text-sm">
          <span>{t("models.page.providers.provider")}</span>
          <span>{t("models.page.pricing.inOutShare")}</span>
        </div>
        <ul className="divide-y">
          {endpoints.map((e) => {
            const tokens = e.days.reduce((s, d) => s + d.tokens, 0);
            const share = totalTokens > 0 ? tokens / totalTokens : 0;
            const listedUsd = [usd(e.listed.inputUsd), usd(e.listed.outputUsd)];
            return (
              <li
                key={e.key}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <span className="font-medium">{e.label}</span>
                <span className="flex flex-col items-end gap-1 text-sm tabular-nums">
                  <span>
                    {sar(e.listed.input)} / {sar(e.listed.output)}
                  </span>
                  {listedUsd[0] && listedUsd[1] && (
                    <span className="text-muted-foreground text-xs">
                      ({listedUsd[0]} / {listedUsd[1]})
                    </span>
                  )}
                  {totalTokens > 0 && (
                    <span className="flex items-center gap-2">
                      <Progress
                        value={share * 100}
                        className="w-24"
                        aria-label={t("models.page.pricing.share")}
                      />
                      {formatValue(share, "percent", i18n.language)}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
