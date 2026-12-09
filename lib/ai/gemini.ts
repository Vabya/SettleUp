import { GoogleGenAI, Type } from '@google/genai';
import {
  fuzzyMatchItem,
  resolveOpsToPreview,
  tokenSetSimilarity,
  wordSimilarity,
  type PreviewEntry,
} from './resolver';
import {
  ParseOpsResponseSchema,
  PreorderMatchLLMSchema,
  ReceiptExtractionSchema,
  type Op,
  type ReceiptExtraction,
} from './schemas';
import type { Item, Participant, Preorder, Rule, SessionSnapshot } from '@/lib/types';

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

function getClient(): GoogleGenAI {
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
}

function getModelName(): string {
  return process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
}

const RECEIPT_SYSTEM_PROMPT = `You are a precision receipt transcription engine for Indian and international restaurant/grocery bills.
Rules:
1. Receipts may be upside-down, rotated 90°/180°, crumpled, or thermal-faded — read carefully in whatever orientation is needed.
2. If the same paper contains BOTH a "CASH BILL" and a "DUPLICATE BILL" (merchant/customer copy), extract the bill ONLY ONCE — never double-count duplicate sections.
3. Transcribe item names, quantities, unit prices, and line totals EXACTLY as printed.
4. Use null for any illegible digit — NEVER guess or hallucinate numbers.
5. Keep CGST and SGST as separate charge lines with kind="tax" (e.g. label "CGST 2.5%", "SGST 2.5%").
6. Discounts must have NEGATIVE amounts (kind="discount", amount < 0).
7. Ignore payment-method lines (UPI, Visa, Paid, Balance Due, Change).
8. For tags: "alcohol" and "beverage" should be applied reliably when clear. "veg"/"non_veg" only when obvious from dish name (e.g. "Paneer Tikka" -> "veg", "Chicken Biryani" -> "non_veg"). Also "starter", "main", "dessert" when clear.
9. If multiple images are provided, they are consecutive pages of the SAME bill — combine them into one unified list without duplicating overlapping boundary lines.`;

export async function extractReceiptFromImages(
  images: Array<{ mimeType: string; base64: string }>
): Promise<{ extraction: ReceiptExtraction; mode: 'gemini' | 'mock' }> {
  if (!isGeminiConfigured()) {
    return {
      mode: 'mock',
      extraction: {
        merchant: 'Odisha Spice Kitchen (Sample)',
        items: [
          {
            name: 'Cheese Corn Omelette',
            qty: 1,
            unit_price: 180,
            line_total: 180,
            tags: ['non_veg', 'starter'],
          },
          {
            name: 'Paneer Tikka Masala',
            qty: 1,
            unit_price: 320,
            line_total: 320,
            tags: ['veg', 'main'],
          },
          {
            name: 'Butter Garlic Naan',
            qty: 4,
            unit_price: 60,
            line_total: 240,
            tags: ['veg', 'main'],
          },
          {
            name: 'Kingfisher Ultra Pint',
            qty: 2,
            unit_price: 220,
            line_total: 440,
            tags: ['alcohol', 'beverage'],
          },
          {
            name: 'Masala Chai',
            qty: 2,
            unit_price: 50,
            line_total: 100,
            tags: ['beverage'],
          },
        ],
        charges: [
          { kind: 'tax', label: 'CGST 2.5%', amount: 32 },
          { kind: 'tax', label: 'SGST 2.5%', amount: 32 },
          { kind: 'service', label: 'Service Charge 5%', amount: 64 },
        ],
        subtotal_printed: 1280,
        grand_total_printed: 1408,
        confidence_notes: [
          'Demo mode: GEMINI_API_KEY not set — loaded sample restaurant bill.',
        ],
      },
    };
  }

  const ai = getClient();
  const model = getModelName();

  const parts = [
    ...images.map((img, idx) => ({
      inlineData: { mimeType: img.mimeType, data: img.base64 },
    })),
    {
      text:
        images.length > 1
          ? `These ${images.length} images are pages of ONE single receipt. Extract all line items, charges, subtotal, and grand total into JSON.`
          : 'Extract all line items, charges, subtotal, and grand total from this receipt into JSON.',
    },
  ];

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      merchant: { type: Type.STRING, nullable: true },
      items: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            name: { type: Type.STRING },
            qty: { type: Type.NUMBER },
            unit_price: { type: Type.NUMBER, nullable: true },
            line_total: { type: Type.NUMBER, nullable: true },
            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['name', 'qty', 'unit_price', 'line_total', 'tags'],
        },
      },
      charges: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            kind: {
              type: Type.STRING,
              enum: ['tax', 'service', 'tip', 'delivery', 'discount', 'roundoff'],
            },
            label: { type: Type.STRING },
            amount: { type: Type.NUMBER },
          },
          required: ['kind', 'label', 'amount'],
        },
      },
      subtotal_printed: { type: Type.NUMBER, nullable: true },
      grand_total_printed: { type: Type.NUMBER, nullable: true },
      confidence_notes: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['items', 'charges', 'confidence_notes'],
  };

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: parts,
        config: {
          systemInstruction: RECEIPT_SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          responseSchema,
          temperature: 0.1,
        },
      });

      const text = response.text ?? '';
      const parsed = JSON.parse(text);
      const validated = ReceiptExtractionSchema.parse(parsed);
      return { extraction: validated, mode: 'gemini' };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(
    `Receipt extraction failed after retry: ${lastError instanceof Error ? lastError.message : String(lastError)}`
  );
}

