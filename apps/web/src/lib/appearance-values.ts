import type { Appearance } from "./appearance";

/**
 * The values each appearance setting stands for, safe in the browser (the
 * admin's preview uses them as the server does).
 */

/** The look the site shipped with, used when the setting cannot be read. */
export const DEFAULT_APPEARANCE: Appearance = {
  color: "orange",
  font: "jakarta-kufi",
  radius: "medium",
  defaultMode: "system",
  adminColor: null,
};

/** Each font pair as a CSS stack: the Latin face first, then the Arabic one (variables from base.tsx). */
export const FONT_STACKS: Record<Appearance["font"], string> = {
  "jakarta-kufi":
    "var(--font-jakarta), var(--font-kufi), ui-sans-serif, sans-serif",
  plex: "var(--font-plex), var(--font-plex-arabic), ui-sans-serif, sans-serif",
  alexandria: "var(--font-alexandria), ui-sans-serif, sans-serif",
  readex: "var(--font-readex), ui-sans-serif, sans-serif",
  "manrope-tajawal":
    "var(--font-manrope), var(--font-tajawal), ui-sans-serif, sans-serif",
  "geist-plex":
    "var(--font-geist), var(--font-plex-arabic), ui-sans-serif, sans-serif",
};

export const RADIUS_VALUES: Record<Appearance["radius"], string> = {
  none: "0",
  small: "0.25rem",
  medium: "0.65rem",
  large: "1rem",
  full: "2rem",
};
