import { eq } from "@workspace/db";
import { accountSettings } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/**
 * The platform's time zone (owner, 2026-11-29: Saudi time, as the platform is
 * in Saudi Arabia; staff may change it in the account settings). Every limit's
 * window is cut in it by the database (platform_time_zone(), migration 0068);
 * the activity's days and the dates people read follow it here.
 */

const DEFAULT_TIME_ZONE = "Asia/Riyadh";
const DAY_MS = 24 * 60 * 60 * 1000;

export const getPlatformTimeZone = async (): Promise<string> => {
  const [row] = await db
    .select({ timeZone: accountSettings.timeZone })
    .from(accountSettings)
    .where(eq(accountSettings.id, 1));
  return row?.timeZone ?? DEFAULT_TIME_ZONE;
};

/** The calendar day (YYYY-MM-DD) an instant falls on in a zone. */
export const localDay = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/** How far a zone is ahead of UTC at an instant, in milliseconds. */
const offsetAt = (at: Date, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(at)
      .map((part) => [part.type, Number(part.value)]),
  );
  const wall = Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
  return wall - Math.floor(at.getTime() / 1000) * 1000;
};

/** How far a zone is ahead of UTC at an instant, in seconds. */
export const utcOffsetSeconds = (at: Date, timeZone: string) =>
  offsetAt(at, timeZone) / 1000;

/** The instant a calendar day (YYYY-MM-DD) starts in a zone. */
export const startOfLocalDay = (day: string, timeZone: string) => {
  const midnightAsUtc = Date.parse(`${day}T00:00:00Z`);
  // the zone's offset at that midnight: guessed from noon, then read at the guess
  const guess =
    midnightAsUtc - offsetAt(new Date(midnightAsUtc + DAY_MS / 2), timeZone);
  return new Date(midnightAsUtc - offsetAt(new Date(guess), timeZone));
};

/** The last `days` calendar days in a zone, oldest first, today included. */
export const lastLocalDays = (days: number, now: Date, timeZone: string) => {
  const today = Date.parse(`${localDay(now, timeZone)}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) =>
    new Date(today - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
  );
};
