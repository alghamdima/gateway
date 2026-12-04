import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

import {
  GatewayError,
  GatewayNotConfiguredError,
} from "@workspace/gateway-client/server";
import { logger } from "@workspace/shared/logger";
import { CURRENCY, HttpException } from "@workspace/shared/utils";

import {
  createKeyThroughApiSchema,
  updateKeyThroughApiSchema,
} from "../../schema";
import {
  createKey,
  deleteKey,
  getKey,
  listKeys,
  updateKey,
} from "../keys/keys";
import { authenticateManagementKey } from "../management-keys/management-keys";
import { requireFeature } from "../plans/plans";
import {
  moveKeyToWorkspace,
  viewerIn,
  workspaceForNewKey,
} from "../workspaces/workspaces";
import { readKey } from "./auth";
import { apiError } from "./errors";
import { toSar } from "./queries";

import type { ApiKeyLimitReset } from "../../schema";
import type { KeyLimit, KeyScope } from "../keys/keys";
import type { CallingManagementKey } from "../management-keys/management-keys";
import type { Viewer } from "../workspaces/workspaces";
import type { KeyRefusal } from "./auth";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type * as z from "zod";

/**
 * /api/v1/keys, as OpenRouter's (KEYS-07, ORG-10;
 * docs/platform/plans/management-keys.md): a management key lists, makes,
 * changes and deletes the organization's API keys. Money is in SAR (ADR
 * 0017). A key is named by its id, which this API calls `hash` as
 * OpenRouter's does; the stored hash of its value is never shown. An API key
 * is refused here, and a management key everywhere else.
 */

const MICRO_SAR = 1_000_000;

const notFound = () =>
  apiError(404, "API key not found", {
    limit_source: "management_key",
    reason: "key_not_found",
    remedy_hint:
      "List the keys this management key can reach with GET /api/v1/keys.",
  });

const conflict = (message: string) => apiError(409, message);

/** What the dashboard's errors mean to an API caller. */
const MESSAGES: Record<string, string> = {
  "organization:keys.error.expiryBeyondMaxLifetime":
    "expires_at is beyond the platform's maximum key lifetime",
  "organization:plans.error.notInPlan.keyLimits":
    "A key's own limit is not in the organization's plan",
  "organization:workspaces.error.notFound": "Workspace not found",
  "organization:workspaces.error.keyNotFound": "API key not found",
};

/** The refusals the dashboard's code gives, as the API answers them; a 401 there is a 403 here. */
const REFUSAL_STATUSES = {
  400: 400,
  401: 403,
  403: 403,
  404: 404,
  409: 409,
  422: 422,
} as const satisfies Record<number, ContentfulStatusCode>;

const isRefusalStatus = (
  status: number,
): status is keyof typeof REFUSAL_STATUSES => status in REFUSAL_STATUSES;

/** The dashboard's refusals in the API's contract; anything else is a fault on our side. */
const asApiError = (error: unknown) => {
  if (
    error instanceof HttpException &&
    error.status &&
    isRefusalStatus(error.status)
  ) {
    return apiError(
      REFUSAL_STATUSES[error.status],
      (error.code && MESSAGES[error.code]) ?? "The request was refused",
    );
  }
  if (
    error instanceof GatewayError ||
    error instanceof GatewayNotConfiguredError
  ) {
    logger.error(error);
    return apiError(
      503,
      "Keys cannot be changed right now. Try again shortly.",
    );
  }
  throw error;
};

/** What to do when the key sent is not a management key. */
export const MANAGEMENT_KEY_NEEDED_HINT =
  "This route takes a management key, not an API key. An owner or admin makes one in the dashboard.";

/** No key, or a header that does not carry one, on a route that takes a management key. */
export const managementKeyNotSent = ({ message, reason }: KeyRefusal) =>
  apiError(401, message, {
    limit_source: "management_key",
    reason,
    remedy_hint: "Send a management key as Authorization: Bearer <key>.",
  });

/** A management key that was refused, as every route that takes one answers it. */
export const managementKeyRefused = ({
  status,
  message,
  reason,
}: {
  status: 401 | 403;
  message: string;
  reason: string;
}) =>
  apiError(status, message, {
    limit_source: "management_key",
    reason,
    remedy_hint:
      reason === "key_invalid"
        ? MANAGEMENT_KEY_NEEDED_HINT
        : "An owner or admin of the organization can make a new management key in the dashboard.",
  });

const enforceManagementKey = createMiddleware<{
  Variables: { managementKey: CallingManagementKey };
}>(async (c, next) => {
  const sent = readKey({ authorization: c.req.header("authorization") });
  if ("message" in sent) {
    return managementKeyNotSent(sent);
  }
  const result = await authenticateManagementKey(sent.key);
  if (!result.isAuthenticated) {
    return managementKeyRefused(result);
  }
  // a read-only key reads, and nothing else (fixed when it was made)
  // a read-only key reads: GET, and HEAD, which answers as GET does
  if (
    result.key.access === "read_only" &&
    c.req.method !== "GET" &&
    c.req.method !== "HEAD"
  ) {
    return apiError(403, "This management key is read only", {
      limit_source: "management_key",
      reason: "read_only",
      remedy_hint: "Use a management key with read and write access.",
    });
  }
  c.set("managementKey", result.key);
  return next();
});