const INSTRUCT_SYSTEM_PROMPT = `You translate natural-language bill-splitting instructions into structured operations (Op[]).
NEVER compute totals or arithmetic. Only emit operations grounded in the provided items, participants, and rules.
Available ops:
- assign: { op: "assign", item: "<item id or exact name>", people: ["<person id or name>"], weights?: [number] }
- assign_all: { op: "assign_all", item: "<item id or exact name>" }
- assign_except: { op: "assign_except", item: "<item id or exact name>", excluded: ["<person id or name>"] }  // use for "everyone except X"
- assign_rest: { op: "assign_rest", people: "all" | ["<person>"] }  // use for "rest split among all"
- add_item: { op: "add_item", name: string, amount: number (in rupees), people: "all" | string[], weights?: number[], tags?: string[] }
- add_charge: { op: "add_charge", kind: "tax"|"service"|"tip"|"delivery"|"discount"|"roundoff", label?: string, amount: number (rupees, negative for discount) }
- unassign: { op: "unassign", item: string, people: string[] }
- set_mode: { op: "set_mode", target: "tax"|"tip"|"discount", mode: "proportional"|"equal" }
- add_person: { op: "add_person", name: string }
- set_alias: { op: "set_alias", target: string, alias: string }  // e.g. "you and vabya are same" -> target "You", alias "Vabya"
- set_tag: { op: "set_tag", person: string, tag: string, value: boolean }  // e.g. "Amit doesn't drink" -> tag "non_drinker", value true
- exclude: { op: "exclude", who: string[] | { tag: string }, scope: "all" | { tag: string } | { item: string } }
- treat: { op: "treat", beneficiaries: string[] | "all", coverers: string[] | "everyone_else", scope: "all" | { tag: string } | { item: string }, split?: "equal" | "proportional" }
- ambiguous: { op: "ambiguous", question: string, options: string[] }  // use when unclear

Guidelines:
- Prefer exact IDs from the provided context when unambiguous.
- Users often write "Item / Person1 Person2", "Item / Person1 1, Person2 0.5", "Item / everyone except Name", or "+ Extra 150/- / Name1 Name2". Always split on "/" (while preserving "/-" in prices and "1/2" in fractions).
- Users may also write two-line blocks: an item name on one line and space-separated people names on the next line.
- Handle minor spelling variants (e.g. "maggie" -> "MAGGI", "ashirbad" / "Ashirbaad" -> same person).
- If a user says "non-drinkers skip alcohol", emit exclude { who: { tag: "non_drinker" }, scope: { tag: "alcohol" } }.
- If a user says "Amit and Riya don't drink", emit set_tag for each with tag="non_drinker", value=true AND an exclude rule if none exists yet.
- If a user says "Riya's birthday, rest split her share", emit treat { beneficiaries: ["<Riya id>"], coverers: "everyone_else", scope: "all", split: "equal" }.
- If a user says "Amrit had 2 of the 3 momos and Sarenya had 1" or "Rajalaxmi 1, Sarenya 0.5, Susovan 0.5", emit assign with exact weights.`;

