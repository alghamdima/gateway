import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";
import { getMetadata } from "~/lib/metadata";
import { PricingPage } from "~/modules/marketing/pricing/pricing-page";

export const generateMetadata = getMetadata({
  title: "marketing:pricing.title",
  description: "marketing:pricing.description",
});

/** Read on every visit: the plans, the fee and the credit terms are what staff set now. */
export const dynamic = "force-dynamic";

export default async function Page() {
  const data = await handle(api.plans.compare.$get)();
  return <PricingPage data={data} />;
}
