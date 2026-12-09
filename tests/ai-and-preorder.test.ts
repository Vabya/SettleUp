import { describe, expect, it } from 'vitest';
import { heuristicParseInstruction, tryFastLocalParse } from '@/lib/ai/gemini';
import { resolveOpsToPreview } from '@/lib/ai/resolver';
import { matchPreordersDeterministic, normalizeFoodName } from '@/lib/preorder/matcher';
import type { Item, Participant, Preorder, PublicSession, SessionSnapshot } from '@/lib/types';

const session: PublicSession = {
  id: 's1',
  share_slug: 'slug12345678',
  title: 'Dinner',
  currency: 'INR',
  tax_mode: 'proportional',
  tip_mode: 'proportional',
  discount_mode: 'proportional',
  round_up_display: false,
  round_off_mode: 'payer',
  exclude_off_receipt_from_tax: false,
  audit_overridden: false,
  status: 'open',
  payer_participant_id: 'p1',
  fun_stats: false,
  created_at: new Date().toISOString(),
  locked_at: null,
  expires_at: new Date(Date.now() + 86400_000).toISOString(),
};

const participants: Participant[] = [
  { id: 'p1', session_id: 's1', name: 'Amrit', aliases: [], tags: [], upi_id: null, paid: false, paid_at: null, paid_source: null, stats_opt_out: false },
  { id: 'p2', session_id: 's1', name: 'Sarenya', aliases: [], tags: [], upi_id: null, paid: false, paid_at: null, paid_source: null, stats_opt_out: false },
  { id: 'p3', session_id: 's1', name: 'Amit', aliases: [], tags: [], upi_id: null, paid: false, paid_at: null, paid_source: null, stats_opt_out: false },
  { id: 'p4', session_id: 's1', name: 'Riya', aliases: [], tags: [], upi_id: null, paid: false, paid_at: null, paid_source: null, stats_opt_out: false },
];

const items: Item[] = [
  { id: 'i1', session_id: 's1', receipt_id: 'r1', name: 'Cheese Corn Omelette', qty: 1, unit_price_paise: 18000, line_total_paise: 18000, tags: ['non_veg'], tags_source: 'ai', source: 'receipt' },
  { id: 'i2', session_id: 's1', receipt_id: 'r1', name: 'Plain Maggi', qty: 1, unit_price_paise: 14000, line_total_paise: 14000, tags: ['veg'], tags_source: 'ai', source: 'receipt' },
  { id: 'i3', session_id: 's1', receipt_id: 'r1', name: 'Kingfisher Beer', qty: 2, unit_price_paise: 22000, line_total_paise: 44000, tags: ['alcohol'], tags_source: 'ai', source: 'receipt' },
  { id: 'i4', session_id: 's1', receipt_id: 'r1', name: 'Coke 300ml', qty: 1, unit_price_paise: 6000, line_total_paise: 6000, tags: ['beverage'], tags_source: 'ai', source: 'receipt' },
  { id: 'i5', session_id: 's1', receipt_id: 'r1', name: 'Coke 600ml', qty: 1, unit_price_paise: 9000, line_total_paise: 9000, tags: ['beverage'], tags_source: 'ai', source: 'receipt' },
];

const snapshot: SessionSnapshot = {
  session,
  participants,
  receipts: [],
  items,
  charges: [],
  claims: [],
  rules: [],
  preorders: [],
  ops_log: [],
  settle_events: [],
};

