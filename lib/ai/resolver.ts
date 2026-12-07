import { formatPaise, rupeesToPaise } from '@/lib/split/allocate';
import type { Op } from './schemas';
import type {
  ChargeMode,
  ExcludeRuleDef,
  Item,
  Participant,
  RuleScope,
  SessionSnapshot,
  TreatRuleDef,
} from '@/lib/types';

export function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1]
          ? prev
          : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

export function wordSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  // Prefix match for truncated thermal receipt words (e.g. "magg" vs "maggie", "tikk" vs "tikka")
  if (
    Math.min(a.length, b.length) >= 4 &&
    (a.startsWith(b) || b.startsWith(a))
  ) {
    return 0.88;
  }
  const dist = levenshtein(a, b);
  const sim = 1 - dist / maxLen;
  return sim >= 0.72 ? sim : 0;
}

/**
 * Fuzzy token-set + edit-distance similarity in [0, 1].
 */
export function tokenSetSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  // Handle "plain X" matching bare "X" (e.g. "plain maggie" -> "maggi")
  // and ignore connector "and" (e.g. "hot and sour soup" -> "HOT & SOUR SOUP")
  const taRaw = na.split(' ').filter(Boolean);
  const tbRaw = nb.split(' ').filter(Boolean);
  const queryHasPlain = taRaw.includes('plain') && !tbRaw.includes('plain');
  const stripConnectors = (arr: string[]) => {
    const filtered = arr.filter((t) => t !== 'and');
    return filtered.length > 0 ? filtered : arr;
  };
  const ta = stripConnectors(
    queryHasPlain ? taRaw.filter((t) => t !== 'plain') : taRaw
  );
  const tb = stripConnectors(tbRaw);

  if (ta.length === 0 || tb.length === 0) return 0;

  let matchedSumA = 0;
  for (const wa of ta) {
    let best = 0;
    for (const wb of tb) {
      best = Math.max(best, wordSimilarity(wa, wb));
    }
    matchedSumA += best;
  }

  let matchedSumB = 0;
  for (const wb of tb) {
    let best = 0;
    for (const wa of ta) {
      best = Math.max(best, wordSimilarity(wa, wb));
    }
    matchedSumB += best;
  }

  const recallA = matchedSumA / ta.length;
  const recallB = matchedSumB / tb.length;
  let score = 0.5 * recallA + 0.5 * recallB;

  if (queryHasPlain && ta.length === tb.length && recallA >= 0.8) {
    score = Math.min(1, score + 0.08);
  }

  if (nb.includes(na) || na.includes(nb)) {
    score = Math.max(score, 0.86);
  }

  return score;
}

export interface MatchCandidate<T> {
  value: T;
  score: number;
}

export function fuzzyMatchItem(
  query: string,
  items: Item[]
): {
  exact?: Item;
  candidates: MatchCandidate<Item>[];
} {
  const byId = items.find((i) => i.id === query);
  if (byId) return { exact: byId, candidates: [{ value: byId, score: 1 }] };

  const scored = items
    .map((item) => ({
      value: item,
      score: tokenSetSimilarity(query, item.name),
    }))
    .filter((m) => m.score >= 0.45)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { candidates: [] };
  if (scored[0].score >= 0.75) {
    const closeTies = scored.filter(
      (c) => Math.abs(c.score - scored[0].score) <= 0.05 && c.score >= 0.75
    );
    if (closeTies.length > 1) {
      return { candidates: closeTies };
    }
    return { exact: scored[0].value, candidates: scored };
  }
  return { candidates: scored };
}

