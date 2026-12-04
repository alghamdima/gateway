import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Staff removing a user is prepared (the personal account leaves the gateway) only for a caller
// the route lets delete users. The preparation runs in Better Auth's global hook, ahead of the
// route's own check, so it has to ask first. The real auth server, through its HTTP handler;
// real Postgres; skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

// what the deletion reads of an organization before it deletes it, and hands to the removal
const resourcesOf = (id: string) => ({
  virtualKeyIds: [`vk_${id}`],
  teamIds: [],
  customerIds: [],
});
const removeOrganizationFromGateway =
  vi.fn<(resources: ReturnType<typeof resourcesOf>) => Promise<void>>();
vi.mock("@workspace/gateway-client/server", () => ({
  gatewayResourcesOf: async (id: string) => resourcesOf(id),
  removeOrganizationFromGateway,
}));
// the email templates and the i18n client are JSX, which this suite does not build; no test here
// sends an email, and the server takes only the cookie's name and the default locale from i18n
vi.mock("@workspace/i18n", () => ({
  config: { cookie: "locale", defaultLocale: "en" },
}));
vi.mock("@workspace/email", () => ({ EmailTemplate: {} }));
vi.mock("@workspace/email/server", () => ({
  sendEmail: vi.fn<() => Promise<void>>(),
}));

