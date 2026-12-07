import { isParticipantReady, type Participant, type SessionSnapshot } from '@/lib/types';
import type { SplitResult } from './computeSplit';

export interface ClaimVerificationReport {
  readyParticipants: Participant[];
  pendingNonPayers: Participant[];
  suspiciousClaims: string[];
  unassignedCount: number;
  hasWarnings: boolean;
}

/**
 * Inspects current claims and participant confirmation state before the host
 * unlocks UPI payments (moves session from Open Claim to Lock and Pay).
 */
export function buildClaimVerificationReport(
  snapshot: Pick<SessionSnapshot, 'session' | 'participants' | 'items' | 'claims'>,
  split: Pick<SplitResult, 'unassignedItems'>
): ClaimVerificationReport {
  const { session, participants, items, claims } = snapshot;

  const readyParticipants = participants.filter((p) => isParticipantReady(p));
  const pendingNonPayers = participants.filter(
    (p) => p.id !== session.payer_participant_id && !isParticipantReady(p)
  );

  const suspiciousClaims: string[] = [];
  for (const item of items) {
    const itemClaims = claims.filter(
      (c) => c.item_id === item.id && c.weight > 0
    );
    if (itemClaims.length === 1 && item.qty >= 3) {
      const who =
        participants.find((p) => p.id === itemClaims[0].participant_id)?.name ||
        '1 person';
      suspiciousClaims.push(
        `${item.name} (x${item.qty}) is claimed by only 1 person (${who}).`
      );
    } else {
      for (const c of itemClaims) {
        if (item.qty === 1 && c.weight >= 3) {
          const who =
            participants.find((p) => p.id === c.participant_id)?.name ||
            'Someone';
          suspiciousClaims.push(
            `${who} selected ${c.weight}x on ${item.name} (qty 1).`
          );
        }
      }
    }
  }

  const unassignedCount = split.unassignedItems.length;
  const hasWarnings =
    unassignedCount > 0 ||
    suspiciousClaims.length > 0 ||
    pendingNonPayers.length > 0;

  return {
    readyParticipants,
    pendingNonPayers,
    suspiciousClaims,
    unassignedCount,
    hasWarnings,
  };
}
