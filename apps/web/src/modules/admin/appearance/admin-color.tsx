"use client";

import { useLayoutEffect } from "react";

/**
 * The admin's own colour (owner, 2026-11-29), so staff always know they are
 * in the admin. Set on the page itself, so menus and dialogs opened outside
 * the layout take it too; put back to the site's colour on leaving.
 */
export const AdminColor = ({ color }: { readonly color: string }) => {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = color;
    return () => {
      root.dataset.theme = root.dataset.siteTheme ?? color;
    };
  }, [color]);
  return (
    // before the first paint, so the admin never flashes the site's colour
    <script
      // eslint-disable-next-line react/no-danger -- a fixed value from our own settings
      dangerouslySetInnerHTML={{
        __html: `document.documentElement.dataset.theme=${JSON.stringify(color)}`,
      }}
    />
  );
};
