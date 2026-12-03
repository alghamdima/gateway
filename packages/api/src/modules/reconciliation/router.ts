import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";

import { publicOrigin } from "../../lib/public-origin";
import { applyPendingAccess } from "../access-policies/sync";
import { deleteExpiredBatches } from "../batches/batches";
import { runEndpointStatsJob } from "../catalog/stats-job";
import { runCreditExpiryJob } from "../credits/expiry";
import { applyPendingPolicies } from "../data-policy/policy";
import { disableKeysOfLeavers } from "../keys/leavers";
import { runKeyLifetimeJob } from "../keys/lifetime";
import { withGateway } from "../model-prices/gateway";
import {
  runModelPricesJob,
  runModelPriceSuggestionsJob,
} from "../model-prices/jobs";
import { checkLowBalances } from "../notifications/low-balance";
import {
  alertModelDeprecations,
  alertNewModels,
  sendPriceDropDigests,
} from "../notifications/model-alerts";
import { checkSpendAlerts } from "../notifications/spend-alerts";
import { checkProviderAlerts } from "../notifications/staff-alerts";
import { syncWorkspaceTeams } from "../workspaces/workspaces";
import { runDailyReconciliation } from "./daily";
import { env } from "./env";

import type { Context } from "hono";

const isAuthorized = (header: string | undefined) => {
  const secret = env.CRON_SECRET;
  if (!secret || !header) {
    return false;
  }
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
};

const reconcileYesterday = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const result = await runDailyReconciliation({
    origin: publicOrigin(c.req.url),
  });
  return c.json({
    id: result.id,
    status: result.status,
    alerted: result.alerted,
  });
};

const lowBalances = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await checkLowBalances({ origin: publicOrigin(c.req.url) }));
};

/** Retirement notices and new models, hourly: each tells an account once. */
const modelAlerts = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const origin = publicOrigin(c.req.url);
  return c.json({
    deprecations: await alertModelDeprecations({ origin }),
    newModels: await alertNewModels({ origin }),
  });
};

/** A budget or a key's limit reaching a share of itself, every few minutes. */
const spendAlerts = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await checkSpendAlerts({ origin: publicOrigin(c.req.url) }));
};

/** For staff: a limit of ours with a provider nearly used up, or a provider refusing our account. */
const providerAlerts = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(
    await withGateway((gateway) =>
      checkProviderAlerts({ origin: publicOrigin(c.req.url), gateway }),
    ),
  );
};

/** The daily digest of price drops on endpoints each account used recently. */
const priceDrops = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(
    await sendPriceDropDigests({ origin: publicOrigin(c.req.url) }),
  );
};

const dataPolicies = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json({
    ...(await applyPendingPolicies()),
    accessPolicies: await applyPendingAccess(),
  });
};

const modelPrices = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const { pushed, check, repaired, orphansDeleted, drafts } =
    await runModelPricesJob();
  return c.json({
    pushed,
    repaired: repaired ?? null,
    orphansDeleted,
    drift: check.drift.length,
    draftsCreated: drafts.created,
  });
};

const creditExpiry = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await runCreditExpiryJob());
};

const modelPriceSuggestions = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(
    await runModelPriceSuggestionsJob({ origin: publicOrigin(c.req.url) }),
  );
};

const batchRetention = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json({
    deleted: await withGateway((gateway) =>
      deleteExpiredBatches(new Date(), gateway),
    ),
  });
};

const keyLifetime = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await runKeyLifetimeJob());
};

const workspaceTeams = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await withGateway((gateway) => syncWorkspaceTeams(gateway)));
};

const leaverKeys = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await withGateway((gateway) => disableKeysOfLeavers(gateway)));
};

