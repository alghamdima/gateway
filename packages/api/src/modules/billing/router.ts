import { Hono } from "hono";

import * as web from "@workspace/billing-web/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { topUpWebhookCallbacks } from "../credits/top-up";

export const billingRouter = new Hono()
  // one URL per payment provider; each verifies its own signatures (ADMIN-03)
  .post("/webhook/:provider", (c) => {
    const strategy = web.getBillingProvider(c.req.param("provider"));
    if (!strategy) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.notFound",
      });
    }
    return strategy.webhookHandler(c.req.raw, topUpWebhookCallbacks);
  });