function normalizeGeminiPayload(raw: unknown): { ops: unknown[] } {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { ops?: unknown[] }).ops)
      ? (raw as { ops: unknown[] }).ops
      : [];

  const normalized = arr
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => {
      const copy: Record<string, unknown> = { ...entry };

      if (typeof copy.amount === 'string') {
        const num = Number(copy.amount.replace(/[^0-9.-]/g, ''));
        if (Number.isFinite(num)) copy.amount = num;
      }

      if (copy.op === 'assign' && copy.people === 'all' && typeof copy.item === 'string') {
        return { op: 'assign_all', item: copy.item };
      }

      if (typeof copy.people === 'string' && copy.people !== 'all') {
        copy.people = copy.people
          .split(/[,&]+|\band\b/i)
          .map((s) => s.trim())
          .filter(Boolean);
      }

      if (typeof copy.excluded === 'string') {
        copy.excluded = copy.excluded
          .split(/[,&]+|\band\b/i)
          .map((s) => s.trim())
          .filter(Boolean);
      }

      if (Array.isArray(copy.weights)) {
        const nums = copy.weights.map((w) => Number(w)).filter((n) => Number.isFinite(n) && n > 0);
        if (Array.isArray(copy.people) && nums.length === copy.people.length) {
          copy.weights = nums;
        } else {
          delete copy.weights;
        }
      }

      return copy;
    });

  return { ops: normalized };
}

/**
 * Runs the zero-cost deterministic heuristic parser + resolver first.
 * Returns immediately only when every clause is cleanly understood and ready,
 * avoiding a Gemini API call for structured pastes.
 */
export function tryFastLocalParse(
  instruction: string,
  snapshot: SessionSnapshot
): { ops: Op[]; preview: PreviewEntry[]; mode: 'heuristic' } | null {
  const ops = heuristicParseInstruction(
    instruction,
    snapshot.items,
    snapshot.participants
  );
  if (ops.length === 0 || ops.some((o) => o.op === 'ambiguous')) {
    return null;
  }
  const preview = resolveOpsToPreview(ops, snapshot, instruction);
  if (preview.length === 0 || preview.some((p) => p.status !== 'ready')) {
    return null;
  }
  return { ops, preview, mode: 'heuristic' };
}