/** Acts as its maker, who is checked to be an owner or admin on every use. */
const actorOf = (key: CallingManagementKey): Viewer => ({
  userId: key.createdBy,
  isManager: true,
});

const scopeOf = (key: CallingManagementKey): KeyScope =>
  key.workspaceId ? { workspaceId: key.workspaceId } : {};

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  limitMicroSar: number | null;
  limitReset: string | null;
  expiresAt: Date | null;
  disabledAt: Date | null;
  createdBy: string | null;
  workspaceId: string;
  createdAt: Date;
  usage: {
    total: number;
    spentAgainstLimit: number;
    lastUsedAt: Date | null;
    daily?: number;
    weekly?: number;
    monthly?: number;
  };
}

/** One key in OpenRouter's fields, the money in SAR. */
const toApi = (key: KeyRow) => ({
  hash: key.id,
  name: key.name,
  label: `${key.prefix}…`,
  disabled: key.disabledAt !== null,
  limit: key.limitMicroSar === null ? null : toSar(key.limitMicroSar),
  limit_remaining:
    key.limitMicroSar === null
      ? null
      : toSar(Math.max(0, key.limitMicroSar - key.usage.spentAgainstLimit)),
  limit_reset: key.limitReset,
  usage: toSar(key.usage.total),
  ...(key.usage.daily === undefined
    ? {}
    : {
        usage_daily: toSar(key.usage.daily),
        usage_weekly: toSar(key.usage.weekly ?? 0),
        usage_monthly: toSar(key.usage.monthly ?? 0),
      }),
  currency: CURRENCY,
  created_at: key.createdAt.toISOString(),
  last_used_at: key.usage.lastUsedAt?.toISOString() ?? null,
  expires_at: key.expiresAt?.toISOString() ?? null,
  creator_user_id: key.createdBy,
  workspace_id: key.workspaceId,
});

const toLimit = (
  limit: number | null,
  reset: ApiKeyLimitReset | null | undefined,
): KeyLimit | null =>
  limit === null
    ? null
    : { limitMicroSar: Math.round(limit * MICRO_SAR), reset: reset ?? null };

/**
 * The workspace a key goes in or moves to: the one named, else the
 * management key's own, else the Default. A workspace-scoped management key
 * reaches no other. With a member named, they must belong to it (OpenRouter's
 * 409); otherwise the maker's reach applies.
 */
/** A workspace that is not there, or not reachable, is undefined; any other failure is thrown on. */
const unlessNotFound = (error: unknown) => {
  if (error instanceof HttpException && error.status === 404) {
    return undefined;
  }
  throw error;
};

const placeFor = async (
  key: CallingManagementKey,
  workspaceId: string | undefined,
  creator: Viewer | null,
) => {
  if (key.workspaceId && workspaceId && workspaceId !== key.workspaceId) {
    return { error: apiError(404, "Workspace not found") };
  }
  const named = workspaceId ?? key.workspaceId ?? undefined;
  const placed = await workspaceForNewKey(
    key.organizationId,
    named,
    actorOf(key),
  ).catch(unlessNotFound);
  if (!placed) {
    return { error: apiError(404, "Workspace not found") };
  }
  if (creator) {
    const reachable = await workspaceForNewKey(
      key.organizationId,
      placed,
      creator,
    ).catch(unlessNotFound);
    if (!reachable) {
      return {
        error: conflict(
          "The API key creator is not a member of the target workspace. Add them to the workspace, then retry.",
        ),
      };
    }
  }
  return { workspaceId: placed };
};

const isTrue = (value: string | undefined) => value === "true";

/**
 * The body, checked against its schema; a body that does not fit is refused
 * in the API's own error contract, with what is wrong.
 */
const bodyOf = async <T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ input: T } | { error: Response }> => {
  const raw: unknown = await request.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.length ? `${first.path.join(".")}: ` : "";
    return {
      error: apiError(
        400,
        `${where}${first?.message ?? "Invalid request body"}`,
      ),
    };
  }
  return { input: parsed.data };
};

