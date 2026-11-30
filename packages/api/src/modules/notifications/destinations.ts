import { createHmac, randomBytes } from "node:crypto";

import { and, asc, count, eq, isNull, sql } from "@workspace/db";
import {
  MAX_DESTINATIONS_PER_ACCOUNT,
  notificationDestination,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { planAllows, requireFeature } from "../plans/plans";
import { getNotificationDefaults } from "./defaults";
import { claimDeliveries } from "./delivery";
import {
  checkDestinationUrl,
  defaultTransport,
  sendOutbound,
} from "./outbound";
import { alertSettingOf } from "./recipients";
import { decryptSecret, encryptSecret } from "./secrets";
import { requireManager } from "./settings";

import type {
  CreateDestinationInput,
  DestinationAlert,
  UpdateDestinationInput,
} from "../../schema";
import type { SendResult, Transport } from "./outbound";

/**
 * Slack and webhook destinations (docs/platform/plans/notifications.md,
 * stage 4), as OpenRouter's: an account on a plan with advanced notifications
 * names a Slack channel's webhook URL or an https endpoint of its own, picks
 * the alerts it receives, and can send a test. One that keeps failing is
 * switched off and shown so, never dropped quietly. The address and the
 * signing secret are encrypted, and nothing returns or logs them.
 */

/** Slack's incoming webhooks live here and nowhere else. */
const SLACK_HOST = "hooks.slack.com";

const SIGNING_SECRET_PREFIX = "whsec_";

const error = (status: HttpStatusCode, reason: string) =>
  new HttpException(status, {
    code: `organization:notifications.destinations.error.${reason}`,
  });

/** What may be shown of a destination: never its address or secret. */
const publicColumns = {
  id: notificationDestination.id,
  kind: notificationDestination.kind,
  name: notificationDestination.name,
  hint: notificationDestination.hint,
  alerts: notificationDestination.alerts,
  disabledAt: notificationDestination.disabledAt,
  disabledReason: notificationDestination.disabledReason,
  consecutiveFailures: notificationDestination.consecutiveFailures,
  lastSentAt: notificationDestination.lastSentAt,
  createdAt: notificationDestination.createdAt,
};

export const listDestinations = async (
  organizationId: string,
  userId: string,
) => {
  await requireManager(organizationId, userId);
  return db
    .select(publicColumns)
    .from(notificationDestination)
    .where(eq(notificationDestination.organizationId, organizationId))
    .orderBy(asc(notificationDestination.createdAt));
};

/**
 * Adds a destination. A webhook's signing secret is returned here, once: it
 * is how the receiver knows a request is ours.
 */
export const createDestination = async (
  organizationId: string,
  userId: string,
  input: CreateDestinationInput,
) => {
  await requireManager(organizationId, userId);
  await requireFeature(organizationId, "advancedNotifications");
  const checked = checkDestinationUrl(input.url);
  if ("refusal" in checked) {
    throw error(HttpStatusCode.UNPROCESSABLE_ENTITY, checked.refusal);
  }
  if (input.kind === "slack" && checked.url.hostname !== SLACK_HOST) {
    throw error(HttpStatusCode.UNPROCESSABLE_ENTITY, "not_slack");
  }
  const [existing] = await db
    .select({ total: count() })
    .from(notificationDestination)
    .where(eq(notificationDestination.organizationId, organizationId));
  if ((existing?.total ?? 0) >= MAX_DESTINATIONS_PER_ACCOUNT) {
    throw error(HttpStatusCode.CONFLICT, "too_many");
  }
  const secret =
    input.kind === "webhook"
      ? `${SIGNING_SECRET_PREFIX}${randomBytes(32).toString("base64url")}`
      : null;
  const [row] = await db
    .insert(notificationDestination)
    .values({
      organizationId,
      kind: input.kind,
      name: input.name,
      urlEncrypted: encryptSecret(checked.url.toString()),
      hint: checked.url.hostname,
      secretEncrypted: secret ? encryptSecret(secret) : null,
      alerts: [...new Set(input.alerts)],
      createdBy: userId,
    })
    .returning(publicColumns);
  if (!row) {
    throw new Error("notification_destination insert returned no row");
  }
  return { destination: row, signingSecret: secret };
};

/** Its name, alerts, and on or off. Enabling one again starts its count of failures afresh. */
export const updateDestination = async (
  organizationId: string,
  userId: string,
  id: string,
  input: UpdateDestinationInput,
) => {
  await requireManager(organizationId, userId);
  if (input.isEnabled) {
    await requireFeature(organizationId, "advancedNotifications");
  }
  const [row] = await db
    .update(notificationDestination)
    .set({
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.alerts === undefined
        ? {}
        : { alerts: [...new Set(input.alerts)] }),
      ...(input.isEnabled === undefined
        ? {}
        : input.isEnabled
          ? { disabledAt: null, disabledReason: null, consecutiveFailures: 0 }
          : { disabledAt: new Date(), disabledReason: null }),
    })
    .where(
      and(
        eq(notificationDestination.id, id),
        eq(notificationDestination.organizationId, organizationId),
      ),
    )
    .returning(publicColumns);
  if (!row) {
    throw error(HttpStatusCode.NOT_FOUND, "not_found");
  }
  return row;
};

export const deleteDestination = async (
  organizationId: string,
  userId: string,
  id: string,
) => {
  await requireManager(organizationId, userId);
  const deleted = await db
    .delete(notificationDestination)
    .where(
      and(
        eq(notificationDestination.id, id),
        eq(notificationDestination.organizationId, organizationId),
      ),
    )
    .returning({ id: notificationDestination.id });
  if (deleted.length === 0) {
    throw error(HttpStatusCode.NOT_FOUND, "not_found");
  }
};

