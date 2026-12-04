import { createHash } from "node:crypto";

import { desc, eq, inArray } from "@workspace/db";
import {
  MAX_CATALOG_PROVIDER_LOGO_BYTES,
  catalogProvider,
  catalogProviderChange,
  catalogProviderLogo,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { logoTypeOf } from "./logo";

/**
 * A provider's profile as the catalog shows it (SPEC C10): the name, logo,
 * headquarters and links staff set, keyed by the gateway's provider name, with
 * its history. Part of the providers module (ADR 0021); the public pages that
 * show it are in `modules/catalog/providers.ts`.
 */

export interface ProviderProfileFields {
  displayName: string;
  description: string;
  headquarters: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  acceptsByok: boolean;
}

const profileColumns = {
  id: catalogProvider.id,
  displayName: catalogProvider.displayName,
  description: catalogProvider.description,
  headquarters: catalogProvider.headquarters,
  termsUrl: catalogProvider.termsUrl,
  privacyUrl: catalogProvider.privacyUrl,
  acceptsByok: catalogProvider.acceptsByok,
  logoHash: catalogProvider.logoHash,
};

export type ProviderProfileRow = Awaited<
  ReturnType<typeof readProviderProfiles>
>[number];

/** The saved profiles, all of them or those of the given providers. */
export const readProviderProfiles = (ids?: string[]) =>
  ids
    ? ids.length
      ? db
          .select(profileColumns)
          .from(catalogProvider)
          .where(inArray(catalogProvider.id, ids))
      : Promise.resolve([])
    : db.select(profileColumns).from(catalogProvider);

/** A provider with no profile yet: its gateway name, nothing else known. */
export const blankProviderProfile = (id: string): ProviderProfileRow => ({
  id,
  displayName: id,
  description: "",
  headquarters: null,
  termsUrl: null,
  privacyUrl: null,
  acceptsByok: false,
  logoHash: null,
});

/** Where a provider's logo is served; the hash makes a new logo a new URL. */
export const providerLogoUrl = (id: string, hash: string | null) =>
  hash
    ? `/api/catalog/providers/${encodeURIComponent(id)}/logo?v=${hash.slice(0, 16)}`
    : null;

const recordOf = (row: ProviderProfileRow) => ({
  displayName: row.displayName,
  description: row.description,
  headquarters: row.headquarters,
  termsUrl: row.termsUrl,
  privacyUrl: row.privacyUrl,
  acceptsByok: row.acceptsByok,
  logoHash: row.logoHash,
});

/** Every provider profile staff saved, for the admin's list. */
export const listProviderProfiles = async () =>
  (await readProviderProfiles()).map((row) => ({
    ...row,
    logoUrl: providerLogoUrl(row.id, row.logoHash),
  }));

/** A provider's profile and its history, for its admin page. */
export const getProviderProfile = async (id: string) => {
  const [[row], changes] = await Promise.all([
    readProviderProfiles([id]),
    db
      .select({
        before: catalogProviderChange.before,
        after: catalogProviderChange.after,
        changedBy: catalogProviderChange.changedBy,
        changedAt: catalogProviderChange.changedAt,
      })
      .from(catalogProviderChange)
      .where(eq(catalogProviderChange.providerId, id))
      .orderBy(
        desc(catalogProviderChange.changedAt),
        desc(catalogProviderChange.id),
      ),
  ]);
  const profile = row ?? blankProviderProfile(id);
  return {
    ...profile,
    hasProfile: !!row,
    logoUrl: providerLogoUrl(id, profile.logoHash),
    changes,
  };
};

/**
 * Changes a provider's profile, made on staff's first save, recording before
 * and after. Rows are locked so two staff saving at once are recorded in order.
 */
const changeProfile = (
  id: string,
  staffId: string,
  change: (
    current: ProviderProfileRow,
    tx: Tx,
  ) => Promise<Partial<ProviderProfileRow>>,
) =>
  db.transaction(async (tx) => {
    const [existing] = await tx
      .select(profileColumns)
      .from(catalogProvider)
      .where(eq(catalogProvider.id, id))
      .for("update");
    const current = existing ?? blankProviderProfile(id);
    const next = { ...current, ...(await change(current, tx)) };
    const values = {
      ...recordOf(next),
      updatedAt: new Date(),
      updatedBy: staffId,
    };
    const [saved] = await tx
      .insert(catalogProvider)
      .values({ id, ...values })
      .onConflictDoUpdate({ target: catalogProvider.id, set: values })
      .returning(profileColumns);
    const before = existing ? recordOf(existing) : null;
    const after = recordOf(saved!);
    await tx.insert(catalogProviderChange).values({
      providerId: id,
      before,
      after,
      changedBy: staffId,
    });
    return { before, after };
  });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const saveProviderProfile = ({
  id,
  staffId,
  ...fields
}: ProviderProfileFields & { id: string; staffId: string }) =>
  changeProfile(id, staffId, async () => fields);

const logoError = (code: string) =>
  new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: `admin:providers.profile.error.${code}`,
  });

/** Replaces a provider's logo (sent base64-encoded); its hash, not its bytes, goes in the history. */
export const setProviderLogo = async ({
  id,
  staffId,
  data,
}: {
  id: string;
  staffId: string;
  data: string;
}) => {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0 || bytes.length > MAX_CATALOG_PROVIDER_LOGO_BYTES) {
    throw logoError("logoSize");
  }
  const contentType = logoTypeOf(bytes);
  if (!contentType) {
    throw logoError("logoType");
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  return changeProfile(id, staffId, async (_current, tx) => {
    // the profile row must exist before its logo: the logo's key refers to it
    await tx
      .insert(catalogProvider)
      .values({ id, displayName: id, updatedBy: staffId })
      .onConflictDoNothing();
    await tx
      .insert(catalogProviderLogo)
      .values({ providerId: id, contentType, bytes, hash })
      .onConflictDoUpdate({
        target: catalogProviderLogo.providerId,
        set: { contentType, bytes, hash, updatedAt: new Date() },
      });
    return { logoHash: hash };
  });
};

export const removeProviderLogo = ({
  id,
  staffId,
}: {
  id: string;
  staffId: string;
}) =>
  changeProfile(id, staffId, async (_current, tx) => {
    await tx
      .delete(catalogProviderLogo)
      .where(eq(catalogProviderLogo.providerId, id));
    return { logoHash: null };
  });

/** A provider's logo, for the public route. */
export const getProviderLogo = async (id: string) => {
  const [logo] = await db
    .select({
      contentType: catalogProviderLogo.contentType,
      bytes: catalogProviderLogo.bytes,
      hash: catalogProviderLogo.hash,
    })
    .from(catalogProviderLogo)
    .where(eq(catalogProviderLogo.providerId, id));
  return logo;
};
