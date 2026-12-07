import { allocate, formatPaise } from './allocate';
import {
  getExclusionsForItem,
  itemMatchesScope,
  resolveTreatEdges,
} from './rules';
import type {
  Charge,
  ChargeMode,
  Item,
  Participant,
  PublicSession,
  Rule,
  SessionSnapshot,
} from '@/lib/types';

export interface SplitLine {
  kind: 'item' | 'charge' | 'treat_credit' | 'treat_debit' | 'roundoff';
  label: string;
  amountPaise: number;
  itemId?: string;
  chargeId?: string;
  ratioLabel?: string;
}

export interface PersonSplit {
  participantId: string;
  name: string;
  itemSubtotalPaise: number;
  chargesTotalPaise: number;
  treatNetPaise: number;
  totalPaise: number;
  displayTotalPaise: number;
  lines: SplitLine[];
}

export interface UnassignedItemInfo {
  itemId: string;
  name: string;
  amountPaise: number;
  reason: 'no_claims' | 'all_excluded';
  warning: string;
}

export interface ExcludedItemForParticipant {
  itemId: string;
  participantId: string;
  reason: string;
}

export interface TreatConfirmation {
  ruleId: string;
  summary: string;
  totalMovedPaise: number;
}

export interface SplitResult {
  perPerson: PersonSplit[];
  byParticipantId: Record<string, PersonSplit>;
  itemsTotalPaise: number;
  chargesTotalPaise: number;
  grandTotalPaise: number;
  assignedTotalPaise: number;
  unassignedPaise: number;
  unallocatedChargesPaise: number;
  unassignedItems: UnassignedItemInfo[];
  excludedFromItems: ExcludedItemForParticipant[];
  treatErrors: string[];
  treatConfirmations: TreatConfirmation[];
  displaySurplusPaise: number;
  warnings: string[];
}

function getEffectiveChargeMode(
  charge: Charge,
  session: PublicSession
): ChargeMode {
  if (charge.mode) return charge.mode;
  switch (charge.kind) {
    case 'tax':
      return session.tax_mode;
    case 'service':
    case 'tip':
    case 'delivery':
      return session.tip_mode;
    case 'discount':
      return session.discount_mode;
    case 'roundoff':
      return 'equal';
  }
}