describe('Instruction heuristic parser + fuzzy resolver', () => {
  it('parses assignments, tags, rules, treats, and rest split', () => {
    const ops = heuristicParseInstruction(
      "Amrit and Sarenya had Cheese Corn Omelette. Amit and Riya don't drink. Riya birthday is free. rest split among all",
      items,
      participants
    );
    const preview = resolveOpsToPreview(ops, snapshot);
    expect(preview.some((p) => p.action?.type === 'assign')).toBe(true);
    expect(preview.some((p) => p.action?.type === 'set_tag' && p.action.tag === 'non_drinker')).toBe(true);
    expect(preview.some((p) => p.action?.type === 'exclude')).toBe(true);
    expect(preview.some((p) => p.action?.type === 'treat')).toBe(true);
  });

  it('asks clarification instead of guessing when multiple items match "Coke"', () => {
    const preview = resolveOpsToPreview(
      [{ op: 'assign', item: 'Coke', people: ['Amrit'] }],
      snapshot
    );
    expect(preview[0].status).toBe('clarify');
    expect(preview[0].clarifyOptions?.length).toBeGreaterThanOrEqual(2);
  });

  it('queues unknown people for creation and assigns in one batch', () => {
    const preview = resolveOpsToPreview(
      [{ op: 'assign', item: 'Plain Maggi', people: ['Kritesh'] }],
      snapshot
    );
    expect(preview[0].status).toBe('ready');
    expect(preview[0].action?.type).toBe('add_person');
    expect(preview[1].status).toBe('ready');
    expect(preview[1].action?.type).toBe('assign');
  });

  it('parses real-world two-line blocks, spelling variants, + off-receipt 300/- items, and alias declaration', () => {
    const deomaliItems: Item[] = [
      { id: 'd1', session_id: 's1', receipt_id: 'r1', name: 'CHEESE CORN OMLETE', qty: 2, unit_price_paise: 10000, line_total_paise: 20000, tags: [], tags_source: 'ai', source: 'receipt' },
      { id: 'd2', session_id: 's1', receipt_id: 'r1', name: 'EGG MAGGI', qty: 1, unit_price_paise: 10000, line_total_paise: 10000, tags: [], tags_source: 'ai', source: 'receipt' },
      { id: 'd3', session_id: 's1', receipt_id: 'r1', name: 'ROSE TEA', qty: 3, unit_price_paise: 5000, line_total_paise: 15000, tags: ['beverage'], tags_source: 'ai', source: 'receipt' },
      { id: 'd4', session_id: 's1', receipt_id: 'r1', name: 'CHICKEN BURGER', qty: 2, unit_price_paise: 18000, line_total_paise: 36000, tags: ['non_veg'], tags_source: 'ai', source: 'receipt' },
      { id: 'd5', session_id: 's1', receipt_id: 'r1', name: 'MAGGI', qty: 4, unit_price_paise: 5000, line_total_paise: 20000, tags: [], tags_source: 'ai', source: 'receipt' },
      { id: 'd6', session_id: 's1', receipt_id: 'r1', name: 'CHEESE MAGG', qty: 1, unit_price_paise: 10000, line_total_paise: 10000, tags: [], tags_source: 'ai', source: 'receipt' },
      { id: 'd7', session_id: 's1', receipt_id: 'r1', name: 'PANEER TIKK SANDWICH', qty: 1, unit_price_paise: 10000, line_total_paise: 10000, tags: ['veg'], tags_source: 'ai', source: 'receipt' },
      { id: 'd8', session_id: 's1', receipt_id: 'r1', name: 'MIX SAUCE PASTA', qty: 1, unit_price_paise: 30000, line_total_paise: 30000, tags: [], tags_source: 'ai', source: 'receipt' },
    ];
    const deomaliParticipants: Participant[] = [
      { id: 'p_you', session_id: 's1', name: 'You', aliases: [], tags: [], upi_id: null, paid: false, paid_at: null, paid_source: null, stats_opt_out: false },
    ];
    const deomaliSnapshot: SessionSnapshot = {
      ...snapshot,
      participants: deomaliParticipants,
      items: deomaliItems,
    };

    const rawInput = `Cheese corn omlete
Sarenya Amrit

Rose tea
Sarenya Amrit ashirbad

Egg Maggie
Sarenya Amrit

Plain Maggie
Kritesh jaanvee srujal rajalaxmi

Cheese Maggie
Vabya

Paneer tikka sandwhich
Vabya kritesh

Mix sause pasta
Siddha

Chicken burger
Siddha Ashirbaad

+ red sause pasta 300/-
Vabya ashirbad kritesh

Ginger tea 40/-
Amrit

Rose tea 50/-
Sarenya

you and vabya are same`;

    const ops = heuristicParseInstruction(rawInput, deomaliItems, deomaliParticipants);
    const preview = resolveOpsToPreview(ops, deomaliSnapshot);

    // Zero unresolved clarifications!
    expect(preview.filter((p) => p.status === 'clarify')).toHaveLength(0);

    // Alias rename You -> Vabya
    expect(preview.some((p) => p.action?.type === 'set_alias' && p.action.alias === 'Vabya')).toBe(true);

    // All 8 receipt items assigned
    const assignActions = preview.filter((p) => p.action?.type === 'assign');
    expect(assignActions).toHaveLength(8);

    // 3 off-receipt items added (+ red sause pasta 300, Ginger tea 40, Rose tea 50)
    const addItemActions = preview.filter((p) => p.action?.type === 'add_item');
    expect(addItemActions).toHaveLength(3);

    // Ashirbad & Ashirbaad deduplicated into one person (not 2)
    const addedPeople = preview
      .filter((p) => p.action?.type === 'add_person')
      .map((p) => (p.action as { name: string }).name);
    expect(addedPeople).not.toContain('Vabya'); // Vabya is "You"
    expect(addedPeople.filter((n) => n.toLowerCase().startsWith('ashir'))).toHaveLength(1);
  });

  it('parses slash-delimited lines, inline weights, everyone except, and off-receipt items with slash cleanly', () => {
    const receiptItems: Item[] = [
      { id: 'i1', session_id: 's1', receipt_id: 'r2', name: 'Packing Water Bottle', qty: 2, unit_price_paise: 2000, line_total_paise: 4000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i2', session_id: 's1', receipt_id: 'r2', name: 'Dragon Chicken', qty: 1, unit_price_paise: 32000, line_total_paise: 32000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i3', session_id: 's1', receipt_id: 'r2', name: 'Chicken Lazeez Kabab', qty: 1, unit_price_paise: 36000, line_total_paise: 36000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i4', session_id: 's1', receipt_id: 'r2', name: 'HOT & SOUR SOUP', qty: 1, unit_price_paise: 17560, line_total_paise: 17560, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i5', session_id: 's1', receipt_id: 'r2', name: 'Masala Kulcha', qty: 2, unit_price_paise: 8900, line_total_paise: 17800, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i6', session_id: 's1', receipt_id: 'r2', name: 'Garlic Butter Naan', qty: 8, unit_price_paise: 7000, line_total_paise: 56000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i7', session_id: 's1', receipt_id: 'r2', name: 'Banjara Chicken', qty: 1, unit_price_paise: 38000, line_total_paise: 38000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i8', session_id: 's1', receipt_id: 'r2', name: 'Lasagna', qty: 1, unit_price_paise: 35000, line_total_paise: 35000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i9', session_id: 's1', receipt_id: 'r2', name: 'Chicken Lotpot', qty: 1, unit_price_paise: 42900, line_total_paise: 42900, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i10', session_id: 's1', receipt_id: 'r2', name: 'Grilled Chicken', qty: 1, unit_price_paise: 42900, line_total_paise: 42900, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i11', session_id: 's1', receipt_id: 'r2', name: 'Fresh Lime Soda', qty: 1, unit_price_paise: 9000, line_total_paise: 9000, tags: [], tags_source: 'user', source: 'receipt' },
      { id: 'i12', session_id: 's1', receipt_id: 'r2', name: 'Rasmalai', qty: 3, unit_price_paise: 8000, line_total_paise: 24000, tags: [], tags_source: 'user', source: 'receipt' },
    ];

    const customSnapshot: SessionSnapshot = {
      ...snapshot,
      items: receiptItems,
      participants: [],
    };

    const rawInput = `Packing Water Bottle / all
Dragon Chicken / everyone except Rajalaxmi
Chicken Lazeez Kabab / Vabya Srujal Kritesh
hot and sour soup / rajalaxmi sarenya
Masala Kulcha / Rajalaxmi 1, Sarenya 0.5, Susovan 0.5
Garlic Butter Naan / Vabya 2, Kritesh 2, Srujal 1, Siddha 1, Susovan 1, Piyush 1
Banjara chicken / Vabya Siddha Piyush Srujal Kritesh Susovan
Lasagna / Rajalaxmi Sarenya vabya
Chicken Lotpot / Siddha
Grilled Chicken / Piyush Susovan
lime soda / Sarenya
Rasmalai / Rajalaxmi 1, Srujal 1, Piyush 1
+ Ice cream 150/- / Rajalaxmi Sarenya Kritesh`;

    const ops = heuristicParseInstruction(rawInput, receiptItems, []);
    const preview = resolveOpsToPreview(ops, customSnapshot);

    expect(preview.filter((p) => p.status === 'clarify')).toHaveLength(0);

    const addedPeople = preview
      .filter((p) => p.action?.type === 'add_person')
      .map((p) => (p.action as { name: string }).name);
    expect(addedPeople).toHaveLength(8);
    for (const dishWord of ['Hot', 'Sour', 'Soup', 'Banjara', 'Chicken', 'Lime', 'Soda', 'Ice', 'Cream']) {
      expect(addedPeople).not.toContain(dishWord);
    }

    const assignActions = preview
      .filter((p) => p.action?.type === 'assign')
      .map((p) => p.action as Extract<NonNullable<typeof p.action>, { type: 'assign' }>);
    expect(assignActions).toHaveLength(12);

    const water = assignActions.find((a) => a.itemName === 'Packing Water Bottle');
    expect(water?.participantNames).toHaveLength(8);

    const dragon = assignActions.find((a) => a.itemName === 'Dragon Chicken');
    expect(dragon?.participantNames).toHaveLength(7);
    expect(dragon?.participantNames).not.toContain('Rajalaxmi');

    const kulcha = assignActions.find((a) => a.itemName === 'Masala Kulcha');
    expect(kulcha?.participantNames).toEqual(['Rajalaxmi', 'Sarenya', 'Susovan']);
    expect(kulcha?.weights).toEqual([1, 0.5, 0.5]);

    const naan = assignActions.find((a) => a.itemName === 'Garlic Butter Naan');
    expect(naan?.participantNames).toEqual(['Vabya', 'Kritesh', 'Srujal', 'Siddha', 'Susovan', 'Piyush']);
    expect(naan?.weights).toEqual([2, 2, 1, 1, 1, 1]);

    const extraIceCream = preview.find((p) => p.action?.type === 'add_item')?.action;
    expect(extraIceCream?.type).toBe('add_item');
    if (extraIceCream?.type === 'add_item') {
      expect(extraIceCream.name).toBe('Ice cream');
      expect(extraIceCream.amountPaise).toBe(15000);
      expect(extraIceCream.participantNames).toEqual(['Rajalaxmi', 'Sarenya', 'Kritesh']);
    }
  });

  it('tryFastLocalParse short-circuits structured slash syntax without Gemini, and returns null on ambiguous text', () => {
    const fast = tryFastLocalParse(
      'Cheese Corn Omelette / Amrit Sarenya',
      snapshot
    );
    expect(fast).not.toBeNull();
    expect(fast?.mode).toBe('heuristic');
    expect(fast?.preview.some((p) => p.action?.type === 'assign')).toBe(true);

    const messy = tryFastLocalParse(
      'maybe give the spicy starter to whoever arrived late',
      snapshot
    );
    expect(messy).toBeNull();
  });
});

