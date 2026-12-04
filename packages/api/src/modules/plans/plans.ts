import { and, asc, desc, eq, sql } from "@workspace/db";
import {
  accountPlan,
  accountSettings,
  creditAccount,
  enterpriseTerms,
  member,
  organization,
  personalAccount,
  PLAN_FEATURES,
  plan,
  planChange,
  planFeature,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { getCatalogSettings } from "../catalog/settings";
import { getCreditTerms, getPricingSettings } from "../pricing/pricing";
import { listOfferedWithKeys } from "../v1/models";

import type { PlanChangeKind, PlanFeature, PlanId } from "@workspace/db/schema";

/**
 * Plans (SPEC B3, PLANS-01, PLANS-05; docs/platform/plans/plans-foundation.md):
 * the plan an account is on, and the one check a feature makes against it.
 */

export type PlanFeatures = Record<PlanFeature, boolean>;

const noFeatures = (): PlanFeatures =>
  Object.fromEntries(
    PLAN_FEATURES.map((feature) => [feature, false]),
  ) as Record<PlanFeature, boolean>;

/** Every plan, cheapest first, with what it includes. */
export const listPlans = async () => {
  const [plans, features] = await Promise.all([
    db.select().from(plan).orderBy(asc(plan.sortOrder)),
    db.select().from(planFeature),
  ]);
  return plans.map((row) => {
    const included = noFeatures();
    for (const feature of features) {
      if (feature.planId === row.id) {
        included[feature.feature] = feature.isEnabled;
      }
    }
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      isDefault: row.isDefault,
      features: included,
      topupFeeBps: row.topupFeeBps,
      topupFeeMinMicroSar: row.topupFeeMinMicroSar,
      maxWorkspaces: row.maxWorkspaces,
      requestsPerSecond: row.requestsPerSecond,
      requestsPerMinute: row.requestsPerMinute,
      tokensPerMinute: row.tokensPerMinute,
      updatedAt: row.updatedAt,
    };
  });
};

/** The plans an account may choose itself (SPEC C3, owner 2026-11-29); Enterprise is through us. */
export const SELF_SERVE_PLANS = [
  "free",
  "standard",
  "business",
] as const satisfies readonly PlanId[];

const DAY_MS = 86_400_000;

const planError = (status: HttpStatusCode, reason: string, message?: string) =>
  new HttpException(status, {
    code: `organization:plans.error.${reason}`,
    ...(message ? { message } : {}),
  });

type PlansTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The Free plan holds no credit (owner, 2026-11-29): any credit arriving moves
 * an account to Standard, so a move to Free while it holds some is refused,
 * whoever asks.
 */
const refuseFreeWithCredit = async (
  tx: PlansTransaction,
  organizationId: string,
  planId: PlanId,
) => {
  if (planId !== "free") return;
  const [account] = await tx
    .select({ balance: creditAccount.balance })
    .from(creditAccount)
    .where(eq(creditAccount.organizationId, organizationId));
  if ((account?.balance ?? 0) > 0) {
    throw planError(HttpStatusCode.CONFLICT, "freeWithCredit");
  }
};

/** When the account may next change plan itself: after the wait since its last own change. */
const nextOwnChangeAt = async (
  tx: Pick<typeof db, "select">,
  organizationId: string,
) => {
  const [[settings], [last]] = await Promise.all([
    tx
      .select({ waitDays: accountSettings.planChangeWaitDays })
      .from(accountSettings),
    tx
      .select({ changedAt: planChange.changedAt })
      .from(planChange)
      .where(
        and(
          eq(planChange.organizationId, organizationId),
          eq(planChange.kind, "account_moved"),
          sql`${planChange.after}->>'source' = 'customer'`,
        ),
      )
      .orderBy(desc(planChange.changedAt))
      .limit(1),
  ]);
  const waitDays = settings?.waitDays ?? 0;
  return {
    waitDays,
    nextAt:
      last && waitDays > 0
        ? new Date(last.changedAt.getTime() + waitDays * DAY_MS)
        : null,
  };
};

