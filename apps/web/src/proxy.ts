import { i18nRouter } from "next-i18n-router";

import { config as i18nConfig } from "@workspace/i18n";
import { getLocaleFromRequest } from "@workspace/i18n/server";

import { appConfig } from "~/config/app";

import env from "../env.config";

import type { NextRequest } from "next/server";

export const proxy = (request: NextRequest) =>
  i18nRouter(request, {
    locales: i18nConfig.locales,
    defaultLocale:
      appConfig.locale || env.DEFAULT_LOCALE || i18nConfig.defaultLocale,
    localeCookie: i18nConfig.cookie,
    localeDetector: getLocaleFromRequest,
  });

export const config = {
  // every page, but not the API, Next's own files or a file by its extension
  // (icons, images, robots.txt, the sitemap and manifest). Only real file
  // extensions are left out: a page whose path has a dot, as most model ids
  // do (/models/openai/gpt-4.1), still needs its locale.
  matcher:
    "/((?!api|static|_next|.*\\.(?:ico|png|jpe?g|gif|svg|webp|avif|txt|xml|webmanifest|json|js|css|map|woff2?|ttf|otf|pdf|mp4|webm)$).*)",
  unstable_allowDynamic: ["**/node_modules/lodash*/**/*.js"],
};
