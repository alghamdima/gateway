"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  APPEARANCE_COLORS,
  APPEARANCE_FONTS,
  APPEARANCE_MODES,
  APPEARANCE_RADII,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import {
  FONT_STACKS,
  FONT_WORD_SPACING,
  RADIUS_VALUES,
} from "~/lib/appearance-values";
import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";

import type { Appearance as PublicAppearance } from "~/lib/appearance";

/** What staff set here; the time zone is set in the account settings. */
type Appearance = Omit<PublicAppearance, "timeZone">;

/** The settings a change can touch, in the order the history lists them. */
const HISTORY_FIELDS = [
  "color",
  "font",
  "radius",
  "defaultMode",
  "adminColor",
] as const;

/** Each font pair's name as people know it. */
const FONT_NAMES: Record<Appearance["font"], string> = {
  "jakarta-kufi": "Plus Jakarta Sans · Noto Kufi Arabic",
  plex: "IBM Plex Sans · IBM Plex Sans Arabic",
  alexandria: "Alexandria",
  readex: "Readex Pro",
  "manrope-tajawal": "Manrope · Tajawal",
  "geist-plex": "Geist · IBM Plex Sans Arabic",
};

/**
 * How the product looks (owner, 2026-11-29): the brand colour, font pair and
 * corners of the site and customer dashboard, the mode a visitor starts in,
 * and the admin's own colour, each shown live before it is saved. Every
 * change is recorded with before and after.
 */
