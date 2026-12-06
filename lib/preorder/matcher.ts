import { tokenSetSimilarity } from '@/lib/ai/resolver';
import type { Item, Preorder } from '@/lib/types';

const ABBREV_MAP: Record<string, string> = {
  pnr: 'paneer',
  chk: 'chicken',
  chkn: 'chicken',
  mtn: 'mutton',
  veg: 'vegetable',
  mas: 'masala',
  bttr: 'butter',
  grlc: 'garlic',
  omlt: 'omelette',
  omlet: 'omelette',
  frd: 'fried',
  biry: 'biryani',
  kf: 'kingfisher',
  mrg: 'margherita',
  magi: 'maggi',
  coke: 'coca cola coke',
};

const QTY_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  half: 0.5,
};

export function normalizeFoodName(raw: string): {
  norm: string;
  extractedQty: number | null;
  priceHintPaise: number | null;
} {
  let s = raw.toLowerCase().trim();

  // Extract optional price hint like "@ 240" or "rs 240" or "₹240"
  let priceHintPaise: number | null = null;
  const priceMatch = s.match(/(?:@|₹|rs\.?)\s*(\d+(?:\.\d+)?)/i);
  if (priceMatch) {
    priceHintPaise = Math.round(Number(priceMatch[1]) * 100);
    s = s.replace(priceMatch[0], ' ');
  }

  // Extract leading qty like "2 paneer tikka" or "2x paneer" or "half pizza"
  let extractedQty: number | null = null;
  const numQty = s.match(/^(\d+(?:\.\d+)?)\s*x?\s+(.+)$/);
  if (numQty) {
    extractedQty = Number(numQty[1]);
    s = numQty[2];
  } else {
    const firstWord = s.split(/\s+/)[0];
    if (firstWord && QTY_WORDS[firstWord] != null) {
      extractedQty = QTY_WORDS[firstWord];
      s = s.slice(firstWord.length).trim();
    }
  }

  // Strip filler phrases
  s = s
    .replace(/\b(half of|share of|with|for|plate|plates|pcs|pc)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const expanded = s
    .split(' ')
    .filter(Boolean)
    .map((tok) => ABBREV_MAP[tok] ?? tok)
    .join(' ');

  return { norm: expanded, extractedQty, priceHintPaise };
}

function looksLikeDrink(text: string): boolean {
  return /\b(chai|tea|coffee|coke|pepsi|sprite|beer|pint|kingfisher|mojito|soda|juice|lassi|shake|water|wine|whisky|gin|cocktail|mocktail)\b/i.test(
    text
  );
}

export interface PreorderMatchResult {
  preorderId: string;
  matchedItemId: string | null;
  confidence: number;
  status: 'auto' | 'suggested' | 'unmatched';
  candidates: Array<{ itemId: string; name: string; score: number }>;
}

export interface ItemReconciliation {
  itemId: string;
  name: string;
  receiptQty: number;
  preorderedQty: number;
  status: 'exact' | 'underclaimed' | 'overclaimed' | 'unclaimed';
  unclaimedQty: number;
}

export function matchPreordersDeterministic(
  preorders: Preorder[],
  items: Item[]
): {
  matches: PreorderMatchResult[];
  reconciliations: ItemReconciliation[];
} {
  const matches: PreorderMatchResult[] = [];

  for (const po of preorders) {
    const parsed = normalizeFoodName(po.raw_text);
    const poDrink = looksLikeDrink(parsed.norm);
    const priceHint = po.price_hint_paise ?? parsed.priceHintPaise;

    const scored = items
      .map((item) => {
        const itemNorm = normalizeFoodName(item.name).norm;
        let score = tokenSetSimilarity(parsed.norm, itemNorm);

        // Tag agreement bonus (drinks)
        const itemIsDrink =
          item.tags.includes('alcohol') ||
          item.tags.includes('beverage') ||
          looksLikeDrink(item.name);
        if (poDrink && itemIsDrink) {
          score = Math.min(1, score + 0.08);
        }

        // Price hint bonus
        if (
          priceHint != null &&
          Math.abs(priceHint - item.unit_price_paise) <= 1500
        ) {
          score = Math.min(1, score + 0.12);
        }

        return { itemId: item.id, name: item.name, score };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (!best || best.score < 0.5) {
      matches.push({
        preorderId: po.id,
        matchedItemId: null,
        confidence: best ? Number(best.score.toFixed(2)) : 0,
        status: 'unmatched',
        candidates: scored.slice(0, 3),
      });
    } else if (best.score >= 0.85) {
      matches.push({
        preorderId: po.id,
        matchedItemId: best.itemId,
        confidence: Number(best.score.toFixed(2)),
        status: 'auto',
        candidates: scored.slice(0, 3),
      });
    } else {
      matches.push({
        preorderId: po.id,
        matchedItemId: best.itemId,
        confidence: Number(best.score.toFixed(2)),
        status: 'suggested',
        candidates: scored.slice(0, 3),
      });
    }
  }

  const reconciliations = reconcileQuantities(preorders, matches, items);
  return { matches, reconciliations };
}

export function reconcileQuantities(
  preorders: Preorder[],
  matches: PreorderMatchResult[],
  items: Item[]
): ItemReconciliation[] {
  const qtyByItem = new Map<string, number>();
  const matchMap = new Map(matches.map((m) => [m.preorderId, m]));

  for (const po of preorders) {
    const m = matchMap.get(po.id);
    const targetItemId = po.matched_item_id || m?.matchedItemId;
    const status = po.match_status !== 'pending' ? po.match_status : m?.status;
    if (
      targetItemId &&
      (status === 'auto' || status === 'confirmed' || status === 'suggested')
    ) {
      qtyByItem.set(targetItemId, (qtyByItem.get(targetItemId) ?? 0) + po.qty);
    }
  }

  return items.map((item) => {
    const preorderedQty = qtyByItem.get(item.id) ?? 0;
    const diff = item.qty - preorderedQty;
    let status: ItemReconciliation['status'] = 'exact';
    if (preorderedQty === 0) status = 'unclaimed';
    else if (diff > 0.01) status = 'underclaimed';
    else if (diff < -0.01) status = 'overclaimed';

    return {
      itemId: item.id,
      name: item.name,
      receiptQty: item.qty,
      preorderedQty,
      status,
      unclaimedQty: Math.max(0, Number(diff.toFixed(2))),
    };
  });
}
