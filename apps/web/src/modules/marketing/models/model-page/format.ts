/**
 * How the model page writes its numbers (stage 2), shared by the server page
 * and its client charts, so it lives outside any "use client" file.
 */
export type SeriesFormat = "ms" | "tps" | "percent" | "sar" | "tokens";

/** A number as the chart shows it: ms, tokens per second, a share, SAR per 1M, tokens. */
export const formatValue = (
  value: number,
  format: SeriesFormat,
  locale: string,
) => {
  switch (format) {
    case "ms":
      return value >= 1000
        ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value / 1000)}s`
        : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)}ms`;
    case "tps":
      return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)} tok/s`;
    case "percent":
      return new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 2,
      }).format(value);
    case "sar":
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "SAR",
        maximumFractionDigits: 4,
      }).format(value);
    case "tokens":
      return new Intl.NumberFormat(locale, { notation: "compact" }).format(
        value,
      );
  }
};