/**
 * The owner or an admin changes the account's plan (SPEC C3, PLANS-07): to
 * Free, Standard or Business, never to or from Enterprise, which is through
 * us; not again before the staff-set wait since the last change it made; and
 * not to Free while it holds credit. Recorded with who made it.
 */
export const changeOwnPlan = async ({
  organizationId,
  planId,
  viewer,
  now = new Date(),
}: {
  organizationId: string;
  planId: PlanId;
  viewer: { userId: string; isManager: boolean };
  now?: Date;
}) => {
  if (!viewer.isManager) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
  if (!(SELF_SERVE_PLANS as readonly PlanId[]).includes(planId)) {
    throw planError(HttpStatusCode.FORBIDDEN, "throughUs");
  }
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(accountPlan)
      .where(eq(accountPlan.organizationId, organizationId))
      .for("update");
    if (!current) {
      throw notFound();
    }
    if (current.planId === "enterprise") {
      throw planError(HttpStatusCode.FORBIDDEN, "throughUs");
    }
    if (current.planId === planId) {
      return { before: { planId }, after: { planId } };
    }
    const { nextAt } = await nextOwnChangeAt(tx, organizationId);
    if (nextAt && nextAt.getTime() > now.getTime()) {
      throw planError(
        HttpStatusCode.CONFLICT,
        "tooSoon",
        `The plan can be changed again from ${nextAt.toISOString()}.`,
      );
    }
    await refuseFreeWithCredit(tx, organizationId, planId);
    const before = { planId: current.planId, note: current.note };
    const after = { planId, note: current.note, source: "customer" };
    await tx
      .update(accountPlan)
      .set({ planId, updatedAt: now, updatedBy: viewer.userId })
      .where(eq(accountPlan.organizationId, organizationId));
    await record(tx, {
      kind: "account_moved",
      planId,
      organizationId,
      before,
      after,
      changedBy: viewer.userId,
      changedAt: now,
    });
    return { before, after };
  });
};

/** The plan an account is on, with what it includes and the plans that include each feature. */
export const getAccountPlan = async (organizationId: string) => {
  const [row] = await db
    .select({
      planId: accountPlan.planId,
      note: accountPlan.note,
      accountName: organization.name,
      personalOf: personalAccount.userId,
    })
    .from(accountPlan)
    .innerJoin(organization, eq(organization.id, accountPlan.organizationId))
    .leftJoin(
      personalAccount,
      eq(personalAccount.organizationId, accountPlan.organizationId),
    )
    .where(eq(accountPlan.organizationId, organizationId));
  if (!row) {
    // every organization has one (trigger, migration 0051): its absence is a broken database
    throw new Error(`organization ${organizationId} has no plan`);
  }
  const plans = await listPlans();
  const current = plans.find((item) => item.id === row.planId);
  if (!current) {
    throw new Error(`plan ${row.planId} does not exist`);
  }
  const change = await nextOwnChangeAt(db, organizationId);
  return {
    id: current.id,
    name: current.name,
    description: current.description,
    features: current.features,
    note: row.note,
    /**
     * The account the plan belongs to: a plan is one account's, a personal
     * account's or an organization's, never a user's across their accounts
     * (ADR 0020), so every page that shows it names the account.
     */
    account: { name: row.accountName, isPersonal: row.personalOf !== null },
    /** Changing plan itself (SPEC C3): which it may choose, the wait, and from when it may next change. */
    change: {
      choices: current.id === "enterprise" ? [] : [...SELF_SERVE_PLANS],
      waitDays: change.waitDays,
      nextAt:
        change.nextAt && change.nextAt.getTime() > Date.now()
          ? change.nextAt
          : null,
    },
    /** Each plan's name, fee and workspace limit, for the choice. */
    plans: plans.map(
      ({ id, name, topupFeeBps, topupFeeMinMicroSar, maxWorkspaces }) => ({
        id,
        name,
        topupFeeBps,
        topupFeeMinMicroSar,
        maxWorkspaces,
      }),
    ),
    /** For a locked feature: the plans that include it, cheapest first. */
    includedIn: Object.fromEntries(
      PLAN_FEATURES.map((feature) => [
        feature,
        plans
          .filter((item) => item.features[feature])
          .map(({ id, name }) => ({ id, name })),
      ]),
    ) as Record<PlanFeature, { id: PlanId; name: string }[]>,
  };
};

