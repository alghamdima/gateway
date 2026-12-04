/**
 * The fee added to a top-up payment (docs/platform/adr/0010-admin-controlled-pricing.md):
 * the larger of the percentage and the minimum, rounded to whole halalas because that
 * is what a card is charged in. The fee is paid on top; it is never taken from the
 * credits bought (ADR 0003).
 */

import type { TopupFeeSource } from "@workspace/db/schema";

export interface TopupFeeRates {
  /** 100 bps = 1%. */
  topupFeeBps: number;
  /** micro-SAR (1 SAR = 1,000,000). */
  topupFeeMinMicroSar: number;
}

const MICRO_SAR_PER_HALALA = 10_000n;

/** Fee in micro-SAR, always a whole number of halalas. `amount` is the credit bought, in micro-SAR. */
export const computeTopupFee = (
  amountMicroSar: number,
  { topupFeeBps, topupFeeMinMicroSar }: TopupFeeRates,
): number => {
  if (!Number.isSafeInteger(amountMicroSar) || amountMicroSar <= 0) {
    throw new Error(
      `A top-up must be a positive whole number of micro-SAR, got ${amountMicroSar}`,
    );
  }
  if (
    !Number.isSafeInteger(topupFeeBps) ||
    topupFeeBps < 0 ||
    !Number.isSafeInteger(topupFeeMinMicroSar) ||
    topupFeeMinMicroSar < 0
  ) {
    throw new Error("Top-up fee rates must be non-negative whole numbers");
  }

  // exact integer arithmetic: amount × bps / 10,000 micro-SAR, in halalas, half up
  const numerator = BigInt(amountMicroSar) * BigInt(topupFeeBps);
  const denominator = 10_000n * MICRO_SAR_PER_HALALA;
  const percentHalalas = (2n * numerator + denominator) / (2n * denominator);
  const minimumHalalas =
    (BigInt(topupFeeMinMicroSar) + MICRO_SAR_PER_HALALA - 1n) /
    MICRO_SAR_PER_HALALA;

  const halalas =
    percentHalalas > minimumHalalas ? percentHalalas : minimumHalalas;
  return Number(halalas * MICRO_SAR_PER_HALALA);
};

/** The fee rates a top-up uses, and where they came from, so the payment can record them. */
export interface EffectiveTopupFee extends TopupFeeRates {
  /**
   * "default", "plan" (PLANS-02) or "organization" (ADMIN-24). "promo" is not
   * a rate: the checkout records it when a promo code took something off
   * (BILL-08).
   */
  source: Exclude<TopupFeeSource, "promo">;
}

/** An organization's own fee: a null field uses the plan's or the default's value. */
export interface OrganizationTopupFeeRates {
  feeBps: number | null;
  feeMinMicroSar: number | null;
  /** From this moment the default applies again; null never expires. */
  expiresAt: Date | null;
}

/** A plan's fee (PLANS-02): a null field uses the default's value. */
export interface PlanTopupFeeRates {
  feeBps: number | null;
  feeMinMicroSar: number | null;
}

/**
 * The one rule for which fee a top-up pays: the organization's own fee while
 * it has not expired at `at` (ADMIN-24), then its plan's fee (PLANS-02), then
 * the platform default; each missing field is taken from the next. Resolved
 * at the time of the quote, so an expired fee falls back without anyone
 * acting.
 */
export const resolveTopupFee = (
  defaults: TopupFeeRates,
  override: OrganizationTopupFeeRates | null,
  at: Date,
  planFee: PlanTopupFeeRates | null = null,
): EffectiveTopupFee => {
  const fromPlan =
    planFee !== null &&
    (planFee.feeBps !== null || planFee.feeMinMicroSar !== null);
  const base: EffectiveTopupFee = fromPlan
    ? {
        topupFeeBps: planFee.feeBps ?? defaults.topupFeeBps,
        topupFeeMinMicroSar:
          planFee.feeMinMicroSar ?? defaults.topupFeeMinMicroSar,
        source: "plan",
      }
    : {
        topupFeeBps: defaults.topupFeeBps,
        topupFeeMinMicroSar: defaults.topupFeeMinMicroSar,
        source: "default",
      };
  const isActive =
    override !== null &&
    (override.feeBps !== null || override.feeMinMicroSar !== null) &&
    (override.expiresAt === null ||
      override.expiresAt.getTime() > at.getTime());
  if (!isActive) {
    return base;
  }
  return {
    topupFeeBps: override.feeBps ?? base.topupFeeBps,
    topupFeeMinMicroSar: override.feeMinMicroSar ?? base.topupFeeMinMicroSar,
    source: "organization",
  };
};