const endpointStats = async (c: Context) => {
  if (!isAuthorized(c.req.header("authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.json(await runEndpointStatsJob());
};

/**
 * /api/internal: jobs a scheduler calls with `Authorization: Bearer
 * <CRON_SECRET>`. Without CRON_SECRET set, every call is refused. GET is
 * accepted because some schedulers (Vercel Cron) only send GET; a POST must
 * carry a JSON content type to pass the CSRF check.
 *
 * - /reconciliation: once a day, after 00:00 UTC (step 10.1)
 * - /low-balance: hourly (step 10.2)
 * - /model-alerts: hourly; a model in recent use scheduled to be retired, and
 *   new models, each told once (CAT-15, ORG-09)
 * - /spend-alerts: every five minutes; a workspace budget, a member budget or
 *   a key's limit reaching a share of itself (ORG-09)
 * - /provider-alerts: every five minutes; tells staff when a limit of ours with
 *   a provider is nearly used up or a provider refuses our account (ADR 0023)
 * - /price-drops: daily; the digest of price drops on endpoints in recent use
 * - /data-policy: every few minutes; pushes data policies whose keys do not
 *   carry them yet, after a gateway failure (step D2), and the same for the
 *   access policies of a workspace
 * - /model-prices: every minute; pushes model prices whose time has come or
 *   that the gateway lacks, and mends drift (ADMIN-09, ADR 0018)
 * - /model-price-suggestions: daily, after the gateway's own 24 h price sync;
 *   proposes the datasheet's prices that differ from ours (ADR 0018)
 * - /credit-expiry: hourly; expires what is left of credit lots past their
 *   expiry date, idempotently (BILL-17, ADR 0019)
 * - /workspace-teams: every minute; puts each key's gateway key under its
 *   workspace's team (SPEC B2): the keys made before workspaces, and any move
 *   the gateway did not take.
 * - /key-lifetime: hourly; cuts keys that would outlive the maximum key
 *   lifetime, in the gateway and the database, finishing what a failure left
 *   when staff shortened it (ADMIN-12), idempotently
 * - /leaver-keys: every minute; disables, in the gateway and here, the keys
 *   of members who left their organization (SPEC C2, migration 0059)
 * - /endpoint-stats: every five minutes; copies what each endpoint did, hour
 *   by hour, from the gateway's log into the catalog's statistics, replacing
 *   whole hours (CAT-11, CAT-12)
 * - /batch-retention: hourly; deletes at the provider the prompts and results
 *   of batches past the period staff keep them for (C8,
 *   catalog_settings.batch_keep_days), idempotently
 */
export const internalRouter = new Hono()
  .get("/reconciliation", reconcileYesterday)
  .post("/reconciliation", reconcileYesterday)
  .get("/low-balance", lowBalances)
  .post("/low-balance", lowBalances)
  .get("/model-alerts", modelAlerts)
  .post("/model-alerts", modelAlerts)
  .get("/price-drops", priceDrops)
  .post("/price-drops", priceDrops)
  .get("/spend-alerts", spendAlerts)
  .post("/spend-alerts", spendAlerts)
  .get("/provider-alerts", providerAlerts)
  .post("/provider-alerts", providerAlerts)
  .get("/data-policy", dataPolicies)
  .post("/data-policy", dataPolicies)
  .get("/model-prices", modelPrices)
  .post("/model-prices", modelPrices)
  .get("/model-price-suggestions", modelPriceSuggestions)
  .post("/model-price-suggestions", modelPriceSuggestions)
  .get("/credit-expiry", creditExpiry)
  .post("/credit-expiry", creditExpiry)
  .get("/batch-retention", batchRetention)
  .post("/batch-retention", batchRetention)
  .get("/key-lifetime", keyLifetime)
  .post("/key-lifetime", keyLifetime)
  .get("/workspace-teams", workspaceTeams)
  .post("/workspace-teams", workspaceTeams)
  .get("/leaver-keys", leaverKeys)
  .post("/leaver-keys", leaverKeys)
  .get("/endpoint-stats", endpointStats)
  .post("/endpoint-stats", endpointStats);
