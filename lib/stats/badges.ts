import { formatPaise } from '@/lib/split/allocate';
import type { SplitResult } from '@/lib/split/computeSplit';
import type { SessionSnapshot } from '@/lib/types';

export interface SessionBadge {
  id: string;
  emoji: string;
  title: string;
  subtitle: string;
}

/**
 * Positive-only, opt-in per-session settle stats (§14).
 * Never shows slowest payer or negative comparisons; respects participant.stats_opt_out.
 */
export function computeSessionBadges(
  snapshot: SessionSnapshot,
  split: SplitResult
): SessionBadge[] {
  if (!snapshot.session.fun_stats) return [];

  const badges: SessionBadge[] = [];
  const optedIn = new Map(
    snapshot.participants
      .filter((p) => !p.stats_opt_out)
      .map((p) => [p.id, p])
  );

  // 1. Speed Settler: shortest time from locked_at (or requested event) to paid_at
  const requestedTime = snapshot.session.locked_at
    ? new Date(snapshot.session.locked_at).getTime()
    : new Date(snapshot.session.created_at).getTime();

  let fastest: { name: string; mins: number } | null = null;
  for (const p of optedIn.values()) {
    if (p.id === snapshot.session.payer_participant_id) continue;
    if (p.paid && p.paid_at) {
      const paidTs = new Date(p.paid_at).getTime();
      const mins = Math.max(1, Math.round((paidTs - requestedTime) / 60000));
      if (!fastest || mins < fastest.mins) {
        fastest = { name: p.name, mins };
      }
    }
  }
  if (fastest) {
    badges.push({
      id: 'speed_settler',
      emoji: '⚡',
      title: 'Fastest to Settle',
      subtitle: `${fastest.name} settled in ${fastest.mins} min`,
    });
  }

  // 2. Generous Host: payer who fronted the bill
  if (snapshot.session.payer_participant_id) {
    const payer = optedIn.get(snapshot.session.payer_participant_id);
    if (payer && split.grandTotalPaise > 0) {
      badges.push({
        id: 'generous_host',
        emoji: '🎩',
        title: 'Table Host',
        subtitle: `${payer.name} fronted ${formatPaise(split.grandTotalPaise, snapshot.session.currency)}`,
      });
    }
  }

  // 3. Exact Change: everyone paid cleanly
  const nonPayers = snapshot.participants.filter(
    (p) => p.id !== snapshot.session.payer_participant_id
  );
  if (nonPayers.length > 0 && nonPayers.every((p) => p.paid)) {
    badges.push({
      id: 'all_settled',
      emoji: '🎯',
      title: 'Clean Sweep',
      subtitle: `All ${nonPayers.length} friends settled in full`,
    });
  }

  return badges;
}
