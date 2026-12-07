import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { allocate, formatPaise, rupeesToPaise } from '@/lib/split/allocate';
import { computeSplit } from '@/lib/split/computeSplit';
import { auditReceipt } from '@/lib/split/audit';
import { buildClaimVerificationReport } from '@/lib/split/verify';
import {
  isParticipantReady,
  withParticipantReadyTag,
  type Charge,
  type Claim,
  type Item,
  type Participant,
  type PublicSession,
  type Rule,
} from '@/lib/types';

function makeSession(overrides: Partial<PublicSession> = {}): PublicSession {
  return {
    id: 's1',
    share_slug: 'abc123def456',
    title: 'Test Dinner',
    currency: 'INR',
    tax_mode: 'proportional',
    tip_mode: 'proportional',
    discount_mode: 'proportional',
    round_up_display: false,
    round_off_mode: 'payer',
    exclude_off_receipt_from_tax: true,
    audit_overridden: false,
    status: 'open',
    payer_participant_id: 'p1',
    fun_stats: false,
    created_at: new Date().toISOString(),
    locked_at: null,
    expires_at: new Date(Date.now() + 86400_000).toISOString(),
    ...overrides,
  };
}

function makeParticipant(id: string, name: string, tags: string[] = []): Participant {
  return {
    id,
    session_id: 's1',
    name,
    aliases: [],
    tags,
    upi_id: null,
    paid: false,
    paid_at: null,
    paid_source: null,
    stats_opt_out: false,
  };
}

describe('allocate (largest remainder)', () => {
  it('distributes exact paise across equal and weighted shares', () => {
    expect(allocate(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(allocate(100, [2, 1])).toEqual([67, 33]);
    expect(allocate(-500, [1, 1, 1])).toEqual([-167, -167, -166]);
    expect(allocate(0, [1, 2, 3])).toEqual([0, 0, 0]);
  });

  it('satisfies exact sum invariant across arbitrary integers and weights', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -500_000, max: 500_000 }),
        fc.array(fc.integer({ min: 1, max: 20 }), { minLength: 1, maxLength: 20 }),
        (total, weights) => {
          const shares = allocate(total, weights);
          const sum = shares.reduce((a, b) => a + b, 0);
          expect(sum).toBe(total);
          if (total >= 0) {
            expect(shares.every((s) => s >= 0)).toBe(true);
          } else {
            expect(shares.every((s) => s <= 0)).toBe(true);
          }
        }
      ),
      { numRuns: 200 }
    );
  });
});

