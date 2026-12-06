import type {
  ExcludeRuleDef,
  Item,
  Participant,
  Rule,
  RuleScope,
  TreatRuleDef,
} from '@/lib/types';

export function itemMatchesScope(item: Item, scope: RuleScope): boolean {
  if (scope === 'all') return true;
  if ('tag' in scope) {
    return item.tags.includes(scope.tag);
  }
  if ('item' in scope) {
    return item.id === scope.item;
  }
  return false;
}

export interface ExclusionMatch {
  participantId: string;
  reason: string;
}

export function getExclusionsForItem(
  item: Item,
  participants: Participant[],
  rules: Rule[]
): ExclusionMatch[] {
  const excluded = new Map<string, string>();
  const activeExcludes = rules.filter(
    (r): r is Extract<Rule, { kind: 'exclude' }> =>
      r.active && r.kind === 'exclude'
  );

  for (const rule of activeExcludes) {
    const def: ExcludeRuleDef = rule.definition;
    if (!itemMatchesScope(item, def.scope)) continue;

    if (Array.isArray(def.who)) {
      for (const pid of def.who) {
        if (!excluded.has(pid)) {
          excluded.set(
            pid,
            rule.source_text || 'Excluded by host rule'
          );
        }
      }
    } else if ('tag' in def.who) {
      const tag = def.who.tag;
      for (const p of participants) {
        if (p.tags.includes(tag) && !excluded.has(p.id)) {
          excluded.set(p.id, `Excluded (${tag.replace(/_/g, ' ')})`);
        }
      }
    }
  }

  return Array.from(excluded.entries()).map(([participantId, reason]) => ({
    participantId,
    reason,
  }));
}

export interface TreatEdge {
  ruleId: string;
  beneficiaries: string[];
  coverers: string[];
  scope: RuleScope;
  split: 'equal' | 'proportional';
  sourceText: string | null;
}

export function resolveTreatEdges(
  rules: Rule[],
  participants: Participant[]
): { edges: TreatEdge[]; errors: string[] } {
  const allIds = participants.map((p) => p.id);
  const idSet = new Set(allIds);
  const edges: TreatEdge[] = [];
  const errors: string[] = [];

  const activeTreats = rules.filter(
    (r): r is Extract<Rule, { kind: 'treat' }> => r.active && r.kind === 'treat'
  );

  for (const rule of activeTreats) {
    const def: TreatRuleDef = rule.definition;
    const beneficiaries =
      def.beneficiaries === 'all'
        ? [...allIds]
        : def.beneficiaries.filter((id) => idSet.has(id));

    if (beneficiaries.length === 0) continue;
    const benSet = new Set(beneficiaries);

    const coverers =
      def.coverers === 'everyone_else'
        ? allIds.filter((id) => !benSet.has(id))
        : def.coverers.filter((id) => idSet.has(id));

    if (coverers.length === 0) {
      errors.push(
        `Treat rule "${rule.source_text || rule.id}" has no coverers.`
      );
      continue;
    }

    // Rule 7 (§5.2): a person cannot be both beneficiary and coverer in a treat
    const overlap = beneficiaries.filter((b) => coverers.includes(b));
    if (overlap.length > 0) {
      errors.push(
        `Invalid treat rule: a person cannot cover themselves.`
      );
      continue;
    }

    edges.push({
      ruleId: rule.id,
      beneficiaries,
      coverers,
      scope: def.scope,
      split: def.split ?? 'equal',
      sourceText: rule.source_text,
    });
  }

  // Check for cycles across treat rules (A covers B, B covers A or A->B->C->A)
  // Directed graph: coverer -> beneficiary
  const adj = new Map<string, Set<string>>();
  for (const edge of edges) {
    for (const c of edge.coverers) {
      if (!adj.has(c)) adj.set(c, new Set());
      for (const b of edge.beneficiaries) {
        adj.get(c)!.add(b);
      }
    }
  }

  const state = new Map<string, 'visiting' | 'visited'>();
  const hasCycle = (node: string): boolean => {
    const st = state.get(node);
    if (st === 'visiting') return true;
    if (st === 'visited') return false;
    state.set(node, 'visiting');
    for (const next of adj.get(node) ?? []) {
      if (hasCycle(next)) return true;
    }
    state.set(node, 'visited');
    return false;
  };

  for (const id of allIds) {
    if (hasCycle(id)) {
      errors.push('Treat rules form a cycle (e.g. A covers B and B covers A).');
      break;
    }
  }

  // Also reject chains where someone is both a beneficiary in one rule and a coverer in another
  // unless strictly acyclic? §5.2 says: "a person cannot be both beneficiary and coverer, and chains (A covers B, C covers A) are rejected, so there are no cycles."
  const allBeneficiaries = new Set(edges.flatMap((e) => e.beneficiaries));
  const allCoverers = new Set(edges.flatMap((e) => e.coverers));
  for (const id of allBeneficiaries) {
    if (allCoverers.has(id)) {
      const name = participants.find((p) => p.id === id)?.name ?? id;
      errors.push(
        `Treat chain rejected: ${name} cannot be both covered by someone and covering someone else.`
      );
    }
  }

  if (errors.length > 0) {
    return { edges: [], errors };
  }

  return { edges, errors: [] };
}