/** What an alert says to a destination: one line for Slack, and the same facts as data for a webhook. */
export interface DestinationMessage {
  /** The alert, or "test". */
  type: DestinationAlert | "test";
  /** A sentence a person reads, with a link. */
  text: string;
  organization: { id: string; name: string };
  data: Record<string, unknown>;
}

/**
 * Sends one message to one destination. A webhook's body is signed as
 * `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">` in
 * X-Lemru-Signature, so the receiver can tell it is ours and recent.
 */
const sendTo = async (
  destination: {
    kind: string;
    urlEncrypted: string;
    secretEncrypted: string | null;
  },
  message: DestinationMessage,
  now: Date,
  transport: Transport,
): Promise<SendResult> => {
  const url = decryptSecret(destination.urlEncrypted);
  if (destination.kind === "slack") {
    return sendOutbound(
      url,
      JSON.stringify({ text: message.text }),
      {},
      transport,
    );
  }
  const body = JSON.stringify({ ...message, created_at: now.toISOString() });
  const timestamp = Math.floor(now.getTime() / 1000);
  const signature = createHmac(
    "sha256",
    decryptSecret(destination.secretEncrypted ?? ""),
  )
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return sendOutbound(
    url,
    body,
    { "x-lemru-signature": `t=${timestamp},v1=${signature}` },
    transport,
  );
};

/** Why a send failed, as the customer reads it on the destination's card. Never the address. */
const reasonText = (result: SendResult) =>
  result.isDelivered
    ? ""
    : result.reason === "status"
      ? `It answered ${result.status ?? "with an error"}.`
      : {
          timeout: "It did not answer in time.",
          refused: "The connection failed.",
          unresolvable: "Its address could not be found.",
          not_public: "Its address is not on the public internet.",
          not_https: "Its address is not https.",
          has_credentials: "Its address carries a user name or password.",
        }[result.reason];

/** A test alert, sent now: the answer says whether it landed. It does not count towards switching the destination off. */
export const testDestination = async (
  organizationId: string,
  userId: string,
  id: string,
  transport: Transport = defaultTransport,
) => {
  await requireManager(organizationId, userId);
  await requireFeature(organizationId, "advancedNotifications");
  const [row] = await db
    .select({
      kind: notificationDestination.kind,
      name: notificationDestination.name,
      urlEncrypted: notificationDestination.urlEncrypted,
      secretEncrypted: notificationDestination.secretEncrypted,
      organizationName: sql<string>`(select name from organization where id = ${organizationId})`,
    })
    .from(notificationDestination)
    .where(
      and(
        eq(notificationDestination.id, id),
        eq(notificationDestination.organizationId, organizationId),
      ),
    );
  if (!row) {
    throw error(HttpStatusCode.NOT_FOUND, "not_found");
  }
  const result = await sendTo(
    row,
    {
      type: "test",
      text: `This is a test alert from ${row.organizationName}'s notification settings. Nothing needs doing.`,
      organization: { id: organizationId, name: row.organizationName },
      data: { destination: row.name },
    },
    new Date(),
    transport,
  );
  return { isDelivered: result.isDelivered, detail: reasonText(result) };
};

/**
 * Sends an alert to the account's destinations that take it, once per event:
 * each is claimed first, as an email is. A failure is counted; after the
 * staff's number of failures in a row the destination is switched off with
 * the reason, for the account to fix and enable again.
 */
export const deliverToDestinations = async ({
  organizationId,
  alert,
  eventKey,
  message,
  now = new Date(),
  transport = defaultTransport,
}: {
  organizationId: string;
  alert: DestinationAlert;
  eventKey: string;
  message: DestinationMessage;
  now?: Date;
  transport?: Transport;
}) => {
  const destinations = await db
    .select({
      id: notificationDestination.id,
      kind: notificationDestination.kind,
      urlEncrypted: notificationDestination.urlEncrypted,
      secretEncrypted: notificationDestination.secretEncrypted,
      consecutiveFailures: notificationDestination.consecutiveFailures,
    })
    .from(notificationDestination)
    .where(
      and(
        eq(notificationDestination.organizationId, organizationId),
        isNull(notificationDestination.disabledAt),
        sql`${alert} = any(${notificationDestination.alerts})`,
      ),
    );
  if (
    destinations.length === 0 ||
    !(await planAllows(organizationId, "advancedNotifications")) ||
    !(await alertSettingOf(organizationId, alert)).isEnabled
  ) {
    return 0;
  }
  const claimed = await claimDeliveries({
    organizationId,
    alert,
    eventKey,
    userIds: destinations.map((destination) => `destination:${destination.id}`),
  });
  const { destinationMaxFailures } = await getNotificationDefaults();
  let delivered = 0;
  for (const destination of destinations) {
    if (!claimed.has(`destination:${destination.id}`)) continue;
    let result: SendResult;
    try {
      result = await sendTo(destination, message, now, transport);
    } catch (cause) {
      // an unreadable stored secret: ours to fix, and the destination's id is all that is logged
      logger.error(cause, `destination ${destination.id} could not be sent to`);
      result = { isDelivered: false, reason: "refused" };
    }
    if (result.isDelivered) {
      delivered++;
      await db
        .update(notificationDestination)
        .set({ consecutiveFailures: 0, lastSentAt: now })
        .where(eq(notificationDestination.id, destination.id));
      continue;
    }
    const failures = destination.consecutiveFailures + 1;
    await db
      .update(notificationDestination)
      .set({
        consecutiveFailures: failures,
        ...(failures >= destinationMaxFailures
          ? { disabledAt: now, disabledReason: reasonText(result) }
          : {}),
      })
      .where(eq(notificationDestination.id, destination.id));
  }
  return delivered;
};