export async function parseInstructionToOps(input: {
  instruction: string;
  items: Item[];
  participants: Participant[];
  rules: Rule[];
}): Promise<{ ops: Op[]; mode: 'gemini' | 'heuristic' }> {
  if (!isGeminiConfigured()) {
    return {
      ops: heuristicParseInstruction(
        input.instruction,
        input.items,
        input.participants
      ),
      mode: 'heuristic',
    };
  }

  const ai = getClient();
  const model = getModelName();

  const contextPayload = {
    items: input.items.map((i) => ({
      id: i.id,
      name: i.name,
      qty: i.qty,
      amount_rupees: i.line_total_paise / 100,
      tags: i.tags,
    })),
    participants: input.participants.map((p) => ({
      id: p.id,
      name: p.name,
      aliases: p.aliases,
      tags: p.tags,
    })),
    active_rules: input.rules
      .filter((r) => r.active)
      .map((r) => ({ kind: r.kind, definition: r.definition, source: r.source_text })),
    instruction: input.instruction,
  };

  try {
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          text: `Context:\n${JSON.stringify(contextPayload, null, 2)}\n\nReturn JSON object { "ops": [...] }.`,
        },
      ],
      config: {
        systemInstruction: INSTRUCT_SYSTEM_PROMPT,
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    });

    const parsed = JSON.parse(response.text ?? '{}');
    const normalized = normalizeGeminiPayload(parsed);
    const validated = ParseOpsResponseSchema.parse(normalized);
    return { ops: validated.ops, mode: 'gemini' };
  } catch (err) {
    console.warn('[parseInstructionToOps] Gemini fallback to heuristic:', err instanceof Error ? err.message : err);
    // Graceful fallback to deterministic heuristic parser
    return {
      ops: heuristicParseInstruction(
        input.instruction,
        input.items,
        input.participants
      ),
      mode: 'heuristic',
    };
  }
}

/**
 * Deterministic fallback parser for natural-language & pasted bill-split blocks.
 * Supports multi-line `Item\nPeople` blocks, `+ item 300/-`, inline clauses, rules, treats, and aliases.
 */
