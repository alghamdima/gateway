import { Stripe } from "stripe";

import { secretKeyFor } from "./config";

import type { PaymentMode } from "../types";

const clients = new Map<string, Stripe>();

/**
 * The Stripe client of a mode, with that mode's key (./config.ts): the mode
 * staff chose for top-ups.
 */
export const stripe = (mode: PaymentMode) => {
  const key = secretKeyFor(mode);
  if (!key) {
    throw new Error(`Stripe has no ${mode} secret key of that mode`);
  }

  let client = clients.get(key);
  if (!client) {
    client = new Stripe(key);
    clients.set(key, client);
  }
  return client;
};
