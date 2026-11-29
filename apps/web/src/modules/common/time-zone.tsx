"use client";

import { createContext, useContext } from "react";

import { useTranslation } from "@workspace/i18n";

/**
 * The platform's time zone (owner, 2026-11-29: Saudi time; staff may change
 * it): the zone every limit's day, week and month start in, and the activity's
 * days. Given by the server once, read by any page that names it.
 */
const PlatformTimeZone = createContext("Asia/Riyadh");

export const PlatformTimeZoneProvider = ({
  timeZone,
  children,
}: {
  readonly timeZone: string;
  readonly children: React.ReactNode;
}) => (
  <PlatformTimeZone.Provider value={timeZone}>
    {children}
  </PlatformTimeZone.Provider>
);

export const usePlatformTimeZone = () => useContext(PlatformTimeZone);

/** The zone in words, as "Saudi time", for texts such as "midnight {{zone}}". */
export const useTimeZoneName = () => {
  const { t } = useTranslation("common");
  const timeZone = usePlatformTimeZone();
  return t(`timeZones.${timeZone.replace("/", "_")}`, {
    defaultValue: timeZone,
  });
};