/**
 * The plan of each account the user is in, their personal account first and
 * then their organizations by name: each account has its own plan, so the
 * page of one shows where the others stand.
 */
export const listPlansOfUser = async (userId: string) => {
  const rows = await db
    .select({
      organizationId: organization.id,
      slug: organization.slug,
      name: organization.name,
      personalOf: personalAccount.userId,
      planId: plan.id,
      planName: plan.name,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(accountPlan, eq(accountPlan.organizationId, organization.id))
    .innerJoin(plan, eq(plan.id, accountPlan.planId))
    .leftJoin(
      personalAccount,
      eq(personalAccount.organizationId, organization.id),
    )
    .where(eq(member.userId, userId))
    .orderBy(asc(organization.name));
  return rows
    .map(({ personalOf, ...row }) => ({
      ...row,
      isPersonal: personalOf !== null,
    }))
    .sort((a, b) => Number(b.isPersonal) - Number(a.isPersonal));
};

/** Whether the account's plan includes the feature. One query: called on every guarded change. */
export const planAllows = async (
  organizationId: string,
  feature: PlanFeature,
) => {
  const [row] = await db
    .select({ isEnabled: planFeature.isEnabled })
    .from(accountPlan)
    .innerJoin(
      planFeature,
      and(
        eq(planFeature.planId, accountPlan.planId),
        eq(planFeature.feature, feature),
      ),
    )
    .where(eq(accountPlan.organizationId, organizationId));
  return row?.isEnabled ?? false;
};

/**
 * Refuses, with 403 and the feature's own message, a change the account's plan
 * does not include. Called only for setting or tightening: removing what the
 * account set while on a richer plan is always allowed (plans-foundation.md).
 */
export const requireFeature = async (
  organizationId: string,
  feature: PlanFeature,
) => {
  if (!(await planAllows(organizationId, feature))) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: `organization:plans.error.notInPlan.${feature}`,
    });
  }
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const record = (
  tx: Tx,
  change: {
    kind: PlanChangeKind;
    planId?: PlanId;
    organizationId?: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    changedBy: string;
    /** Defaults to the database's now. */
    changedAt?: Date;
  },
) =>
  tx.insert(planChange).values({
    ...(change.changedAt ? { changedAt: change.changedAt } : {}),
    kind: change.kind,
    planId: change.planId ?? null,
    organizationId: change.organizationId ?? null,
    before: change.before ?? null,
    after: change.after ?? null,
    changedBy: change.changedBy,
  });

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, { code: "error.notFound" });

export interface UpdatePlanInput {
  planId: PlanId;
  name: string;
  description: string;
  features: PlanFeatures;
  topupFeeBps: number | null;
  topupFeeMinMicroSar: number | null;
  maxWorkspaces: number | null;
  requestsPerSecond: number | null;
  requestsPerMinute: number | null;
  tokensPerMinute: number | null;
  staffId: string;
}

/** Staff edit a plan's name, description and features; returns before and after for the audit log. */
export const updatePlan = async ({
  planId,
  name,
  description,
  features,
  topupFeeBps,
  topupFeeMinMicroSar,
  maxWorkspaces,
  requestsPerSecond,
  requestsPerMinute,
  tokensPerMinute,
  staffId,
}: UpdatePlanInput) =>
  db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(plan)
      .where(eq(plan.id, planId))
      .for("update");
    if (!current) {
      throw notFound();
    }
    const currentFeatures = noFeatures();
    for (const row of await tx
      .select()
      .from(planFeature)
      .where(eq(planFeature.planId, planId))) {
      currentFeatures[row.feature] = row.isEnabled;
    }
    const before = {
      name: current.name,
      description: current.description,
      features: currentFeatures,
      topupFeeBps: current.topupFeeBps,
      topupFeeMinMicroSar: current.topupFeeMinMicroSar,
      maxWorkspaces: current.maxWorkspaces,
      requestsPerSecond: current.requestsPerSecond,
      requestsPerMinute: current.requestsPerMinute,
      tokensPerMinute: current.tokensPerMinute,
    };
    const after = {
      name,
      description,
      features,
      topupFeeBps,
      topupFeeMinMicroSar,
      maxWorkspaces,
      requestsPerSecond,
      requestsPerMinute,
      tokensPerMinute,
    };
    await tx
      .update(plan)
      .set({
        name,
        description,
        topupFeeBps,
        topupFeeMinMicroSar,
        maxWorkspaces,
        requestsPerSecond,
        requestsPerMinute,
        tokensPerMinute,
        updatedAt: new Date(),
        updatedBy: staffId,
      })
      .where(eq(plan.id, planId));
    await tx
      .insert(planFeature)
      .values(
        PLAN_FEATURES.map((feature) => ({
          planId,
          feature,
          isEnabled: features[feature],
        })),
      )
      .onConflictDoUpdate({
        target: [planFeature.planId, planFeature.feature],
        set: { isEnabled: sql`excluded.is_enabled` },
      });
    await record(tx, {
      kind: "plan_updated",
      planId,
      before,
      after,
      changedBy: staffId,
    });
    return { before, after };
  });