describe('computeSplit', () => {
  it('handles weighted shares, proportional tax, and discount accurately', () => {
    const session = makeSession();
    const participants = [
      makeParticipant('p1', 'Amrit'),
      makeParticipant('p2', 'Sarenya'),
      makeParticipant('p3', 'Vabya'),
    ];
    const items: Item[] = [
      {
        id: 'i1',
        session_id: 's1',
        receipt_id: 'r1',
        name: 'Momos (3 pcs)',
        qty: 3,
        unit_price_paise: 10000,
        line_total_paise: 30000,
        tags: [],
        tags_source: 'ai',
        source: 'receipt',
      },
      {
        id: 'i2',
        session_id: 's1',
        receipt_id: 'r1',
        name: 'Pasta',
        qty: 1,
        unit_price_paise: 30000,
        line_total_paise: 30000,
        tags: [],
        tags_source: 'ai',
        source: 'receipt',
      },
    ];
    const charges: Charge[] = [
      { id: 'c1', session_id: 's1', receipt_id: 'r1', kind: 'tax', label: 'GST 5%', amount_paise: 3000, mode: null },
      { id: 'c2', session_id: 's1', receipt_id: 'r1', kind: 'discount', label: 'Promo', amount_paise: -6000, mode: null },
    ];
    const claims: Claim[] = [
      { item_id: 'i1', participant_id: 'p1', weight: 2, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p2', weight: 1, origin: 'manual' },
      { item_id: 'i2', participant_id: 'p3', weight: 1, origin: 'manual' },
    ];

    const res = computeSplit({ session, participants, items, charges, claims, rules: [] });
    // Amrit: 200, Sarenya: 100, Vabya: 300; tax 30 -> 10, 5, 15; discount -60 -> -20, -10, -30
    expect(res.byParticipantId['p1'].totalPaise).toBe(19000);
    expect(res.byParticipantId['p2'].totalPaise).toBe(9500);
    expect(res.byParticipantId['p3'].totalPaise).toBe(28500);
    expect(res.assignedTotalPaise + res.unassignedPaise).toBe(res.grandTotalPaise);
  });

  it('splits 1/2 fractional shares cleanly alongside whole portions (e.g. 50/50/100/100 on 3x100)', () => {
    const session = makeSession();
    const participants = [
      makeParticipant('p1', 'Vabya'),
      makeParticipant('p2', 'Rajalaxmi'),
      makeParticipant('p3', 'Srujal'),
      makeParticipant('p4', 'Siddha'),
    ];
    const items: Item[] = [
      {
        id: 'i1',
        session_id: 's1',
        receipt_id: 'r1',
        name: 'Dish',
        qty: 3,
        unit_price_paise: 10000,
        line_total_paise: 30000,
        tags: [],
        tags_source: 'ai',
        source: 'receipt',
      },
    ];
    const claims: Claim[] = [
      { item_id: 'i1', participant_id: 'p1', weight: 0.5, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p2', weight: 0.5, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p3', weight: 1, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p4', weight: 1, origin: 'manual' },
    ];
    const res = computeSplit({ session, participants, items, charges: [], claims, rules: [] });
    expect(res.byParticipantId['p1'].totalPaise).toBe(5000);
    expect(res.byParticipantId['p2'].totalPaise).toBe(5000);
    expect(res.byParticipantId['p3'].totalPaise).toBe(10000);
    expect(res.byParticipantId['p4'].totalPaise).toBe(10000);
  });

  it('applies exclude rules and flags items left with zero claimants', () => {
    const session = makeSession();
    const participants = [
      makeParticipant('p1', 'Amit', ['non_drinker']),
      makeParticipant('p2', 'Riya', ['non_drinker']),
      makeParticipant('p3', 'Vabya'),
    ];
    const items: Item[] = [
      {
        id: 'i1',
        session_id: 's1',
        receipt_id: 'r1',
        name: 'Craft Beer',
        qty: 1,
        unit_price_paise: 40000,
        line_total_paise: 40000,
        tags: ['alcohol'],
        tags_source: 'ai',
        source: 'receipt',
      },
    ];
    const claims: Claim[] = [
      { item_id: 'i1', participant_id: 'p1', weight: 1, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p2', weight: 1, origin: 'manual' },
    ];
    const rules: Rule[] = [
      {
        id: 'rule1',
        session_id: 's1',
        kind: 'exclude',
        definition: { who: { tag: 'non_drinker' }, scope: { tag: 'alcohol' } },
        source_text: 'Non-drinkers skip alcohol',
        active: true,
        created_at: new Date().toISOString(),
      },
    ];

    const res = computeSplit({ session, participants, items, charges: [], claims, rules });
    expect(res.unassignedPaise).toBe(40000);
    expect(res.unassignedItems).toHaveLength(1);
    expect(res.unassignedItems[0].reason).toBe('all_excluded');
    expect(res.warnings[0]).toContain('excluded');
  });

  it('applies treat rules after tax allocation and keeps exact sum', () => {
    const session = makeSession();
    const participants = [
      makeParticipant('p1', 'Riya'),
      makeParticipant('p2', 'Amrit'),
      makeParticipant('p3', 'Sarenya'),
      makeParticipant('p4', 'Vabya'),
    ];
    const items: Item[] = [
      { id: 'i1', session_id: 's1', receipt_id: 'r1', name: 'Dinner', qty: 1, unit_price_paise: 100000, line_total_paise: 100000, tags: [], tags_source: 'ai', source: 'receipt' },
    ];
    const charges: Charge[] = [
      { id: 'c1', session_id: 's1', receipt_id: 'r1', kind: 'tax', label: 'GST', amount_paise: 10000, mode: null },
    ];
    const claims: Claim[] = participants.map((p) => ({
      item_id: 'i1',
      participant_id: p.id,
      weight: 1,
      origin: 'manual',
    }));
    const rules: Rule[] = [
      {
        id: 'r1',
        session_id: 's1',
        kind: 'treat',
        definition: { beneficiaries: ['p1'], coverers: 'everyone_else', scope: 'all', split: 'equal' },
        source_text: 'Riya birthday is free',
        active: true,
        created_at: new Date().toISOString(),
      },
    ];

    const res = computeSplit({ session, participants, items, charges, claims, rules });
    expect(res.byParticipantId['p1'].totalPaise).toBe(0);
    const sum = res.perPerson.reduce((s, p) => s + p.totalPaise, 0);
    expect(sum).toBe(110000);
    expect(res.treatConfirmations).toHaveLength(1);
  });

  it('rejects treat cycles cleanly', () => {
    const session = makeSession();
    const participants = [
      makeParticipant('p1', 'A'),
      makeParticipant('p2', 'B'),
    ];
    const items: Item[] = [
      { id: 'i1', session_id: 's1', receipt_id: 'r1', name: 'Food', qty: 1, unit_price_paise: 20000, line_total_paise: 20000, tags: [], tags_source: 'ai', source: 'receipt' },
    ];
    const claims: Claim[] = [
      { item_id: 'i1', participant_id: 'p1', weight: 1, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p2', weight: 1, origin: 'manual' },
    ];
    const rules: Rule[] = [
      {
        id: 'r1',
        session_id: 's1',
        kind: 'treat',
        definition: { beneficiaries: ['p1'], coverers: ['p2'], scope: 'all' },
        source_text: 'B covers A',
        active: true,
        created_at: new Date().toISOString(),
      },
      {
        id: 'r2',
        session_id: 's1',
        kind: 'treat',
        definition: { beneficiaries: ['p2'], coverers: ['p1'], scope: 'all' },
        source_text: 'A covers B',
        active: true,
        created_at: new Date().toISOString(),
      },
    ];

    const res = computeSplit({ session, participants, items, charges: [], claims, rules });
    expect(res.treatErrors.length).toBeGreaterThan(0);
    expect(res.assignedTotalPaise).toBe(20000);
  });

  it('property test: conservation invariant holds for 1..20 people, random items, charges, excludes & treats', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.array(
          fc.record({
            price: fc.integer({ min: 100, max: 250_000 }),
            hasAlcoholTag: fc.boolean(),
          }),
          { minLength: 1, maxLength: 15 }
        ),
        fc.array(
          fc.record({
            kind: fc.constantFrom<'tax' | 'tip' | 'discount'>('tax', 'tip', 'discount'),
            amount: fc.integer({ min: 0, max: 20_000 }),
            mode: fc.constantFrom<'proportional' | 'equal' | null>('proportional', 'equal', null),
          }),
          { maxLength: 5 }
        ),
        fc.boolean(),
        fc.boolean(),
        (numPeople, rawItems, rawCharges, addExclude, addTreat) => {
          const participants: Participant[] = Array.from({ length: numPeople }, (_, i) =>
            makeParticipant(`p${i}`, `Person ${i}`, i === 0 ? ['non_drinker'] : [])
          );
          const session = makeSession({ payer_participant_id: 'p0' });
          const items: Item[] = rawItems.map((ri, idx) => ({
            id: `i${idx}`,
            session_id: 's1',
            receipt_id: 'r1',
            name: `Item ${idx}`,
            qty: 1,
            unit_price_paise: ri.price,
            line_total_paise: ri.price,
            tags: ri.hasAlcoholTag ? ['alcohol'] : [],
            tags_source: 'ai',
            source: 'receipt',
          }));
          const charges: Charge[] = rawCharges.map((rc, idx) => ({
            id: `c${idx}`,
            session_id: 's1',
            receipt_id: 'r1',
            kind: rc.kind,
            label: rc.kind,
            amount_paise: rc.kind === 'discount' ? -rc.amount : rc.amount,
            mode: rc.mode,
          }));
          const claims: Claim[] = [];
          for (let i = 0; i < items.length; i++) {
            const claimantCount = (i % numPeople) + 1;
            for (let j = 0; j < claimantCount; j++) {
              claims.push({
                item_id: items[i].id,
                participant_id: participants[j].id,
                weight: (j % 3) + 1,
                origin: 'manual',
              });
            }
          }
          const rules: Rule[] = [];
          if (addExclude) {
            rules.push({
              id: 'ex1',
              session_id: 's1',
              kind: 'exclude',
              definition: { who: { tag: 'non_drinker' }, scope: { tag: 'alcohol' } },
              source_text: 'Non-drinkers skip alcohol',
              active: true,
              created_at: new Date().toISOString(),
            });
          }
          if (addTreat && numPeople >= 2) {
            rules.push({
              id: 'tr1',
              session_id: 's1',
              kind: 'treat',
              definition: {
                beneficiaries: ['p0'],
                coverers: 'everyone_else',
                scope: 'all',
                split: 'equal',
              },
              source_text: 'p0 covered by everyone else',
              active: true,
              created_at: new Date().toISOString(),
            });
          }

          const res = computeSplit({ session, participants, items, charges, claims, rules });
          const sumTotals = res.perPerson.reduce((s, p) => s + p.totalPaise, 0);
          expect(sumTotals + res.unassignedPaise + res.unallocatedChargesPaise).toBe(
            res.grandTotalPaise
          );
        }
      ),
      { numRuns: 150 }
    );
  });
});

describe('auditReceipt', () => {
  it('passes within ₹1 and flags larger mismatches', () => {
    const items: Item[] = [
      { id: '1', session_id: 's1', receipt_id: 'r1', name: 'Thali', qty: 2, unit_price_paise: 50000, line_total_paise: 100000, tags: [], tags_source: 'ai', source: 'receipt' },
    ];
    const charges: Charge[] = [
      { id: 'c1', session_id: 's1', receipt_id: 'r1', kind: 'tax', label: 'GST', amount_paise: 5000, mode: null },
    ];

    const okAudit = auditReceipt(
      { id: 'r1', printed_subtotal_paise: 100000, printed_total_paise: 105050 },
      items,
      charges
    );
    expect(okAudit.status).toBe('ok');

    const badAudit = auditReceipt(
      { id: 'r1', printed_subtotal_paise: 100000, printed_total_paise: 115000 },
      items,
      charges
    );
    expect(badAudit.status).toBe('mismatch');
    expect(badAudit.deltaPaise).toBe(10000);
    expect(badAudit.message).toContain('Missing');
  });

  it('formats paise cleanly', () => {
    expect(formatPaise(rupeesToPaise(610))).toBe('₹610');
    expect(formatPaise(12345)).toBe('₹123.45');
  });

  it('excludes off-receipt items from both tax and discounts by default, while keeping receipt audit ok when manual charges are added', () => {
    const session = makeSession(); // exclude_off_receipt_from_tax defaults to true
    expect(session.exclude_off_receipt_from_tax).toBe(true);

    const participants = [
      makeParticipant('p1', 'ReceiptOnly'),
      makeParticipant('p2', 'HasIceCream'),
    ];
    const items: Item[] = [
      { id: 'i1', session_id: 's1', receipt_id: 'r1', name: 'Curry', qty: 1, unit_price_paise: 100000, line_total_paise: 100000, tags: [], tags_source: 'ai', source: 'receipt' },
      { id: 'i2', session_id: 's1', receipt_id: null, name: 'Ice cream', qty: 1, unit_price_paise: 20000, line_total_paise: 20000, tags: [], tags_source: 'user', source: 'manual' },
    ];
    const charges: Charge[] = [
      { id: 'c1', session_id: 's1', receipt_id: 'r1', kind: 'tax', label: 'GST 5%', amount_paise: 5000, mode: null },
      { id: 'c2', session_id: 's1', receipt_id: 'r1', kind: 'discount', label: 'Discount 10%', amount_paise: -10000, mode: null },
      { id: 'c3', session_id: 's1', receipt_id: null, kind: 'tip', label: 'Auto', amount_paise: 16000, mode: 'equal' },
    ];
    const claims: Claim[] = [
      { item_id: 'i1', participant_id: 'p1', weight: 1, origin: 'manual' },
      { item_id: 'i1', participant_id: 'p2', weight: 1, origin: 'manual' },
      { item_id: 'i2', participant_id: 'p2', weight: 1, origin: 'manual' },
    ];

    const split = computeSplit({ session, participants, items, charges, claims, rules: [] });
    // Curry ₹1000 split 500/500 -> GST ₹50 split 25/25, Discount -₹100 split -50/-50 (Ice cream excluded from BOTH)
    // Auto tip ₹160 equal -> 80/80
    // p1 = 500 + 25 - 50 + 80 = 555.00
    // p2 = 500 + 200 + 25 - 50 + 80 = 755.00
    expect(split.byParticipantId['p1'].totalPaise).toBe(55500);
    expect(split.byParticipantId['p2'].totalPaise).toBe(75500);

    // Receipt audit only sums items & charges with receipt_id === 'r1' (ignores off-receipt Ice cream and Auto tip)
    const receiptItems = items.filter((i) => i.receipt_id === 'r1');
    const receiptCharges = charges.filter((c) => c.receipt_id === 'r1');
    const audit = auditReceipt(
      { id: 'r1', printed_subtotal_paise: 100000, printed_total_paise: 95000 },
      receiptItems,
      receiptCharges
    );
    expect(audit.status).toBe('ok');
  });

  it('tracks participant ready verification tags and flags unclaimed or suspicious claims before unlock', () => {
    const p1 = makeParticipant('p1', 'Host');
    const p2 = makeParticipant('p2', 'Siddha');
    const p3 = makeParticipant('p3', 'Priya');

    expect(isParticipantReady(p2)).toBe(false);
    p2.tags = withParticipantReadyTag(p2.tags, true);
    expect(isParticipantReady(p2)).toBe(true);
    p2.tags = withParticipantReadyTag(p2.tags, false);
    expect(isParticipantReady(p2)).toBe(false);

    const p2Ready = { ...p2, tags: withParticipantReadyTag(p2.tags, true) };
    const items: Item[] = [
      { id: 'i1', session_id: 's1', receipt_id: 'r1', name: 'Garlic Butter Naan', qty: 8, unit_price_paise: 7000, line_total_paise: 56000, tags: [], tags_source: 'ai', source: 'receipt' },
      { id: 'i2', session_id: 's1', receipt_id: 'r1', name: 'Masala Kulcha', qty: 1, unit_price_paise: 9000, line_total_paise: 9000, tags: [], tags_source: 'ai', source: 'receipt' },
    ];
    const claims: Claim[] = [
      { item_id: 'i1', participant_id: 'p2', weight: 1, origin: 'manual' },
    ];
    const session = makeSession({ payer_participant_id: 'p1', status: 'open' });
    const participants = [p1, p2Ready, p3];
    const split = computeSplit({ session, participants, items, charges: [], claims, rules: [] });

    const report = buildClaimVerificationReport(
      { session, participants, items, claims },
      split
    );
    expect(report.readyParticipants.map((p) => p.name)).toEqual(['Siddha']);
    expect(report.pendingNonPayers.map((p) => p.name)).toEqual(['Priya']);
    expect(report.unassignedCount).toBe(1);
    expect(report.suspiciousClaims).toHaveLength(1);
    expect(report.suspiciousClaims[0]).toContain('Garlic Butter Naan (x8)');
    expect(report.hasWarnings).toBe(true);
  });
});
