import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@workspace/db/testing";
import type postgres from "postgres";

// The account's choices for the model alerts: who may set them, whom they may name, and what a plan
// allows. Real Postgres. Skips without DATABASE_URL.
const adminUrl = process.env.DATABASE_URL;

describe.skipIf(!adminUrl)("notification settings", () => {
  let database: TestDatabase;
  let sql: postgres.Sql;
  let settings: typeof import("../settings");
  let recipients: typeof import("../recipients");
  let seq = 0;

  const createOrganization = async (plan: string) => {
    const id = `org_ns_${++seq}`;
    await sql`insert into organization (id, name, slug, created_at) values (${id}, ${id}, ${id}, now())`;
    await sql`update account_plan set plan_id = ${plan} where organization_id = ${id}`;
    for (const role of ["owner", "admin", "member"]) {
      const userId = `${id}_${role}`;
      await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, ${role}, ${`${role}@${id}.example`}, true, now(), now())`;
      await sql`insert into member (id, organization_id, user_id, role, created_at)
        values (${`m_${userId}`}, ${id}, ${userId}, ${role}, now())`;
    }
    return id;
  };

  const emails = async (
    organizationId: string,
    alert: "price_drop" | "new_model",
  ) =>
    new Set(
      (await recipients.recipientsOf(organizationId, alert)).map(
        (recipient) => recipient.email,
      ),
    );

  beforeAll(async () => {
    const { createTestDatabase } = await import("@workspace/db/testing");
    database = await createTestDatabase(adminUrl ?? "");
    process.env.DATABASE_URL = database.url;
    sql = (await import("postgres")).default(database.url, { max: 4 });
    settings = await import("../settings");
    recipients = await import("../recipients");
  });

  afterAll(async () => {
    const { db } = await import("@workspace/db/server");
    await db.$client.end();
    await sql.end();
    await database.drop();
  });

  it("starts with the basic alerts on for the owner and admins and new models off, and shows what the plan allows", async () => {
    const org = await createOrganization("standard");
    const page = await settings.getNotificationSettings(org, `${org}_admin`);
    expect(page.alerts.slice(0, 3)).toMatchObject([
      {
        alert: "model_deprecation",
        isBasic: true,
        isAllowed: true,
        isEnabled: true,
        toAdmins: true,
        namedUserIds: [],
      },
      { alert: "price_drop", isBasic: true, isAllowed: true, isEnabled: true },
      {
        alert: "new_model",
        isBasic: false,
        isAllowed: false,
        isEnabled: false,
      },
    ]);
    expect(await emails(org, "price_drop")).toEqual(
      new Set([`owner@${org}.example`, `admin@${org}.example`]),
    );
    await expect(
      settings.getNotificationSettings(org, `${org}_member`),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("sends to the members named, with or without the owner and admins, and to no one when off", async () => {
    const org = await createOrganization("standard");
    const set = (input: {
      isEnabled: boolean;
      toAdmins: boolean;
      recipientUserIds: string[];
    }) => settings.setAlert(org, `${org}_owner`, "price_drop", input);
    await set({
      isEnabled: true,
      toAdmins: false,
      recipientUserIds: [`${org}_member`],
    });
    expect(await emails(org, "price_drop")).toEqual(
      new Set([`member@${org}.example`]),
    );
    await set({
      isEnabled: true,
      toAdmins: true,
      recipientUserIds: [`${org}_member`],
    });
    expect(await emails(org, "price_drop")).toEqual(
      new Set([
        `owner@${org}.example`,
        `admin@${org}.example`,
        `member@${org}.example`,
      ]),
    );
    await set({ isEnabled: false, toAdmins: true, recipientUserIds: [] });
    expect(await emails(org, "price_drop")).toEqual(new Set());
  });

  it("refuses a member setting an alert, a name from outside the account, and an advanced alert the plan lacks", async () => {
    const org = await createOrganization("standard");
    const other = await createOrganization("business");
    const on = {
      isEnabled: true,
      toAdmins: true,
      recipientUserIds: [] as string[],
    };
    await expect(
      settings.setAlert(org, `${org}_member`, "price_drop", on),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      settings.setAlert(org, `${org}_owner`, "price_drop", {
        ...on,
        recipientUserIds: [`${other}_owner`],
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      settings.setAlert(org, `${org}_owner`, "new_model", on),
    ).rejects.toMatchObject({
      status: 403,
      code: "organization:plans.error.notInPlan.advancedNotifications",
    });
    // turning it off never needs the plan
    await settings.setAlert(org, `${org}_owner`, "new_model", {
      ...on,
      isEnabled: false,
    });

    // on a plan with it, it can be turned on; back on a plan without, it reaches no one
    await settings.setAlert(other, `${other}_owner`, "new_model", on);
    expect(await emails(other, "new_model")).toEqual(
      new Set([`owner@${other}.example`, `admin@${other}.example`]),
    );
    await sql`update account_plan set plan_id = 'standard' where organization_id = ${other}`;
    expect(await emails(other, "new_model")).toEqual(new Set());
  });

  it("drops a named member who left, so the card still saves", async () => {
    const org = await createOrganization("standard");
    await settings.setAlert(org, `${org}_owner`, "price_drop", {
      isEnabled: true,
      toAdmins: true,
      recipientUserIds: [`${org}_member`],
    });
    await sql`delete from member where user_id = ${`${org}_member`}`;
    const page = await settings.getNotificationSettings(org, `${org}_owner`);
    const card = page.alerts.find((item) => item.alert === "price_drop");
    expect(card?.namedUserIds).toEqual([]);
    // what the page sends back saves
    await settings.setAlert(org, `${org}_owner`, "price_drop", {
      isEnabled: false,
      toAdmins: true,
      recipientUserIds: card?.namedUserIds ?? [],
    });
  });
});
