import { Hono } from "hono";

import { updateMemberSchema, updateOrganizationSchema } from "@workspace/auth";

import { validate } from "../../../middleware";
import {
  adjustOrganizationCreditsSchema,
  getInvitationsInputSchema,
  getMembersInputSchema,
  getOrganizationsInputSchema,
  setOrganizationRateLimitSchema,
  setOrganizationWorkspaceLimitSchema,
  setOrganizationTopupFeeSchema,
} from "../../../schema";
import { adjustCredits } from "../../credits/adjust";
import { getBalance } from "../../credits/ledger";
import { getDataPolicy } from "../../data-policy/policy";
import { getInvitations } from "../../organization/queries/invitations";
import { getMembers } from "../../organization/queries/members";
import {
  clearOrganizationTopupFee,
  getOrganizationTopupFee,
  getOrganizationTopupFeeChanges,
  setOrganizationTopupFee,
} from "../../pricing/organization-fee";
import {
  getWorkspaceLimit,
  removeOrganizationWorkspaceLimit,
  setOrganizationWorkspaceLimit,
} from "../../workspaces/limit";
import {
  deleteOrganization,
  deleteOrganizationInvitation,
  deleteOrganizationMember,
  updateOrganizationMember,
} from "./mutations";
import { updateOrganization } from "./mutations";
import { getOrganizations, getOrganization } from "./queries";
import {
  getOrganizationRateLimit,
  removeOrganizationRateLimit,
  setOrganizationRateLimit,
} from "./rate-limit";

import type { AuditChange } from "../access-middleware";
import type { User } from "@workspace/auth";

export const organizationsRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange };
}>()
  .get("/", validate("query", getOrganizationsInputSchema), async (c) =>
    c.json(await getOrganizations(c.req.valid("query"))),
  )
  .get("/:id", async (c) =>
    c.json(await getOrganization({ id: c.req.param("id") })),
  )
  .get("/:id/credits", async (c) => c.json(await getBalance(c.req.param("id"))))
  .post(
    "/:id/credits",
    validate("json", adjustOrganizationCreditsSchema),
    async (c) =>
      c.json(
        await adjustCredits({
          organizationId: c.req.param("id"),
          staffId: c.var.user.id,
          ...c.req.valid("json"),
        }),
      ),
  )
  .get("/:id/rate-limit", async (c) =>
    c.json(await getOrganizationRateLimit(c.req.param("id"))),
  )
  // read-only here: the organization's owners and admins set it (ADR 0015)
  .get("/:id/data-policy", async (c) =>
    c.json(await getDataPolicy(c.req.param("id"))),
  )
  .put(
    "/:id/rate-limit",
    validate("json", setOrganizationRateLimitSchema),
    async (c) => {
      const change = await setOrganizationRateLimit({
        organizationId: c.req.param("id"),
        staffId: c.var.user.id,
        ...c.req.valid("json"),
      });
      c.set("auditChange", change);
      return c.json(await getOrganizationRateLimit(c.req.param("id")));
    },
  )
  // how many workspaces it may have: its plan's, or its own (PLANS-04)
  .get("/:id/workspace-limit", async (c) =>
    c.json(await getWorkspaceLimit(c.req.param("id"))),
  )
  .put(
    "/:id/workspace-limit",
    validate("json", setOrganizationWorkspaceLimitSchema),
    async (c) => {
      const change = await setOrganizationWorkspaceLimit({
        organizationId: c.req.param("id"),
        staffId: c.var.user.id,
        ...c.req.valid("json"),
      });
      c.set("auditChange", change);
      return c.json(await getWorkspaceLimit(c.req.param("id")));
    },
  )
  .delete("/:id/workspace-limit", async (c) => {
    c.set(
      "auditChange",
      await removeOrganizationWorkspaceLimit(c.req.param("id")),
    );
    return c.json(await getWorkspaceLimit(c.req.param("id")));
  })
  // back to the plan's limits
  .delete("/:id/rate-limit", async (c) => {
    c.set("auditChange", await removeOrganizationRateLimit(c.req.param("id")));
    return c.json(await getOrganizationRateLimit(c.req.param("id")));
  })
  // the organization's own top-up fee (ADMIN-24): pricing permission, as the default fee
  .get("/:id/top-up-fee", async (c) =>
    c.json(await getOrganizationTopupFee(c.req.param("id"))),
  )
  .get("/:id/top-up-fee/changes", async (c) =>
    c.json(await getOrganizationTopupFeeChanges(c.req.param("id"))),
  )
  .put(
    "/:id/top-up-fee",
    validate("json", setOrganizationTopupFeeSchema),
    async (c) => {
      const { override, before, after } = await setOrganizationTopupFee({
        organizationId: c.req.param("id"),
        staffId: c.var.user.id,
        ...c.req.valid("json"),
      });
      // the audit log keeps the values before and after, as pricing_change does
      c.set("auditChange", { before, after });
      return c.json(override);
    },
  )
  .delete("/:id/top-up-fee", async (c) => {
    const { before, after } = await clearOrganizationTopupFee({
      organizationId: c.req.param("id"),
      staffId: c.var.user.id,
    });
    c.set("auditChange", { before, after });
    return c.json({ isCleared: before !== null });
  })
  .delete("/:id", async (c) =>
    c.json(await deleteOrganization({ id: c.req.param("id") })),
  )
  .patch("/:id", validate("json", updateOrganizationSchema), async (c) =>
    c.json(
      await updateOrganization({
        id: c.req.param("id"),
        data: c.req.valid("json"),
      }),
    ),
  )
  .get("/:id/members", validate("query", getMembersInputSchema), async (c) =>
    c.json(
      await getMembers({
        organizationId: c.req.param("id"),
        ...c.req.valid("query"),
      }),
    ),
  )
  .patch(
    "/:id/members/:memberId",
    validate("json", updateMemberSchema),
    async (c) =>
      c.json(
        await updateOrganizationMember({
          id: c.req.param("memberId"),
          organizationId: c.req.param("id"),
          data: c.req.valid("json"),
        }),
      ),
  )
  .delete("/:id/members/:memberId", async (c) =>
    c.json(
      await deleteOrganizationMember({
        id: c.req.param("memberId"),
        organizationId: c.req.param("id"),
      }),
    ),
  )
  .get(
    "/:id/invitations",
    validate("query", getInvitationsInputSchema),
    async (c) =>
      c.json(
        await getInvitations({
          organizationId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .delete("/:id/invitations/:invitationId", async (c) =>
    c.json(
      await deleteOrganizationInvitation({
        id: c.req.param("invitationId"),
        organizationId: c.req.param("id"),
      }),
    ),
  );
