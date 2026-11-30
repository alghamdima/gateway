import { getOrigin } from "@workspace/shared/utils";

/**
 * The site's public address, for links that leave the app (emails, a payment
 * provider's return and webhook URLs). Behind the reverse proxy, and for the
 * scheduled jobs that call the app on localhost, a request's own URL is the
 * internal one: `URL` names the public one. Without it (local development)
 * the request's own origin is the site.
 */
export const publicOrigin = (requestUrl: string) =>
  (process.env.URL ? getOrigin(process.env.URL) : null) ??
  new URL(requestUrl).origin;
