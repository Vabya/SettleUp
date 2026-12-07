import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  addParticipant,
  appendSettleEvent,
  deleteClaim,
  getSessionSnapshotBySlug,
  updateParticipant,
  upsertClaim,
} from '@/lib/db/repository';
import { checkRateLimit } from '@/lib/rateLimit';
import { computeSplit } from '@/lib/split/computeSplit';
import { isParticipantReady, withParticipantReadyTag } from '@/lib/types';

const RoomActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('join'),
    name: z.string().min(1).max(60),
    tags: z.array(z.string()).optional(),
  }),
  z.object({
    action: z.literal('set_tags'),
    participantId: z.string().uuid(),
    tags: z.array(z.string()),
  }),
  z.object({
    action: z.literal('toggle_claim'),
    participantId: z.string().uuid(),
    itemId: z.string().uuid(),
    weight: z.number().min(0).max(100),
  }),
  z.object({
    action: z.literal('confirm_claims'),
    participantId: z.string().uuid(),
    confirmed: z.boolean(),
  }),
  z.object({
    action: z.literal('mark_self_paid'),
    participantId: z.string().uuid(),
  }),
  z.object({
    action: z.literal('opt_out_stats'),
    participantId: z.string().uuid(),
    optOut: z.boolean(),
  }),
]);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const ip = req.headers.get('x-forwarded-for') || 'local';
    const rl = checkRateLimit(`room_write:${slug}:${ip}`, 120, 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
    }

    const snapshot = await getSessionSnapshotBySlug(slug);
    if (!snapshot) {
      return NextResponse.json({ error: 'Room not found' }, { status: 404 });
    }

    const body = await req.json();
    const parsed = RoomActionSchema.parse(body);

    if (parsed.action === 'join') {
      const existing = snapshot.participants.find(
        (p) => p.name.toLowerCase() === parsed.name.trim().toLowerCase()
      );
      if (existing) {
        return NextResponse.json({ participant: existing, snapshot });
      }
      const created = await addParticipant(snapshot.session.id, {
        name: parsed.name,
        tags: parsed.tags ?? [],
      });
      const updated = await getSessionSnapshotBySlug(slug);
      return NextResponse.json({ participant: created, snapshot: updated });
    }

    if (parsed.action === 'set_tags') {
      const participant = snapshot.participants.find(
        (p) => p.id === parsed.participantId
      );
      if (!participant) {
        return NextResponse.json({ error: 'Participant not found' }, { status: 404 });
      }
      await updateParticipant(snapshot.session.id, parsed.participantId, {
        tags: parsed.tags,
      });
      const updated = await getSessionSnapshotBySlug(slug);
      return NextResponse.json({ snapshot: updated });
    }

    if (parsed.action === 'toggle_claim') {
      if (
        snapshot.session.status !== 'open' &&
        snapshot.session.status !== 'preorder'
      ) {
        return NextResponse.json(
          { error: 'Session is locked; claims cannot be edited.' },
          { status: 403 }
        );
      }
      const ownsItem = snapshot.items.some((i) => i.id === parsed.itemId);
      const ownsParticipant = snapshot.participants.some(
        (p) => p.id === parsed.participantId
      );
      if (!ownsItem || !ownsParticipant) {
        return NextResponse.json({ error: 'Invalid item or participant' }, { status: 400 });
      }

      if (parsed.weight <= 0) {
        await deleteClaim(parsed.itemId, parsed.participantId);
      } else {
        await upsertClaim({
          item_id: parsed.itemId,
          participant_id: parsed.participantId,
          weight: parsed.weight,
          origin: 'manual',
        });
      }
      const actor = snapshot.participants.find((p) => p.id === parsed.participantId);
      if (actor && isParticipantReady(actor)) {
        await updateParticipant(snapshot.session.id, parsed.participantId, {
          tags: withParticipantReadyTag(actor.tags, false),
        });
      }
      const updated = await getSessionSnapshotBySlug(slug);
      return NextResponse.json({ snapshot: updated });
    }

    if (parsed.action === 'confirm_claims') {
      if (snapshot.session.status !== 'open') {
        return NextResponse.json(
          { error: 'Claims can only be verified while Open Claim is active.' },
          { status: 400 }
        );
      }
      const participant = snapshot.participants.find(
        (p) => p.id === parsed.participantId
      );
      if (!participant) {
        return NextResponse.json({ error: 'Participant not found' }, { status: 404 });
      }
      await updateParticipant(snapshot.session.id, parsed.participantId, {
        tags: withParticipantReadyTag(participant.tags, parsed.confirmed),
      });
      const updated = await getSessionSnapshotBySlug(slug);
      return NextResponse.json({ snapshot: updated });
    }

    if (parsed.action === 'mark_self_paid') {
      const participant = snapshot.participants.find(
        (p) => p.id === parsed.participantId
      );
      if (!participant) {
        return NextResponse.json({ error: 'Participant not found' }, { status: 404 });
      }
      const now = new Date().toISOString();
      await updateParticipant(snapshot.session.id, parsed.participantId, {
        paid: true,
        paid_at: now,
        paid_source: 'self',
      });
      const split = computeSplit(snapshot);
      const amt = split.byParticipantId[parsed.participantId]?.totalPaise ?? 0;
      await appendSettleEvent(snapshot.session.id, {
        participant_id: parsed.participantId,
        kind: 'paid_marked',
        amount_paise: amt,
      });
      const updated = await getSessionSnapshotBySlug(slug);
      return NextResponse.json({ snapshot: updated });
    }

    if (parsed.action === 'opt_out_stats') {
      await updateParticipant(snapshot.session.id, parsed.participantId, {
        stats_opt_out: parsed.optOut,
      });
      const updated = await getSessionSnapshotBySlug(slug);
      return NextResponse.json({ snapshot: updated });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Room action failed' },
      { status: 400 }
    );
  }
}