export function computeSplit(
  snapshot: Pick<
    SessionSnapshot,
    'session' | 'participants' | 'items' | 'charges' | 'claims' | 'rules'
  >
): SplitResult {
  const { session, participants, items, charges, claims, rules } = snapshot;
  const warnings: string[] = [];

  const personMap = new Map<string, PersonSplit>();
  for (const p of participants) {
    personMap.set(p.id, {
      participantId: p.id,
      name: p.name,
      itemSubtotalPaise: 0,
      chargesTotalPaise: 0,
      treatNetPaise: 0,
      totalPaise: 0,
      displayTotalPaise: 0,
      lines: [],
    });
  }

  // Track per-participant item subtotals tagged by scope (for scoped treat allocation)
  const personItemLines: Array<{
    participantId: string;
    item: Item;
    amountPaise: number;
  }> = [];

  // Track receipt-item subtotals per participant (when exclude_off_receipt_from_tax is set)
  const taxBasisByPerson = new Map<string, number>();
  const allItemBasisByPerson = new Map<string, number>();
  for (const p of participants) {
    taxBasisByPerson.set(p.id, 0);
    allItemBasisByPerson.set(p.id, 0);
  }

  const unassignedItems: UnassignedItemInfo[] = [];
  const excludedFromItems: ExcludedItemForParticipant[] = [];
  let itemsTotalPaise = 0;
  let unassignedPaise = 0;

  // Step 1, 2, 3: Effective claims -> exclusions -> item shares
  for (const item of items) {
    const netItemPaise = item.line_total_paise - (item.line_discount_paise ?? 0);
    itemsTotalPaise += netItemPaise;

    const itemClaims = claims.filter(
      (c) => c.item_id === item.id && c.weight > 0 && personMap.has(c.participant_id)
    );

    const exclusions = getExclusionsForItem(item, participants, rules);
    const excludedSet = new Set(exclusions.map((e) => e.participantId));
    for (const ex of exclusions) {
      excludedFromItems.push({
        itemId: item.id,
        participantId: ex.participantId,
        reason: ex.reason,
      });
    }

    const effectiveClaims = itemClaims.filter(
      (c) => !excludedSet.has(c.participant_id)
    );

    if (effectiveClaims.length === 0) {
      const reason =
        itemClaims.length > 0 && exclusions.length > 0
          ? 'all_excluded'
          : 'no_claims';
      const warning =
        reason === 'all_excluded'
          ? `${item.name} is only claimed by excluded people; assign it to someone.`
          : `${item.name} (${formatPaise(netItemPaise, session.currency)}) is unassigned.`;
      unassignedPaise += netItemPaise;
      unassignedItems.push({
        itemId: item.id,
        name: item.name,
        amountPaise: netItemPaise,
        reason,
        warning,
      });
      if (reason === 'all_excluded') {
        warnings.push(warning);
      }
      continue;
    }

    const weights = effectiveClaims.map((c) => c.weight);
    const weightSum = weights.reduce((a, b) => a + b, 0);
    const shares = allocate(netItemPaise, weights);

    for (let i = 0; i < effectiveClaims.length; i++) {
      const pid = effectiveClaims[i].participant_id;
      const share = shares[i];
      const ps = personMap.get(pid)!;
      ps.itemSubtotalPaise += share;
      const allEqual = weights.every((w) => Math.abs(w - weights[0]) < 0.001);
      const ratioLabel =
        effectiveClaims.length === 1
          ? undefined
          : allEqual
            ? `1/${effectiveClaims.length}`
            : `${Number(weights[i].toFixed(2))}/${Number(weightSum.toFixed(2))}`;

      ps.lines.push({
        kind: 'item',
        label: item.name,
        amountPaise: share,
        itemId: item.id,
        ratioLabel,
      });

      personItemLines.push({ participantId: pid, item, amountPaise: share });
      allItemBasisByPerson.set(pid, (allItemBasisByPerson.get(pid) ?? 0) + share);
      if (!(session.exclude_off_receipt_from_tax && item.receipt_id === null)) {
        taxBasisByPerson.set(pid, (taxBasisByPerson.get(pid) ?? 0) + share);
      }
    }
  }

  // Step 4: Charge allocation
  let chargesTotalPaise = 0;
  let unallocatedChargesPaise = 0;
  const personChargeLines: Array<{
    participantId: string;
    charge: Charge;
    amountPaise: number;
  }> = [];

  for (const charge of charges) {
    chargesTotalPaise += charge.amount_paise;
    if (charge.amount_paise === 0) continue;

    if (participants.length === 0) {
      unallocatedChargesPaise += charge.amount_paise;
      continue;
    }

    if (charge.kind === 'roundoff' && session.round_off_mode === 'payer') {
      const targetId =
        session.payer_participant_id && personMap.has(session.payer_participant_id)
          ? session.payer_participant_id
          : participants[0].id;
      const ps = personMap.get(targetId)!;
      ps.chargesTotalPaise += charge.amount_paise;
      ps.lines.push({
        kind: 'roundoff',
        label: charge.label || 'Round-off',
        amountPaise: charge.amount_paise,
        chargeId: charge.id,
      });
      personChargeLines.push({
        participantId: targetId,
        charge,
        amountPaise: charge.amount_paise,
      });
      continue;
    }

    const mode = getEffectiveChargeMode(charge, session);
    let weights: number[];
    let targetParticipants: Participant[] = participants;

    if (mode === 'equal') {
      // Equal across participants who have items, or all participants if no items assigned yet
      const activeParticipants = participants.filter(
        (p) => (allItemBasisByPerson.get(p.id) ?? 0) > 0
      );
      targetParticipants =
        activeParticipants.length > 0 ? activeParticipants : participants;
      weights = targetParticipants.map(() => 1);
    } else {
      const basisMap =
        charge.kind === 'tax' || charge.kind === 'discount'
          ? taxBasisByPerson
          : allItemBasisByPerson;
      weights = participants.map((p) => Math.max(0, basisMap.get(p.id) ?? 0));
      const sumW = weights.reduce((a, b) => a + b, 0);
      if (sumW === 0) {
        // Fallback to allItemBasisByPerson if tax basis was 0 (e.g. only off-receipt items assigned)
        const fallbackWeights = participants.map((p) =>
          Math.max(0, allItemBasisByPerson.get(p.id) ?? 0)
        );
        const fbSum = fallbackWeights.reduce((a, b) => a + b, 0);
        if (fbSum > 0) {
          weights = fallbackWeights;
        } else {
          unallocatedChargesPaise += charge.amount_paise;
          continue;
        }
      }
    }

    const shares = allocate(charge.amount_paise, weights);
    for (let i = 0; i < targetParticipants.length; i++) {
      const share = shares[i];
      if (share === 0) continue;
      const pid = targetParticipants[i].id;
      const ps = personMap.get(pid)!;
      ps.chargesTotalPaise += share;
      ps.lines.push({
        kind: 'charge',
        label: charge.label || charge.kind,
        amountPaise: share,
        chargeId: charge.id,
      });
      personChargeLines.push({
        participantId: pid,
        charge,
        amountPaise: share,
      });
    }
  }

  // Step 5: Gross per person before treats
  for (const ps of personMap.values()) {
    ps.totalPaise = ps.itemSubtotalPaise + ps.chargesTotalPaise;
  }

  // Step 6: Apply treats
  const { edges: treatEdges, errors: treatErrors } = resolveTreatEdges(
    rules,
    participants
  );
  if (treatErrors.length > 0) {
    warnings.push(...treatErrors);
  }

  const treatConfirmations: TreatConfirmation[] = [];

  for (const edge of treatEdges) {
    let totalMovedForRule = 0;
    const covererNames = edge.coverers
      .map((id) => personMap.get(id)?.name ?? '')
      .filter(Boolean)
      .join(', ');

    for (const benId of edge.beneficiaries) {
      const ben = personMap.get(benId);
      if (!ben) continue;

      let coveredAmount = 0;
      if (edge.scope === 'all') {
        coveredAmount = Math.max(0, ben.totalPaise);
      } else {
        // Compute beneficiary's item shares matching scope + proportional share of their charges
        const benAllItems = Math.max(0, ben.itemSubtotalPaise);
        const benMatchingItems = personItemLines
          .filter(
            (l) => l.participantId === benId && itemMatchesScope(l.item, edge.scope)
          )
          .reduce((s, l) => s + l.amountPaise, 0);

        if (benMatchingItems > 0 && benAllItems > 0) {
          const benChargeRatioShare = Math.round(
            (ben.chargesTotalPaise * benMatchingItems) / benAllItems
          );
          coveredAmount = Math.max(0, benMatchingItems + benChargeRatioShare);
        }
      }

      if (coveredAmount === 0) continue;

      // Allocate coveredAmount among coverers
      const covererWeights =
        edge.split === 'proportional'
          ? edge.coverers.map((cid) =>
              Math.max(1, personMap.get(cid)?.itemSubtotalPaise ?? 0)
            )
          : edge.coverers.map(() => 1);

      const coverShares = allocate(coveredAmount, covererWeights);

      ben.treatNetPaise -= coveredAmount;
      ben.totalPaise -= coveredAmount;
      ben.lines.push({
        kind: 'treat_credit',
        label: `Covered by ${covererNames}`,
        amountPaise: -coveredAmount,
      });

      for (let i = 0; i < edge.coverers.length; i++) {
        const cid = edge.coverers[i];
        const share = coverShares[i];
        if (share === 0) continue;
        const cov = personMap.get(cid)!;
        cov.treatNetPaise += share;
        cov.totalPaise += share;
        cov.lines.push({
          kind: 'treat_debit',
          label: `Covering ${ben.name}`,
          amountPaise: share,
        });
      }

      totalMovedForRule += coveredAmount;
    }

    if (totalMovedForRule > 0) {
      const benNames = edge.beneficiaries
        .map((id) => personMap.get(id)?.name ?? '')
        .filter(Boolean)
        .join(', ');
      const perCovererAvg = Math.round(totalMovedForRule / edge.coverers.length);
      treatConfirmations.push({
        ruleId: edge.ruleId,
        totalMovedPaise: totalMovedForRule,
        summary: `${benNames} covered (${formatPaise(totalMovedForRule, session.currency)} moved · ${edge.coverers.length} ${edge.coverers.length === 1 ? 'person pays' : 'others pay'} ~${formatPaise(perCovererAvg, session.currency)} more)`,
      });
    }
  }

  // Step 7: Optional display rounding (round up to next ₹1 = 100 paise)
  let displaySurplusPaise = 0;
  let assignedTotalPaise = 0;

  for (const ps of personMap.values()) {
    assignedTotalPaise += ps.totalPaise;
    if (session.round_up_display && ps.totalPaise > 0) {
      const rounded = Math.ceil(ps.totalPaise / 100) * 100;
      displaySurplusPaise += rounded - ps.totalPaise;
      ps.displayTotalPaise = rounded;
    } else {
      ps.displayTotalPaise = ps.totalPaise;
    }
  }

  const perPerson = participants.map((p) => personMap.get(p.id)!);
  const byParticipantId: Record<string, PersonSplit> = {};
  for (const ps of perPerson) {
    byParticipantId[ps.participantId] = ps;
  }

  return {
    perPerson,
    byParticipantId,
    itemsTotalPaise,
    chargesTotalPaise,
    grandTotalPaise: itemsTotalPaise + chargesTotalPaise,
    assignedTotalPaise,
    unassignedPaise,
    unallocatedChargesPaise,
    unassignedItems,
    excludedFromItems,
    treatErrors,
    treatConfirmations,
    displaySurplusPaise,
    warnings,
  };
}
