"use client";

import { useTheme } from "next-themes";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

const MODES = [
  { value: "light", icon: Icons.Sun },
  { value: "dark", icon: Icons.Moon },
  { value: "system", icon: Icons.MonitorSmartphone },
] as const;

/**
 * Light, dark or the device's mode: each person's own choice (owner,
 * 2026-11-29). The brand's colour, font and corners are set by staff in the
 * admin, not here.
 */
export const ThemeModeOptions = () => {
  const { t } = useTranslation("common");
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenuRadioGroup
      value={theme ?? "system"}
      onValueChange={(value) => setTheme(String(value))}
    >
      {MODES.map(({ value, icon: Icon }) => (
        <DropdownMenuRadioItem key={value} value={value}>
          <Icon className="text-muted-foreground size-4" />
          {t(`theme.mode.${value}`)}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
};

/** The header's switch: the sun or moon, opening the three modes. */
export const ThemeControls = () => {
  const { t } = useTranslation("common");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon" aria-label={t("theme.title")} />
        }
      >
        <Icons.Sun className="size-5 dark:hidden" />
        <Icons.Moon className="hidden size-5 dark:block" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <ThemeModeOptions />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
