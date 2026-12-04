import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { fakeGateway } from "../../keys/test/fake-gateway";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Plans (SPEC B3, docs/platform/plans/plans-foundation.md) against real
// Postgres: the plan every account is on, staff changes with their history,
// and one test per feature a plan switches. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

// nobody is signed in: the comparison is public, an account's plan is not
vi.mock("@workspace/auth/server", () => ({
  auth: { api: { getSession: async () => null } },
}));
vi.mock("@workspace/i18n", async () => {
  const z = await import("zod");
  return { getValidationLocale: () => z.locales.en };
});
vi.mock("@workspace/i18n/server", () => ({ getLocaleFromRequest: () => "en" }));
// the gateway is unreachable unless a test hands one in
vi.mock("@workspace/gateway-client/server", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@workspace/gateway-client/server")
  >()),
  getGateway: () => {
    throw new Error("gateway unreachable");
  },
}));

const ALL_ON = {
  dataPolicy: true,
  workspaces: true,
  memberBudgets: true,
  keyLimits: true,
  managementKeys: true,
  advancedNotifications: true,
  guardrails: true,
};
const ALL_OFF = {
  dataPolicy: false,
  workspaces: false,
  memberBudgets: false,
  keyLimits: false,
  managementKeys: false,
  advancedNotifications: false,
  guardrails: false,
};
/** What Free starts with: workspaces (five, as OpenRouter's), and no other switched feature. */
const FREE_FEATURES = { ...ALL_OFF, workspaces: true };

/** What requireFeature throws for a feature outside the plan. */
const refusedFor = (feature: string) => ({
  status: 403,
  code: `organization:plans.error.notInPlan.${feature}`,
});

/** Credit arriving at an account, as the ledger takes it (SPEC C3). */
const credit = async (
  organizationId: string,
  amount: number,
  kind: "top_up" | "adjustment" = "top_up",
) => {
  const ledger = await import("../../credits/ledger");
  return ledger.applyEntry({
    organizationId,
    amount,
    kind,
    idempotencyKey: `credit_${organizationId}_${kind}_${amount}`,
  });
};

