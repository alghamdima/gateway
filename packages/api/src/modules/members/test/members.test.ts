import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeGateway } from "../../keys/test/fake-gateway";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Members (SPEC C2, docs/platform/plans/members.md): the members page, a
// member's profile and member budgets. Real Postgres; skips without it.
const adminUrl = process.env.DATABASE_URL;
const SAR = 1_000_000;

describe.skipIf(!adminUrl)("members (SPEC C2)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let members: typeof import("../members");
  let workspaces: typeof import("../../workspaces/workspaces");
  let activity: typeof import("../../activity/queries");
  let seq = 0;

  /** An organization with an owner, an admin and a member, made as Better Auth makes them. */
  const createOrganization = async () => {
    const id = `org_mb_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `${id}_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${userId}@example.com`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${userId}`}, ${id}, ${userId}, ${role}, now())`;
    }
    const viewer = async (role: string) => {
      const found = await workspaces.viewerIn(id, `${id}_${role}`);
      if (!found) throw new Error(`no ${role}`);
      return found;
    };
    return {
      id,
      owner: await viewer("owner"),
      admin: await viewer("admin"),
      member: await viewer("member"),
    };
  };

  /** A key made by userId in the organization's Default workspace. */
  const key = async (organizationId: string, userId: string, id: string) => {
    await sql`insert into api_key (id, organization_id, created_by, name, virtual_key_id, prefix, value_hash, workspace_id)
      values (${id}, ${organizationId}, ${userId}, ${id}, ${id}, 'sk-test', ${id},
              (select id from workspace where organization_id = ${organizationId} and is_default))`;
  };

  /** A usage charge, as the credits plugin writes it; member null is a charge from before migration 0056. */
  const charge = async (
    organizationId: string,
    virtualKeyId: string,
    amount: number,
    memberUserId: string | null,
    daysAgo = 0,
  ) => {
    const id = `e_${++seq}`;
    await sql`insert into credit_ledger_entry (id, organization_id, amount, kind, idempotency_key, virtual_key_id, member_user_id, created_at,
                                                 cost_micro_usd, usd_to_sar_rate_e6, fx_spread_bps, effective_usd_to_sar_rate_e6)
      values (${id}, ${organizationId}, ${-amount}, 'usage', ${id}, ${virtualKeyId}, ${memberUserId},
              now() - make_interval(days => ${daysAgo}), ${Math.round(amount / 3.75)}, 3750000, 0, 3750000)`;
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    members = await import("../members");
    workspaces = await import("../../workspaces/workspaces");
    activity = await import("../../activity/queries");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("lists every member with keys, workspaces and spend, keeps a deleted key's spend with its member, and shows a member only their own figures", async () => {
    const org = await createOrganization();
    await key(org.id, org.member.userId, "vk_m_1");
    await key(org.id, org.member.userId, "vk_m_2");
    await key(org.id, org.admin.userId, "vk_a_1");
    await charge(org.id, "vk_m_1", 2 * SAR, org.member.userId);
    // an older charge with no member, through a key that still exists
    await charge(org.id, "vk_m_2", 1 * SAR, null);
    await charge(org.id, "vk_a_1", 5 * SAR, org.admin.userId);
    // forty days ago: outside the default window
    await charge(org.id, "vk_a_1", 7 * SAR, org.admin.userId, 40);
    // a key deleted after spending: its recorded charge stays its member's
    await key(org.id, org.member.userId, "vk_m_gone");
    await charge(org.id, "vk_m_gone", 3 * SAR, org.member.userId);
    await sql`delete from api_key where id = 'vk_m_gone'`;
    // an older charge of a key since deleted: nobody's, counted apart
    await key(org.id, org.owner.userId, "vk_o_gone");
    await charge(org.id, "vk_o_gone", 4 * SAR, null);
    await sql`delete from api_key where id = 'vk_o_gone'`;
    // the organization's own key, made by a management key naming no member (KEYS-07): nobody's too
    await sql`insert into api_key (id, organization_id, created_by, created_by_management_key_id, name, virtual_key_id,
                                   prefix, value_hash, workspace_id)
      values ('vk_org', ${org.id}, null, 'mk_1', 'vk_org', 'vk_org', 'sk-bf-org', 'vk_org',
              (select id from workspace where organization_id = ${org.id} and is_default))`;
    await charge(org.id, "vk_org", 2 * SAR, null);

    const page = await members.memberFigures({
      organizationId: org.id,
      viewer: org.owner,
      days: 30,
    });
    expect(page.of(org.member.userId)).toEqual({
      keys: 2,
      workspaces: 1,
      spend: 6 * SAR,
    });
    expect(page.of(org.admin.userId)).toMatchObject({
      keys: 1,
      spend: 5 * SAR,
    });
    expect(page.of(org.owner.userId)).toEqual({
      keys: 0,
      workspaces: 1,
      spend: 0,
    });
    expect(page.unattributedSpend).toBe(6 * SAR);

    const allTime = await members.memberFigures({
      organizationId: org.id,
      viewer: org.owner,
      days: null,
    });
    expect(allTime.of(org.admin.userId)?.spend).toBe(12 * SAR);

    const asMember = await members.memberFigures({
      organizationId: org.id,
      viewer: org.member,
      days: 30,
    });
    expect(asMember.of(org.member.userId)).toMatchObject({
      spend: 6 * SAR,
      keys: 2,
    });
    expect(asMember.of(org.admin.userId)).toBeNull();
    expect(asMember.unattributedSpend).toBeNull();

    // the member's activity counts the deleted key's recorded charge too
    const theirs = await activity.getActivity({
      organizationId: org.id,
      days: 30,
      scope: { createdBy: org.member.userId },
      gateway: fakeGateway().client,
    });
    expect(theirs.totals.spend).toBe(6 * SAR);
    // the log's requests of the deleted key stay theirs while the log keeps them
    const { logScope, keyInScope } = await import("../../activity/scope");
    const narrowed = await logScope(org.id, { createdBy: org.member.userId });
    expect(narrowed.virtualKeyIds?.sort()).toEqual([
      "vk_m_1",
      "vk_m_2",
      "vk_m_gone",
    ]);
    expect(
      await keyInScope(org.id, { createdBy: org.member.userId }, "vk_m_gone"),
    ).toBe(true);
    expect(
      await keyInScope(org.id, { createdBy: org.admin.userId }, "vk_m_gone"),
    ).toBe(false);
  });

  it("counts what someone who has left spent under no member, so the page adds up to the activity", async () => {
    const org = await createOrganization();
    await key(org.id, org.member.userId, "vk_former_1");
    await key(org.id, org.admin.userId, "vk_former_2");
    await charge(org.id, "vk_former_1", 30, org.member.userId);
    // an older charge with no member, through the key of someone who then left
    await charge(org.id, "vk_former_1", 20, null);
    await charge(org.id, "vk_former_2", 5 * SAR, org.admin.userId);
    await sql`delete from member where organization_id = ${org.id} and user_id = ${org.member.userId}`;

    const page = await members.memberFigures({
      organizationId: org.id,
      viewer: org.owner,
      days: 30,
    });
    expect(page.of(org.admin.userId)?.spend).toBe(5 * SAR);
    expect(page.unattributedSpend).toBe(50);
    const all = await activity.getActivity({
      organizationId: org.id,
      days: 30,
      gateway: fakeGateway().client,
    });
    expect(all.totals.spend).toBe(5 * SAR + 50);
    // the leavers job's test below counts its own leaver's keys only
    await sql`delete from api_key where id = 'vk_former_1'`;
  });

  it("shows a profile to the owner and admins, and to the member themselves only", async () => {
    const org = await createOrganization();
    await key(org.id, org.member.userId, "vk_p_1");
    await charge(org.id, "vk_p_1", 2 * SAR, org.member.userId);

    const profile = await members.getMemberProfile({
      organizationId: org.id,
      userId: org.member.userId,
      viewer: org.admin,
      days: 30,
      gateway: fakeGateway().client,
    });
    expect(profile.member).toMatchObject({ role: "member", isYou: false });
    expect(profile.activity.totals.spend).toBe(2 * SAR);
    expect(profile.keys).toMatchObject([
      { id: "vk_p_1", workspaceName: "Default" },
    ]);
    expect(profile.workspaces).toMatchObject([{ slug: "default" }]);
    expect(profile.budgets).toEqual([]);

    // their own profile
    await expect(
      members.getMemberProfile({
        organizationId: org.id,
        userId: org.member.userId,
        viewer: org.member,
        days: 7,
        gateway: fakeGateway().client,
      }),
    ).resolves.toMatchObject({ member: { isYou: true } });
    // someone else's
    await expect(
      members.getMemberProfile({
        organizationId: org.id,
        userId: org.admin.userId,
        viewer: org.member,
        days: 7,
        gateway: fakeGateway().client,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      members.getMemberProfile({
        organizationId: org.id,
        userId: "nobody",
        viewer: org.owner,
        days: 7,
        gateway: fakeGateway().client,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("lets the owner and admins set and remove budgets on anyone, with history and the spend in each window", async () => {
    const org = await createOrganization();
    await key(org.id, org.member.userId, "vk_b_1");
    await charge(org.id, "vk_b_1", 2 * SAR, org.member.userId);

    await expect(
      members.setMemberBudget({
        organizationId: org.id,
        userId: org.admin.userId,
        window: "daily",
        limitMicroSar: 5 * SAR,
        viewer: org.member,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      members.setMemberBudget({
        organizationId: org.id,
        userId: "someone_else",
        window: "daily",
        limitMicroSar: 5 * SAR,
        viewer: org.owner,
      }),
    ).rejects.toMatchObject({ status: 404 });

    // an admin on the owner, and on themselves
    for (const target of [org.owner.userId, org.admin.userId]) {
      await members.setMemberBudget({
        organizationId: org.id,
        userId: target,
        window: "monthly",
        limitMicroSar: 50 * SAR,
        viewer: org.admin,
      });
    }
    await members.setMemberBudget({
      organizationId: org.id,
      userId: org.member.userId,
      window: "monthly",
      limitMicroSar: 10 * SAR,
      viewer: org.owner,
    });
    await members.setMemberBudget({
      organizationId: org.id,
      userId: org.member.userId,
      window: "monthly",
      limitMicroSar: 20 * SAR,
      viewer: org.admin,
    });

    const profile = await members.getMemberProfile({
      organizationId: org.id,
      userId: org.member.userId,
      viewer: org.member,
      days: 30,
      gateway: fakeGateway().client,
    });
    expect(profile.budgets).toMatchObject([
      { window: "monthly", limitMicroSar: 20 * SAR, spentMicroSar: 2 * SAR },
    ]);
    expect(profile.budgets[0]?.resetsAt).toBeInstanceOf(Date);
    expect(
      profile.budgetHistory.map((change) => [
        change.kind,
        change.before,
        change.after,
      ]),
    ).toEqual([
      [
        "budget_set",
        { window: "monthly", limitMicroSar: 10 * SAR },
        { window: "monthly", limitMicroSar: 20 * SAR },
      ],
      ["budget_set", null, { window: "monthly", limitMicroSar: 10 * SAR }],
    ]);

    await members.removeMemberBudget({
      organizationId: org.id,
      userId: org.member.userId,
      window: "monthly",
      viewer: org.admin,
    });
    const [row] = await sql<{ count: number }[]>`
      select count(*)::int as count from member_budget where organization_id = ${org.id} and user_id = ${org.member.userId}`;
    expect(row?.count).toBe(0);
  });

  it("refuses a new budget on a plan without member budgets, and still removes one set before", async () => {
    const org = await createOrganization();
    await members.setMemberBudget({
      organizationId: org.id,
      userId: org.member.userId,
      window: "daily",
      limitMicroSar: SAR,
      viewer: org.owner,
    });
    await sql`update account_plan set plan_id = 'free' where organization_id = ${org.id}`;
    await expect(
      members.setMemberBudget({
        organizationId: org.id,
        userId: org.member.userId,
        window: "weekly",
        limitMicroSar: SAR,
        viewer: org.owner,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await members.removeMemberBudget({
      organizationId: org.id,
      userId: org.member.userId,
      window: "daily",
      viewer: org.owner,
    });
  });

  it("disables the keys of a member who leaves, once, keeps their budgets and history, and keeps their charges theirs", async () => {
    const org = await createOrganization();
    await key(org.id, org.member.userId, "vk_l_1");
    await key(org.id, org.admin.userId, "vk_l_admin");
    await charge(org.id, "vk_l_1", 2 * SAR, org.member.userId);
    await members.setMemberBudget({
      organizationId: org.id,
      userId: org.member.userId,
      window: "weekly",
      limitMicroSar: 9 * SAR,
      viewer: org.owner,
    });

    // leaving, removed or by their own hand, deletes the member row
    await sql`delete from member where organization_id = ${org.id} and user_id = ${org.member.userId}`;

    const marked =
      await sql`select id from api_key where organization_id = ${org.id} and stop_requested_at is not null`;
    expect(marked.map((row) => row.id)).toEqual(["vk_l_1"]);
    // the budget stays, so a key enabled again is still capped
    expect(
      await sql`select 1 from member_budget where organization_id = ${org.id} and user_id = ${org.member.userId}`,
    ).toHaveLength(1);

    // the job disables it in the gateway first, then here, and clears the mark
    const gateway = fakeGateway();
    const disabledInGateway: string[] = [];
    const client = {
      ...gateway.client,
      updateVirtualKey: async (id: string, input: { isActive?: boolean }) => {
        if (input.isActive === false) disabledInGateway.push(id);
        return gateway.client.updateVirtualKey(id, input);
      },
    };
    const { disableKeysOfLeavers } = await import("../../keys/leavers");
    expect(await disableKeysOfLeavers(client)).toEqual({
      disabled: 1,
      failed: 0,
    });
    expect(disabledInGateway).toEqual(["vk_l_1"]);
    const [after] =
      await sql`select disabled_at is not null as disabled, stop_requested_at from api_key where id = 'vk_l_1'`;
    expect(after).toEqual({ disabled: true, stop_requested_at: null });

    // an admin enables it again: the next run leaves it enabled
    await sql`update api_key set disabled_at = null where id = 'vk_l_1'`;
    expect(await disableKeysOfLeavers(client)).toEqual({
      disabled: 0,
      failed: 0,
    });

    // a gateway failure leaves the mark for the next run
    await sql`update api_key set stop_requested_at = now() where id = 'vk_l_admin'`;
    const failing = {
      ...client,
      updateVirtualKey: async () => {
        throw new Error("gateway down");
      },
    };
    expect(await disableKeysOfLeavers(failing)).toEqual({
      disabled: 0,
      failed: 1,
    });
    expect(
      await sql`select 1 from api_key where id = 'vk_l_admin' and stop_requested_at is not null and disabled_at is null`,
    ).toHaveLength(1);

    await expect(
      sql`update member_budget_change set kind = 'budget_removed' where organization_id = ${org.id}`,
    ).rejects.toThrow(/append-only/);
    const [kept] = await sql<{ spend: number }[]>`
      select -sum(amount)::int as spend from credit_ledger_entry where member_user_id = ${org.member.userId}`;
    expect(kept?.spend).toBe(2 * SAR);
  });

  it("has no members page or member budgets in a personal account", async () => {
    const id = `personal_${++seq}`;
    await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
      values (${id}, 'p', ${`${id}@example.com`}, true, now(), now())`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`insert into member (id, organization_id, user_id, role, created_at) values (${`m_${id}`}, ${id}, ${id}, 'owner', now())`;
    await sql`insert into personal_account (user_id, organization_id) values (${id}, ${id})`;
    const viewer = { userId: id, isManager: true };
    await expect(
      members.memberFigures({ organizationId: id, viewer, days: 30 }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      members.setMemberBudget({
        organizationId: id,
        userId: id,
        window: "daily",
        limitMicroSar: SAR,
        viewer,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
