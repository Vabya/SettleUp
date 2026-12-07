import {
  addCharge,
  addItem,
  addParticipant,
  addRule,
  appendOpsLog,
  deleteCharge,
  deleteClaim,
  deleteItem,
  deleteParticipant,
  deleteRule,
  getSessionSnapshotById,
  popLastOpLog,
  updateParticipant,
  updateSession,
  upsertClaim,
} from '@/lib/db/repository';
import { fuzzyMatchPerson, type ResolvedActionPayload } from './resolver';
import type { Claim } from '@/lib/types';

type InverseOp =
  | { type: 'restore_claims'; itemId: string; previous: Claim[] }
  | { type: 'delete_item'; itemId: string }
  | { type: 'delete_charge'; chargeId: string }
  | { type: 'delete_person'; participantId: string }
  | { type: 'restore_mode'; target: 'tax' | 'tip' | 'discount'; prevMode: 'proportional' | 'equal' }
  | { type: 'restore_tags'; participantId: string; prevTags: string[] }
  | { type: 'restore_alias'; participantId: string; prevName: string; prevAliases: string[] }
  | { type: 'delete_rule'; ruleId: string }
  | { type: 'batch'; steps: InverseOp[] };

export async function applyResolvedActions(
  sessionId: string,
  actions: ResolvedActionPayload[],
  source: 'text' | 'ui' | 'preorder' | 'system' = 'text'
): Promise<void> {
  const snapshot = await getSessionSnapshotById(sessionId);
  if (!snapshot) throw new Error('Session not found');

  const inverseSteps: InverseOp[] = [];
  const runtimeParticipants = [...snapshot.participants];

  async function ensureParticipantIdByName(name: string): Promise<string> {
    const matched = fuzzyMatchPerson(name, runtimeParticipants);
    if (matched.exact) return matched.exact.id;
    const created = await addParticipant(sessionId, { name });
    runtimeParticipants.push(created);
    inverseSteps.push({ type: 'delete_person', participantId: created.id });
    return created.id;
  }

  for (const act of actions) {
    if (act.type === 'add_person') {
      const matched = fuzzyMatchPerson(act.name, runtimeParticipants);
      if (!matched.exact) {
        const p = await addParticipant(sessionId, { name: act.name });
        runtimeParticipants.push(p);
        inverseSteps.push({ type: 'delete_person', participantId: p.id });
      }
    } else if (act.type === 'set_alias') {
      const p = runtimeParticipants.find((x) => x.id === act.targetParticipantId);
      if (p) {
        inverseSteps.push({
          type: 'restore_alias',
          participantId: p.id,
          prevName: p.name,
          prevAliases: [...p.aliases],
        });
        if (act.renameToAlias) {
          const nextAliases = Array.from(new Set([...p.aliases, p.name]));
          await updateParticipant(sessionId, p.id, {
            name: act.alias,
            aliases: nextAliases,
          });
          p.name = act.alias;
          p.aliases = nextAliases;
        } else {
          const nextAliases = Array.from(new Set([...p.aliases, act.alias]));
          await updateParticipant(sessionId, p.id, { aliases: nextAliases });
          p.aliases = nextAliases;
        }
      }
    } else if (act.type === 'assign') {
      const prevClaims = snapshot.claims.filter((c) => c.item_id === act.itemId);
      inverseSteps.push({
        type: 'restore_claims',
        itemId: act.itemId,
        previous: prevClaims,
      });

      let resolvedIds: string[];
      if (act.orderedPeople && act.orderedPeople.length > 0) {
        resolvedIds = [];
        for (const target of act.orderedPeople) {
          const pid = target.id ?? (await ensureParticipantIdByName(target.name));
          resolvedIds.push(pid);
        }
      } else {
        resolvedIds = [...act.participantIds];
        for (const newName of act.newParticipantNames ?? []) {
          const pid = await ensureParticipantIdByName(newName);
          if (!resolvedIds.includes(pid)) resolvedIds.push(pid);
        }
      }

      if (act.replaceExisting) {
        for (const old of prevClaims) {
          await deleteClaim(act.itemId, old.participant_id);
        }
      }
      for (let i = 0; i < resolvedIds.length; i++) {
        await upsertClaim({
          item_id: act.itemId,
          participant_id: resolvedIds[i],
          weight: act.weights[i] ?? 1,
          origin: source === 'text' ? 'ai' : 'manual',
        });
      }
    } else if (act.type === 'unassign') {
      const prevClaims = snapshot.claims.filter((c) => c.item_id === act.itemId);
      inverseSteps.push({
        type: 'restore_claims',
        itemId: act.itemId,
        previous: prevClaims,
      });
      for (const pid of act.participantIds) {
        await deleteClaim(act.itemId, pid);
      }
    } else if (act.type === 'add_item') {
      let resolvedIds: string[];
      if (act.orderedPeople && act.orderedPeople.length > 0) {
        resolvedIds = [];
        for (const target of act.orderedPeople) {
          const pid = target.id ?? (await ensureParticipantIdByName(target.name));
          resolvedIds.push(pid);
        }
      } else {
        resolvedIds = [...act.participantIds];
        for (const newName of act.newParticipantNames ?? []) {
          const pid = await ensureParticipantIdByName(newName);
          if (!resolvedIds.includes(pid)) resolvedIds.push(pid);
        }
      }

      const item = await addItem(sessionId, {
        receipt_id: null,
        name: act.name,
        qty: 1,
        unit_price_paise: act.amountPaise,
        line_total_paise: act.amountPaise,
        tags: act.tags,
        tags_source: 'user',
        source: 'manual',
      });
      inverseSteps.push({ type: 'delete_item', itemId: item.id });
      for (let i = 0; i < resolvedIds.length; i++) {
        await upsertClaim({
          item_id: item.id,
          participant_id: resolvedIds[i],
          weight: act.weights?.[i] ?? 1,
          origin: source === 'text' ? 'ai' : 'manual',
        });
      }
    } else if (act.type === 'add_charge') {
      const charge = await addCharge(sessionId, {
        receipt_id: null,
        kind: act.kind,
        label: act.label,
        amount_paise: act.amountPaise,
        mode: null,
      });
      inverseSteps.push({ type: 'delete_charge', chargeId: charge.id });
    } else if (act.type === 'set_mode') {
      const field =
        act.target === 'tax'
          ? 'tax_mode'
          : act.target === 'tip'
            ? 'tip_mode'
            : 'discount_mode';
      const prevMode = snapshot.session[field];
      inverseSteps.push({
        type: 'restore_mode',
        target: act.target,
        prevMode,
      });
      await updateSession(sessionId, { [field]: act.mode });
    } else if (act.type === 'set_tag') {
      const existing = runtimeParticipants.find(
        (p) => p.id === act.participantId
      );
      if (existing) {
        inverseSteps.push({
          type: 'restore_tags',
          participantId: existing.id,
          prevTags: [...existing.tags],
        });
        const nextTags = act.value
          ? Array.from(new Set([...existing.tags, act.tag]))
          : existing.tags.filter((t) => t !== act.tag);
        await updateParticipant(sessionId, existing.id, { tags: nextTags });
      }
    } else if (act.type === 'exclude') {
      const rule = await addRule(sessionId, {
        kind: 'exclude',
        definition: act.definition,
        source_text: act.sourceText,
        active: true,
      });
      inverseSteps.push({ type: 'delete_rule', ruleId: rule.id });
    } else if (act.type === 'treat') {
      const rule = await addRule(sessionId, {
        kind: 'treat',
        definition: act.definition,
        source_text: act.sourceText,
        active: true,
      });
      inverseSteps.push({ type: 'delete_rule', ruleId: rule.id });
    }
  }

  await appendOpsLog(sessionId, {
    op: actions,
    inverse: { type: 'batch', steps: inverseSteps } satisfies InverseOp,
    source,
  });
}

