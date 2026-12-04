"use client";

import { ThemeProvider as NextThemeProvider } from "next-themes";
import { memo } from "react";

import type { Appearance } from "~/lib/appearance";

interface ThemeProviderProps {
  readonly children: React.ReactNode;
  /** The mode a visitor starts in until they choose one (staff set it). */
  readonly defaultMode: Appearance["defaultMode"];
}

/**
 * Light, dark or the device's mode, each person's own choice. The colour, font
 * and corners are the brand's, set by staff and drawn on the server
 * (`~/lib/appearance`), never changed in the browser.
 */
export const ThemeProvider = memo<ThemeProviderProps>(
  ({ children, defaultMode }) => (
    <NextThemeProvider
      attribute="class"
      defaultTheme={defaultMode}
      enableSystem
      disableTransitionOnChange
      scriptProps={{ type: "application/json" }}
    >
      {children}
    </NextThemeProvider>
  ),
);

ThemeProvider.displayName = "ThemeProvider";
