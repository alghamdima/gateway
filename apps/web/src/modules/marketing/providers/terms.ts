/**
 * How a provider's data terms read (SPEC C10), shared by the list and the
 * provider page. Unknown is shown as unknown, never as the good case.
 */
export type Retention = "zero" | "limited" | "unknown";
export type Training = "no" | "yes" | "unknown";

export const retentionOf = (days: number | null): Retention =>
  days === null ? "unknown" : days === 0 ? "zero" : "limited";

export const trainingOf = (trains: boolean | null): Training =>
  trains === null ? "unknown" : trains ? "yes" : "no";

/** A badge's colours: the good case green, the rest amber. */
export const termTone = (isGood: boolean) =>
  isGood
    ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
    : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200";

export const countryName = (code: string | null, locale: string) => {
  if (!code) return null;
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};
