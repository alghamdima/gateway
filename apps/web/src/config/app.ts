import env from "../../env.config";
import { version } from "../../package.json";

export const appConfig = {
  name: env.NEXT_PUBLIC_PRODUCT_NAME,
  url: env.NEXT_PUBLIC_URL,
  locale: env.NEXT_PUBLIC_DEFAULT_LOCALE,
  version,
  // the look (colour, font, corners, default mode) is set by staff in the admin: ~/lib/appearance
} as const;
