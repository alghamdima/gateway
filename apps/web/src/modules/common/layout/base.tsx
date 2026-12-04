import {
  Alexandria,
  Geist,
  Geist_Mono,
  IBM_Plex_Sans,
  IBM_Plex_Sans_Arabic,
  Manrope,
  Noto_Kufi_Arabic,
  Plus_Jakarta_Sans,
  Readex_Pro,
  Source_Serif_4,
  Tajawal,
} from "next/font/google";

import { cn } from "@workspace/ui";

import {
  DEFAULT_APPEARANCE,
  FONT_STACKS,
  FONT_WORD_SPACING,
  RADIUS_VALUES,
} from "~/lib/appearance";

import type { Appearance } from "~/lib/appearance";

// every font pair staff may choose (owner, 2026-11-29); none is preloaded, as
// only the chosen one is used, and a browser fetches only the faces it draws.
// next/font needs each option written out: no shared object, no spread.
const jakarta = Plus_Jakarta_Sans({
  display: "swap",
  preload: false,
  subsets: ["latin"],
  variable: "--font-jakarta",
});
const kufi = Noto_Kufi_Arabic({
  display: "swap",
  preload: false,
  subsets: ["arabic"],
  variable: "--font-kufi",
});
const plex = IBM_Plex_Sans({
  display: "swap",
  preload: false,
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plex",
});
const plexArabic = IBM_Plex_Sans_Arabic({
  display: "swap",
  preload: false,
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plex-arabic",
});
const alexandria = Alexandria({
  display: "swap",
  preload: false,
  subsets: ["latin", "arabic"],
  variable: "--font-alexandria",
});
const readex = Readex_Pro({
  display: "swap",
  preload: false,
  subsets: ["latin", "arabic"],
  variable: "--font-readex",
});
const manrope = Manrope({
  display: "swap",
  preload: false,
  subsets: ["latin"],
  variable: "--font-manrope",
});
const tajawal = Tajawal({
  display: "swap",
  preload: false,
  subsets: ["arabic", "latin"],
  weight: ["400", "500", "700"],
  variable: "--font-tajawal",
});
const geist = Geist({
  display: "swap",
  preload: false,
  subsets: ["latin"],
  variable: "--font-geist",
});

const serif = Source_Serif_4({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-serif",
  weight: ["400", "500", "600", "700"],
});

const mono = Geist_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mono",
  weight: ["300", "400", "500"],
});

const fontVariables = [
  jakarta,
  kufi,
  plex,
  plexArabic,
  alexandria,
  readex,
  manrope,
  tajawal,
  geist,
  serif,
  mono,
].map((font) => font.variable);

interface BaseLayoutProps {
  readonly locale: string;
  readonly children: React.ReactNode;
  /** How the product looks, as staff set it; the shipped look when not given. */
  readonly appearance?: Appearance;
}

export const BaseLayout = ({
  children,
  locale,
  appearance = DEFAULT_APPEARANCE,
}: BaseLayoutProps) => {
  return (
    <html
      lang={locale}
      className={cn(fontVariables)}
      data-scroll-behavior="smooth"
      data-theme={appearance.color}
      data-site-theme={appearance.color}
      style={
        {
          "--font-sans": FONT_STACKS[appearance.font],
          "--radius": RADIUS_VALUES[appearance.radius],
          wordSpacing: FONT_WORD_SPACING[appearance.font],
        } as React.CSSProperties
      }
      suppressHydrationWarning
    >
      <body
        suppressHydrationWarning
        className="bg-background text-foreground flex min-h-screen flex-col font-sans antialiased"
      >
        {children}
      </body>
    </html>
  );
};
