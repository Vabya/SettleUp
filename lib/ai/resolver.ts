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
  const taRaw = na.split(' ').filter(Boolean);
  const tbRaw = nb.split(' ').filter(Boolean);
  const queryHasPlain = taRaw.includes('plain') && !tbRaw.includes('plain');
  const ta = queryHasPlain ? taRaw.filter((t) => t !== 'plain') : taRaw;
  const tb = tbRaw;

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

export type ResolvedActionPayload =
  | {
      type: 'assign';
      itemId: string;
      itemName: string;
      participantIds: string[];
      participantNames: string[];
      newParticipantNames?: string[];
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
  const orderedOps = [
    ...ops.filter((o) => o.op === 'set_alias'),
    ...ops.filter((o) => o.op !== 'set_alias'),
  ];

  function resolveOrQueuePeople(rawNames: string[]): {
    existingIds: string[];
    newNames: string[];
    allDisplayNames: string[];
  } {
    const existingIds: string[] = [];
    const newNames: string[] = [];
    const allDisplayNames: string[] = [];

    for (const raw of rawNames) {
      const clean = titleCase(raw);
      if (!clean) continue;
      const match = fuzzyMatchPerson(clean, virtualParticipants);
      if (match.exact) {
        if (!existingIds.includes(match.exact.id) && !match.exact.id.startsWith('virtual:')) {
          existingIds.push(match.exact.id);
        } else if (match.exact.id.startsWith('virtual:')) {
          if (!newNames.includes(match.exact.name)) newNames.push(match.exact.name);
        }
        if (!allDisplayNames.includes(match.exact.name)) {
          allDisplayNames.push(match.exact.name);
        }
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
        if (!newNames.includes(clean)) newNames.push(clean);
        if (!allDisplayNames.includes(clean)) allDisplayNames.push(clean);
      }
    }

    return { existingIds, newNames, allDisplayNames };
  }

  for (const op of orderedOps) {
    if (op.op === 'set_alias') {
      const targetMatch = fuzzyMatchPerson(op.target, virtualParticipants);
      const aliasMatch = fuzzyMatchPerson(op.alias, virtualParticipants);
      const targetP = targetMatch.exact ?? aliasMatch.exact;
      const aliasName = titleCase(
        targetMatch.exact ? op.alias : op.target
      );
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
      continue;
    }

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
          ? participants
          : op.people
              .map((name) => fuzzyMatchPerson(name, participants).exact)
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
            participantIds: targetPeople.map((p) => p.id),
            participantNames: targetPeople.map((p) => p.name),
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
      if (participants.length === 0) {
        entries.push({
          id: nextId(),
          status: 'clarify',
          symbol: '?',
          summary: `No participants in session to assign ${itemRes.exact.name}.`,
        });
        continue;
      }
      const each = Math.round(
        itemRes.exact.line_total_paise / participants.length
      );
      entries.push({
        id: nextId(),
        status: 'ready',
        symbol: '✓',
        summary: `${itemRes.exact.name} → Everyone (${participants.length})`,
        detail: `${formatPaise(each, session.currency)} each`,
        action: {
          type: 'assign',
          itemId: itemRes.exact.id,
          itemName: itemRes.exact.name,
          participantIds: participants.map((p) => p.id),
          participantNames: participants.map((p) => p.name),
          weights: participants.map(() => 1),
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

      const { existingIds, newNames, allDisplayNames } = resolveOrQueuePeople(
        op.people
      );

      const totalCount = existingIds.length + newNames.length;
      if (totalCount > 0) {
        const weights =
          op.weights && op.weights.length === totalCount
            ? op.weights
            : Array.from({ length: totalCount }, () => 1);
        const wSum = weights.reduce((a, b) => a + b, 0);
        const each = Math.round(
          (itemRes.exact.line_total_paise * weights[0]) / wSum
        );
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '✓',
          summary: `${itemRes.exact.name} → ${allDisplayNames.join(', ')}`,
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
        const each =
          participants.length > 0
            ? Math.round(amountPaise / participants.length)
            : amountPaise;
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '+',
          summary: `Add ${op.name} ${formatPaise(amountPaise, session.currency)} → Everyone (${participants.length})`,
          detail: `${formatPaise(each, session.currency)} each`,
          action: {
            type: 'add_item',
            name: op.name,
            amountPaise,
            participantIds: participants.map((p) => p.id),
            participantNames: participants.map((p) => p.name),
            tags: op.tags ?? [],
          },
        });
      } else {
        const { existingIds, newNames, allDisplayNames } = resolveOrQueuePeople(
          op.people
        );
        const totalCount = existingIds.length + newNames.length;
        const each = totalCount > 0 ? Math.round(amountPaise / totalCount) : amountPaise;
        entries.push({
          id: nextId(),
          status: 'ready',
          symbol: '+',
          summary: `Add ${op.name} ${formatPaise(amountPaise, session.currency)} → ${allDisplayNames.join(', ') || 'Unassigned'}`,
          detail: totalCount > 1 ? `${formatPaise(each, session.currency)} each` : undefined,
          action: {
            type: 'add_item',
            name: op.name,
            amountPaise,
            participantIds: existingIds,
            participantNames: allDisplayNames,
            newParticipantNames: newNames,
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