export function heuristicParseInstruction(
  instruction: string,
  items: Item[],
  participants: Participant[]
): Op[] {
  const ops: Op[] = [];
  const discoveredNames: string[] = participants.map((p) => p.name);

  function canonicalizeName(raw: string): string {
    const clean = raw.trim();
    if (!clean) return clean;
    const lower = clean.toLowerCase();
    for (const existing of discoveredNames) {
      if (
        existing.toLowerCase() === lower ||
        wordSimilarity(existing.toLowerCase(), lower) >= 0.85
      ) {
        return existing;
      }
    }
    const titled = clean.charAt(0).toUpperCase() + clean.slice(1);
    discoveredNames.push(titled);
    return titled;
  }

  function parseOffReceiptLine(line: string): { name: string; amount: number } | null {
    const trimmed = line.trim();
    const hasPlus = /^\+\s*/.test(trimmed);
    const body = trimmed.replace(/^\+\s*/, '').trim();
    const priceMatch = body.match(
      /^(.+?)\s+(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)\s*(?:\/-|rs\.?)?$/i
    );
    if (priceMatch && (hasPlus || /\/-|₹|rs/i.test(trimmed))) {
      return {
        name: priceMatch[1].trim(),
        amount: Number(priceMatch[2]),
      };
    }
    if (hasPlus) {
      const numMatch = body.match(/^(.+?)\s+(\d+(?:\.\d+)?)$/);
      if (numMatch) {
        return { name: numMatch[1].trim(), amount: Number(numMatch[2]) };
      }
    }
    return null;
  }

  const SPLIT_SEP_REGEX = /(?<!\d)\/(?!-|\d)|->|:/;

  function isDirectiveLine(line: string): boolean {
    const lower = line.toLowerCase();
    return (
      SPLIT_SEP_REGEX.test(line) ||
      /^\s*\+/.test(line) ||
      /\/-/.test(line) ||
      /(rest|remaining|unassigned).*(all|everyone)/.test(lower) ||
      /\b(tax|gst|tip|service|discount)\b.*\b(equal|equally|proportional|proportionally)\b/.test(lower) ||
      /(don'?t drink|doesn'?t drink|non[- ]?drinker|vegetarian|veg only)/.test(lower) ||
      /\b(are same|are the same|is same|same person)\b/.test(lower) ||
      /(is free|birthday|cover |treating|on me)/.test(lower)
    );
  }

  function parseWeightToken(tok: string): number | null {
    const frac = tok.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
    if (frac) {
      const den = Number(frac[2]);
      return den > 0 ? Number(frac[1]) / den : null;
    }
    if (/^\d+(?:\.\d+)?$/.test(tok)) {
      const num = Number(tok);
      return num > 0 ? num : null;
    }
    return null;
  }

  function parsePeopleAndWeights(line: string): {
    people: string[];
    weights?: number[];
  } {
    const trimmed = line.trim();
    if (!trimmed) return { people: [] };

    // Check if inline weights exist (e.g. "Rajalaxmi 1, Sarenya 0.5, Susovan 0.5")
    const hasWeights = /\b\d+(?:\.\d+)?(?:\/\d+)?\b/.test(trimmed);
    if (hasWeights) {
      const tokens = trimmed
        .replace(/[,&]+/g, ' ')
        .replace(/\band\b/gi, ' ')
        .split(/\s+/)
        .filter(Boolean);

      const pairs: Array<{ name: string; weight: number }> = [];
      let pendingName: string[] = [];

      for (const tok of tokens) {
        const w = parseWeightToken(tok);
        if (w !== null) {
          if (pendingName.length > 0) {
            pairs.push({
              name: canonicalizeName(pendingName.join(' ')),
              weight: w,
            });
            pendingName = [];
          }
        } else if (/^[a-zA-Z]+$/.test(tok) && tok.length >= 2) {
          // If another name token arrives before a weight, flush previous with weight 1
          if (pendingName.length > 0) {
            pairs.push({
              name: canonicalizeName(pendingName.join(' ')),
              weight: 1,
            });
          }
          pendingName = [tok];
        }
      }
      if (pendingName.length > 0) {
        pairs.push({
          name: canonicalizeName(pendingName.join(' ')),
          weight: 1,
        });
      }

      if (pairs.length > 0) {
        // Merge duplicate names if any
        const merged = new Map<string, number>();
        for (const pair of pairs) {
          merged.set(pair.name, (merged.get(pair.name) ?? 0) + pair.weight);
        }
        return {
          people: Array.from(merged.keys()),
          weights: Array.from(merged.values()),
        };
      }
    }

    const known = findMentionedPeople(trimmed, participants);
    let remaining = trimmed;
    for (const k of known) {
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      remaining = remaining.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
    }
    const extraTokens = remaining
      .split(/[\s,&]+|\band\b/i)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && /^[a-zA-Z]+$/.test(t));

    const combined = [...known, ...extraTokens].map(canonicalizeName);
    return { people: Array.from(new Set(combined)) };
  }

  function parsePeopleList(line: string): string[] {
    return parsePeopleAndWeights(line).people;
  }

  // Split by newlines, keeping single clauses cleanly
  const rawLines = instruction
    .split(/\r?\n|(?<=[.;])\s+/)
    .map((l) => l.replace(/[.;]+$/, '').trim())
    .filter(Boolean);

  for (let i = 0; i < rawLines.length; i++) {
    const clause = rawLines[i];
    const lower = clause.toLowerCase();

    // 0. Alias declaration: "you and vabya are same" / "Ash and Ashirbad are the same" / "X = Y"
    const aliasMatch =
      clause.match(/^(.+?)\s+(?:and|&)\s+(.+?)\s+are\s+(?:the\s+)?same(?:\s+person)?$/i) ||
      clause.match(/^(.+?)\s*=\s*(.+?)$/);
    if (aliasMatch) {
      ops.push({
        op: 'set_alias',
        target: aliasMatch[1].trim(),
        alias: aliasMatch[2].trim(),
      });
      continue;
    }

    // 1. "rest split among all" / "remaining split among everyone"
    if (/(rest|remaining|unassigned).*(all|everyone)/.test(lower)) {
      ops.push({ op: 'assign_rest', people: 'all' });
      continue;
    }

    // 2. Tax / tip / discount mode
    const modeMatch = lower.match(
      /\b(tax|gst|tip|service|discount)\b.*\b(equal|equally|proportional|proportionally)\b/
    );
    if (modeMatch) {
      const target =
        modeMatch[1] === 'gst'
          ? 'tax'
          : modeMatch[1] === 'service'
            ? 'tip'
            : (modeMatch[1] as 'tax' | 'tip' | 'discount');
      const mode = modeMatch[2].startsWith('equal') ? 'equal' : 'proportional';
      ops.push({ op: 'set_mode', target, mode });
      continue;
    }

    // 3. "X and Y don't drink" / "X is vegetarian"
    if (/(don'?t drink|doesn'?t drink|non[- ]?drinker)/.test(lower)) {
      const mentioned = findMentionedPeople(clause, participants);
      for (const p of mentioned) {
        ops.push({ op: 'set_tag', person: p, tag: 'non_drinker', value: true });
      }
      ops.push({
        op: 'exclude',
        who: { tag: 'non_drinker' },
        scope: { tag: 'alcohol' },
      });
      continue;
    }

    if (/(vegetarian|veg only|doesn'?t eat non[- ]?veg)/.test(lower)) {
      const mentioned = findMentionedPeople(clause, participants);
      for (const p of mentioned) {
        ops.push({ op: 'set_tag', person: p, tag: 'vegetarian', value: true });
      }
      ops.push({
        op: 'exclude',
        who: { tag: 'vegetarian' },
        scope: { tag: 'non_veg' },
      });
      continue;
    }

    // 4. Exclude rule: "non-drinkers skip beer" / "Amit doesn't share dessert"
    if (/(skip|exclude|no |doesn'?t share|without )/.test(lower)) {
      const matchedItem = findMentionedItem(clause, items);
      const people = findMentionedPeople(clause, participants);
      if (matchedItem && people.length > 0) {
        ops.push({
          op: 'exclude',
          who: people,
          scope: { item: matchedItem.id },
        });
        continue;
      }
    }

    // 5. Treat mode: "Riya is free" / "birthday person is free" / "cover Rahul and Meera"
    if (/(is free|birthday|cover |treating|on me)/.test(lower)) {
      const people = findMentionedPeople(clause, participants);
      const scope = /drinks|alcohol|beer/.test(lower)
        ? ({ tag: 'alcohol' } as const)
        : /beverage|chai|coffee/.test(lower)
          ? ({ tag: 'beverage' } as const)
          : ('all' as const);

      if (/everyone'?s drinks|all drinks/.test(lower) && people.length >= 1) {
        ops.push({
          op: 'treat',
          beneficiaries: 'all',
          coverers: [people[0]],
          scope: { tag: 'alcohol' },
          split: 'equal',
        });
        continue;
      }
      if (people.length >= 1) {
        ops.push({
          op: 'treat',
          beneficiaries: people,
          coverers: 'everyone_else',
          scope,
          split: 'equal',
        });
        continue;
      }
    }

    // 6. Add off-receipt item (inline: "add <name> <amount> for <people>")
    const addMatch = clause.match(
      /^add\s+(.+?)\s+(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)\s+(?:for|to|->)\s+(.+)$/i
    );
    if (addMatch) {
      const name = addMatch[1].trim();
      const amount = Number(addMatch[2]);
      const targetStr = addMatch[3].trim();
      const people = /\b(all|everyone)\b/i.test(targetStr)
        ? ('all' as const)
        : parsePeopleList(targetStr);
      ops.push({ op: 'add_item', name, amount, people });
      continue;
    }

    // 7. Strict inline separator: "<item> / <people>" or "<item> -> <people>" or "<item> : <people>"
    // Runs BEFORE two-line check so lines with "/" are never swallowed by previous items!
    const sepMatch = clause.match(SPLIT_SEP_REGEX);
    if (sepMatch && sepMatch.index !== undefined) {
      const left = clause.slice(0, sepMatch.index).trim();
      const right = clause.slice(sepMatch.index + sepMatch[0].length).trim();

      if (left && right) {
        const leftOffReceipt = parseOffReceiptLine(left);

        // "everyone except Name1, Name2"
        const exceptMatch = right.match(/^(?:everyone|all)\s+except\s+(.+)$/i);
        if (exceptMatch) {
          const excluded = parsePeopleList(exceptMatch[1]);
          if (excluded.length > 0) {
            ops.push({ op: 'assign_except', item: left, excluded });
            continue;
          }
        }

        if (/^(?:all|everyone)$/i.test(right)) {
          if (leftOffReceipt) {
            ops.push({
              op: 'add_item',
              name: leftOffReceipt.name,
              amount: leftOffReceipt.amount,
              people: 'all',
            });
          } else {
            ops.push({ op: 'assign_all', item: left });
          }
          continue;
        }

        const { people, weights } = parsePeopleAndWeights(right);
        if (leftOffReceipt) {
          ops.push({
            op: 'add_item',
            name: leftOffReceipt.name,
            amount: leftOffReceipt.amount,
            people,
            ...(weights ? { weights } : {}),
          });
          continue;
        }
        if (people.length > 0) {
          ops.push({
            op: 'assign',
            item: left,
            people,
            ...(weights ? { weights } : {}),
          });
          continue;
        }
      }
    }

    // 8. Off-receipt item on current line + people on next line (e.g. "+ red sause pasta 300/-\nVabya ashirbad kritesh")
    const offReceipt = parseOffReceiptLine(clause);
    if (offReceipt) {
      const nextLine = rawLines[i + 1];
      if (
        nextLine &&
        !parseOffReceiptLine(nextLine) &&
        !isDirectiveLine(nextLine) &&
        !fuzzyMatchItem(nextLine, items).exact
      ) {
        const isAll = /^(?:all|everyone)$/i.test(nextLine.trim());
        const parsedNext = isAll ? null : parsePeopleAndWeights(nextLine);
        ops.push({
          op: 'add_item',
          name: offReceipt.name,
          amount: offReceipt.amount,
          people: isAll ? 'all' : (parsedNext?.people ?? []),
          ...(parsedNext?.weights ? { weights: parsedNext.weights } : {}),
        });
        i += 1; // consume people line
        continue;
      }
      ops.push({
        op: 'add_item',
        name: offReceipt.name,
        amount: offReceipt.amount,
        people: [],
      });
      continue;
    }

    // 9. Two-line block: line i is an item, line i+1 is people (guarded against swallowing "/", "+", "/-", directives, or other items)
    const itemFuzzy = fuzzyMatchItem(clause, items);
    const nextLine = rawLines[i + 1];
    const nextLineIsOffReceipt = nextLine ? Boolean(parseOffReceiptLine(nextLine)) : false;
    const nextLineIsDirective = nextLine ? isDirectiveLine(nextLine) : false;
    const nextLineItemMatch = nextLine ? fuzzyMatchItem(nextLine, items) : null;

    if (
      nextLine &&
      !nextLineIsOffReceipt &&
      !nextLineIsDirective &&
      (!nextLineItemMatch?.exact ||
        (itemFuzzy.exact &&
          tokenSetSimilarity(clause, itemFuzzy.exact.name) >
            tokenSetSimilarity(nextLine, nextLineItemMatch.exact.name)))
    ) {
      if (/^(?:all|everyone)$/i.test(nextLine.trim())) {
        ops.push({
          op: 'assign_all',
          item: itemFuzzy.exact ? itemFuzzy.exact.id : clause,
        });
        i += 1;
        continue;
      }
      const { people, weights } = parsePeopleAndWeights(nextLine);
      if (people.length > 0 && (itemFuzzy.exact || itemFuzzy.candidates.length > 0)) {
        ops.push({
          op: 'assign',
          item: itemFuzzy.exact ? itemFuzzy.exact.id : clause,
          people,
          ...(weights ? { weights } : {}),
        });
        i += 1;
        continue;
      }
    }

    // 10. Add person: "add person Kritesh" / "add Kritesh"
    const addPersonMatch = clause.match(/^add\s+(?:person\s+)?([a-zA-Z][a-zA-Z\s]{1,25})$/i);
    if (addPersonMatch && !itemFuzzy.exact) {
      ops.push({ op: 'add_person', name: canonicalizeName(addPersonMatch[1]) });
      continue;
    }

    // 11. Single-line natural sentence: "Amrit and Sarenya had Cheese Corn Omelette"
    const matchedItem = findMentionedItem(clause, items);
    const mentionedPeople = findMentionedPeople(clause, participants);
    if (matchedItem && /\b(all|everyone|shared by all)\b/i.test(lower)) {
      ops.push({ op: 'assign_all', item: matchedItem.id });
      continue;
    }
    if (matchedItem && mentionedPeople.length > 0) {
      const weightMatches = Array.from(clause.matchAll(/\b(\d+)\b/g)).map((m) =>
        Number(m[1])
      );
      if (mentionedPeople.length === 2 && weightMatches.length >= 2) {
        ops.push({
          op: 'assign',
          item: matchedItem.id,
          people: mentionedPeople,
          weights: [weightMatches[0], weightMatches[1]],
        });
      } else {
        ops.push({
          op: 'assign',
          item: matchedItem.id,
          people: mentionedPeople,
        });
      }
      continue;
    }

    ops.push({
      op: 'ambiguous',
      question: `Could not clearly understand: "${clause}". Please specify item and people.`,
      options: [],
    });
  }

  return ops;
}

function findMentionedPeople(text: string, participants: Participant[]): string[] {
  const lower = text.toLowerCase();
  const matched: string[] = [];
  for (const p of participants) {
    const names = [p.name, ...p.aliases];
    for (const n of names) {
      const escaped = n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
        matched.push(p.name);
        break;
      }
    }
  }
  return matched;
}

