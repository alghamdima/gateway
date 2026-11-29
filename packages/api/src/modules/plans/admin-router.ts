import { Hono } from "hono";
import * as z from "zod";

import { validate } from "../../middleware";
import {
  enterpriseTermsSchema,
  planIdSchema,
  setAccountPlanSchema,
  setStartingPlanSchema,
  updatePlanSchema,
} from "../../schema";
import {
  getAccountPlan,
  listPlanChanges,
  listPlans,
  setAccountPlan,
  setStartingPlan,
  updatePlan,
  getEnterpriseTerms,
  setEnterpriseTerms,
} from "./plans";

import type { AuditChange } from "../admin/access-middleware";
import type { User } from "@workspace/auth";

/**
 * Plans for staff (SPEC B3), mounted under /api/admin/plans behind
 * enforceAdmin; access rules in admin/access.ts: the plans themselves are
 * pricing (read, update), an account's plan is organizations (read, update).
 * Each change sets auditChange, so the audit log keeps before and after.
 */
export const plansAdminRouter = new Hono<{
  Variables: { user: User; auditChange?: AuditChange };
}>()
  .get("/", async (c) =>
    c.json({
      plans: await listPlans(),
      changes: await listPlanChanges({ plans: true }),
    }),
  )
  // registered before /:planId
  .put("/starting", validate("json", setStartingPlanSchema), async (c) => {
    const change = await setStartingPlan(
      c.req.valid("json").planId,
      c.var.user.id,
    );
    c.set("auditChange", change);
    return c.json(change.after);
  })
  .get("/accounts/:organizationId", async (c) => {
    const organizationId = c.req.param("organizationId");
    return c.json({
      plan: await getAccountPlan(organizationId),
      plans: (await listPlans()).map(({ id, name }) => ({ id, name })),
      changes: await listPlanChanges({ organizationId }),
    });
  })
  .put(
    "/accounts/:organizationId",
    validate("json", setAccountPlanSchema),
    async (c) => {
      const change = await setAccountPlan({
        organizationId: c.req.param("organizationId"),
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", change);
      return c.json(change.after);
    },
  )
  // an Enterprise account's terms (PLANS-08)
  .get("/accounts/:organizationId/terms", async (c) =>
    c.json(await getEnterpriseTerms(c.req.param("organizationId"))),
  )
  .put(
    "/accounts/:organizationId/terms",
    validate("json", enterpriseTermsSchema),
    async (c) => {
      const change = await setEnterpriseTerms({
        organizationId: c.req.param("organizationId"),
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", change);
      return c.json(change.after);
    },
  )
  .put(
    "/:planId",
    validate("param", z.object({ planId: planIdSchema })),
    validate("json", updatePlanSchema),
    async (c) => {
      const change = await updatePlan({
        planId: c.req.valid("param").planId,
        ...c.req.valid("json"),
        staffId: c.var.user.id,
      });
      c.set("auditChange", change);
      return c.json(change.after);
    },
  );
