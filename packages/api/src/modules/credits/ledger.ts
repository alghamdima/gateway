import { and, desc, eq, isNull, sql } from "@workspace/db";
import {
  accountPlan,
  creditAccount,
  creditLedgerEntry,
  creditReservation,
  planChange,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { lotSourceOf, openLotIn } from "./lots";

import type { CreditEntryKind, TopupFeeSource } from "@workspace/db/schema";

/** All amounts are micro-SAR (1 SAR = 1,000,000; docs/platform/adr/0017-sar-ledger.md). */
export { MICRO_SAR } from "@workspace/shared/utils";

export interface ApplyEntryInput {
  organizationId: string;
  /** Signed micro-SAR: credits are positive, debits negative. */
  amount: number;
  kind: CreditEntryKind;
  /** The same key applied again changes nothing. */
  idempotencyKey: string;
  reference?: string;
  metadata?: Record<string, unknown>;
  /** Top-up only: the fee rate the payment was quoted at and its source (ADMIN-24). */
  topupFeeBps?: number;
  topupFeeMinMicroSar?: number;
  topupFeeSource?: TopupFeeSource;
  /** Promo entries, and top-ups paid with a code: the code (BILL-08). */
  promoCodeId?: string;
  /** Refund, expiry, clawback and transfer-out entries: the credit lot they take from (ADR 0019). */
  creditLotId?: string;
  /**
   * Transfer-in only (ADR 0020): the lot the credit left. The lot this entry
   * opens takes that lot's expiry, read in Postgres so no precision is lost.
   */
  expiryFromLotId?: string;
}

export interface ApplyEntryResult {
  /** False when the key had already been applied. */
  isApplied: boolean;
  entryId: string;
  balance: number;
  /** The credit lot this entry opened (a grant applied now), else null (ADR 0019). */
  lotId: string | null;
}

export interface Balance {
  balance: number;
  held: number;
  available: number;
}

/**
 * Appends one ledger entry and moves the cached balance by the same amount,
 * in one transaction. Replaying a key is a no-op; reusing a key for a
 * different organization, amount or kind is an error, because it means two
 * different events were given the same identity.
 */
export const applyEntry = async (
  input: ApplyEntryInput,
): Promise<ApplyEntryResult> =>
  db.transaction(async (tx) => applyEntryIn(tx, input));

/** A transaction of the control plane's database. */
export type LedgerTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

/**
 * applyEntry inside a transaction the caller holds, so the entry and what it
 * stands for (a promo code's redemption, BILL-08) commit or fail together.
 */
export const applyEntryIn = async (
  tx: LedgerTransaction,
  { expiryFromLotId, ...input }: ApplyEntryInput,
): Promise<ApplyEntryResult> => {
  const [inserted] = await tx
    .insert(creditLedgerEntry)
    .values(input)
    .onConflictDoNothing({ target: creditLedgerEntry.idempotencyKey })
    .returning({ id: creditLedgerEntry.id });

  if (!inserted) {
    const [existing] = await tx
      .select()
      .from(creditLedgerEntry)
      .where(eq(creditLedgerEntry.idempotencyKey, input.idempotencyKey));

    if (
      !existing ||
      existing.organizationId !== input.organizationId ||
      existing.amount !== input.amount ||
      existing.kind !== input.kind
    ) {
      throw new Error(
        `Idempotency key "${input.idempotencyKey}" was already used for a different ledger entry`,
      );
    }

    const [account] = await tx
      .select({ balance: creditAccount.balance })
      .from(creditAccount)
      .where(eq(creditAccount.organizationId, input.organizationId));

    return {
      isApplied: false,
      entryId: existing.id,
      balance: account?.balance ?? 0,
      lotId: null,
    };
  }

  // every grant is a lot with the terms in force now, in the same transaction (ADR 0019)
  const source = lotSourceOf(input.kind, input.amount);
  const lotId = source
    ? await openLotIn(tx, {
        entryId: inserted.id,
        organizationId: input.organizationId,
        source,
        amount: input.amount,
        promoCodeId: input.promoCodeId,
        expiryFromLotId,
      })
    : null;

  const [account] = await tx
    .insert(creditAccount)
    .values({ organizationId: input.organizationId, balance: input.amount })
    .onConflictDoUpdate({
      target: creditAccount.organizationId,
      set: {
        balance: sql`${creditAccount.balance} + ${input.amount}`,
        updatedAt: new Date(),
      },
    })
    .returning({ balance: creditAccount.balance });

  if (!account) {
    throw new Error("credit_account upsert returned no row");
  }

  // the Free plan holds no credit (SPEC C3, owner 2026-11-29): credit arriving, by any way,
  // moves the account to Standard in the same transaction, once (the entry is new)
  if (input.amount > 0) {
    // the plan row is locked first, as a move to Free locks it before reading the balance, so a
    // move to Free and arriving credit never pass each other (refuseFreeWithCredit, plans.ts)
    await tx
      .select({ planId: accountPlan.planId })
      .from(accountPlan)
      .where(eq(accountPlan.organizationId, input.organizationId))
      .for("update");
    const [moved] = await tx
      .update(accountPlan)
      .set({ planId: "standard", updatedAt: new Date(), updatedBy: null })
      .where(
        and(
          eq(accountPlan.organizationId, input.organizationId),
          eq(accountPlan.planId, "free"),
        ),
      )
      .returning({ note: accountPlan.note });
    if (moved) {
      await tx.insert(planChange).values({
        kind: "account_moved",
        planId: "standard",
        organizationId: input.organizationId,
        before: { planId: "free", note: moved.note },
        after: {
          planId: "standard",
          note: moved.note,
          source: "credit arrived",
          entryKind: input.kind,
          entryId: inserted.id,
        },
        changedBy: null,
      });
    }
  }

  return {
    isApplied: true,
    entryId: inserted.id,
    balance: account.balance,
    lotId,
  };
};

export const getBalance = async (organizationId: string): Promise<Balance> => {
  const [account] = await db
    .select({ balance: creditAccount.balance, held: creditAccount.held })
    .from(creditAccount)
    .where(eq(creditAccount.organizationId, organizationId));

  const balance = account?.balance ?? 0;
  const held = account?.held ?? 0;

  return { balance, held, available: balance - held };
};

/**
 * Recomputes the cached account from the source of truth: balance from the
 * ledger entries, held from the open reservations. The account row is locked
 * before the sums are read, so an entry applied at the same time is either
 * already in the sum or lands on top of the rebuilt balance, never lost.
 */
export const rebuildBalance = async (
  organizationId: string,
): Promise<Balance> =>
  db.transaction(async (tx) => {
    await tx
      .insert(creditAccount)
      .values({ organizationId })
      .onConflictDoNothing({ target: creditAccount.organizationId });

    await tx
      .select({ organizationId: creditAccount.organizationId })
      .from(creditAccount)
      .where(eq(creditAccount.organizationId, organizationId))
      .for("update");

    const [entries] = await tx
      .select({
        total: sql<string>`coalesce(sum(${creditLedgerEntry.amount}), 0)`,
        // what it bought: paid top-ups net of refunds, as the ledger trigger keeps it (migration 0061)
        bought: sql<string>`coalesce(sum(${creditLedgerEntry.amount}) filter (where ${creditLedgerEntry.kind} in ('top_up', 'refund')), 0)`,
      })
      .from(creditLedgerEntry)
      .where(eq(creditLedgerEntry.organizationId, organizationId));

    const [reservations] = await tx
      .select({
        total: sql<string>`coalesce(sum(${creditReservation.amount}), 0)`,
      })
      .from(creditReservation)
      .where(
        and(
          eq(creditReservation.organizationId, organizationId),
          isNull(creditReservation.settledAt),
        ),
      );

    const balance = Number(entries?.total ?? 0);
    const held = Number(reservations?.total ?? 0);

    await tx
      .update(creditAccount)
      .set({ balance, held, boughtMicroSar: Number(entries?.bought ?? 0) })
      .where(eq(creditAccount.organizationId, organizationId));

    return { balance, held, available: balance - held };
  });

export interface GetEntriesInput {
  organizationId: string;
  limit: number;
  /** Return entries created before this one (the id of the last entry of the previous page). */
  before?: string;
}

export const getEntries = async ({
  organizationId,
  limit,
  before,
}: GetEntriesInput) =>
  db
    .select({
      id: creditLedgerEntry.id,
      amount: creditLedgerEntry.amount,
      kind: creditLedgerEntry.kind,
      reference: creditLedgerEntry.reference,
      createdAt: creditLedgerEntry.createdAt,
    })
    .from(creditLedgerEntry)
    .where(
      and(
        eq(creditLedgerEntry.organizationId, organizationId),
        // the cursor is compared inside Postgres: a timestamp read into JS loses its microseconds
        before
          ? sql`(${creditLedgerEntry.createdAt}, ${creditLedgerEntry.id}) < (
              select c.created_at, c.id from ${creditLedgerEntry} c
              where c.id = ${before} and c.organization_id = ${organizationId}
            )`
          : undefined,
      ),
    )
    .orderBy(desc(creditLedgerEntry.createdAt), desc(creditLedgerEntry.id))
    .limit(limit);
