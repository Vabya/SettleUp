import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { extractReceiptFromImages } from '@/lib/ai/gemini';
import { computeImageIdempotencyKey } from '@/lib/db/crypto';
import {
  createReceiptWithItems,
  getSessionSnapshotById,
  updateSession,
  verifyHostToken,
} from '@/lib/db/repository';
import { checkRateLimit } from '@/lib/rateLimit';
import { rupeesToPaise } from '@/lib/split/allocate';
import { auditReceipt } from '@/lib/split/audit';
import type { Charge, Item } from '@/lib/types';

export const maxDuration = 30;

const ExtractSchema = z.object({
  sessionId: z.string().uuid(),
  idempotencyKey: z.string().optional(),
  images: z
    .array(
      z.object({
        mimeType: z.string().default('image/jpeg'),
        base64: z.string().min(10),
        dataUrl: z.string().optional(),
      })
    )
    .min(1)
    .max(4),
});

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get('x-forwarded-for') || 'local';
    const rl = checkRateLimit(`extract:${ip}`, 20, 60 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for receipt extraction (try again later).' },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = ExtractSchema.parse(body);

    const hostToken = req.headers.get('x-host-token');
    const isHost = await verifyHostToken(parsed.sessionId, hostToken);
    if (!isHost) {
      return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
    }

    const snapshot = await getSessionSnapshotById(parsed.sessionId);
    if (!snapshot) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }
    if (snapshot.receipts.length >= 4) {
      return NextResponse.json(
        { error: 'Max 4 receipts per session' },
        { status: 400 }
      );
    }

    // Check total payload size (~8MB limit per image)
    for (const img of parsed.images) {
      if (img.base64.length > 11_000_000) {
        return NextResponse.json(
          { error: 'Image exceeds 8 MB limit' },
          { status: 413 }
        );
      }
    }

    const idempotencyKey =
      parsed.idempotencyKey ||
      computeImageIdempotencyKey(
        parsed.sessionId,
        parsed.images.map((i) => i.base64.slice(0, 4096)).join('|')
      );

    const { extraction, mode } = await extractReceiptFromImages(
      parsed.images.map((i) => ({ mimeType: i.mimeType, base64: i.base64 }))
    );

    const mappedItems: Array<Omit<Item, 'id' | 'session_id' | 'receipt_id'>> =
      extraction.items.map((it) => {
        const qty = it.qty || 1;
        const linePaise =
          it.line_total != null
            ? rupeesToPaise(it.line_total)
            : it.unit_price != null
              ? rupeesToPaise(it.unit_price * qty)
              : 0;
        const unitPaise =
          it.unit_price != null
            ? rupeesToPaise(it.unit_price)
            : qty > 0
              ? Math.round(linePaise / qty)
              : linePaise;
        return {
          name: it.name.trim(),
          qty,
          unit_price_paise: unitPaise,
          line_total_paise: linePaise,
          tags: it.tags ?? [],
          tags_source: 'ai',
          source: 'receipt',
          line_discount_paise: 0,
        };
      });

    const mappedCharges: Array<Omit<Charge, 'id' | 'session_id' | 'receipt_id'>> =
      extraction.charges.map((ch) => ({
        kind: ch.kind,
        label: ch.label || ch.kind.toUpperCase(),
        amount_paise:
          ch.kind === 'discount'
            ? -Math.abs(rupeesToPaise(ch.amount))
            : rupeesToPaise(ch.amount),
        mode: null,
      }));

    const printedSubtotalPaise =
      extraction.subtotal_printed != null
        ? rupeesToPaise(extraction.subtotal_printed)
        : null;
    const printedTotalPaise =
      extraction.grand_total_printed != null
        ? rupeesToPaise(extraction.grand_total_printed)
        : null;

    // Run audit before persisting so audit_status is accurate immediately
    const tempItems = mappedItems.map((it, idx) => ({
      ...it,
      id: `tmp_${idx}`,
      session_id: parsed.sessionId,
      receipt_id: 'tmp',
    }));
    const tempCharges = mappedCharges.map((ch, idx) => ({
      ...ch,
      id: `tmpc_${idx}`,
      session_id: parsed.sessionId,
      receipt_id: 'tmp',
    }));
    const audit = auditReceipt(
      {
        id: 'tmp',
        printed_subtotal_paise: printedSubtotalPaise,
        printed_total_paise: printedTotalPaise,
      },
      tempItems,
      tempCharges,
      snapshot.session.currency
    );

    // If within ₹1 and delta != 0, absorb into round-off charge automatically (§4.2)
    if (
      audit.status === 'ok' &&
      audit.deltaPaise != null &&
      audit.deltaPaise !== 0
    ) {
      mappedCharges.push({
        kind: 'roundoff',
        label: 'Round-off',
        amount_paise: audit.deltaPaise,
        mode: null,
      });
    }

    const created = await createReceiptWithItems({
      sessionId: parsed.sessionId,
      idempotencyKey,
      merchant: extraction.merchant,
      imageDataUrl:
        parsed.images[0].dataUrl ||
        `data:${parsed.images[0].mimeType};base64,${parsed.images[0].base64}`,
      imageBytesBase64: parsed.images[0].base64,
      printedSubtotalPaise,
      printedTotalPaise,
      extractionJson: extraction,
      auditStatus: audit.status,
      items: mappedItems,
      charges: mappedCharges,
    });

    if (
      extraction.merchant &&
      (!snapshot.session.title || snapshot.session.title === 'Dinner Bill')
    ) {
      await updateSession(parsed.sessionId, { title: extraction.merchant });
    }

    const updatedSnapshot = await getSessionSnapshotById(parsed.sessionId);

    return NextResponse.json({
      mode,
      deduplicated: created.deduplicated,
      receipt: created.receipt,
      audit,
      confidenceNotes: extraction.confidence_notes,
      snapshot: updatedSnapshot,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Extraction failed' },
      { status: 400 }
    );
  }
}
