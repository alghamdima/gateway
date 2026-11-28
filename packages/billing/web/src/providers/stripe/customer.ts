import {
  upsertCustomer,
  updateCustomer,
  getCustomersByReferenceId,
} from "@workspace/billing/server";
import { logger } from "@workspace/shared/logger";

import { BillingProvider, PaymentMode } from "../types";
import { stripe } from "./sdk";

import type { SelectCustomer } from "@workspace/db/schema";
import type { Stripe } from "stripe";

/** The customer row and its Stripe customer, created when either is missing. */
export interface RetrievedCustomer {
  customer: SelectCustomer | undefined;
  stripeCustomer: Stripe.Customer | Stripe.DeletedCustomer;
}

/**
 * Test and live mode have separate customers, so each mode keeps its own row
 * in `customer`. Live keeps the provider name rows already use.
 */
const customerProvider = (mode: PaymentMode) =>
  mode === PaymentMode.TEST
    ? `${BillingProvider.STRIPE}_test`
    : BillingProvider.STRIPE;

const isMissingResource = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "resource_missing";

const getStripeCustomerById = async (id: string, mode: PaymentMode) => {
  try {
    return await stripe(mode).customers.retrieve(id);
  } catch (error) {
    // an id from another Stripe account or mode: a new customer replaces it
    if (isMissingResource(error)) {
      return null;
    }
    throw error;
  }
};

const createStripeCustomer = async (
  referenceId: string,
  email: string,
  mode: PaymentMode,
) => {
  const customerData = { metadata: { referenceId }, email };
  const newCustomer = await stripe(mode).customers.create(customerData);

  return newCustomer;
};

export const createOrRetrieveCustomer = async ({
  referenceId,
  email,
  mode,
}: {
  referenceId: string;
  email: string;
  /** The mode staff chose for top-ups. */
  mode: PaymentMode;
}): Promise<RetrievedCustomer> => {
  const provider = customerProvider(mode);
  const [existingCustomer] = await getCustomersByReferenceId(referenceId, {
    provider,
  });

  const stripeCustomer = existingCustomer?.externalId
    ? await getStripeCustomerById(existingCustomer.externalId, mode)
    : null;

  const stripeCustomerToProcess =
    stripeCustomer ?? (await createStripeCustomer(referenceId, email, mode));

  if (existingCustomer) {
    if (existingCustomer.externalId !== stripeCustomerToProcess.id) {
      await updateCustomer(existingCustomer.id, {
        externalId: stripeCustomerToProcess.id,
      });
      logger.warn(
        `Customer ${existingCustomer.id} had a different externalId. Updated to ${stripeCustomerToProcess.id}.`,
      );
    }

    return {
      customer: existingCustomer,
      stripeCustomer: stripeCustomerToProcess,
    };
  }

  const [newCustomer] = await upsertCustomer({
    referenceId,
    externalId: stripeCustomerToProcess.id,
    provider,
  });

  return {
    customer: newCustomer,
    stripeCustomer: stripeCustomerToProcess,
  };
};