describe('Pre-order matcher', () => {
  it('normalizes food names and expands Indian abbreviations', () => {
    const n = normalizeFoodName('2 pnr tikka masala');
    expect(n.extractedQty).toBe(2);
    expect(n.norm).toBe('paneer tikka masala');
  });

  it('matches pre-orders to receipt items and reconciles quantities', () => {
    const poItems: Item[] = [
      { id: 'item1', session_id: 's1', receipt_id: 'r1', name: 'Paneer Tikka Masala', qty: 2, unit_price_paise: 32000, line_total_paise: 64000, tags: ['veg'], tags_source: 'ai', source: 'receipt' },
      { id: 'item2', session_id: 's1', receipt_id: 'r1', name: 'Masala Chai', qty: 3, unit_price_paise: 5000, line_total_paise: 15000, tags: ['beverage'], tags_source: 'ai', source: 'receipt' },
    ];
    const preorders: Preorder[] = [
      { id: 'po1', session_id: 's1', participant_id: 'p1', raw_text: '2 pnr tikka masala', name_norm: 'paneer tikka masala', qty: 2, shared_with: [], matched_item_id: null, match_confidence: null, match_status: 'pending' },
      { id: 'po2', session_id: 's1', participant_id: 'p2', raw_text: 'masala chai', name_norm: 'masala chai', qty: 1, shared_with: [], matched_item_id: null, match_confidence: null, match_status: 'pending' },
    ];
    const { matches, reconciliations } = matchPreordersDeterministic(preorders, poItems);
    expect(matches[0].status).toBe('auto');
    expect(matches[0].matchedItemId).toBe('item1');
    expect(matches[1].status).toBe('auto');
    expect(matches[1].matchedItemId).toBe('item2');
    expect(reconciliations.find((r) => r.itemId === 'item1')?.status).toBe('exact');
    expect(reconciliations.find((r) => r.itemId === 'item2')?.status).toBe('underclaimed');
    expect(reconciliations.find((r) => r.itemId === 'item2')?.unclaimedQty).toBe(2);
  });
});
