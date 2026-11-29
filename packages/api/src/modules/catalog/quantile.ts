/**
 * A quantile from a histogram (SPEC CAT-11): bucket i holds values below
 * bounds[i] and at least bounds[i - 1] (the first from 0, the last above the
 * last bound). Interpolated inside the bucket, so within the buckets' 20%
 * growth of the true value. Null with no values.
 */
export const quantile = (
  counts: readonly number[],
  bounds: readonly number[],
  q: number,
): number | null => {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total === 0) {
    return null;
  }
  const target = q * total;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    const count = counts[i] ?? 0;
    if (count > 0 && seen + count >= target) {
      const lower = i === 0 ? 0 : (bounds[i - 1] ?? 0);
      const upper = bounds[i];
      if (upper === undefined) {
        // the open last bucket: everything above the last bound
        return lower;
      }
      return lower + ((target - seen) / count) * (upper - lower);
    }
    seen += count;
  }
  return bounds.at(-1) ?? null;
};