export const AppearanceSettings = () => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const settings = useQuery(admin.queries.appearance.get());
  const changes = useQuery(admin.queries.appearance.getChanges());
  const canEdit = useStaffPermission({ site: ["update"] });
  const [draft, setDraft] = useState<Appearance | null>(null);

  const save = useMutation({
    ...admin.mutations.appearance.update,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "appearance"],
      });
      setDraft(null);
      toast.add({ title: t("admin:appearance.saved"), type: "success" });
      // the whole page takes the new look from the server
      window.location.reload();
    },
  });

  if (!settings.data) {
    return <Skeleton className="h-96 w-full" />;
  }
  const saved: Appearance = {
    color: settings.data.color,
    font: settings.data.font,
    radius: settings.data.radius,
    defaultMode: settings.data.defaultMode,
    adminColor: settings.data.adminColor,
  };
  const current = draft ?? saved;
  const set = (change: Partial<Appearance>) =>
    setDraft({ ...current, ...change });
  const isChanged = JSON.stringify(current) !== JSON.stringify(saved);

  return (
    <div className="@container flex w-full flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("admin:appearance.header.title")}</CardTitle>
          <CardDescription>
            {t("admin:appearance.header.description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-8 @3xl:grid-cols-[1fr_22rem]">
          <div className="flex flex-col gap-8">
            <Section title={t("admin:appearance.color")}>
              <Swatches
                value={current.color}
                disabled={!canEdit}
                label={(color) => t(`common:theme.color.${color}`)}
                onChange={(color) => set({ color })}
              />
            </Section>

            <Section
              title={t("admin:appearance.font")}
              help={t("admin:appearance.fontHelp")}
            >
              <div className="grid gap-2 @lg:grid-cols-2">
                {APPEARANCE_FONTS.map((font) => (
                  <button
                    key={font}
                    type="button"
                    disabled={!canEdit}
                    aria-pressed={current.font === font}
                    onClick={() => set({ font })}
                    className={cn(
                      "flex flex-col items-start gap-1 rounded-lg border p-3 text-start transition-colors",
                      current.font === font
                        ? "border-primary ring-primary/30 ring-2"
                        : "hover:bg-muted",
                    )}
                  >
                    <span
                      className="text-xl font-semibold"
                      style={{ fontFamily: FONT_STACKS[font] }}
                    >
                      {t("admin:appearance.sample.glyphs")}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {FONT_NAMES[font]}
                    </span>
                  </button>
                ))}
              </div>
            </Section>

            <Section title={t("admin:appearance.radius")}>
              <div className="flex flex-wrap gap-2">
                {APPEARANCE_RADII.map((radius) => (
                  <button
                    key={radius}
                    type="button"
                    disabled={!canEdit}
                    aria-pressed={current.radius === radius}
                    onClick={() => set({ radius })}
                    className={cn(
                      "flex flex-col items-center gap-2 rounded-lg border p-3 text-xs transition-colors",
                      current.radius === radius
                        ? "border-primary ring-primary/30 ring-2"
                        : "hover:bg-muted",
                    )}
                  >
                    <span
                      className="border-foreground/60 size-10 border-2 border-b-0 border-l-0"
                      style={{ borderTopRightRadius: RADIUS_VALUES[radius] }}
                    />
                    {t(`admin:appearance.radii.${radius}`)}
                  </button>
                ))}
              </div>
            </Section>

            <Section
              title={t("admin:appearance.defaultMode")}
              help={t("admin:appearance.defaultModeHelp")}
            >
              <div className="flex flex-wrap gap-2">
                {APPEARANCE_MODES.map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    size="sm"
                    disabled={!canEdit}
                    variant={
                      current.defaultMode === mode ? "default" : "outline"
                    }
                    onClick={() => set({ defaultMode: mode })}
                  >
                    {t(`common:theme.mode.${mode}`)}
                  </Button>
                ))}
              </div>
            </Section>

            <Section
              title={t("admin:appearance.adminColor")}
              help={t("admin:appearance.adminColorHelp")}
            >
              <div className="flex flex-col gap-3">
                <Button
                  type="button"
                  size="sm"
                  className="self-start"
                  disabled={!canEdit}
                  variant={current.adminColor === null ? "default" : "outline"}
                  onClick={() => set({ adminColor: null })}
                >
                  {t("admin:appearance.sameAsSite")}
                </Button>
                <Swatches
                  value={current.adminColor}
                  disabled={!canEdit}
                  label={(color) => t(`common:theme.color.${color}`)}
                  onChange={(adminColor) => set({ adminColor })}
                />
              </div>
            </Section>
          </div>

          <Preview appearance={current} />
        </CardContent>
      </Card>

      {canEdit && (
        <div className="bg-background/90 sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-lg border p-3 shadow-sm backdrop-blur">
          <span className="text-muted-foreground text-sm">
            {isChanged
              ? t("admin:appearance.unsaved")
              : t("admin:appearance.upToDate")}
          </span>
          <div className="ms-auto flex gap-2">
            <Button
              variant="ghost"
              disabled={!isChanged || save.isPending}
              onClick={() => setDraft(null)}
            >
              {t("common:cancel")}
            </Button>
            <Button
              disabled={!isChanged || save.isPending}
              onClick={() => save.mutate(current)}
            >
              {t("common:save")}
            </Button>
          </div>
        </div>
      )}

      {changes.data && changes.data.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t("admin:appearance.history")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {changes.data.map((change) => (
                <li key={change.id} className="flex flex-col gap-0.5 py-2">
                  <span className="text-muted-foreground text-xs">
                    {new Date(change.changedAt).toLocaleString()} ·{" "}
                    {change.changedByEmail ?? change.changedBy}
                  </span>
                  <span>
                    {HISTORY_FIELDS.filter(
                      (key) =>
                        JSON.stringify(change.after[key]) !==
                        JSON.stringify(change.before[key]),
                    )
                      .map(
                        (key) =>
                          `${t(`admin:appearance.fields.${key}`)}: ${shown(change.before[key])} → ${shown(change.after[key])}`,
                      )
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
};

/** A recorded value as text; none reads as a dash. */
const shown = (value: unknown) => (typeof value === "string" ? value : "—");

const Section = ({
  title,
  help,
  children,
}: {
  readonly title: string;
  readonly help?: string;
  readonly children: React.ReactNode;
}) => (
  <section className="flex flex-col gap-3">
    <div>
      <h3 className="font-medium">{title}</h3>
      {help && <p className="text-muted-foreground text-sm">{help}</p>}
    </div>
    {children}
  </section>
);

const Swatches = ({
  value,
  disabled,
  label,
  onChange,
}: {
  readonly value: Appearance["color"] | null;
  readonly disabled: boolean;
  readonly label: (color: Appearance["color"]) => string;
  readonly onChange: (color: Appearance["color"]) => void;
}) => (
  <div className="flex flex-wrap gap-3">
    {APPEARANCE_COLORS.map((color) => (
      <button
        key={color}
        type="button"
        disabled={disabled}
        aria-pressed={value === color}
        aria-label={label(color)}
        title={label(color)}
        onClick={() => onChange(color)}
        className={cn(
          "flex flex-col items-center gap-1 text-xs",
          value === color
            ? "text-foreground font-medium"
            : "text-muted-foreground",
        )}
      >
        <span
          data-theme={color}
          className={cn(
            "bg-primary ring-offset-background size-9 rounded-full ring-offset-2",
            value === color && "ring-primary ring-2",
          )}
        />
        {label(color)}
      </button>
    ))}
  </div>
);

/** The chosen look on a small piece of the product, in both languages. */
const Preview = ({ appearance }: { readonly appearance: Appearance }) => {
  const { t } = useTranslation("admin");
  return (
    <div className="flex flex-col gap-3 @3xl:sticky @3xl:top-4 @3xl:self-start">
      <h3 className="font-medium">{t("appearance.preview")}</h3>
      <div
        data-theme={appearance.color}
        style={
          {
            fontFamily: FONT_STACKS[appearance.font],
            wordSpacing: FONT_WORD_SPACING[appearance.font],
            "--radius": RADIUS_VALUES[appearance.radius],
          } as React.CSSProperties
        }
        className="bg-card text-card-foreground flex flex-col gap-4 rounded-xl border p-5"
      >
        <span className="text-primary text-[11px] font-semibold tracking-[0.2em] uppercase">
          {t("appearance.sample.kicker")}
        </span>
        <span className="text-2xl leading-tight font-bold tracking-tight">
          {t("appearance.sample.title")}
        </span>
        <span className="text-muted-foreground text-sm">
          {t("appearance.sample.price")}
        </span>
        <div className="flex flex-wrap gap-2">
          <Button size="sm">{t("appearance.sample.start")}</Button>
          <Button size="sm" variant="outline">
            {t("appearance.sample.sales")}
          </Button>
          <Badge variant="secondary">{t("appearance.sample.free")}</Badge>
        </div>
        <div dir="rtl" className="flex flex-col gap-2 border-t pt-4">
          <span className="text-xl leading-snug font-bold">
            {t("appearance.sample.titleAr")}
          </span>
          <span className="text-muted-foreground text-sm">
            {t("appearance.sample.priceAr")}
          </span>
          <Button size="sm" className="self-start">
            {t("appearance.sample.startAr")}
          </Button>
        </div>
      </div>
    </div>
  );
};