/** Which plan new accounts start on. Existing accounts stay where they are. */
export const setStartingPlan = async (planId: PlanId, staffId: string) =>
  db.transaction(async (tx) => {
    const [current] = await tx
      .select({ id: plan.id })
      .from(plan)
      .where(eq(plan.isDefault, true))
      .for("update");
    const [target] = await tx
      .select({ id: plan.id })
      .from(plan)
      .where(eq(plan.id, planId));
    if (!target) {
      throw notFound();
    }
    const before = { startingPlan: current?.id ?? null };
    const after = { startingPlan: planId };
    if (current?.id !== planId) {
      // two statements: the unique index allows one default at a time
      await tx
        .update(plan)
        .set({ isDefault: false })
        .where(eq(plan.isDefault, true));
      await tx
        .update(plan)
        .set({ isDefault: true, updatedAt: new Date(), updatedBy: staffId })
        .where(eq(plan.id, planId));
      await record(tx, {
        kind: "default_changed",
        planId,
        before,
        after,
        changedBy: staffId,
      });
    }
    return { before, after };
  });

/** Staff move an account to a plan, with a note; returns before and after for the audit log. */
export const setAccountPlan = async ({
  organizationId,
  planId,
  note,
  staffId,
}: {
  organizationId: string;
  planId: PlanId;
  note: string;
  staffId: string;
}) =>
  db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(accountPlan)
      .where(eq(accountPlan.organizationId, organizationId))
      .for("update");
    const [target] = await tx
      .select({ id: plan.id })
      .from(plan)
      .where(eq(plan.id, planId));
    if (!current || !target) {
      throw notFound();
    }
    await refuseFreeWithCredit(tx, organizationId, planId);
    const before = { planId: current.planId, note: current.note };
    const after = { planId, note };
    await tx
      .update(accountPlan)
      .set({ planId, note, updatedAt: new Date(), updatedBy: staffId })
      .where(eq(accountPlan.organizationId, organizationId));
    await record(tx, {
      kind: "account_moved",
      planId,
      organizationId,
      before,
      after,
      changedBy: staffId,
    });
    return { before, after };
  });

/** The history: a plan's (plan_updated, default_changed) or an account's (account_moved), newest first. */
export const listPlanChanges = async (
  filter: { organizationId: string } | { plans: true },
) =>
  db
    .select({
      id: planChange.id,
      kind: planChange.kind,
      planId: planChange.planId,
      organizationId: planChange.organizationId,
      before: planChange.before,
      after: planChange.after,
      changedBy: planChange.changedBy,
      changedByName: user.name,
      changedAt: planChange.changedAt,
    })
    .from(planChange)
    .leftJoin(user, eq(user.id, planChange.changedBy))
    .where(
      "organizationId" in filter
        ? eq(planChange.organizationId, filter.organizationId)
        : sql`${planChange.organizationId} is null`,
    )
    .orderBy(desc(planChange.changedAt), desc(planChange.id))
    .limit(200);

