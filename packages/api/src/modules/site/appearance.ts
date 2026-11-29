import { desc, eq } from "@workspace/db";
import {
  appearanceSettings,
  appearanceSettingsChange,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type {
  AppearanceColor,
  AppearanceFont,
  AppearanceMode,
  AppearanceRadius,
} from "@workspace/db/schema";

/**
 * How the product looks (owner, 2026-11-29): the brand colour, font and
 * corner radius staff choose for the site and the customer dashboard, the
 * mode a new visitor starts in, and the admin's own colour. One row, made by
 * migration 0067; each change is recorded in appearance_settings_change in the
 * same transaction, and in the admin audit log by the route.
 */

export interface Appearance {
  color: AppearanceColor;
  font: AppearanceFont;
  radius: AppearanceRadius;
  defaultMode: AppearanceMode;
  /** null: the admin looks like the site. */
  adminColor: AppearanceColor | null;
}

const SETTINGS_ID = 1;

/** What the site uses when the row cannot be read: the look it shipped with. */
export const DEFAULT_APPEARANCE: Appearance = {
  color: "orange",
  font: "jakarta-kufi",
  radius: "medium",
  defaultMode: "system",
  adminColor: null,
};

const columns = {
  color: appearanceSettings.color,
  font: appearanceSettings.font,
  radius: appearanceSettings.radius,
  defaultMode: appearanceSettings.defaultMode,
  adminColor: appearanceSettings.adminColor,
  updatedAt: appearanceSettings.updatedAt,
  updatedBy: appearanceSettings.updatedBy,
};

const valuesOf = ({
  color,
  font,
  radius,
  defaultMode,
  adminColor,
}: Appearance): Appearance => ({
  color,
  font,
  radius,
  defaultMode,
  adminColor,
});

const missingRow = () =>
  // the migration creates the row and nothing deletes it
  new Error("appearance_settings has no row: run the database migrations");

export const getAppearanceSettings = async () => {
  const [row] = await db
    .select(columns)
    .from(appearanceSettings)
    .where(eq(appearanceSettings.id, SETTINGS_ID));
  if (!row) {
    throw missingRow();
  }
  return row;
};

/** What every page needs to draw itself; nothing about who set it. */
export const getAppearance = async (): Promise<Appearance> =>
  valuesOf(await getAppearanceSettings());

export const updateAppearance = async ({
  staffId,
  ...input
}: Appearance & { staffId: string }) =>
  db.transaction(async (tx) => {
    // lock the row so two staff saving at once are recorded in order
    const [current] = await tx
      .select(columns)
      .from(appearanceSettings)
      .where(eq(appearanceSettings.id, SETTINGS_ID))
      .for("update");
    if (!current) {
      throw missingRow();
    }
    const [settings] = await tx
      .update(appearanceSettings)
      .set({ ...valuesOf(input), updatedAt: new Date(), updatedBy: staffId })
      .where(eq(appearanceSettings.id, SETTINGS_ID))
      .returning(columns);
    if (!settings) {
      throw missingRow();
    }
    const before = { ...valuesOf(current) };
    const after = { ...valuesOf(settings) };
    await tx
      .insert(appearanceSettingsChange)
      .values({ before, after, changedBy: staffId });
    return { settings, before, after };
  });

/** The latest changes, newest first, with who made each. */
export const getAppearanceChanges = async (limit = 50) =>
  db
    .select({
      id: appearanceSettingsChange.id,
      before: appearanceSettingsChange.before,
      after: appearanceSettingsChange.after,
      changedAt: appearanceSettingsChange.changedAt,
      changedBy: appearanceSettingsChange.changedBy,
      changedByEmail: user.email,
    })
    .from(appearanceSettingsChange)
    .leftJoin(user, eq(user.id, appearanceSettingsChange.changedBy))
    .orderBy(desc(appearanceSettingsChange.id))
    .limit(limit);