describe.skipIf(!adminUrl)("no effect before the caller is checked", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let auth: typeof import("../server").auth;
  let seq = 0;

  /** A user with a personal account that has credit, and a session cookie for them. */
  const createUser = async (role: string | null, hasSecondFactor = false) => {
    const id = `user_${++seq}`;
    await sql`insert into "user" (id, name, email, email_verified, role, two_factor_enabled, created_at, updated_at)
      values (${id}, ${id}, ${`${id}@example.com`}, true, ${role}, ${hasSecondFactor}, now(), now())`;
    const organizationId = `personal_${id}`;
    await sql`insert into organization (id, name, slug, created_at) values (${organizationId}, 'Personal', ${organizationId}, now())`;
    await sql`insert into member (id, organization_id, user_id, role, created_at) values (${`m_${id}`}, ${organizationId}, ${id}, 'owner', now())`;
    await sql`insert into personal_account (user_id, organization_id) values (${id}, ${organizationId})`;
    await sql`insert into credit_account (organization_id, balance) values (${organizationId}, 5000000)`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key) values (${`e_${id}`}, ${organizationId}, 5000000, 'adjustment', ${`e_${id}`})`;

    const context = await auth.$context;
    const session = await context.internalAdapter.createSession(id);
    const { serializeSignedCookie } = await import("better-call");
    const cookie = await serializeSignedCookie(
      context.authCookies.sessionToken.name,
      session.token,
      context.secret,
    );
    return { id, organizationId, cookie: cookie.split(";")[0] ?? "" };
  };
  const post = (path: string, body: object, cookie?: string) =>
    auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  const removeUser = (userId: string, cookie?: string) =>
    post("/admin/remove-user", { userId }, cookie);
  /** Everything of the victim a removal would touch. */
  const stateOf = async (user: { id: string; organizationId: string }) => ({
    users: await sql`select id from "user" where id = ${user.id}`,
    sessions:
      await sql`select count(*)::int as n from session where user_id = ${user.id}`,
    organizations:
      await sql`select id from organization where id = ${user.organizationId}`,
    accounts:
      await sql`select balance::text, held::text from credit_account where organization_id = ${user.organizationId}`,
    entries:
      await sql`select count(*)::int as n from credit_ledger_entry where organization_id = ${user.organizationId}`,
  });

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 2 });
    ({ auth } = await import("../server"));
  });

  beforeEach(() => {
    removeOrganizationFromGateway.mockClear();
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it.each([
    ["an anonymous caller", null, false],
    ["an ordinary user", "user", false],
    ["staff who may not delete users", "support", true],
    ["staff who may, without a second factor", "admin", false],
  ] as const)(
    "POST /admin/remove-user changes nothing for %s",
    async (_, role, hasSecondFactor) => {
      const victim = await createUser("user");
      const caller = role ? await createUser(role, hasSecondFactor) : null;
      const before = await stateOf(victim);

      const response = await removeUser(victim.id, caller?.cookie);

      expect([401, 403]).toContain(response.status);
      expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
      expect(await stateOf(victim)).toEqual(before);
    },
  );

  it("changes nothing for staff removing themselves, which the route refuses", async () => {
    const staff = await createUser("admin", true);
    const before = await stateOf(staff);

    const response = await removeUser(staff.id, staff.cookie);

    expect(response.status).toBe(400);
    expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    expect(await stateOf(staff)).toEqual(before);
  });

  it("removes the user for staff who may delete users, and closes the personal account's ledger", async () => {
    const victim = await createUser("user");
    const staff = await createUser("admin", true);

    const response = await removeUser(victim.id, staff.cookie);

    expect(response.status).toBe(200);
    expect(removeOrganizationFromGateway).toHaveBeenCalledWith(
      resourcesOf(victim.organizationId),
    );
    expect(await stateOf(victim)).toMatchObject({
      users: [],
      organizations: [],
      accounts: [],
      entries: [{ n: 2 }],
    });
  });

  it("refuses staff while the user's personal account has a request in flight, and the user stays whole", async () => {
    const victim = await createUser("user");
    const staff = await createUser("admin", true);
    await sql`insert into credit_reservation (id, organization_id, amount, expires_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${`res_${victim.id}`}, ${victim.organizationId}, 1500, now() + interval '5 minutes', 3750000, 0, 3750000)`;
    await sql`update credit_account set held = 1500 where organization_id = ${victim.organizationId}`;
    const before = await stateOf(victim);

    const response = await removeUser(victim.id, staff.cookie);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      message:
        "A request is still running, so this cannot be deleted yet. Try again shortly.",
    });
    expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
    expect(await stateOf(victim)).toEqual(before);
  });

  describe("an owner deletes their organization, through Better Auth's route", () => {
    const createOwned = async () => {
      const owner = await createUser("user");
      const id = `org_${++seq}`;
      await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at) values (${`mo_${id}`}, ${id}, ${owner.id}, 'owner', now())`;
      await sql`insert into credit_account (organization_id, balance) values (${id}, 7500000)`;
      await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key) values (${`e_${id}`}, ${id}, 7500000, 'adjustment', ${`e_${id}`})`;
      return { owner, id };
    };
    const closures = (id: string) =>
      sql`select amount::text as amount from credit_ledger_entry where organization_id = ${id} and kind::text = 'closure'`;

    it("with credit left: deleted, and the ledger closes", async () => {
      const { owner, id } = await createOwned();

      const response = await post(
        "/organization/delete",
        { organizationId: id },
        owner.cookie,
      );

      expect(response.status).toBe(200);
      expect(removeOrganizationFromGateway).toHaveBeenCalledExactlyOnceWith(
        resourcesOf(id),
      );
      expect(
        await sql`select 1 from organization where id = ${id}`,
      ).toHaveLength(0);
      expect(await closures(id)).toEqual([{ amount: "-7500000" }]);
    });

    it("with a request in flight: 409, and nothing has changed", async () => {
      const { owner, id } = await createOwned();
      await sql`insert into credit_reservation (id, organization_id, amount, expires_at, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
        values (${`res_${id}`}, ${id}, 1500, now() + interval '5 minutes', 3750000, 0, 3750000)`;
      await sql`update credit_account set held = 1500 where organization_id = ${id}`;

      const response = await post(
        "/organization/delete",
        { organizationId: id },
        owner.cookie,
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        message:
          "A request is still running, so this cannot be deleted yet. Try again shortly.",
      });
      expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
      expect(
        await sql`select count(*)::int as n from member where organization_id = ${id}`,
      ).toEqual([{ n: 1 }]);
      expect(await closures(id)).toHaveLength(0);
    });
  });

  // the organization's own hook, the other one with an effect outside the database, runs after
  // the route has checked the caller: the same proof for it
  it.each([
    ["an anonymous caller", null],
    ["a user who is not a member", "outsider"],
    ["a member who may not delete it", "member"],
  ] as const)(
    "POST /organization/delete changes nothing for %s",
    async (_, who) => {
      const owner = await createUser("user");
      const caller = who ? await createUser("user") : null;
      const id = `org_${++seq}`;
      await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at) values (${`mo_${id}`}, ${id}, ${owner.id}, 'owner', now())`;
      if (caller && who === "member") {
        await sql`insert into member (id, organization_id, user_id, role, created_at) values (${`mm_${id}`}, ${id}, ${caller.id}, 'member', now())`;
      }

      const response = await post(
        "/organization/delete",
        { organizationId: id },
        caller?.cookie,
      );

      expect([400, 401, 403]).toContain(response.status);
      expect(removeOrganizationFromGateway).not.toHaveBeenCalled();
      expect(
        await sql`select count(*)::int as n from member where organization_id = ${id}`,
      ).toEqual([{ n: who === "member" ? 2 : 1 }]);
    },
  );
});
