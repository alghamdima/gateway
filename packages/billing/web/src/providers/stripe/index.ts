import { BillingProvider } from "../types";
import { secrets } from "./config";
import { createTopUpCheckout, refundTopUp } from "./top-up";
import { webhookHandler } from "./webhook";

import type { BillingProviderStrategy } from "../types";

export const strategy = {
  webhookHandler,
  topUp: { checkout: createTopUpCheckout, secrets, refund: refundTopUp },
  provider: BillingProvider.STRIPE,
} satisfies BillingProviderStrategy;