function findMentionedItem(text: string, items: Item[]): Item | null {
  const lower = text.toLowerCase();
  let best: { item: Item; score: number } | null = null;
  for (const it of items) {
    const nameLower = it.name.toLowerCase();
    if (lower.includes(nameLower)) {
      if (!best || nameLower.length > best.score) {
        best = { item: it, score: 1 + nameLower.length * 0.01 };
      }
    }
  }
  if (best) return best.item;

  for (const it of items) {
    const sim = tokenSetSimilarity(text, it.name);
    if (sim >= 0.55 && (!best || sim > best.score)) {
      best = { item: it, score: sim };
    }
  }
  return best?.item ?? null;
}

export async function matchLeftoverPreordersWithGemini(
  unmatchedPreorders: Preorder[],
  unmatchedItems: Item[]
): Promise<Array<{ preorder_id: string; item_id: string; confidence: number }>> {
  if (!isGeminiConfigured() || unmatchedPreorders.length === 0 || unmatchedItems.length === 0) {
    return [];
  }

  const ai = getClient();
  const model = getModelName();

  try {
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          text: JSON.stringify({
            preorders: unmatchedPreorders.map((p) => ({
              id: p.id,
              raw_text: p.raw_text,
              qty: p.qty,
            })),
            receipt_items: unmatchedItems.map((i) => ({
              id: i.id,
              name: i.name,
              qty: i.qty,
              tags: i.tags,
            })),
          }),
        },
      ],
      config: {
        systemInstruction:
          'Match customer pre-order notes (often abbreviated or with typos) to receipt items. Return ONLY confident matches as { "matches": [{ "preorder_id", "item_id", "confidence" }] } using exact IDs.',
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    });
    const parsed = JSON.parse(response.text ?? '{}');
    const validated = PreorderMatchLLMSchema.parse(parsed);
    const validPreorderIds = new Set(unmatchedPreorders.map((p) => p.id));
    const validItemIds = new Set(unmatchedItems.map((i) => i.id));
    return validated.matches.filter(
      (m) => validPreorderIds.has(m.preorder_id) && validItemIds.has(m.item_id)
    );
  } catch {
    return [];
  }
}
