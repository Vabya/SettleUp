import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { matchLeftoverPreordersWithGemini } from '@/lib/ai/gemini';
import {
  getSessionSnapshotById,
  updatePreorder,
  updateSession,
  upsertClaim,
  verifyHostToken,
} from '@/lib/db/repository';
import {
  matchPreordersDeterministic,
  reconcileQuantities,
} from '@/lib/preorder/matcher';

const MatchActionSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('run'),
    sessionId: z.string().uuid(),
  }),
  z.object({
    mode: z.literal('confirm_one'),
    sessionId: z.string().uuid(),
    preorderId: z.string().uuid(),
    itemId: z.string().uuid().nullable(),
  }),
  z.object({
    mode: z.literal('apply_to_claims'),
    sessionId: z.string().uuid(),
    moveToOpen: z.boolean().default(true),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = MatchActionSchema.parse(body);

    const hostToken = req.headers.get('x-host-token');
    const isHost = await verifyHostToken(parsed.sessionId, hostToken);
    if (!isHost) {
      return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
    }

    const snapshot = await getSessionSnapshotById(parsed.sessionId);
    if (!snapshot) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    if (parsed.mode === 'confirm_one') {
      await updatePreorder(parsed.sessionId, parsed.preorderId, {
        matched_item_id: parsed.itemId,
        match_status: parsed.itemId ? 'confirmed' : 'unmatched',
        match_confidence: parsed.itemId ? 1 : 0,
      });
      const updated = await getSessionSnapshotById(parsed.sessionId);
      return NextResponse.json({ snapshot: updated });
    }

    if (parsed.mode === 'apply_to_claims') {
      const matched = snapshot.preorders.filter(
        (p) =>
          p.matched_item_id &&
          (p.match_status === 'auto' || p.match_status === 'confirmed')
      );

      for (const po of matched) {
        const itemId = po.matched_item_id!;
        const peopleIds = Array.from(
          new Set([po.participant_id, ...(po.shared_with ?? [])])
        );
        const perPersonWeight = Number((po.qty / peopleIds.length).toFixed(3));
        for (const pid of peopleIds) {
          const existing = snapshot.claims.find(
            (c) => c.item_id === itemId && c.participant_id === pid
          );
          await upsertClaim({
            item_id: itemId,
            participant_id: pid,
            weight: (existing?.weight ?? 0) + perPersonWeight,
            origin: 'preorder',
          });
        }
      }

      if (parsed.moveToOpen && snapshot.session.status === 'preorder') {
        await updateSession(parsed.sessionId, { status: 'open' });
      }

      const updated = await getSessionSnapshotById(parsed.sessionId);
      return NextResponse.json({ snapshot: updated });
    }

    // mode === 'run'
    const { matches } = matchPreordersDeterministic(
      snapshot.preorders,
      snapshot.items
    );

    // Optional LLM assist for unmatched preorders against items with remaining unclaimed qty
    const unmatchedPreorders = snapshot.preorders.filter((po) => {
      const m = matches.find((x) => x.preorderId === po.id);
      return !m || m.status === 'unmatched';
    });

    if (unmatchedPreorders.length > 0 && snapshot.items.length > 0) {
      const llmMatches = await matchLeftoverPreordersWithGemini(
        unmatchedPreorders,
        snapshot.items
      );
      for (const lm of llmMatches) {
        const target = matches.find((m) => m.preorderId === lm.preorder_id);
        if (target && lm.confidence >= 0.5) {
          target.matchedItemId = lm.item_id;
          target.confidence = lm.confidence;
          target.status = lm.confidence >= 0.88 ? 'auto' : 'suggested';
        }
      }
    }

    for (const m of matches) {
      await updatePreorder(parsed.sessionId, m.preorderId, {
        matched_item_id: m.matchedItemId,
        match_confidence: m.confidence,
        match_status: m.status,
      });
    }

    const updated = await getSessionSnapshotById(parsed.sessionId);
    const reconciliations = reconcileQuantities(
      updated?.preorders ?? [],
      matches,
      updated?.items ?? []
    );

    return NextResponse.json({
      matches,
      reconciliations,
      snapshot: updated,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Pre-order match failed' },
      { status: 400 }
    );
  }
}