export async function undoLastOperation(sessionId: string): Promise<boolean> {
  const entry = await popLastOpLog(sessionId);
  if (!entry || !entry.inverse) return false;

  const inv = entry.inverse as InverseOp;
  const steps = inv.type === 'batch' ? [...inv.steps].reverse() : [inv];

  const snapshot = await getSessionSnapshotById(sessionId);
  if (!snapshot) return false;

  for (const step of steps) {
    if (step.type === 'restore_claims') {
      const current = snapshot.claims.filter((c) => c.item_id === step.itemId);
      for (const c of current) {
        await deleteClaim(step.itemId, c.participant_id);
      }
      for (const prev of step.previous) {
        await upsertClaim(prev);
      }
    } else if (step.type === 'delete_item') {
      await deleteItem(sessionId, step.itemId);
    } else if (step.type === 'delete_charge') {
      await deleteCharge(sessionId, step.chargeId);
    } else if (step.type === 'delete_person') {
      await deleteParticipant(sessionId, step.participantId);
    } else if (step.type === 'restore_mode') {
      const field =
        step.target === 'tax'
          ? 'tax_mode'
          : step.target === 'tip'
            ? 'tip_mode'
            : 'discount_mode';
      await updateSession(sessionId, { [field]: step.prevMode });
    } else if (step.type === 'restore_tags') {
      await updateParticipant(sessionId, step.participantId, {
        tags: step.prevTags,
      });
    } else if (step.type === 'restore_alias') {
      await updateParticipant(sessionId, step.participantId, {
        name: step.prevName,
        aliases: step.prevAliases,
      });
    } else if (step.type === 'delete_rule') {
      await deleteRule(sessionId, step.ruleId);
    }
  }

  return true;
}
