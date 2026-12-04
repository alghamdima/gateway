import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fakeGateway } from "../../keys/test/fake-gateway";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// Workspaces (SPEC B2, docs/platform/plans/workspaces.md) against real
// Postgres: the Default workspace, its members and the history are the
// database's triggers. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

/** A workspace's fields, named after its slug. */
const fields = (slug: string) => ({
  name: `Workspace ${slug}`,
  slug,
  description: "",
});

describe.skipIf(!adminUrl)("workspaces (SPEC B2)", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let workspaces: typeof import("../workspaces");
  let keys: typeof import("../../keys/keys");
  let gateway: ReturnType<typeof fakeGateway>;
  let seq = 0;

  /** An organization with an owner, an admin and a member, made as Better Auth makes them. */
  const createOrganization = async () => {
    const id = `org_ws_${++seq}`;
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
      if (!found) {
        throw new Error(`no ${role}`);
      }
      return found;
    };
    return {
      id,
      owner: await viewer("owner"),
      admin: await viewer("admin"),
      member: await viewer("member"),
    };
  };

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    workspaces = await import("../workspaces");
    keys = await import("../../keys/keys");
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

  it("gives every new organization a Default workspace that every member joins, and drops a member who leaves", async () => {
    const org = await createOrganization();

    const list = await workspaces.listWorkspaces(org.id, org.owner);
    expect(list).toMatchObject([
      {
        name: "Default",
        slug: "default",
        isDefault: true,
        members: 3,
        keys: 0,
      },
    ]);
    // the member is in Default, so they see it too
    expect(await workspaces.listWorkspaces(org.id, org.member)).toHaveLength(1);

    await sql`delete from member where organization_id = ${org.id} and user_id = ${org.member.userId}`;
    expect(
      (await workspaces.listWorkspaces(org.id, org.owner))[0]?.members,
    ).toBe(2);
  });

  it("lets the owner and admins manage workspaces, and members only see their own", async () => {
    const org = await createOrganization();
    const research = await workspaces.createWorkspace({
      organizationId: org.id,
      viewer: org.admin,
      ...fields("research"),
    });

    // the admin who made it is in it; the member is not, and does not see it
    expect(await workspaces.listWorkspaces(org.id, org.member)).toMatchObject([
      { slug: "default" },
    ]);
    await expect(
      workspaces.getWorkspace(org.id, research.id, org.member),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      workspaces.createWorkspace({
        organizationId: org.id,
        viewer: org.member,
        ...fields("mine"),
      }),
    ).rejects.toMatchObject({ status: 403 });

    await workspaces.addWorkspaceMember({
      organizationId: org.id,
      workspaceId: research.id,
      memberUserId: org.member.userId,
      viewer: org.owner,
    });
    expect(
      (await workspaces.listWorkspaces(org.id, org.member)).map((w) => w.slug),
    ).toEqual(["default", "research"]);

    // someone outside the organization cannot be added
    await expect(
      workspaces.addWorkspaceMember({
        organizationId: org.id,
        workspaceId: research.id,
        memberUserId: "stranger",
        viewer: org.owner,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("keeps slugs unique in an organization, but not across organizations", async () => {
    const first = await createOrganization();
    const second = await createOrganization();
    await workspaces.createWorkspace({
      organizationId: first.id,
      viewer: first.owner,
      ...fields("prod"),
    });
    await expect(
      workspaces.createWorkspace({
        organizationId: first.id,
        viewer: first.owner,
        ...fields("prod"),
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      workspaces.createWorkspace({
        organizationId: second.id,
        viewer: second.owner,
        ...fields("prod"),
      }),
    ).resolves.toMatchObject({ slug: "prod" });
  });

  it("refuses to delete the Default workspace or one with keys, and deletes the rest with its team", async () => {
    const org = await createOrganization();
    const defaultId = await workspaces.defaultWorkspaceId(org.id);
    await expect(
      workspaces.deleteWorkspace(
        { organizationId: org.id, workspaceId: defaultId, viewer: org.owner },
        gateway.client,
      ),
    ).rejects.toMatchObject({ status: 409 });

    const team = await workspaces.createWorkspace({
      organizationId: org.id,
      viewer: org.owner,
      ...fields("team"),
    });
    const { apiKey } = await keys.createKey(
      {
        organizationId: org.id,
        userId: org.owner.userId,
        workspaceId: team.id,
        name: "k",
      },
      gateway.client,
    );
    await expect(
      workspaces.deleteWorkspace(
        { organizationId: org.id, workspaceId: team.id, viewer: org.owner },
        gateway.client,
      ),
    ).rejects.toMatchObject({ status: 409 });

    await workspaces.moveKeyToWorkspace(
      {
        organizationId: org.id,
        keyId: apiKey.id,
        workspaceId: defaultId,
        viewer: org.owner,
      },
      gateway.client,
    );
    const [teamRow] =
      await sql`select gateway_team_id from workspace where id = ${team.id}`;
    await workspaces.deleteWorkspace(
      { organizationId: org.id, workspaceId: team.id, viewer: org.owner },
      gateway.client,
    );
    expect(gateway.state.deletedTeams).toContain(teamRow?.gateway_team_id);
    const history =
      await sql`select kind from workspace_change where workspace_id = ${team.id} order by id`;
    expect(history.map((row) => row.kind)).toEqual(["created", "deleted"]);
  });

  it("moves a key between workspaces, here and under the new team in the gateway", async () => {
    const org = await createOrganization();
    const defaultId = await workspaces.defaultWorkspaceId(org.id);
    const other = await workspaces.createWorkspace({
      organizationId: org.id,
      viewer: org.owner,
      ...fields("other"),
    });
    const { apiKey } = await keys.createKey(
      { organizationId: org.id, userId: org.member.userId, name: "k" },
      gateway.client,
    );

    // the member made it, but cannot move it into a workspace they are not in
    await expect(
      workspaces.moveKeyToWorkspace(
        {
          organizationId: org.id,
          keyId: apiKey.id,
          workspaceId: other.id,
          viewer: org.member,
        },
        gateway.client,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await workspaces.moveKeyToWorkspace(
      {
        organizationId: org.id,
        keyId: apiKey.id,
        workspaceId: other.id,
        viewer: org.admin,
      },
      gateway.client,
    );
    const [row] =
      await sql`select workspace_id, gateway_team_id, virtual_key_id from api_key where id = ${apiKey.id}`;
    const [team] =
      await sql`select gateway_team_id from workspace where id = ${other.id}`;
    expect(row).toMatchObject({
      workspace_id: other.id,
      gateway_team_id: team?.gateway_team_id,
    });
    expect(gateway.state.keys.get(row?.virtual_key_id)?.teamId).toBe(
      team?.gateway_team_id,
    );
    // the list counts each workspace's own keys and members (its maker is its first member)
    expect(
      (await workspaces.listWorkspaces(org.id, org.owner)).map(
        ({ slug, keys: keyCount, members }) => ({ slug, keyCount, members }),
      ),
    ).toEqual([
      { slug: "default", keyCount: 0, members: 3 },
      { slug: "other", keyCount: 1, members: 1 },
    ]);
    const [moved] =
      await sql`select before, after from workspace_change where kind = 'key_moved' and workspace_id = ${other.id}`;
    expect(moved).toMatchObject({
      before: { keyId: apiKey.id, workspaceId: defaultId },
      after: { keyId: apiKey.id, workspaceId: other.id },
    });
  });

  it("puts the keys made before workspaces under their team, and retries what the gateway refused", async () => {
    const org = await createOrganization();
    const { apiKey } = await keys.createKey(
      { organizationId: org.id, userId: org.owner.userId, name: "old" },
      gateway.client,
    );
    // as a key made before migration 0050: in Default here, not under a team in the gateway
    await sql`update api_key set gateway_team_id = null where id = ${apiKey.id}`;
    const key = [...gateway.state.keys.values()][0];
    if (key) {
      key.teamId = undefined as unknown as string;
    }

    // the gateway refuses the move once: the key stays waiting
    const move = gateway.client.moveVirtualKeyToTeam;
    gateway.client.moveVirtualKeyToTeam = async () => {
      throw new Error("gateway down");
    };
    expect(await workspaces.syncWorkspaceTeams(gateway.client)).toMatchObject({
      placed: 0,
      failed: 1,
    });
    gateway.client.moveVirtualKeyToTeam = move;

    expect(await workspaces.syncWorkspaceTeams(gateway.client)).toMatchObject({
      placed: 1,
      failed: 0,
    });
    const [row] =
      await sql`select k.gateway_team_id as key_team, w.gateway_team_id as workspace_team
      from api_key k join workspace w on w.id = k.workspace_id where k.id = ${apiKey.id}`;
    expect(row?.key_team).toBe(row?.workspace_team);
    expect([...gateway.state.keys.values()][0]?.teamId).toBe(
      row?.workspace_team,
    );
    // nothing left to do
    expect(await workspaces.syncWorkspaceTeams(gateway.client)).toMatchObject({
      waiting: 0,
    });
  });

  it("takes a budget only where the limits fall as the window narrows, as OpenRouter's ordering rule", async () => {
    const org = await createOrganization();
    const workspaceId = await workspaces.defaultWorkspaceId(org.id);
    const set = (
      window: "daily" | "weekly" | "monthly" | "lifetime",
      limitMicroSar: number,
    ) =>
      workspaces.setWorkspaceBudget({
        organizationId: org.id,
        workspaceId,
        window,
        limitMicroSar,
        viewer: org.admin,
      });
    const tooHigh = {
      status: 400,
      code: "organization:workspaces.error.budgetNotBelowLonger",
    };
    const tooLow = {
      status: 400,
      code: "organization:workspaces.error.budgetNotAboveShorter",
    };
    await set("monthly", 100_000_000);
    // a shorter window must be strictly below a longer one: equal is refused
    await expect(set("weekly", 100_000_000)).rejects.toMatchObject(tooHigh);
    await expect(set("daily", 100_000_001)).rejects.toMatchObject(tooHigh);
    await set("weekly", 99_999_999);
    await set("daily", 10_000_000);
    // a longer window must be strictly above a shorter one
    await expect(set("lifetime", 100_000_000)).rejects.toMatchObject(tooLow);
    await set("lifetime", 100_000_001);
    // only the windows that are set count: weekly may move anywhere between daily and monthly
    await expect(set("weekly", 10_000_000)).rejects.toMatchObject(tooLow);
    await set("weekly", 10_000_001);
    // replacing a budget is checked against the others, not against itself
    await set("monthly", 100_000_000);
    await expect(set("monthly", 10_000_001)).rejects.toMatchObject(tooLow);
    // the refusal names the budget in the way and what to do, in both directions
    await expect(set("monthly", 5_000_000)).rejects.toMatchObject({
      status: 400,
      code: "organization:workspaces.error.budgetNotAboveShorter",
      message:
        "The weekly budget (SAR 10.000001) must be below the monthly one: lower or remove the weekly budget first.",
    });
    await expect(set("weekly", 250_500_000)).rejects.toMatchObject({
      status: 400,
      code: "organization:workspaces.error.budgetNotBelowLonger",
      message:
        "The monthly budget (SAR 100) must be above the weekly one: raise or remove the monthly budget first.",
    });
    // a refused save changed nothing and wrote no history
    expect(
      await sql`select "window", limit_micro_sar::float8 as limit from workspace_budget
                 where workspace_id = ${workspaceId} order by limit_micro_sar`,
    ).toEqual([
      { window: "daily", limit: 10_000_000 },
      { window: "weekly", limit: 10_000_001 },
      { window: "monthly", limit: 100_000_000 },
      { window: "lifetime", limit: 100_000_001 },
    ]);
    const [history] = await sql<{ n: number }[]>`
      select count(*)::int as n from workspace_change
       where workspace_id = ${workspaceId} and kind = 'budget_set'`;
    expect(history?.n).toBe(6);
  });

  it("keeps budgets set before the ordering rule: they hold, and the next save must satisfy it", async () => {
    const org = await createOrganization();
    const workspaceId = await workspaces.defaultWorkspaceId(org.id);
    // as saved before the rule: the day's limit above the month's
    await sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar)
              values (${workspaceId}, 'daily', 500), (${workspaceId}, 'monthly', 100)`;
    const set = (
      window: "daily" | "weekly" | "monthly",
      limitMicroSar: number,
    ) =>
      workspaces.setWorkspaceBudget({
        organizationId: org.id,
        workspaceId,
        window,
        limitMicroSar,
        viewer: org.admin,
      });
    // both are still there for the credits plugin to enforce
    expect(
      (await workspaces.getWorkspace(org.id, workspaceId, org.owner)).budgets,
    ).toEqual(
      expect.arrayContaining([
        { window: "daily", limitMicroSar: 500 },
        { window: "monthly", limitMicroSar: 100 },
      ]),
    );
    // a save that leaves the pair out of order is refused; one that puts it right is taken
    await expect(set("monthly", 400)).rejects.toMatchObject({ status: 400 });
    await expect(set("weekly", 300)).rejects.toMatchObject({ status: 400 });
    await set("monthly", 501);
    // and now the week between them must fit too
    await expect(set("weekly", 500)).rejects.toMatchObject({ status: 400 });
  });

  it("sets, replaces and removes a budget per window, each in the history", async () => {
    const org = await createOrganization();
    const workspaceId = await workspaces.defaultWorkspaceId(org.id);
    const set = (window: "daily" | "monthly", limitMicroSar: number) =>
      workspaces.setWorkspaceBudget({
        organizationId: org.id,
        workspaceId,
        window,
        limitMicroSar,
        viewer: org.admin,
      });
    await set("daily", 10_000_000);
    await set("monthly", 100_000_000);
    await set("daily", 20_000_000);
    await expect(
      workspaces.setWorkspaceBudget({
        organizationId: org.id,
        workspaceId,
        window: "daily",
        limitMicroSar: 1_000_000,
        viewer: org.member,
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(
      (await workspaces.getWorkspace(org.id, workspaceId, org.owner)).budgets,
    ).toEqual(
      expect.arrayContaining([
        { window: "daily", limitMicroSar: 20_000_000 },
        { window: "monthly", limitMicroSar: 100_000_000 },
      ]),
    );
    await workspaces.removeWorkspaceBudget({
      organizationId: org.id,
      workspaceId,
      window: "monthly",
      viewer: org.owner,
    });
    const history = await sql`select kind, before, after from workspace_change
      where workspace_id = ${workspaceId} and kind like 'budget%' order by id`;
    expect(history.map((row) => row.kind)).toEqual([
      "budget_set",
      "budget_set",
      "budget_set",
      "budget_removed",
    ]);
    expect(history[2]).toMatchObject({
      before: { window: "daily", limitMicroSar: 10_000_000 },
      after: { window: "daily", limitMicroSar: 20_000_000 },
    });
    await expect(sql`delete from workspace_change`).rejects.toThrow(
      /append-only/,
    );
  });

  it("refuses in the database what the API would refuse", async () => {
    const org = await createOrganization();
    const workspaceId = await workspaces.defaultWorkspaceId(org.id);
    for (const statement of [
      sql`insert into workspace (id, organization_id, name, slug) values ('w1', ${org.id}, 'x', 'Bad Slug')`,
      sql`insert into workspace (id, organization_id, name, slug) values ('w2', ${org.id}, 'x', 'trailing-')`,
      sql`insert into workspace (id, organization_id, name, slug) values ('w3', ${org.id}, '', 'ok')`,
      // a second Default
      sql`insert into workspace (id, organization_id, name, slug, is_default) values ('w4', ${org.id}, 'x', 'second', true)`,
      sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${workspaceId}, 'yearly', 1)`,
      sql`insert into workspace_budget (workspace_id, "window", limit_micro_sar) values (${workspaceId}, 'daily', 0)`,
    ]) {
      await expect(statement).rejects.toThrow(/workspace/);
    }
  });

  it("refuses a workspace past the plan's limit, Default included, even when two are made at once (PLANS-04)", async () => {
    const org = await createOrganization();
    // Standard allows 5 (migration 0060): Default and three more
    for (const slug of ["one", "two", "three"]) {
      await workspaces.createWorkspace({
        organizationId: org.id,
        viewer: org.owner,
        ...fields(slug),
      });
    }
    // the last place, asked for twice at once: one gets it
    const raced = await Promise.allSettled(
      ["four-a", "four-b"].map((slug) =>
        workspaces.createWorkspace({
          organizationId: org.id,
          viewer: org.owner,
          ...fields(slug),
        }),
      ),
    );
    expect(raced.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(raced.find((r) => r.status === "rejected")).toMatchObject({
      reason: {
        status: 403,
        code: "organization:workspaces.error.limitReached",
      },
    });
    expect(await workspaces.listWorkspaces(org.id, org.owner)).toHaveLength(5);

    // Business allows more; going back keeps the workspaces made before
    await sql`update account_plan set plan_id = 'business' where organization_id = ${org.id}`;
    await workspaces.createWorkspace({
      organizationId: org.id,
      viewer: org.owner,
      ...fields("six"),
    });
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${org.id}`;
    expect(await workspaces.listWorkspaces(org.id, org.owner)).toHaveLength(6);
    await expect(
      workspaces.createWorkspace({
        organizationId: org.id,
        viewer: org.owner,
        ...fields("seven"),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("an organization's own limit replaces its plan's: raised, lowered, lifted, and given back", async () => {
    const limit = await import("../limit");
    const org = await createOrganization();
    // Standard allows 5; staff raise this one to 7
    await limit.setOrganizationWorkspaceLimit({
      organizationId: org.id,
      maxWorkspaces: 7,
      staffId: "staff",
    });
    for (const slug of ["a", "b", "c", "d", "e", "f"]) {
      await workspaces.createWorkspace({
        organizationId: org.id,
        viewer: org.owner,
        ...fields(slug),
      });
    }
    await expect(
      workspaces.createWorkspace({
        organizationId: org.id,
        viewer: org.owner,
        ...fields("g"),
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: "organization:workspaces.error.limitReached",
    });
    expect(await limit.getWorkspaceLimit(org.id)).toMatchObject({
      own: { maxWorkspaces: 7, updatedBy: "staff" },
      plan: { id: "standard", maxWorkspaces: 5 },
      maxWorkspaces: 7,
    });

    // its own limit with nothing set is no limit at all
    expect(
      await limit.setOrganizationWorkspaceLimit({
        organizationId: org.id,
        maxWorkspaces: null,
        staffId: "staff",
      }),
    ).toEqual({ before: { maxWorkspaces: 7 }, after: { maxWorkspaces: null } });
    await workspaces.createWorkspace({
      organizationId: org.id,
      viewer: org.owner,
      ...fields("g"),
    });

    // given back to its plan: the 8 it has stay, and no more are made
    expect(await limit.removeOrganizationWorkspaceLimit(org.id)).toEqual({
      before: { maxWorkspaces: null },
      after: null,
    });
    expect((await limit.getWorkspaceLimit(org.id)).maxWorkspaces).toBe(5);
    expect(await workspaces.listWorkspaces(org.id, org.owner)).toHaveLength(8);
    await expect(
      workspaces.createWorkspace({
        organizationId: org.id,
        viewer: org.owner,
        ...fields("h"),
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      limit.setOrganizationWorkspaceLimit({
        organizationId: "org_missing",
        maxWorkspaces: 3,
        staffId: "staff",
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      sql`insert into organization_workspace_limit (organization_id, max_workspaces, updated_by) values (${org.id}, 0, 's')`,
    ).rejects.toMatchObject({
      constraint_name: "organization_workspace_limit_range",
    });
  });

  it("only staff who may update organizations change a workspace limit, and each change is audited", async () => {
    const { canAccessAdminRoute, findAccessRule } =
      await import("../../admin/access");
    const path = "/organizations/o1/workspace-limit";
    expect(findAccessRule("PUT", path)?.audit).toEqual({
      action: "organization.workspace-limit",
      target: "organization",
    });
    expect(findAccessRule("DELETE", path)?.audit).toEqual({
      action: "organization.workspace-limit-remove",
      target: "organization",
    });
    for (const method of ["PUT", "DELETE"]) {
      expect(canAccessAdminRoute({ role: "admin" }, method, path)).toBe(true);
      expect(canAccessAdminRoute({ role: "support" }, method, path)).toBe(
        false,
      );
    }
    expect(canAccessAdminRoute({ role: "support" }, "GET", path)).toBe(true);
  });
});