describe.skipIf(!adminUrl)("plans (SPEC B3)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let plans: typeof import("../plans");
  let workspaces: typeof import("../../workspaces/workspaces");
  let keys: typeof import("../../keys/keys");
  let policy: typeof import("../../data-policy/policy");
  let gateway: ReturnType<typeof fakeGateway>;
  let seq = 0;

  /** An organization and its owner, as Better Auth makes them. */
  const createOrganization = async () => {
    const id = `org_plan_${++seq}`;
    const userId = `${id}_owner`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values (${userId}, 'owner', ${`${userId}@example.com`}, true, now(), now())`;
    await sql`insert into member (id, organization_id, user_id, role, created_at)
      values (${`m_${userId}`}, ${id}, ${userId}, 'owner', now())`;
    const owner = await workspaces.viewerIn(id, userId);
    if (!owner) throw new Error("no owner");
    return { id, owner };
  };

  const onPlan = async (planId: "free" | "standard") => {
    const org = await createOrganization();
    await plans.setAccountPlan({
      organizationId: org.id,
      planId,
      note: "",
      staffId: "staff_1",
    });
    return org;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    plans = await import("../plans");
    workspaces = await import("../../workspaces/workspaces");
    keys = await import("../../keys/keys");
    policy = await import("../../data-policy/policy");
  });

  beforeEach(() => {
    gateway = fakeGateway();
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("has the four plans, Free with workspaces only among the switched features, and puts a new account on Standard", async () => {
    const list = await plans.listPlans();
    expect(
      list.map(({ id, isDefault, features }) => ({ id, isDefault, features })),
    ).toEqual([
      // Free has workspaces, five as OpenRouter's (migration 0098), and nothing else switched on
      { id: "free", isDefault: false, features: FREE_FEATURES },
      // advanced notifications start on Business and up (OpenRouter's plans)
      {
        id: "standard",
        isDefault: true,
        // and guardrails (owner, 2026-12-03)
        features: {
          ...ALL_ON,
          advancedNotifications: false,
          guardrails: false,
        },
      },
      { id: "business", isDefault: false, features: ALL_ON },
      { id: "enterprise", isDefault: false, features: ALL_ON },
    ]);
    const org = await createOrganization();
    const current = await plans.getAccountPlan(org.id);
    expect(current).toMatchObject({
      id: "standard",
      features: { ...ALL_ON, advancedNotifications: false, guardrails: false },
    });
    expect(current.includedIn.guardrails.map((item) => item.id)).toEqual([
      "business",
      "enterprise",
    ]);
    expect(current.includedIn.dataPolicy.map((item) => item.id)).toEqual([
      "standard",
      "business",
      "enterprise",
    ]);
    expect(
      (await plans.listPlanChanges({ organizationId: org.id })).map(
        (change) => [change.kind, change.after],
      ),
    ).toEqual([
      ["account_moved", { planId: "standard", source: "new account" }],
    ]);
  });

  it("lets staff edit a plan, choose the starting plan and move an account, each in the history", async () => {
    const edited = await plans.updatePlan({
      planId: "business",
      name: "Teams",
      description: "For teams.",
      features: { ...ALL_ON, keyLimits: false },
      topupFeeBps: 700,
      topupFeeMinMicroSar: null,
      maxWorkspaces: 50,
      requestsPerSecond: 40,
      requestsPerMinute: null,
      tokensPerMinute: 5_000_000,
      staffId: "staff_1",
    });
    // migration 0060's starting values: Business 8% with the default minimum, 1,000 workspaces
    expect(edited.before).toMatchObject({
      name: "Business",
      features: ALL_ON,
      topupFeeBps: 800,
      topupFeeMinMicroSar: 3_000_000,
      maxWorkspaces: 1000,
      // the starting rate limits (migrations 0069 to 0071): no token limit, as OpenRouter
      requestsPerSecond: 50,
      requestsPerMinute: 3000,
      tokensPerMinute: null,
    });
    expect(edited.after).toMatchObject({
      name: "Teams",
      topupFeeBps: 700,
      topupFeeMinMicroSar: null,
      maxWorkspaces: 50,
      requestsPerSecond: 40,
      requestsPerMinute: null,
      tokensPerMinute: 5_000_000,
    });
    expect((await plans.listPlans())[2]).toMatchObject({
      name: "Teams",
      features: { ...ALL_ON, keyLimits: false },
      topupFeeBps: 700,
      maxWorkspaces: 50,
      requestsPerSecond: 40,
      requestsPerMinute: null,
      tokensPerMinute: 5_000_000,
    });
    // the other plans' starting values
    expect(
      (await plans.listPlans()).map((p) => [
        p.id,
        p.topupFeeBps,
        p.maxWorkspaces,
      ]),
    ).toEqual([
      ["free", null, 5],
      ["standard", null, 5],
      ["business", 700, 50],
      ["enterprise", null, null],
    ]);

    // the starting plan applies to accounts made after, not to those before
    const before = await createOrganization();
    await plans.setStartingPlan("free", "staff_1");
    const after = await createOrganization();
    expect((await plans.getAccountPlan(before.id)).id).toBe("standard");
    expect((await plans.getAccountPlan(after.id)).id).toBe("free");
    await plans.setStartingPlan("standard", "staff_1");

    const moved = await plans.setAccountPlan({
      organizationId: before.id,
      planId: "enterprise",
      note: "signed contract",
      staffId: "staff_1",
    });
    expect(moved).toEqual({
      before: { planId: "standard", note: "" },
      after: { planId: "enterprise", note: "signed contract" },
    });
    const history = await plans.listPlanChanges({ plans: true });
    expect(history.slice(0, 3).map((change) => change.kind)).toEqual([
      "default_changed",
      "default_changed",
      "plan_updated",
    ]);
    // history is never rewritten
    await expect(sql`delete from plan_change`).rejects.toThrow(/append-only/);
    await plans.updatePlan({
      planId: "business",
      name: "Business",
      description: "For teams that need more control.",
      features: ALL_ON,
      topupFeeBps: 800,
      topupFeeMinMicroSar: 3_000_000,
      maxWorkspaces: 1000,
      requestsPerSecond: 50,
      requestsPerMinute: 3000,
      tokensPerMinute: null,
      staffId: "staff_1",
    });
  });

  it("dataPolicy: Free cannot restrict where requests go, but can always save an open policy", async () => {
    const free = await onPlan("free");
    await expect(
      policy.setDataPolicy(
        {
          organizationId: free.id,
          userId: free.owner.userId,
          requireZeroRetention: true,
          forbidTraining: false,
          allowedRegions: null,
          allowedProviders: null,
        },
        gateway.client,
      ),
    ).rejects.toMatchObject(refusedFor("dataPolicy"));
    // an open policy passes the plan and goes on to the gateway
    await expect(
      policy.setDataPolicy(
        {
          organizationId: free.id,
          userId: free.owner.userId,
          requireZeroRetention: false,
          forbidTraining: false,
          allowedRegions: null,
          allowedProviders: null,
        },
        gateway.client,
      ),
    ).resolves.toBeDefined();
  });

  it("workspaces: Free starts with five, Default included, as OpenRouter's; a plan staff switch them off on makes none, and deleting always works", async () => {
    const free = await onPlan("free");
    const make = (organization: typeof free, slug: string) =>
      workspaces.createWorkspace({
        organizationId: organization.id,
        viewer: organization.owner,
        name: slug,
        slug,
        description: "",
      });
    // what a new database starts with (migrations 0060 and 0098)
    expect(
      await sql`select id, max_workspaces from plan where id in ('free', 'standard') order by sort_order`,
    ).toEqual([
      { id: "free", max_workspaces: 5 },
      { id: "standard", max_workspaces: 5 },
    ]);
    for (const slug of ["two", "three", "four", "five"]) {
      await make(free, slug);
    }
    await expect(make(free, "six")).rejects.toMatchObject({
      status: 403,
      code: "organization:workspaces.error.limitReached",
    });

    const standard = await onPlan("standard");
    const made = await make(standard, "research");
    // staff switch workspaces beyond Default off on Standard
    await sql`update plan_feature set is_enabled = false where plan_id = 'standard' and feature = 'workspaces'`;
    try {
      await expect(make(standard, "more")).rejects.toMatchObject(
        refusedFor("workspaces"),
      );
      // the workspace it made can still be deleted
      await workspaces.deleteWorkspace(
        {
          organizationId: standard.id,
          workspaceId: made.id,
          viewer: standard.owner,
        },
        gateway.client,
      );
    } finally {
      await sql`update plan_feature set is_enabled = true where plan_id = 'standard' and feature = 'workspaces'`;
    }
  });

  it("migration 0098 moves Free to five workspaces only where staff left the starting value", async () => {
    const { readFile } = await import("node:fs/promises");
    const migration = await readFile(
      new URL(
        "../../../../../db/migrations/0098_free_plan_five_workspaces.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const apply = async () => {
      for (const statement of migration.split("--> statement-breakpoint")) {
        await sql.unsafe(statement);
      }
    };
    const free = async () => {
      const [row] = await sql<
        { max_workspaces: number | null; is_enabled: boolean }[]
      >`select p.max_workspaces, f.is_enabled from plan p
          join plan_feature f on f.plan_id = p.id and f.feature = 'workspaces'
         where p.id = 'free'`;
      return row;
    };
    const changes = async () => {
      const [row] = await sql<{ n: number }[]>`
        select count(*)::int as n from plan_change where after ->> 'source' = 'migration 0098'`;
      return row?.n;
    };
    const before = await changes();
    try {
      // a value staff changed is kept, with their switch, and nothing is written
      await sql`update plan set max_workspaces = 3 where id = 'free'`;
      await sql`update plan_feature set is_enabled = false where plan_id = 'free' and feature = 'workspaces'`;
      await apply();
      expect(await free()).toEqual({ max_workspaces: 3, is_enabled: false });
      expect(await changes()).toBe(before);
      // the old starting value is moved, with before and after in the history
      await sql`update plan set max_workspaces = 1 where id = 'free'`;
      await apply();
      expect(await free()).toEqual({ max_workspaces: 5, is_enabled: true });
      const [change] = await sql<
        { before: unknown; after: unknown }[]
      >`select before, after from plan_change where after ->> 'source' = 'migration 0098' order by id desc limit 1`;
      expect(change).toEqual({
        before: { maxWorkspaces: 1, features: { workspaces: false } },
        after: {
          maxWorkspaces: 5,
          features: { workspaces: true },
          source: "migration 0098",
        },
      });
      // applied again, it changes nothing
      await apply();
      expect(await changes()).toBe((before ?? 0) + 1);
    } finally {
      await sql`update plan set max_workspaces = 5 where id = 'free'`;
      await sql`update plan_feature set is_enabled = true where plan_id = 'free' and feature = 'workspaces'`;
    }
  });

  it("workspace budgets are on every plan, as OpenRouter's: Free sets one", async () => {
    const org = await onPlan("free");
    const workspaceId = await workspaces.defaultWorkspaceId(org.id);
    await workspaces.setWorkspaceBudget({
      organizationId: org.id,
      workspaceId,
      viewer: org.owner,
      window: "weekly",
      limitMicroSar: 50_000,
    });
    expect(
      await sql`select "window", limit_micro_sar from workspace_budget where workspace_id = ${workspaceId}`,
    ).toEqual([{ window: "weekly", limit_micro_sar: "50000" }]);
    // and it is no plan feature any more: no plan has the row, and the database takes none
    expect(
      await sql`select 1 from plan_feature where feature = 'workspaceBudgets'`,
    ).toEqual([]);
    await expect(
      sql`insert into plan_feature (plan_id, feature, is_enabled) values ('free', 'workspaceBudgets', true)`,
    ).rejects.toThrow(/plan_feature_feature/);
  });

  it("keyLimits: Free keys get the platform's default limit; setting one is refused, removing one is not", async () => {
    const free = await onPlan("free");
    await expect(
      keys.createKey(
        {
          organizationId: free.id,
          userId: free.owner.userId,
          name: "custom",
          limit: { limitMicroSar: 1_000_000, reset: "daily" },
        },
        gateway.client,
      ),
    ).rejects.toMatchObject(refusedFor("keyLimits"));
    await expect(
      keys.createKey(
        {
          organizationId: free.id,
          userId: free.owner.userId,
          name: "none",
          limit: null,
        },
        gateway.client,
      ),
    ).rejects.toMatchObject(refusedFor("keyLimits"));

    await sql`update key_settings set default_limit_micro_sar = 2000000, default_limit_reset = 'monthly'`;
    const { apiKey } = await keys.createKey(
      { organizationId: free.id, userId: free.owner.userId, name: "default" },
      gateway.client,
    );
    expect(apiKey).toMatchObject({
      limitMicroSar: 2_000_000,
      limitReset: "monthly",
    });
    await expect(
      keys.updateKey(
        free.id,
        apiKey.id,
        { limit: { limitMicroSar: 5_000_000, reset: "daily" } },
        gateway.client,
      ),
    ).rejects.toMatchObject(refusedFor("keyLimits"));
    expect(
      await keys.updateKey(free.id, apiKey.id, { limit: null }, gateway.client),
    ).toMatchObject({ limitMicroSar: null });
    await sql`update key_settings set default_limit_micro_sar = null, default_limit_reset = null`;

    // on Standard the same key may have its own limit
    await plans.setAccountPlan({
      organizationId: free.id,
      planId: "standard",
      note: "",
      staffId: "staff_1",
    });
    expect(
      await keys.updateKey(
        free.id,
        apiKey.id,
        { limit: { limitMicroSar: 5_000_000, reset: "daily" } },
        gateway.client,
      ),
    ).toMatchObject({ limitMicroSar: 5_000_000 });
  });
  it("a plan is one account's: changing an organization's leaves the owner's personal account and other organizations as they were", async () => {
    const org = await createOrganization();
    const userId = org.owner.userId;
    // the same user's personal account and a second organization, each on the starting plan
    await sql`insert into organization (id, name, slug, created_at) values ('org_personal_x', 'Personal', 'personal-x', now())`;
    await sql`insert into member (id, organization_id, user_id, role, created_at) values ('m_personal_x', 'org_personal_x', ${userId}, 'owner', now())`;
    await sql`insert into personal_account (user_id, organization_id) values (${userId}, 'org_personal_x')`;
    await sql`insert into organization (id, name, slug, created_at) values ('org_second_x', 'Acme Two', 'acme-two', now())`;
    await sql`insert into member (id, organization_id, user_id, role, created_at) values ('m_second_x', 'org_second_x', ${userId}, 'member', now())`;

    await plans.changeOwnPlan({
      organizationId: org.id,
      planId: "business",
      viewer: org.owner,
    });

    // the personal account first, then the organizations by name
    expect(await plans.listPlansOfUser(userId)).toEqual([
      {
        organizationId: "org_personal_x",
        slug: "personal-x",
        name: "Personal",
        isPersonal: true,
        planId: "standard",
        planName: "Standard",
      },
      {
        organizationId: "org_second_x",
        slug: "acme-two",
        name: "Acme Two",
        isPersonal: false,
        planId: "standard",
        planName: "Standard",
      },
      {
        organizationId: org.id,
        slug: org.id,
        name: org.id,
        isPersonal: false,
        planId: "business",
        planName: expect.any(String),
      },
    ]);
    // each plan answer names the account it belongs to
    expect((await plans.getAccountPlan(org.id)).account).toEqual({
      name: org.id,
      isPersonal: false,
    });
    expect((await plans.getAccountPlan("org_personal_x")).account).toEqual({
      name: "Personal",
      isPersonal: true,
    });
    // someone in none of them sees none of them
    expect(await plans.listPlansOfUser("nobody")).toEqual([]);
  });

  it("shows the plans side by side to anyone, with the fee and the credit terms staff set", async () => {
    await sql`update pricing_settings set topup_fee_bps = 550, topup_fee_min_micro_sar = 3000000, credit_expiry_days = 365, refund_window_hours = 24`;
    const { plansRouter } = await import("../router");
    // no session: the pricing page is public
    const response = await plansRouter.request("/compare");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Awaited<
      ReturnType<typeof plans.getPlanComparison>
    >;
    expect(body.plans.map((plan) => plan.id)).toEqual([
      "free",
      "standard",
      "business",
      "enterprise",
    ]);
    expect(body.plans[0]?.features).toEqual(FREE_FEATURES);
    expect(body.fee).toEqual({ bps: 550, minMicroSar: 3_000_000 });
    expect(body.creditTerms).toEqual({
      refundWindowHours: 24,
      creditExpiryDays: 365,
    });
    // the gateway is not reachable here: no counts rather than wrong ones
    expect(body.offered).toBeNull();
    // the Free plan's daily requests, as staff set them (SPEC C3)
    expect(body.freeDailyRequests).toBe(50);
    // an account's own plan still needs a signed-in member
    const { HttpException } = await import("@workspace/shared/utils");
    const { Hono } = await import("hono");
    const app = new Hono().route("/", plansRouter).onError((error) =>
      Response.json(
        {},
        {
          status: error instanceof HttpException ? (error.status ?? 500) : 500,
        },
      ),
    );
    expect((await app.request("/some-organization")).status).toBe(401);
  });

  describe("changing plan from the dashboard (SPEC C3)", () => {
    const SAR = 1_000_000;
    const lastMove = async (organizationId: string) => {
      const [row] = await sql`select after, changed_by from plan_change
        where organization_id = ${organizationId} and kind = 'account_moved' order by changed_at desc, id desc limit 1`;
      return row;
    };

    it("lets the owner or an admin choose Free, Standard or Business, never Enterprise, and records who", async () => {
      const org = await createOrganization();
      await expect(
        plans.changeOwnPlan({
          organizationId: org.id,
          planId: "business",
          viewer: { ...org.owner, isManager: false },
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        plans.changeOwnPlan({
          organizationId: org.id,
          planId: "enterprise",
          viewer: org.owner,
        }),
      ).rejects.toMatchObject({
        status: 403,
        code: "organization:plans.error.throughUs",
      });

      await plans.changeOwnPlan({
        organizationId: org.id,
        planId: "business",
        viewer: org.owner,
      });
      expect((await plans.getAccountPlan(org.id)).id).toBe("business");
      expect(await lastMove(org.id)).toMatchObject({
        after: { planId: "business", source: "customer" },
        changed_by: org.owner.userId,
      });

      // an Enterprise account is changed by staff only
      await plans.setAccountPlan({
        organizationId: org.id,
        planId: "enterprise",
        note: "contract",
        staffId: "staff",
      });
      await expect(
        plans.changeOwnPlan({
          organizationId: org.id,
          planId: "standard",
          viewer: org.owner,
        }),
      ).rejects.toMatchObject({ code: "organization:plans.error.throughUs" });
      expect((await plans.getAccountPlan(org.id)).change.choices).toEqual([]);
    });

    it("waits the staff-set days between changes the account makes itself", async () => {
      const org = await createOrganization();
      const now = new Date("2026-12-01T00:00:00Z");
      await plans.changeOwnPlan({
        organizationId: org.id,
        planId: "business",
        viewer: org.owner,
        now,
      });
      await expect(
        plans.changeOwnPlan({
          organizationId: org.id,
          planId: "standard",
          viewer: org.owner,
          now: new Date(now.getTime() + 29 * 86_400_000),
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: "organization:plans.error.tooSoon",
      });
      // a move staff make does not count
      await plans.setAccountPlan({
        organizationId: org.id,
        planId: "standard",
        note: "",
        staffId: "staff",
      });
      await expect(
        plans.changeOwnPlan({
          organizationId: org.id,
          planId: "business",
          viewer: org.owner,
          now: new Date(now.getTime() + 29 * 86_400_000),
        }),
      ).rejects.toMatchObject({ status: 409 });
      await plans.changeOwnPlan({
        organizationId: org.id,
        planId: "business",
        viewer: org.owner,
        now: new Date(now.getTime() + 30 * 86_400_000 + 1),
      });
      expect((await plans.getAccountPlan(org.id)).id).toBe("business");
    });

    it("refuses Free while the account holds credit, whoever asks, and moves a Free account to Standard when credit arrives", async () => {
      const org = await createOrganization();
      await sql`update account_settings set plan_change_wait_days = 0`;
      try {
        await plans.changeOwnPlan({
          organizationId: org.id,
          planId: "free",
          viewer: org.owner,
        });
        // credit arriving, by any way, moves it to Standard once
        await credit(org.id, 10 * SAR);
        expect((await plans.getAccountPlan(org.id)).id).toBe("standard");
        expect(await lastMove(org.id)).toMatchObject({
          after: {
            planId: "standard",
            source: "credit arrived",
            entryKind: "top_up",
          },
          changed_by: null,
        });
        // the same entry again changes nothing
        await credit(org.id, 10 * SAR);
        const [counted] = await sql<
          { moves: number }[]
        >`select count(*)::int as moves from plan_change
          where organization_id = ${org.id} and after->>'source' = 'credit arrived'`;
        expect(counted?.moves).toBe(1);

        await expect(
          plans.changeOwnPlan({
            organizationId: org.id,
            planId: "free",
            viewer: org.owner,
          }),
        ).rejects.toMatchObject({
          status: 409,
          code: "organization:plans.error.freeWithCredit",
        });
        await expect(
          plans.setAccountPlan({
            organizationId: org.id,
            planId: "free",
            note: "",
            staffId: "staff",
          }),
        ).rejects.toMatchObject({ status: 409 });

        // a staff adjustment into a Free account moves it too
        const other = await createOrganization();
        await plans.changeOwnPlan({
          organizationId: other.id,
          planId: "free",
          viewer: other.owner,
        });
        await credit(other.id, SAR, "adjustment");
        expect((await plans.getAccountPlan(other.id)).id).toBe("standard");
      } finally {
        await sql`update account_settings set plan_change_wait_days = 30`;
      }
    });
  });

  it("records an Enterprise account's terms, with before and after (PLANS-08)", async () => {
    const org = await createOrganization();
    expect(await plans.getEnterpriseTerms(org.id)).toMatchObject({
      paymentTerms: "",
      updatedAt: null,
    });
    const first = await plans.setEnterpriseTerms({
      organizationId: org.id,
      paymentTerms: "Invoice, net 30",
      supportContact: "Dedicated: support@example.com",
      serviceLevel: "99.9% monthly",
      notes: "",
      staffId: "staff",
    });
    expect(first.before).toMatchObject({ paymentTerms: "" });
    const second = await plans.setEnterpriseTerms({
      organizationId: org.id,
      paymentTerms: "Invoice, net 45",
      supportContact: "Dedicated: support@example.com",
      serviceLevel: "99.9% monthly",
      notes: "Renewed",
      staffId: "staff",
    });
    expect(second.before).toMatchObject({ paymentTerms: "Invoice, net 30" });
    expect(await plans.getEnterpriseTerms(org.id)).toMatchObject({
      paymentTerms: "Invoice, net 45",
      notes: "Renewed",
      updatedBy: "staff",
    });
  });
});