export function fuzzyMatchPerson(
  query: string,
  participants: Participant[]
): {
  exact?: Participant;
  candidates: MatchCandidate<Participant>[];
} {
  const byId = participants.find((p) => p.id === query);
  if (byId) return { exact: byId, candidates: [{ value: byId, score: 1 }] };

  const qNorm = normalizeText(query);
  const scored = participants
    .map((p) => {
      const allNames = [p.name, ...p.aliases];
      const bestScore = Math.max(
        ...allNames.map((n) => {
          const nn = normalizeText(n);
          if (nn === qNorm) return 1;
          return wordSimilarity(qNorm, nn);
        })
      );
      return { value: p, score: bestScore };
    })
    .filter((m) => m.score >= 0.72)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { candidates: [] };
  if (scored[0].score >= 0.78) {
    return { exact: scored[0].value, candidates: scored };
  }
  return { candidates: scored };
}

export type OrderedPersonTarget = {
  id?: string;
  name: string;
};

export type ResolvedActionPayload =
  | {
      type: 'assign';
      itemId: string;
      itemName: string;
      participantIds: string[];
      participantNames: string[];
      newParticipantNames?: string[];
      orderedPeople?: OrderedPersonTarget[];
      weights: number[];
      replaceExisting?: boolean;
    }
  | {
      type: 'unassign';
      itemId: string;
      itemName: string;
      participantIds: string[];
      participantNames: string[];
    }
  | {
      type: 'add_item';
      name: string;
      amountPaise: number;
      participantIds: string[];
      participantNames: string[];
      newParticipantNames?: string[];
      orderedPeople?: OrderedPersonTarget[];
      weights?: number[];
      tags: string[];
    }
  | {
      type: 'add_charge';
      kind: 'tax' | 'service' | 'tip' | 'delivery' | 'discount' | 'roundoff';
      label: string;
      amountPaise: number;
    }
  | {
      type: 'set_mode';
      target: 'tax' | 'tip' | 'discount';
      mode: ChargeMode;
    }
  | {
      type: 'add_person';
      name: string;
    }
  | {
      type: 'set_alias';
      targetParticipantId: string;
      targetName: string;
      alias: string;
      renameToAlias?: boolean;
    }
  | {
      type: 'set_tag';
      participantId: string;
      participantName: string;
      tag: string;
      value: boolean;
    }
  | {
      type: 'exclude';
      definition: ExcludeRuleDef;
      sourceText: string;
    }
  | {
      type: 'treat';
      definition: TreatRuleDef;
      sourceText: string;
    };

export interface PreviewEntry {
  id: string;
  status: 'ready' | 'clarify' | 'new_person';
  symbol: '✓' | '+' | '⚑' | '?';
  summary: string;
  detail?: string;
  action?: ResolvedActionPayload;
  clarifyOptions?: Array<{ label: string; op: Op }>;
  suggestedNewPerson?: string;
}

