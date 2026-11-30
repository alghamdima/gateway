import { eq } from "@workspace/db";
import {
  accountPlan,
  organization,
  organizationRateLimit,
  plan,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

/**
 * An organization's rate limits (ADR 0022): its plan's, unless staff gave it
 * limits of its own, which replace all three. The credits plugin reads both on
 * each request, so a change here applies to the next one.
 */

/** Requests a second, requests a minute and tokens a minute; null is no limit of that kind. */
export interface RateLimits {
  requestsPerSecond: number | null;
  requestsPerMinute: number | null;
  tokensPerMinute: number | null;
}

export interface OrganizationRateLimit {
  /** The organization's own limits; null while it follows its plan. */
  own: (RateLimits & { updatedBy: string; updatedAt: Date }) | null;
  /** The plan it is on and that plan's limits. */
  plan: RateLimits & { id: string; name: string };
}

const limitsOf = (row: RateLimits): RateLimits => ({
  requestsPerSecond: row.requestsPerSecond,
  requestsPerMinute: row.requestsPerMinute,
  tokensPerMinute: row.tokensPerMinute,
});

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, { code: "error.notFound" });

export const getOrganizationRateLimit = async (
  organizationId: string,
): Promise<OrganizationRateLimit> => {
  const [row] = await db
    .select({ plan, own: organizationRateLimit })
    .from(accountPlan)
    .innerJoin(plan, eq(plan.id, accountPlan.planId))
    .leftJoin(
      organizationRateLimit,
      eq(organizationRateLimit.organizationId, accountPlan.organizationId),
    )
    .where(eq(accountPlan.organizationId, organizationId));
  if (!row) {
    throw notFound();
  }
  return {
    own: row.own
      ? {
          ...limitsOf(row.own),
          updatedBy: row.own.updatedBy,
          updatedAt: row.own.updatedAt,
        }
      : null,
    plan: { id: row.plan.id, name: row.plan.name, ...limitsOf(row.plan) },
  };
};

export interface SetOrganizationRateLimitInput extends RateLimits {
  organizationId: string;
  staffId: string;
}

/**
 * Gives the organization limits of its own; all three null is no limit at all.
 * Returns what it replaced and what it set, for the audit log.
 */
export const setOrganizationRateLimit = async ({
  organizationId,
  staffId,
  ...limits
}: SetOrganizationRateLimitInput) =>
  db.transaction(async (tx) => {
    const [org] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!org) {
      throw notFound();
    }
    const [current] = await tx
      .select()
      .from(organizationRateLimit)
      .where(eq(organizationRateLimit.organizationId, organizationId));
    const values = {
      ...limitsOf(limits),
      updatedBy: staffId,
      updatedAt: new Date(),
    };
    await tx
      .insert(organizationRateLimit)
      .values({ organizationId, ...values })
      .onConflictDoUpdate({
        target: organizationRateLimit.organizationId,
        set: values,
      });
    return {
      before: current ? limitsOf(current) : null,
      after: limitsOf(limits),
    };
  });

/** Puts the organization back on its plan's limits. Returns what it removed, or null when it had none. */
export const removeOrganizationRateLimit = async (organizationId: string) => {
  const [removed] = await db
    .delete(organizationRateLimit)
    .where(eq(organizationRateLimit.organizationId, organizationId))
    .returning();
  return { before: removed ? limitsOf(removed) : null, after: null };
};
