/**
 * Largest-remainder allocation in integer paise.
 * Guarantees sum(result) === totalPaise for any integer totalPaise (positive, zero, or negative)
 * and positive weights.
 */
export function allocate(totalPaise: number, weights: number[]): number[] {
  if (!Number.isInteger(totalPaise)) {
    throw new Error(`totalPaise must be an integer, got ${totalPaise}`);
  }
  if (weights.length === 0) {
    throw new Error('No weights provided');
  }
  if (weights.some((w) => w < 0 || !Number.isFinite(w))) {
    throw new Error('Weights must be finite non-negative numbers');
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) {
    throw new Error('Sum of weights must be > 0');
  }

  if (totalPaise === 0) {
    return weights.map(() => 0);
  }

  const sign = totalPaise < 0 ? -1 : 1;
  const absTotal = Math.abs(totalPaise);

  const raw = weights.map((w) => (absTotal * w) / sum);
  const floors = raw.map((r) => Math.floor(r));
  let leftover = absTotal - floors.reduce((a, b) => a + b, 0);

  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);

  for (let k = 0; leftover > 0; k++, leftover--) {
    floors[order[k].i] += 1;
  }

  return floors.map((v) => (v === 0 ? 0 : sign * v));
}

export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return paise / 100;
}

export function formatPaise(paise: number, currency = 'INR'): string {
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  const abs = Math.abs(paise);
  const rupees = abs / 100;
  const formatted = Number.isInteger(rupees)
    ? rupees.toLocaleString('en-IN')
    : rupees.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  return paise < 0 ? `-${symbol}${formatted}` : `${symbol}${formatted}`;
}