function titleCase(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function resolveOpsToPreview(
  ops: Op[],
  snapshot: SessionSnapshot,
  originalInstruction?: string
): PreviewEntry[] {
  const { items, participants, claims, session } = snapshot;
  const entries: PreviewEntry[] = [];
  let idx = 0;

  const nextId = () => `act_${++idx}`;

  // Track virtual participants discovered during this batch (existing + newly mentioned)
  const virtualParticipants: Participant[] = participants.map((p) => ({
    ...p,
    aliases: [...p.aliases],
  }));
  const queuedNewNames = new Set<string>();

  // Apply set_alias ops first so subsequent assign/add_item ops resolve to the aliased person
  const aliasOps = ops.filter((o) => o.op === 'set_alias');
  const otherOps = ops.filter((o) => o.op !== 'set_alias');

  function resolveOrQueuePeople(
    rawNames: string[],
    rawWeights?: number[]
  ): {
    existingIds: string[];
    newNames: string[];
    allDisplayNames: string[];
    orderedPeople: OrderedPersonTarget[];
    weights: number[];
  } {
    const existingIds: string[] = [];
    const newNames: string[] = [];
    const allDisplayNames: string[] = [];
    const orderedPeople: OrderedPersonTarget[] = [];
    const weights: number[] = [];
    const seenKeyToIndex = new Map<string, number>();

    for (let i = 0; i < rawNames.length; i++) {
      const clean = titleCase(rawNames[i]);
      if (!clean) continue;
      const w =
        rawWeights && rawWeights.length === rawNames.length && rawWeights[i] > 0
          ? rawWeights[i]
          : 1;
      const match = fuzzyMatchPerson(clean, virtualParticipants);
      if (match.exact) {
        const key = match.exact.id;
        const existingIdx = seenKeyToIndex.get(key);
        if (existingIdx !== undefined) {
          weights[existingIdx] += w;
          continue;
        }
        seenKeyToIndex.set(key, orderedPeople.length);
        if (match.exact.id.startsWith('virtual:')) {
          if (!newNames.includes(match.exact.name)) newNames.push(match.exact.name);
          orderedPeople.push({ name: match.exact.name });
        } else {
          if (!existingIds.includes(match.exact.id)) existingIds.push(match.exact.id);
          orderedPeople.push({ id: match.exact.id, name: match.exact.name });
        }
        allDisplayNames.push(match.exact.name);
        weights.push(w);
      } else {
        if (!queuedNewNames.has(clean.toLowerCase())) {
          queuedNewNames.add(clean.toLowerCase());
          virtualParticipants.push({
            id: `virtual:${clean}`,
            session_id: session.id,
            name: clean,
            aliases: [],
            tags: [],
            upi_id: null,
            paid: false,
            paid_at: null,
            paid_source: null,
            stats_opt_out: false,
          });
        }
        const key = `virtual:${clean}`;
        const existingIdx = seenKeyToIndex.get(key);
        if (existingIdx !== undefined) {
          weights[existingIdx] += w;
          continue;
        }
        seenKeyToIndex.set(key, orderedPeople.length);
        if (!newNames.includes(clean)) newNames.push(clean);
        allDisplayNames.push(clean);
        orderedPeople.push({ name: clean });
        weights.push(w);
      }
    }

    return { existingIds, newNames, allDisplayNames, orderedPeople, weights };
  }

  for (const op of aliasOps) {
    const targetMatch = fuzzyMatchPerson(op.target, virtualParticipants);
    const aliasMatch = fuzzyMatchPerson(op.alias, virtualParticipants);
    const targetP = targetMatch.exact ?? aliasMatch.exact;
    const aliasName = titleCase(targetMatch.exact ? op.alias : op.target);
    if (targetP && !targetP.id.startsWith('virtual:')) {
      const renameToAlias = targetP.name.toLowerCase() === 'you';
      if (renameToAlias) {
        targetP.aliases = [...targetP.aliases, targetP.name];
        targetP.name = aliasName;
      } else {
        targetP.aliases = [...targetP.aliases, aliasName];
      }
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '⚑',
        summary: renameToAlias
          ? `Rename "You" → "${aliasName}" (same person)`
          : `Alias: "${aliasName}" = ${targetP.name}`,
        action: {
          type: 'set_alias',
          targetParticipantId: targetP.id,
          targetName: targetP.name,
          alias: aliasName,
          renameToAlias,
        },
      });
    } else {
      entries.push({
        id: nextId(),
        status: 'clarify',
        symbol: '?',
        summary: `Could not match "${op.target}" or "${op.alias}" to an existing person.`,
      });
    }
  }

  // Pre-discover all participants referenced anywhere in this batch so
  // "all" / "everyone except ..." at the top of a paste includes new people from later lines.
  for (const op of otherOps) {
    if (op.op === 'add_person') {
      resolveOrQueuePeople([op.name]);
    } else if (op.op === 'assign') {
      resolveOrQueuePeople(op.people);
    } else if (op.op === 'assign_except') {
      resolveOrQueuePeople(op.excluded);
    } else if (op.op === 'add_item' && op.people !== 'all') {
      resolveOrQueuePeople(op.people);
    }
  }

  for (const op of otherOps) {

    if (op.op === 'ambiguous') {
      entries.push({
        id: nextId(),
        status: 'clarify',
        symbol: '?',
        summary: op.question,
        clarifyOptions: op.options.map((opt) => ({
          label: opt,
          op: { op: 'ambiguous', question: opt, options: [] },
        })),
      });
      continue;
    }

    if (op.op === 'assign_rest') {
      const claimedIds = new Set(claims.map((c) => c.item_id));
      const unassigned = items.filter((i) => !claimedIds.has(i.id));
      if (unassigned.length === 0) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: 'No unassigned items left to split.',
        });
        continue;
      }

      const targetPeople =
        op.people === 'all'
          ? virtualParticipants
          : op.people
              .map((name) => fuzzyMatchPerson(name, virtualParticipants).exact)
              .filter((p): p is Participant => Boolean(p));

      if (targetPeople.length === 0) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: 'Add participants before splitting remaining items.',
        });
        continue;
      }

      const existingIds = targetPeople
        .filter((p) => !p.id.startsWith('virtual:'))
        .map((p) => p.id);
      const newNames = targetPeople
        .filter((p) => p.id.startsWith('virtual:'))
        .map((p) => p.name);
      const orderedPeople = targetPeople.map((p) =>
        p.id.startsWith('virtual:') ? { name: p.name } : { id: p.id, name: p.name }
      );

      for (const item of unassigned) {
        const each = Math.round(item.line_total_paise / targetPeople.length);
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '✓',
          summary: `${item.name} → ${op.people === 'all' ? `Everyone (${targetPeople.length})` : targetPeople.map((p) => p.name).join(', ')}`,
          detail: `${formatPaise(each, session.currency)} each`,
          action: {
            type: 'assign',
            itemId: item.id,
            itemName: item.name,
            participantIds: existingIds,
            participantNames: targetPeople.map((p) => p.name),
            newParticipantNames: newNames,
            orderedPeople,
            weights: targetPeople.map(() => 1),
            replaceExisting: true,
          },
        });
      }
      continue;
    }

    if (op.op === 'assign_all') {
      const itemRes = fuzzyMatchItem(op.item, items);
      if (!itemRes.exact) {
        entries.push(buildItemClarify(nextId(), op.item, itemRes.candidates, op));
        continue;
      }
      if (virtualParticipants.length === 0) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: `No participants in session to assign ${itemRes.exact.name}.`,
        });
        continue;
      }
      const existingIds = virtualParticipants
        .filter((p) => !p.id.startsWith('virtual:'))
        .map((p) => p.id);
      const newNames = virtualParticipants
        .filter((p) => p.id.startsWith('virtual:'))
        .map((p) => p.name);
      const orderedPeople = virtualParticipants.map((p) =>
        p.id.startsWith('virtual:') ? { name: p.name } : { id: p.id, name: p.name }
      );
      const each = Math.round(
        itemRes.exact.line_total_paise / virtualParticipants.length
      );
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '✓',
        summary: `${itemRes.exact.name} → Everyone (${virtualParticipants.length})`,
        detail: `${formatPaise(each, session.currency)} each`,
        action: {
          type: 'assign',
          itemId: itemRes.exact.id,
          itemName: itemRes.exact.name,
          participantIds: existingIds,
          participantNames: virtualParticipants.map((p) => p.name),
          newParticipantNames: newNames,
          orderedPeople,
          weights: virtualParticipants.map(() => 1),
          replaceExisting: true,
        },
      });
      continue;
    }

    if (op.op === 'assign_except') {
      const itemRes = fuzzyMatchItem(op.item, items);
      if (!itemRes.exact) {
        entries.push(buildItemClarify(nextId(), op.item, itemRes.candidates, op));
        continue;
      }
      const excludedIds = new Set<string>();
      const excludedNames: string[] = [];
      for (const rawEx of op.excluded) {
        const match = fuzzyMatchPerson(rawEx, virtualParticipants);
        if (match.exact && !excludedIds.has(match.exact.id)) {
          excludedIds.add(match.exact.id);
          excludedNames.push(match.exact.name);
        }
      }
      const included = virtualParticipants.filter((p) => !excludedIds.has(p.id));
      if (included.length === 0) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: `No participants left for "${itemRes.exact.name}" after excluding ${excludedNames.join(', ') || op.excluded.join(', ')}.`,
        });
        continue;
      }
      const existingIds = included
        .filter((p) => !p.id.startsWith('virtual:'))
        .map((p) => p.id);
      const newNames = included
        .filter((p) => p.id.startsWith('virtual:'))
        .map((p) => p.name);
      const orderedPeople = included.map((p) =>
        p.id.startsWith('virtual:') ? { name: p.name } : { id: p.id, name: p.name }
      );
      const each = Math.round(itemRes.exact.line_total_paise / included.length);
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '✓',
        summary: `${itemRes.exact.name} → Everyone except ${excludedNames.join(', ')} (${included.length})`,
        detail: `${formatPaise(each, session.currency)} each`,
        action: {
          type: 'assign',
          itemId: itemRes.exact.id,
          itemName: itemRes.exact.name,
          participantIds: existingIds,
          participantNames: included.map((p) => p.name),
          newParticipantNames: newNames,
          orderedPeople,
          weights: included.map(() => 1),
          replaceExisting: true,
        },
      });
      continue;
    }

    if (op.op === 'assign') {
      const itemRes = fuzzyMatchItem(op.item, items);
      if (!itemRes.exact) {
        entries.push(buildItemClarify(nextId(), op.item, itemRes.candidates, op));
        continue;
      }

      const { existingIds, newNames, allDisplayNames, orderedPeople, weights } =
        resolveOrQueuePeople(op.people, op.weights);

      const totalCount = orderedPeople.length;
      if (totalCount > 0) {
        const wSum = weights.reduce((a, b) => a + b, 0);
        const each = Math.round(
          (itemRes.exact.line_total_paise * weights[0]) / wSum
        );
        const displayWithWeights = allDisplayNames
          .map((n, i) => (weights[i] !== 1 ? `${n} (${weights[i]})` : n))
          .join(', ');
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '✓',
          summary: `${itemRes.exact.name} → ${displayWithWeights}`,
          detail:
            totalCount === 1
              ? formatPaise(itemRes.exact.line_total_paise, session.currency)
              : weights.every((w) => w === 1)
                ? `${formatPaise(each, session.currency)} each`
                : `weights ${weights.join(':')}`,
          action: {
            type: 'assign',
            itemId: itemRes.exact.id,
            itemName: itemRes.exact.name,
            participantIds: existingIds,
            participantNames: allDisplayNames,
            newParticipantNames: newNames,
            orderedPeople,
            weights,
            replaceExisting: true,
          },
        });
      }
      continue;
    }

    if (op.op === 'unassign') {
      const itemRes = fuzzyMatchItem(op.item, items);
      if (!itemRes.exact) {
        entries.push(buildItemClarify(nextId(), op.item, itemRes.candidates, op));
        continue;
      }
      const people = op.people
        .map((n) => fuzzyMatchPerson(n, participants).exact)
        .filter((p): p is Participant => Boolean(p));
      if (people.length > 0) {
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '✓',
          summary: `Remove ${people.map((p) => p.name).join(', ')} from ${itemRes.exact.name}`,
          action: {
            type: 'unassign',
            itemId: itemRes.exact.id,
            itemName: itemRes.exact.name,
            participantIds: people.map((p) => p.id),
            participantNames: people.map((p) => p.name),
          },
        });
      }
      continue;
    }

    if (op.op === 'add_item') {
      const amountPaise = rupeesToPaise(op.amount);
      if (op.people === 'all') {
        const existingIds = virtualParticipants
          .filter((p) => !p.id.startsWith('virtual:'))
          .map((p) => p.id);
        const newNames = virtualParticipants
          .filter((p) => p.id.startsWith('virtual:'))
          .map((p) => p.name);
        const orderedPeople = virtualParticipants.map((p) =>
          p.id.startsWith('virtual:') ? { name: p.name } : { id: p.id, name: p.name }
        );
        const each =
          virtualParticipants.length > 0
            ? Math.round(amountPaise / virtualParticipants.length)
            : amountPaise;
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '+',
          summary: `Add ${op.name} ${formatPaise(amountPaise, session.currency)} → Everyone (${virtualParticipants.length})`,
          detail: `${formatPaise(each, session.currency)} each`,
          action: {
            type: 'add_item',
            name: op.name,
            amountPaise,
            participantIds: existingIds,
            participantNames: virtualParticipants.map((p) => p.name),
            newParticipantNames: newNames,
            orderedPeople,
            weights: virtualParticipants.map(() => 1),
            tags: op.tags ?? [],
          },
        });
      } else {
        const { existingIds, newNames, allDisplayNames, orderedPeople, weights } =
          resolveOrQueuePeople(op.people, op.weights);
        const totalCount = orderedPeople.length;
        const wSum = weights.reduce((a, b) => a + b, 0) || 1;
        const each = totalCount > 0 ? Math.round((amountPaise * weights[0]) / wSum) : amountPaise;
        const displayWithWeights = allDisplayNames
          .map((n, i) => (weights[i] !== 1 ? `${n} (${weights[i]})` : n))
          .join(', ');
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '+',
          summary: `Add ${op.name} ${formatPaise(amountPaise, session.currency)} → ${displayWithWeights || 'Unassigned'}`,
          detail:
            totalCount > 1
              ? weights.every((w) => w === 1)
                ? `${formatPaise(each, session.currency)} each`
                : `weights ${weights.join(':')}`
              : undefined,
          action: {
            type: 'add_item',
            name: op.name,
            amountPaise,
            participantIds: existingIds,
            participantNames: allDisplayNames,
            newParticipantNames: newNames,
            orderedPeople,
            weights,
            tags: op.tags ?? [],
          },
        });
      }
      continue;
    }

    if (op.op === 'add_charge') {
      const amountPaise = rupeesToPaise(op.amount);
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '+',
        summary: `Add ${op.label || op.kind}: ${formatPaise(amountPaise, session.currency)}`,
        action: {
          type: 'add_charge',
          kind: op.kind,
          label: op.label || op.kind.toUpperCase(),
          amountPaise,
        },
      });
      continue;
    }

    if (op.op === 'set_mode') {
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '⚑',
        summary: `Split ${op.target} ${op.mode}`,
        action: {
          type: 'set_mode',
          target: op.target,
          mode: op.mode,
        },
      });
      continue;
    }

    if (op.op === 'add_person') {
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '+',
        summary: `Add person: ${titleCase(op.name)}`,
        action: { type: 'add_person', name: titleCase(op.name) },
      });
      continue;
    }

    if (op.op === 'set_tag') {
      const pRes = fuzzyMatchPerson(op.person, participants);
      if (!pRes.exact) {
        entries.push({
          id: nextId(),
          status: 'new_person',
          symbol: '?',
          summary: `Unknown person "${op.person}" for tag ${op.tag}. Add them?`,
          suggestedNewPerson: op.person,
          action: { type: 'add_person', name: op.person },
        });
        continue;
      }
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '⚑',
        summary: `${pRes.exact.name} ${op.value ? 'tagged as' : 'untagged'} ${op.tag.replace(/_/g, ' ')}`,
        action: {
          type: 'set_tag',
          participantId: pRes.exact.id,
          participantName: pRes.exact.name,
          tag: op.tag,
          value: op.value,
        },
      });
      continue;
    }

    if (op.op === 'exclude') {
      const resolvedScope = resolveScope(op.scope, items);
      if (!resolvedScope) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: `Could not match item in exclude rule.`,
        });
        continue;
      }
      const whoResolved = Array.isArray(op.who)
        ? op.who
            .map((n) => fuzzyMatchPerson(n, participants).exact?.id)
            .filter((id): id is string => Boolean(id))
        : op.who;
      const whoLabel = Array.isArray(op.who)
        ? op.who.join(', ')
        : op.who.tag.replace(/_/g, ' ') + 's';
      const scopeLabel =
        resolvedScope === 'all'
          ? 'all items'
          : 'tag' in resolvedScope
            ? `${resolvedScope.tag} items`
            : items.find((i) => i.id === resolvedScope.item)?.name ?? 'item';

      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '⚑',
        summary: `Rule: ${whoLabel} excluded from ${scopeLabel}`,
        action: {
          type: 'exclude',
          definition: { who: whoResolved, scope: resolvedScope },
          sourceText:
            originalInstruction ||
            `${whoLabel} excluded from ${scopeLabel}`,
        },
      });
      continue;
    }

    if (op.op === 'treat') {
      const resolvedScope = resolveScope(op.scope, items);
      if (!resolvedScope) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: `Could not match item in treat rule.`,
        });
        continue;
      }
      const bens =
        op.beneficiaries === 'all'
          ? 'all'
          : op.beneficiaries
              .map((n) => fuzzyMatchPerson(n, participants).exact?.id)
              .filter((id): id is string => Boolean(id));
      const covs =
        op.coverers === 'everyone_else'
          ? 'everyone_else'
          : op.coverers
              .map((n) => fuzzyMatchPerson(n, participants).exact?.id)
              .filter((id): id is string => Boolean(id));

      const benLabel =
        op.beneficiaries === 'all' ? 'Everyone' : op.beneficiaries.join(', ');
      const covLabel =
        op.coverers === 'everyone_else'
          ? 'everyone else'
          : op.coverers.join(', ');

      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '⚑',
        summary: `Treat: ${benLabel} covered by ${covLabel}`,
        action: {
          type: 'treat',
          definition: {
            beneficiaries: bens,
            coverers: covs,
            scope: resolvedScope,
            split: op.split ?? 'equal',
          },
          sourceText:
            originalInstruction || `${benLabel} covered by ${covLabel}`,
        },
      });
    }
  }

  // Prepend "+ Add person" entries at the top so the user sees all new friends clearly
  const newPersonEntries: PreviewEntry[] = [];
  for (const vp of virtualParticipants) {
    if (vp.id.startsWith('virtual:')) {
      newPersonEntries.push({
        id: `newp_${vp.name}`,
        status: 'ready',
        symbol: '+',
        summary: `New person: ${vp.name}`,
        action: { type: 'add_person', name: vp.name },
      });
    }
  }

  return [...newPersonEntries, ...entries];
}

function resolveScope(scope: RuleScope, items: Item[]): RuleScope | null {
  if (scope === 'all') return 'all';
  if ('tag' in scope) return { tag: scope.tag };
  if ('item' in scope) {
    const match = fuzzyMatchItem(scope.item, items);
    if (!match.exact) return null;
    return { item: match.exact.id };
  }
  return null;
}

function buildItemClarify(
  id: string,
  query: string,
  candidates: MatchCandidate<Item>[],
  baseOp: Op
): PreviewEntry {
  if (candidates.length > 0) {
    return {
      id,
      status: 'clarify',
      symbol: '?',
      summary: `"${query}" matches ${candidates.length} items — which one?`,
      clarifyOptions: candidates.slice(0, 4).map((c) => ({
        label: c.value.name,
        op: { ...baseOp, item: c.value.id } as Op,
      })),
    };
  }
  return {
    id,
    status: 'clarify',
    symbol: '?',
    summary: `Could not find item matching "${query}".`,
  };
}
