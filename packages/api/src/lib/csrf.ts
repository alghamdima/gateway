import { except } from "hono/combine";
import { csrf } from "hono/csrf";

/**
 * Cross-site request forgery protection for the app's routes, which a browser calls with the
 * user's cookies: an unsafe request whose body a form could send is refused unless it comes from a
 * trusted origin. The public API (/api/v1) is left out: it is called with an API key in the
 * Authorization header, never a browser's cookies, so a forged form cannot reach it, and an SDK's
 * DELETE, sent with no body and no Content-Type (read as a form), was refused (C8, batches).
 */
export const csrfGuard = (
  isTrusted: (origin: string, requestUrl: string) => boolean,
) =>
  except(
    "/api/v1/*",
    csrf({ origin: (origin, c) => isTrusted(origin, c.req.url) }),
  );