/**
 * What the public pricing page shows (PLANS-07, owner 2026-11-29: as
 * OpenRouter's page, every value from what staff set): the plans and what
 * each includes, the top-up fee, the credit terms, and how many models and
 * providers are on offer, null while the gateway cannot be asked.
 */
export const getPlanComparison = async () => {
  const [plans, settings, creditTerms, catalog, offered] = await Promise.all([
    listPlans(),
    getPricingSettings(),
    getCreditTerms(),
    getCatalogSettings(),
    // what is on offer now, counted from the providers that serve it (C10); a gateway that
    // cannot be reached, even before the call, gives no counts rather than wrong ones
    Promise.resolve()
      .then(() => listOfferedWithKeys())
      .then(({ models, endpointsById }) => {
        const endpoints = [...endpointsById.values()].flat();
        return {
          models: models.length,
          providers: new Set(endpoints.map((e) => e.provider)).size,
          freeModels: models.filter((model) => model.is_free).length,
          freeProviders: new Set(
            endpoints.filter((e) => e.model.is_free).map((e) => e.provider),
          ).size,
        };
      })
      .catch(() => null),
  ]);
  return {
    plans: plans.map(
      ({
        id,
        name,
        description,
        isDefault,
        features,
        topupFeeBps,
        topupFeeMinMicroSar,
        maxWorkspaces,
        requestsPerSecond,
        requestsPerMinute,
        tokensPerMinute,
      }) => ({
        id,
        name,
        description,
        isDefault,
        features,
        // the fee its accounts pay at top-up (PLANS-02): its own, else the default
        fee: {
          bps: topupFeeBps ?? settings.topupFeeBps,
          minMicroSar: topupFeeMinMicroSar ?? settings.topupFeeMinMicroSar,
        },
        maxWorkspaces,
        // what its accounts may send (ADR 0022); null is no limit of that kind
        rateLimits: { requestsPerSecond, requestsPerMinute, tokensPerMinute },
      }),
    ),
    fee: {
      bps: settings.topupFeeBps,
      minMicroSar: settings.topupFeeMinMicroSar,
    },
    creditTerms,
    offered,
    /** The Free plan's daily requests (SPEC C3), as staff set it. */
    freeDailyRequests: catalog.freeDailyRequests,
  };
};

export interface EnterpriseTerms {
  paymentTerms: string;
  supportContact: string;
  serviceLevel: string;
  notes: string;
}

const EMPTY_TERMS: EnterpriseTerms = {
  paymentTerms: "",
  supportContact: "",
  serviceLevel: "",
  notes: "",
};

/** An account's Enterprise terms as agreed (PLANS-08); empty until staff record them. */
export const getEnterpriseTerms = async (organizationId: string) => {
  const [row] = await db
    .select({
      paymentTerms: enterpriseTerms.paymentTerms,
      supportContact: enterpriseTerms.supportContact,
      serviceLevel: enterpriseTerms.serviceLevel,
      notes: enterpriseTerms.notes,
      updatedAt: enterpriseTerms.updatedAt,
      updatedBy: enterpriseTerms.updatedBy,
    })
    .from(enterpriseTerms)
    .where(eq(enterpriseTerms.organizationId, organizationId));
  return row ?? { ...EMPTY_TERMS, updatedAt: null, updatedBy: null };
};

/** Staff record an account's terms; returns before and after for the audit log. */
export const setEnterpriseTerms = async ({
  organizationId,
  staffId,
  ...terms
}: EnterpriseTerms & { organizationId: string; staffId: string }) =>
  db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        paymentTerms: enterpriseTerms.paymentTerms,
        supportContact: enterpriseTerms.supportContact,
        serviceLevel: enterpriseTerms.serviceLevel,
        notes: enterpriseTerms.notes,
      })
      .from(enterpriseTerms)
      .where(eq(enterpriseTerms.organizationId, organizationId))
      .for("update");
    await tx
      .insert(enterpriseTerms)
      .values({ organizationId, ...terms, updatedBy: staffId })
      .onConflictDoUpdate({
        target: enterpriseTerms.organizationId,
        set: { ...terms, updatedAt: new Date(), updatedBy: staffId },
      });
    return { before: current ?? EMPTY_TERMS, after: terms };
  });
