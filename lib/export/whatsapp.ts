import { formatPaise } from '@/lib/split/allocate';
import type { SplitResult } from '@/lib/split/computeSplit';
import type { PublicSession } from '@/lib/types';

export type ExportFormat = 'compact' | 'itemized' | 'paragraph';

export function formatWhatsAppSummary(input: {
  session: PublicSession;
  split: SplitResult;
  payerName: string;
  payerUpi?: string | null;
  format: ExportFormat;
  roomUrl?: string;
}): string {
  const { session, split, payerName, payerUpi, format, roomUrl } = input;
  const title = session.title || 'Dinner Bill';
  const dateLabel = new Date(session.created_at).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
  });
  const totalStr = formatPaise(split.grandTotalPaise, session.currency);

  if (format === 'compact') {
    const lines: string[] = [
      `🍽️ ${title}, ${dateLabel}`,
      `Total ${totalStr} (paid by ${payerName})`,
      '',
      ...split.perPerson.map(
        (p) => `• ${p.name}: ${formatPaise(p.displayTotalPaise, session.currency)}`
      ),
      '',
      `Tax: ${session.tax_mode} · Tip/Service: ${session.tip_mode}.`,
    ];
    if (payerUpi) lines.push(`Pay ${payerName}: ${payerUpi}`);
    if (roomUrl) lines.push(`Claim / Pay link: ${roomUrl}`);
    return lines.join('\n');
  }

  if (format === 'itemized') {
    const blocks: string[] = [
      `🍽️ ${title}, ${dateLabel} — Total ${totalStr} (paid by ${payerName})`,
      '',
    ];
    for (const p of split.perPerson) {
      blocks.push(
        `${p.name} — ${formatPaise(p.displayTotalPaise, session.currency)}`
      );
      for (const line of p.lines) {
        const ratio = line.ratioLabel ? ` ${line.ratioLabel}` : '';
        blocks.push(
          `  ${line.label}${ratio}   ${formatPaise(line.amountPaise, session.currency)}`
        );
      }
      blocks.push('');
    }
    if (payerUpi) blocks.push(`Pay ${payerName}: ${payerUpi}`);
    if (roomUrl) blocks.push(`Room: ${roomUrl}`);
    return blocks.join('\n').trim();
  }

  // Paragraph mode
  const parts = split.perPerson.map(
    (p) => `${p.name} owes ${formatPaise(p.displayTotalPaise, session.currency)}`
  );
  const upiSentence = payerUpi ? ` Send via UPI to ${payerUpi}.` : '';
  const linkSentence = roomUrl ? ` View breakdown: ${roomUrl}` : '';
  return `For ${title} (${dateLabel}, total ${totalStr} paid by ${payerName}): ${parts.join(', ')}.${upiSentence}${linkSentence}`;
}

export function buildWhatsAppShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
