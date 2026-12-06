import { formatPaise } from './allocate';
import type { AuditStatus, Charge, Item, Receipt } from '@/lib/types';

export interface ReceiptAuditResult {
  receiptId: string | null;
  status: AuditStatus;
  itemsSumPaise: number;
  chargesSumPaise: number;
  expectedTotalPaise: number;
  printedSubtotalPaise: number | null;
  printedTotalPaise: number | null;
  deltaPaise: number | null;
  message: string;
  flags: string[];
}

export function auditReceipt(
  receipt: Pick<
    Receipt,
    'id' | 'printed_subtotal_paise' | 'printed_total_paise'
  > | null,
  items: Item[],
  charges: Charge[],
  currency = 'INR'
): ReceiptAuditResult {
  const itemsSumPaise = items.reduce(
    (s, it) => s + it.line_total_paise - (it.line_discount_paise ?? 0),
    0
  );
  const chargesSumPaise = charges.reduce((s, ch) => s + ch.amount_paise, 0);
  const expectedTotalPaise = itemsSumPaise + chargesSumPaise;

  const flags: string[] = [];

  for (const it of items) {
    const computedLine = Math.round(it.qty * it.unit_price_paise);
    if (Math.abs(computedLine - it.line_total_paise) > 100) {
      flags.push(
        `"${it.name}": ${it.qty} × ${formatPaise(it.unit_price_paise, currency)} = ${formatPaise(computedLine, currency)}, but line says ${formatPaise(it.line_total_paise, currency)}.`
      );
    }
  }

  const seenNames = new Map<string, number>();
  for (const it of items) {
    const key = `${it.name.trim().toLowerCase()}::${it.line_total_paise}`;
    seenNames.set(key, (seenNames.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seenNames.entries()) {
    if (count > 1) {
      const [name] = key.split('::');
      flags.push(`Possible duplicate line: "${name}" appears ${count} times at the same price.`);
    }
  }

  if (
    receipt?.printed_subtotal_paise != null &&
    Math.abs(receipt.printed_subtotal_paise - itemsSumPaise) > 100
  ) {
    flags.push(
      `Printed subtotal is ${formatPaise(receipt.printed_subtotal_paise, currency)}, while items sum to ${formatPaise(itemsSumPaise, currency)}.`
    );
  }

  if (!receipt || receipt.printed_total_paise == null) {
    return {
      receiptId: receipt?.id ?? null,
      status: 'unchecked',
      itemsSumPaise,
      chargesSumPaise,
      expectedTotalPaise,
      printedSubtotalPaise: receipt?.printed_subtotal_paise ?? null,
      printedTotalPaise: null,
      deltaPaise: null,
      message: `Items + charges = ${formatPaise(expectedTotalPaise, currency)} (no printed grand total to compare).`,
      flags,
    };
  }

  const deltaPaise = receipt.printed_total_paise - expectedTotalPaise;
  const isOk = Math.abs(deltaPaise) <= 100; // <= ₹1 tolerance

  if (isOk) {
    return {
      receiptId: receipt.id,
      status: 'ok',
      itemsSumPaise,
      chargesSumPaise,
      expectedTotalPaise,
      printedSubtotalPaise: receipt.printed_subtotal_paise,
      printedTotalPaise: receipt.printed_total_paise,
      deltaPaise,
      message:
        deltaPaise === 0
          ? `Math verified: items + charges match bill total (${formatPaise(receipt.printed_total_paise, currency)}).`
          : `Math verified within ₹1 (${formatPaise(deltaPaise, currency)} round-off).`,
      flags,
    };
  }

  const diffDesc =
    deltaPaise > 0
      ? `Missing ${formatPaise(deltaPaise, currency)}.`
      : `Over by ${formatPaise(Math.abs(deltaPaise), currency)}.`;

  return {
    receiptId: receipt.id,
    status: 'mismatch',
    itemsSumPaise,
    chargesSumPaise,
    expectedTotalPaise,
    printedSubtotalPaise: receipt.printed_subtotal_paise,
    printedTotalPaise: receipt.printed_total_paise,
    deltaPaise,
    message: `Items + charges = ${formatPaise(expectedTotalPaise, currency)}, bill says ${formatPaise(receipt.printed_total_paise, currency)}. ${diffDesc}`,
    flags,
  };
}
