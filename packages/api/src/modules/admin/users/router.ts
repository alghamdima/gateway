import { Hono } from "hono";

import { getPersonalOrganizationId } from "@workspace/auth/server";

import { validate } from "../../../middleware";
import {
  getUserAccountsInputSchema,
  getUsersInputSchema,
  getUserMembershipsInputSchema,
  getUserInvitationsInputSchema,
} from "../../../schema";
import { getBalance } from "../../credits/ledger";
import { deleteAccount } from "./mutations";
import {
  getUsers,
  getUserAccounts,
  getUserMemberships,
  getUserInvitations,
} from "./queries";

export const usersRouter = new Hono()
  .get("/", validate("query", getUsersInputSchema), async (c) =>
    c.json(await getUsers(c.req.valid("query"))),
  )
  .get(
    "/:id/accounts",
    validate("query", getUserAccountsInputSchema),
    async (c) =>
      c.json(
        await getUserAccounts({
          userId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .get(
    "/:id/memberships",
    validate("query", getUserMembershipsInputSchema),
    async (c) =>
      c.json(
        await getUserMemberships({
          userId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .get(
    "/:id/invitations",
    validate("query", getUserInvitationsInputSchema),
    async (c) =>
      c.json(
        await getUserInvitations({
          userId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  // what deleting the user forfeits (ADR 0020): the confirmation names the amount
  .get("/:id/personal-credit", async (c) => {
    const organizationId = await getPersonalOrganizationId(c.req.param("id"));
    return c.json(await getBalance(organizationId ?? ""));
  })
  .delete("/:id/accounts/:accountId", async (c) =>
    c.json(
      await deleteAccount({
        id: c.req.param("accountId"),
        userId: c.req.param("id"),
      }),
    ),
  );