export const managementKeysApi = new Hono<{
  Variables: { managementKey: CallingManagementKey };
}>()
  .use(enforceManagementKey)
  .get("/", async (c) => {
    const key = c.var.managementKey;
    const includeDisabled = isTrue(c.req.query("include_disabled"));
    const includeExpired = isTrue(c.req.query("include_expired"));
    const workspaceId = c.req.query("workspace_id");
    const creator = c.req.query("creator_user_id");
    const offset = Math.max(
      0,
      Number.parseInt(c.req.query("offset") ?? "0", 10) || 0,
    );
    const keys = (await listKeys(key.organizationId, scopeOf(key))).filter(
      (row) =>
        (includeDisabled || row.status !== "disabled") &&
        (includeExpired || row.status !== "expired") &&
        (!workspaceId || row.workspaceId === workspaceId) &&
        (!creator || row.createdBy === creator),
    );
    return c.json({ data: keys.slice(offset).map(toApi) });
  })
  .get("/:hash", async (c) => {
    const key = c.var.managementKey;
    const found = await getKey(
      key.organizationId,
      c.req.param("hash"),
      scopeOf(key),
    );
    return found ? c.json({ data: toApi(found) }) : notFound();
  })
  .post("/", async (c) => {
    const key = c.var.managementKey;
    const body = await bodyOf(c.req.raw, createKeyThroughApiSchema);
    if ("error" in body) {
      return body.error;
    }
    const { input } = body;
    if (input.limit_reset != null && input.limit == null) {
      return apiError(400, "limit_reset needs a limit");
    }
    const now = new Date();
    const expiresAt =
      input.expires_at === undefined
        ? undefined
        : input.expires_at === null
          ? null
          : new Date(input.expires_at);
    if (expiresAt && expiresAt <= now) {
      return apiError(400, "expires_at must be in the future");
    }
    // whose key it is, as OpenRouter's: omitted, the member who made the management key (its
    // example creates a key without the field and answers with a creator); a member named, theirs;
    // null, the organization's own key, which no member's budget policy or leaving touches
    let creator: Viewer | null = actorOf(key);
    if (input.creator_user_id === null) {
      creator = null;
    } else if (input.creator_user_id !== undefined) {
      const member = await viewerIn(key.organizationId, input.creator_user_id);
      if (!member) {
        return conflict("creator_user_id is not a member of the organization");
      }
      creator = member;
    }
    const place = await placeFor(key, input.workspace_id, creator);
    if ("error" in place) {
      return place.error;
    }
    try {
      const created = await createKey({
        organizationId: key.organizationId,
        userId: creator?.userId ?? null,
        managementKeyId: key.id,
        workspaceId: place.workspaceId,
        name: input.name,
        limit:
          input.limit === undefined
            ? undefined
            : toLimit(input.limit, input.limit_reset),
        expiresAt,
      });
      const found = await getKey(key.organizationId, created.apiKey.id);
      return c.json(
        { data: found ? toApi(found) : null, key: created.key },
        201,
      );
    } catch (error) {
      return asApiError(error);
    }
  })
  .patch("/:hash", async (c) => {
    const key = c.var.managementKey;
    const body = await bodyOf(c.req.raw, updateKeyThroughApiSchema);
    if ("error" in body) {
      return body.error;
    }
    const { input } = body;
    const hash = c.req.param("hash");
    const found = await getKey(key.organizationId, hash, scopeOf(key));
    if (!found) {
      return notFound();
    }
    // a reset alone changes the reset of the key's limit; a key with no limit has none to reset
    if (
      input.limit === undefined &&
      input.limit_reset != null &&
      found.limitMicroSar === null
    ) {
      return apiError(400, "limit_reset needs a limit");
    }
    const currentReset = found.limitReset;
    const limitChanges =
      input.limit !== undefined || input.limit_reset !== undefined;
    const limit =
      input.limit !== undefined
        ? toLimit(
            input.limit,
            input.limit_reset === undefined ? currentReset : input.limit_reset,
          )
        : found.limitMicroSar === null
          ? null
          : {
              limitMicroSar: found.limitMicroSar,
              reset: input.limit_reset ?? null,
            };
    try {
      // everything that can refuse is checked before anything changes
      let moveTo: string | undefined;
      if (input.workspace_id && input.workspace_id !== found.workspaceId) {
        // a member's key moves only where its member belongs (OpenRouter's 409)
        const creator = found.createdBy
          ? ((await viewerIn(key.organizationId, found.createdBy)) ?? null)
          : null;
        if (found.createdBy && !creator) {
          return conflict(
            "The API key creator is no longer a member of the organization, so the key cannot move. Delete it, or make a new key in the target workspace.",
          );
        }
        const place = await placeFor(key, input.workspace_id, creator);
        if ("error" in place) {
          return place.error;
        }
        moveTo = place.workspaceId;
      }
      if (limitChanges && limit) {
        await requireFeature(key.organizationId, "keyLimits");
      }
      if (
        input.name !== undefined ||
        input.disabled !== undefined ||
        limitChanges
      ) {
        await updateKey(
          key.organizationId,
          hash,
          {
            name: input.name,
            disabled: input.disabled,
            limit: limitChanges ? limit : undefined,
          },
          undefined,
          scopeOf(key),
        );
      }
      // the move last: the record is already as asked, and a move's gateway step is retried by its job
      if (moveTo) {
        await moveKeyToWorkspace({
          organizationId: key.organizationId,
          keyId: hash,
          workspaceId: moveTo,
          viewer: actorOf(key),
        });
      }
      const updated = await getKey(key.organizationId, hash);
      return updated ? c.json({ data: toApi(updated) }) : notFound();
    } catch (error) {
      return asApiError(error);
    }
  })
  .delete("/:hash", async (c) => {
    const key = c.var.managementKey;
    try {
      const isDeleted = await deleteKey(
        key.organizationId,
        c.req.param("hash"),
        undefined,
        scopeOf(key),
      );
      return isDeleted ? c.json({ deleted: true }) : notFound();
    } catch (error) {
      return asApiError(error);
    }
  });
