"use client";

import { ProviderAccounts } from "~/modules/admin/providers/accounts/accounts";

import { ProviderLimits } from "./limits";
import { ProviderProfiles } from "./profiles";
import { TermsCard } from "./terms-card";

/**
 * Every provider at a glance: what each still needs, what each says of our
 * limits with it, how each appears in the catalog, and the data terms of
 * every key. One provider is managed on its
 * own page (ADR 0021).
 */
export const Providers = () => (
  <div className="@container flex w-full flex-col gap-6">
    <ProviderAccounts />
    <ProviderLimits />
    <ProviderProfiles />
    <TermsCard />
  </div>
);
