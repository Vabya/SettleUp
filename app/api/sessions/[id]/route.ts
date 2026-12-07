import { NextRequest, NextResponse } from 'next/server';
import {
  addCharge,
  addItem,
  addParticipant,
  addParticipantsBatch,
  addRule,
  appendSettleEvent,
  deleteCharge,
  deleteItem,
  deleteParticipant,
  deleteRule,
  deleteSession,
  getSessionSnapshotById,
  mergeParticipants,
  updateCharge,
  updateItem,
  updateParticipant,
  updateReceiptAuditStatus,
  updateRule,
  updateSession,
  upsertClaim,
  deleteClaim,
  verifyHostToken,
} from '@/lib/db/repository';
import { auditReceipt } from '@/lib/split/audit';
import { computeSplit } from '@/lib/split/computeSplit';

function extractHostToken(req: NextRequest): string | null {
  return (
    req.headers.get('x-host-token') ||
    req.nextUrl.searchParams.get('hostToken')
  );
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const snapshot = await getSessionSnapshotById(id);
    if (!snapshot) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }
    return NextResponse.json({ snapshot });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Temporary network error' },
      { status: 503 }
    );
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const hostToken = extractHostToken(req);
  const isHost = await verifyHostToken(id, hostToken);
  if (!isHost) {
    return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
  }

  const snapshot = await getSessionSnapshotById(id);
  if (!snapshot) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  try {
    const body = await req.json();
    const action = body.action as string;

    switch (action) {
      case 'update_session': {
        const prevStatus = snapshot.session.status;
        const nextStatus = body.patch?.status;
        const patch = { ...body.patch };
        if (nextStatus === 'locked' && prevStatus !== 'locked') {
          patch.locked_at = new Date().toISOString();
          const split = computeSplit(snapshot);
          await appendSettleEvent(id, {
            participant_id: snapshot.session.payer_participant_id,
            kind: 'fronted',
            amount_paise: split.grandTotalPaise,
          });
          await appendSettleEvent(id, {
            participant_id: null,
            kind: 'requested',
            amount_paise: split.grandTotalPaise,
          });
        }
        await updateSession(id, patch);
        break;
      }

      case 'add_person':
      case 'add_participant': {
        await addParticipant(id, {
          name: body.name,
          aliases: body.aliases ?? [],
          tags: body.tags ?? [],
          upi_id: body.upi_id ?? null,
        });
        break;
      }

      case 'add_participants_batch': {
        await addParticipantsBatch(id, Array.isArray(body.names) ? body.names : []);
        break;
      }

      case 'update_participant': {
        const patch = { ...body.patch };
        const before = snapshot.participants.find(
          (p) => p.id === body.participantId
        );
        await updateParticipant(id, body.participantId, patch);
        if (patch.paid === true && before && !before.paid) {
          const split = computeSplit(snapshot);
          const amt = split.byParticipantId[before.id]?.totalPaise ?? 0;
          await appendSettleEvent(id, {
            participant_id: before.id,
            kind: 'paid_marked',
            amount_paise: amt,
          });
        }
        break;
      }

      case 'delete_participant': {
        await deleteParticipant(id, body.participantId);
        break;
      }

      case 'merge_participants': {
        await mergeParticipants(id, body.sourceId, body.targetId);
        break;
      }

      case 'add_item': {
        await addItem(id, {
          receipt_id: body.receiptId ?? null,
          name: body.name,
          qty: body.qty ?? 1,
          unit_price_paise: body.unitPricePaise,
          line_total_paise: body.lineTotalPaise ?? body.unitPricePaise,
          tags: body.tags ?? [],
          tags_source: 'user',
          source: body.receiptId ? 'receipt' : 'manual',
          line_discount_paise: body.lineDiscountPaise ?? 0,
        });
        break;
      }

      case 'update_item': {
        await updateItem(id, body.itemId, body.patch);
        break;
      }

      case 'delete_item': {
        await deleteItem(id, body.itemId);
        break;
      }

      case 'add_charge': {
        await addCharge(id, {
          receipt_id: body.receiptId ?? null,
          kind: body.kind,
          label: body.label ?? body.kind,
          amount_paise: body.amountPaise,
          mode: body.mode ?? null,
        });
        break;
      }

      case 'update_charge': {
        await updateCharge(id, body.chargeId, body.patch);
        break;
      }

      case 'delete_charge': {
        await deleteCharge(id, body.chargeId);
        break;
      }

      case 'set_claim': {
        if (body.weight <= 0) {
          await deleteClaim(body.itemId, body.participantId);
        } else {
          await upsertClaim({
            item_id: body.itemId,
            participant_id: body.participantId,
            weight: body.weight,
            origin: body.origin ?? 'manual',
          });
        }
        break;
      }

      case 'assign_all_to_item': {
        for (const p of snapshot.participants) {
          await upsertClaim({
            item_id: body.itemId,
            participant_id: p.id,
            weight: 1,
            origin: 'manual',
          });
        }
        break;
      }

      case 'clear_item_claims': {
        const existing = snapshot.claims.filter((c) => c.item_id === body.itemId);
        for (const c of existing) {
          await deleteClaim(body.itemId, c.participant_id);
        }
        break;
      }

      case 'add_rule': {
        await addRule(id, {
          kind: body.kind,
          definition: body.definition,
          source_text: body.sourceText ?? null,
          active: true,
        });
        break;
      }

      case 'update_rule': {
        await updateRule(id, body.ruleId, body.patch);
        break;
      }

      case 'delete_rule': {
        await deleteRule(id, body.ruleId);
        break;
      }

      case 'absorb_roundoff': {
        const receipt = snapshot.receipts.find((r) => r.id === body.receiptId);
        if (receipt) {
          const rItems = snapshot.items.filter((i) => i.receipt_id === receipt.id);
          const rCharges = snapshot.charges.filter(
            (c) => c.receipt_id === receipt.id
          );
          const audit = auditReceipt(receipt, rItems, rCharges, snapshot.session.currency);
          if (audit.deltaPaise && audit.deltaPaise !== 0 && Math.abs(audit.deltaPaise) <= 100) {
            await addCharge(id, {
              receipt_id: receipt.id,
              kind: 'roundoff',
              label: 'Round-off',
              amount_paise: audit.deltaPaise,
              mode: null,
            });
            await updateReceiptAuditStatus(id, receipt.id, 'ok');
          }
        }
        break;
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }

    // Recompute receipt audit statuses after item/charge edits
    const updated = await getSessionSnapshotById(id);
    if (updated) {
      for (const r of updated.receipts) {
        const rItems = updated.items.filter((i) => i.receipt_id === r.id);
        const rCharges = updated.charges.filter((c) => c.receipt_id === r.id);
        const audit = auditReceipt(r, rItems, rCharges, updated.session.currency);
        if (audit.status !== r.audit_status) {
          await updateReceiptAuditStatus(id, r.id, audit.status);
          r.audit_status = audit.status;
        }
      }
    }

    return NextResponse.json({ snapshot: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Update failed' },
      { status: 400 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const hostToken = extractHostToken(req);
  const isHost = await verifyHostToken(id, hostToken);
  if (!isHost) {
    return NextResponse.json({ error: 'Unauthorized host token' }, { status: 401 });
  }
  await deleteSession(id);
  return NextResponse.json({ deleted: true });
}
