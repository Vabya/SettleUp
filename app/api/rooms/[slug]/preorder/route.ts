import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  addPreorder,
  deletePreorder,
  getSessionSnapshotBySlug,
} from '@/lib/db/repository';
import { normalizeFoodName } from '@/lib/preorder/matcher';

const AddPreorderSchema = z.object({
  participantId: z.string().uuid(),
  rawText: z.string().min(1).max(160),
  qty: z.number().positive().max(50).optional(),
  sharedWith: z.array(z.string().uuid()).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const snapshot = await getSessionSnapshotBySlug(slug);
    if (!snapshot) {
      return NextResponse.json({ error: 'Room not found' }, { status: 404 });
    }
    if (snapshot.session.status !== 'preorder') {
      return NextResponse.json(
        { error: 'Pre-orders are closed because the bill is already open.' },
        { status: 400 }
      );
    }

    const body = await req.json();
    const parsed = AddPreorderSchema.parse(body);

    const ownsParticipant = snapshot.participants.some(
      (p) => p.id === parsed.participantId
    );
    if (!ownsParticipant) {
      return NextResponse.json({ error: 'Invalid participant' }, { status: 400 });
    }

    const normalized = normalizeFoodName(parsed.rawText);
    const created = await addPreorder(snapshot.session.id, {
      participant_id: parsed.participantId,
      raw_text: parsed.rawText.trim(),
      name_norm: normalized.norm,
      qty: parsed.qty ?? normalized.extractedQty ?? 1,
      price_hint_paise: normalized.priceHintPaise,
      shared_with: parsed.sharedWith ?? [],
      matched_item_id: null,
      match_confidence: null,
      match_status: 'pending',
    });

    const updated = await getSessionSnapshotBySlug(slug);
    return NextResponse.json({ preorder: created, snapshot: updated }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to add pre-order' },
      { status: 400 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const preorderId = req.nextUrl.searchParams.get('preorderId');
  const participantId = req.nextUrl.searchParams.get('participantId');
  if (!preorderId || !participantId) {
    return NextResponse.json({ error: 'Missing ids' }, { status: 400 });
  }

  const snapshot = await getSessionSnapshotBySlug(slug);
  if (!snapshot) {
    return NextResponse.json({ error: 'Room not found' }, { status: 404 });
  }
  const target = snapshot.preorders.find(
    (p) => p.id === preorderId && p.participant_id === participantId
  );
  if (!target) {
    return NextResponse.json({ error: 'Pre-order not found' }, { status: 404 });
  }

  await deletePreorder(snapshot.session.id, preorderId);
  const updated = await getSessionSnapshotBySlug(slug);
  return NextResponse.json({ snapshot: updated });
}
