'use client';

import { useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import {
  ChevronMark,
  CloseMark,
  QrMark,
  TrashMark,
} from '@/components/Marks';
import {
  buildWhatsAppShareUrl,
  formatWhatsAppSummary,
  type ExportFormat,
} from '@/lib/export/whatsapp';
import {
  buildUpiDeepLink,
  buildUpiReminderText,
  generateUpiQrDataUrl,
} from '@/lib/pay/upi';
import { formatPaise } from '@/lib/split/allocate';
import type { SplitResult } from '@/lib/split/computeSplit';
import { buildClaimVerificationReport } from '@/lib/split/verify';
import { computeSessionBadges } from '@/lib/stats/badges';
import { isParticipantReady, type SessionSnapshot } from '@/lib/types';

interface Props {
  snapshot: SessionSnapshot;
  split: SplitResult;
  onHostAction: (payload: Record<string, unknown>) => Promise<void>;
}

export function PeopleRulesSettlePanel({
  snapshot,
  split,
  onHostAction,
}: Props) {
  const { session, participants, rules, items } = snapshot;

  const [newPersonName, setNewPersonName] = useState('');
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [showMerge, setShowMerge] = useState(false);

  const [showAddRule, setShowAddRule] = useState(false);
  const [ruleKind, setRuleKind] = useState<'exclude' | 'treat'>('exclude');
  const [exWhoType, setExWhoType] = useState<'tag' | 'person'>('tag');
  const [exWhoTag, setExWhoTag] = useState('non_drinker');
  const [exWhoPerson, setExWhoPerson] = useState('');
  const [exScopeType, setExScopeType] = useState<'tag' | 'item' | 'all'>('tag');
  const [exScopeTag, setExScopeTag] = useState('alcohol');
  const [exScopeItem, setExScopeItem] = useState('');
  const [treatBenId, setTreatBenId] = useState('');
  const [treatCovMode, setTreatCovMode] = useState<'everyone_else' | 'person'>(
    'everyone_else'
  );
  const [treatCovPerson, setTreatCovPerson] = useState('');
  const [treatSplit, setTreatSplit] = useState<'equal' | 'proportional'>('equal');

  const [expandedPerson, setExpandedPerson] = useState<string | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('compact');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrModal, setQrModal] = useState<{
    name: string;
    amountPaise: number;
    qrUrl: string;
    upiLink: string;
  } | null>(null);

  const cardExportRef = useRef<HTMLDivElement>(null);

  const payer =
    participants.find((p) => p.id === session.payer_participant_id) ??
    participants[0] ??
    null;

  const nonPayers = participants.filter((p) => p.id !== payer?.id);
  const collectedPaise = nonPayers
    .filter((p) => p.paid)
    .reduce(
      (s, p) => s + (split.byParticipantId[p.id]?.displayTotalPaise ?? 0),
      0
    );
  const collectiblePaise = nonPayers.reduce(
    (s, p) => s + (split.byParticipantId[p.id]?.displayTotalPaise ?? 0),
    0
  );

  const roomUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/s/${session.share_slug}`
      : `/s/${session.share_slug}`;

  const badges = computeSessionBadges(snapshot, split);

  async function handleAddPerson(e: React.FormEvent) {
    e.preventDefault();
    if (!newPersonName.trim()) return;
    await onHostAction({ action: 'add_person', name: newPersonName.trim() });
    setNewPersonName('');
  }

  async function handleTogglePersonTag(participantId: string, tag: string) {
    const p = participants.find((x) => x.id === participantId);
    if (!p) return;
    const nextTags = p.tags.includes(tag)
      ? p.tags.filter((t) => t !== tag)
      : [...p.tags, tag];
    await onHostAction({
      action: 'update_participant',
      participantId,
      patch: { tags: nextTags },
    });
  }

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    const scope =
      exScopeType === 'all'
        ? 'all'
        : exScopeType === 'tag'
          ? { tag: exScopeTag }
          : { item: exScopeItem || items[0]?.id || '' };

    if (ruleKind === 'exclude') {
      const who =
        exWhoType === 'tag'
          ? { tag: exWhoTag }
          : [exWhoPerson || participants[0]?.id || ''];
      const whoLabel =
        exWhoType === 'tag'
          ? exWhoTag.replace(/_/g, ' ') + 's'
          : participants.find((p) => p.id === (exWhoPerson || participants[0]?.id))
              ?.name || 'Guest';
      const scopeLabel =
        exScopeType === 'all'
          ? 'all items'
          : exScopeType === 'tag'
            ? `${exScopeTag} items`
            : items.find((i) => i.id === (exScopeItem || items[0]?.id))?.name ||
              'item';

      await onHostAction({
        action: 'add_rule',
        kind: 'exclude',
        definition: { who, scope },
        sourceText: `${whoLabel} excluded from ${scopeLabel}`,
      });
    } else {
      const benId = treatBenId || participants[0]?.id;
      if (!benId) return;
      const benName = participants.find((p) => p.id === benId)?.name || 'Guest';
      const coverers =
        treatCovMode === 'everyone_else'
          ? 'everyone_else'
          : [treatCovPerson || participants[1]?.id || ''];
      const covLabel =
        treatCovMode === 'everyone_else'
          ? 'everyone else'
          : participants.find((p) => p.id === (treatCovPerson || participants[1]?.id))
              ?.name || 'Host';

      await onHostAction({
        action: 'add_rule',
        kind: 'treat',
        definition: {
          beneficiaries: [benId],
          coverers,
          scope,
          split: treatSplit,
        },
        sourceText: `${benName} covered by ${covLabel}`,
      });
    }
    setShowAddRule(false);
  }

  async function handleCopyText(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  async function handleShowQr(personName: string, amountPaise: number) {
    if (!payer?.upi_id) {
      alert('Enter the payer UPI ID first.');
      return;
    }
    const upiLink = buildUpiDeepLink({
      vpa: payer.upi_id,
      payeeName: payer.name,
      amountPaise,
      note: `SettleUp · ${session.title || 'Dinner'}`,
    });
    const qrUrl = await generateUpiQrDataUrl(upiLink);
    setQrModal({ name: personName, amountPaise, qrUrl, upiLink });
  }

  async function handleDownloadImageCard() {
    if (!cardExportRef.current) return;
    const dataUrl = await toPng(cardExportRef.current, {
      backgroundColor: '#141413',
      pixelRatio: 2,
    });
    const link = document.createElement('a');
    link.download = `${(session.title || 'settleup').toLowerCase().replace(/\s+/g, '-')}.png`;
    link.href = dataUrl;
    link.click();
  }

  const exportText = formatWhatsAppSummary({
    session,
    split,
    payerName: payer?.name || 'Host',
    payerUpi: payer?.upi_id,
    format: exportFormat,
    roomUrl,
  });

  const verifyReport = buildClaimVerificationReport(snapshot, split);

  async function handleVerifyAndUnlock() {
    const warnings: string[] = [];
    if (verifyReport.unassignedCount > 0) {
      warnings.push(
        `${verifyReport.unassignedCount} item(s) still unclaimed (${split.unassignedItems
          .map((u) => u.name)
          .slice(0, 3)
          .join(', ')}${verifyReport.unassignedCount > 3 ? '...' : ''}).`
      );
    }
    if (verifyReport.suspiciousClaims.length > 0) {
      warnings.push(...verifyReport.suspiciousClaims.slice(0, 2));
    }
    if (
      warnings.length > 0 &&
      !confirm(
        `${warnings.join('\n')}\n\nUnlock UPI payment anyway?`
      )
    ) {
      return;
    }
    await onHostAction({
      action: 'update_session',
      patch: { status: 'locked' },
    });
  }

  return (
    <div className="space-y-4">
      {/* Participants & Payer */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            People ({participants.length})
            {session.status === 'open' && participants.length > 0 && (
              <span className="ml-2 text-[#4ADE80]">
                {verifyReport.readyParticipants.length}/{participants.length} ready
              </span>
            )}
          </h3>
          {participants.length >= 2 && (
            <button
              type="button"
              onClick={() => setShowMerge((s) => !s)}
              className="text-xs font-mono text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
            >
              Merge duplicate
            </button>
          )}
        </div>

        <form onSubmit={handleAddPerson} className="flex gap-2">
          <input
            type="text"
            value={newPersonName}
            onChange={(e) => setNewPersonName(e.target.value)}
            placeholder="Add friend name (e.g. Friend 1)"
            className="flex-1 px-3 py-1.5 rounded bg-[#10100F] border border-[#2E2C27] text-xs text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
          />
          <button
            type="submit"
            className="px-3 py-1.5 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
          >
            Add
          </button>
        </form>

        {showMerge && (
          <div className="p-2.5 rounded bg-[#10100F] border border-[#2E2C27] space-y-2 text-xs">
            <div className="font-semibold text-[#A8A296]">
              Merge duplicate guest into existing person:
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={mergeSourceId}
                onChange={(e) => setMergeSourceId(e.target.value)}
                className="px-2 py-1 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
              >
                <option value="">Duplicate...</option>
                {participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                value={mergeTargetId}
                onChange={(e) => setMergeTargetId(e.target.value)}
                className="px-2 py-1 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
              >
                <option value="">Keep...</option>
                {participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!mergeSourceId || !mergeTargetId || mergeSourceId === mergeTargetId}
              onClick={async () => {
                await onHostAction({
                  action: 'merge_participants',
                  sourceId: mergeSourceId,
                  targetId: mergeTargetId,
                });
                setShowMerge(false);
                setMergeSourceId('');
                setMergeTargetId('');
              }}
              className="w-full py-1.5 rounded bg-[#D97706] text-[#141413] font-bold disabled:opacity-50 cursor-pointer"
            >
              Merge Claims and Aliases
            </button>
          </div>
        )}

        {participants.length > 0 && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>
              <label className="block text-[10px] font-mono uppercase text-[#757066] mb-1">
                Who paid bill
              </label>
              <select
                value={payer?.id || ''}
                onChange={(e) =>
                  onHostAction({
                    action: 'update_session',
                    patch: { payer_participant_id: e.target.value },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded border border-[#2E2C27] bg-[#10100F] text-xs font-medium text-[#F3EFE6]"
              >
                {participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-mono uppercase text-[#757066] mb-1">
                Payer UPI ID
              </label>
              <input
                type="text"
                defaultValue={payer?.upi_id || ''}
                onBlur={(e) => {
                  if (payer && e.target.value !== (payer.upi_id || '')) {
                    onHostAction({
                      action: 'update_participant',
                      participantId: payer.id,
                      patch: { upi_id: e.target.value.trim() || null },
                    });
                  }
                }}
                placeholder="name@upi"
                className="w-full px-2.5 py-1.5 rounded border border-[#2E2C27] bg-[#10100F] text-xs font-mono text-[#F3EFE6]"
              />
            </div>
          </div>
        )}

        <div className="space-y-1.5 pt-1">
          {participants.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between gap-2 text-xs py-1.5 border-b border-[#2E2C27] last:border-0"
            >
              <span className="font-semibold text-[#F3EFE6] truncate">
                {p.name}
                {p.id === payer?.id && (
                  <span className="ml-2 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#261F10] border border-[#4F3D17] text-[#FBBF24]">
                    Payer
                  </span>
                )}
                {isParticipantReady(p) && (
                  <span className="ml-1.5 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80]">
                    Ready
                  </span>
                )}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {(['non_drinker', 'vegetarian'] as const).map((tag) => {
                  const active = p.tags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => handleTogglePersonTag(p.id, tag)}
                      className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase border cursor-pointer ${
                        active
                          ? 'bg-[#261F10] text-[#FBBF24] border-[#4F3D17]'
                          : 'bg-[#10100F] text-[#757066] border-[#2E2C27] hover:text-[#F3EFE6]'
                      }`}
                    >
                      {tag === 'non_drinker' ? 'No alcohol' : 'Veg'}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() =>
                    onHostAction({ action: 'delete_participant', participantId: p.id })
                  }
                  aria-label={`Remove ${p.name}`}
                  className="p-1 text-[#757066] hover:text-[#F87171] cursor-pointer"
                >
                  <TrashMark className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Rules & Treat Mode */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            Rules and Treats ({rules.length})
          </h3>
          <button
            type="button"
            onClick={() => setShowAddRule((s) => !s)}
            className="text-xs font-semibold text-[#D97706] hover:text-[#E58A17] cursor-pointer"
          >
            + Add Rule
          </button>
        </div>

        {split.treatErrors.length > 0 && (
          <div className="p-2.5 rounded bg-[#281414] border border-[#522323] text-xs text-[#F87171]">
            {split.treatErrors.join(' ')}
          </div>
        )}

        {split.treatConfirmations.map((tc) => (
          <div
            key={tc.ruleId}
            className="p-2.5 rounded bg-[#261F10] border border-[#4F3D17] text-xs font-medium text-[#FBBF24]"
          >
            {tc.summary}
          </div>
        ))}

        {rules.length === 0 ? (
          <p className="text-xs text-[#757066]">
            No active rules. Add rules by text or tap + Add Rule.
          </p>
        ) : (
          <div className="space-y-2">
            {rules.map((r) => (
              <div
                key={r.id}
                className={`p-2.5 rounded border text-xs flex items-center justify-between gap-2 ${
                  r.active
                    ? 'bg-[#10100F] border-[#2E2C27] text-[#F3EFE6]'
                    : 'bg-[#141413] border-[#2E2C27] text-[#757066]'
                }`}
              >
                <div className="min-w-0">
                  <span className="inline-block mr-2 px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-[#1C1B19] border border-[#2E2C27] text-[#D97706]">
                    {r.kind}
                  </span>
                  <span>{r.source_text || JSON.stringify(r.definition)}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="checkbox"
                    checked={r.active}
                    onChange={(e) =>
                      onHostAction({
                        action: 'update_rule',
                        ruleId: r.id,
                        patch: { active: e.target.checked },
                      })
                    }
                    className="accent-[#D97706] cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onHostAction({ action: 'delete_rule', ruleId: r.id })
                    }
                    aria-label="Delete rule"
                    className="text-[#757066] hover:text-[#F87171] cursor-pointer"
                  >
                    <TrashMark className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {showAddRule && (
          <form
            onSubmit={handleCreateRule}
            className="p-3 rounded bg-[#10100F] border border-[#2E2C27] space-y-2.5 text-xs"
          >
            <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#1C1B19] border border-[#2E2C27] rounded">
              <button
                type="button"
                onClick={() => setRuleKind('exclude')}
                className={`py-1 rounded font-semibold cursor-pointer ${
                  ruleKind === 'exclude' ? 'bg-[#D97706] text-[#141413]' : 'text-[#A8A296]'
                }`}
              >
                Exclude Rule
              </button>
              <button
                type="button"
                onClick={() => setRuleKind('treat')}
                className={`py-1 rounded font-semibold cursor-pointer ${
                  ruleKind === 'treat' ? 'bg-[#D97706] text-[#141413]' : 'text-[#A8A296]'
                }`}
              >
                Treat Mode
              </button>
            </div>

            {ruleKind === 'exclude' ? (
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={exWhoType}
                  onChange={(e) => setExWhoType(e.target.value as 'tag' | 'person')}
                  className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                >
                  <option value="tag">People with tag</option>
                  <option value="person">Specific person</option>
                </select>
                {exWhoType === 'tag' ? (
                  <select
                    value={exWhoTag}
                    onChange={(e) => setExWhoTag(e.target.value)}
                    className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                  >
                    <option value="non_drinker">Non-drinkers</option>
                    <option value="vegetarian">Vegetarians</option>
                  </select>
                ) : (
                  <select
                    value={exWhoPerson || participants[0]?.id || ''}
                    onChange={(e) => setExWhoPerson(e.target.value)}
                    className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                  >
                    {participants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={treatBenId || participants[0]?.id || ''}
                    onChange={(e) => setTreatBenId(e.target.value)}
                    className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                  >
                    {participants.map((p) => (
                      <option key={p.id} value={p.id}>
                        Cover: {p.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={treatCovMode}
                    onChange={(e) =>
                      setTreatCovMode(e.target.value as 'everyone_else' | 'person')
                    }
                    className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                  >
                    <option value="everyone_else">By everyone else</option>
                    <option value="person">By one person</option>
                  </select>
                </div>
                {treatCovMode === 'person' && (
                  <select
                    value={treatCovPerson || participants[1]?.id || ''}
                    onChange={(e) => setTreatCovPerson(e.target.value)}
                    className="w-full px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                  >
                    {participants.map((p) => (
                      <option key={p.id} value={p.id}>
                        Coverer: {p.name}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[#A8A296]">Coverers split:</span>
                  <select
                    value={treatSplit}
                    onChange={(e) =>
                      setTreatSplit(e.target.value as 'equal' | 'proportional')
                    }
                    className="px-2 py-1 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                  >
                    <option value="equal">Equal</option>
                    <option value="proportional">Proportional</option>
                  </select>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <select
                value={exScopeType}
                onChange={(e) =>
                  setExScopeType(e.target.value as 'tag' | 'item' | 'all')
                }
                className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
              >
                <option value="tag">Items tagged</option>
                <option value="item">Specific item</option>
                {ruleKind === 'treat' && <option value="all">Entire bill</option>}
              </select>
              {exScopeType === 'tag' && (
                <select
                  value={exScopeTag}
                  onChange={(e) => setExScopeTag(e.target.value)}
                  className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                >
                  <option value="alcohol">Alcohol</option>
                  <option value="non_veg">Non-veg</option>
                  <option value="beverage">Beverages</option>
                  <option value="dessert">Dessert</option>
                </select>
              )}
              {exScopeType === 'item' && (
                <select
                  value={exScopeItem || items[0]?.id || ''}
                  onChange={(e) => setExScopeItem(e.target.value)}
                  className="px-2 py-1.5 rounded border border-[#2E2C27] bg-[#1C1B19] text-[#F3EFE6]"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddRule(false)}
                className="px-2 py-1 text-[#A8A296] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1 rounded bg-[#D97706] text-[#141413] font-bold cursor-pointer"
              >
                Save Rule
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Live Split & Settlement Ledger */}
      <div
        ref={cardExportRef}
        className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
              Bill Split
            </h3>
            <div className="font-display text-xl font-bold text-[#F3EFE6] tabular-nums mt-0.5">
              {formatPaise(split.grandTotalPaise, session.currency)}
            </div>
            {collectiblePaise > 0 && (
              <p className="text-xs font-mono text-[#4ADE80]">
                {formatPaise(collectedPaise, session.currency)} of{' '}
                {formatPaise(collectiblePaise, session.currency)} collected
              </p>
            )}
          </div>
          <label className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#A8A296] cursor-pointer">
            <input
              type="checkbox"
              checked={session.round_up_display}
              onChange={(e) =>
                onHostAction({
                  action: 'update_session',
                  patch: { round_up_display: e.target.checked },
                })
              }
              className="accent-[#D97706]"
            />
            Round ₹1
          </label>
        </div>

        {session.round_up_display && split.displaySurplusPaise > 0 && (
          <div className="text-[11px] font-mono text-[#FBBF24] bg-[#261F10] border border-[#4F3D17] px-2.5 py-1.5 rounded">
            Rounded up to next ₹1. Surplus:{' '}
            {formatPaise(split.displaySurplusPaise, session.currency)}
          </div>
        )}

        {session.status === 'open' && (
          <div className="rounded border border-[#2E2C27] bg-[#10100F] p-3 space-y-2">
            {(verifyReport.unassignedCount > 0 ||
              verifyReport.suspiciousClaims.length > 0 ||
              verifyReport.pendingNonPayers.length > 0) ? (
              <ul className="text-[11px] space-y-1 text-[#FBBF24] list-disc pl-4">
                {verifyReport.unassignedCount > 0 && (
                  <li>
                    {verifyReport.unassignedCount} unclaimed item
                    {verifyReport.unassignedCount > 1 ? 's' : ''}:{' '}
                    {split.unassignedItems
                      .map((u) => u.name)
                      .slice(0, 3)
                      .join(', ')}
                    {verifyReport.unassignedCount > 3 ? '...' : ''}
                  </li>
                )}
                {verifyReport.suspiciousClaims.map((msg, idx) => (
                  <li key={idx}>{msg}</li>
                ))}
                {verifyReport.pendingNonPayers.length > 0 && (
                  <li className="text-[#A8A296]">
                    Waiting on {verifyReport.pendingNonPayers.length} to tap Done:{' '}
                    {verifyReport.pendingNonPayers.map((x) => x.name).join(', ')}
                  </li>
                )}
              </ul>
            ) : (
              <div className="text-[11px] text-[#4ADE80]">
                All items claimed and all friends verified. Ready to unlock payment.
              </div>
            )}
            <button
              type="button"
              onClick={handleVerifyAndUnlock}
              className="w-full py-2 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-xs font-bold cursor-pointer"
            >
              Verify &amp; Unlock Payment
            </button>
          </div>
        )}

        {session.status === 'locked' && (
          <div className="rounded border border-[#234730] bg-[#14261B] px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[#4ADE80] font-medium">
              Payment unlocked. Friends can view UPI QR &amp; pay.
            </span>
            <button
              type="button"
              onClick={() =>
                onHostAction({
                  action: 'update_session',
                  patch: { status: 'open' },
                })
              }
              className="px-2 py-1 rounded bg-[#10100F] border border-[#234730] text-[#F3EFE6] font-semibold shrink-0 cursor-pointer"
            >
              Re-open
            </button>
          </div>
        )}

        <div className="divide-y divide-[#2E2C27] border-t border-[#2E2C27]">
          {split.perPerson.map((ps) => {
            const p = participants.find((x) => x.id === ps.participantId);
            const isExpanded = expandedPerson === ps.participantId;
            const isPayer = ps.participantId === payer?.id;

            return (
              <div key={ps.participantId} className="py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedPerson(isExpanded ? null : ps.participantId)
                    }
                    className="flex items-center gap-1.5 text-left min-w-0 cursor-pointer"
                  >
                    <ChevronMark
                      up={isExpanded}
                      className="w-3.5 h-3.5 text-[#A8A296] shrink-0"
                    />
                    <span className="font-semibold text-sm text-[#F3EFE6] truncate">
                      {ps.name}
                    </span>
                    {p?.paid && (
                      <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80]">
                        Paid
                      </span>
                    )}
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono font-bold text-sm text-[#F3EFE6] tabular-nums">
                      {formatPaise(ps.displayTotalPaise, session.currency)}
                    </span>

                    {!isPayer && ps.displayTotalPaise > 0 && (
                      <>
                        {payer?.upi_id && (
                          <button
                            type="button"
                            onClick={() =>
                              handleShowQr(ps.name, ps.displayTotalPaise)
                            }
                            aria-label={`Show UPI QR for ${ps.name}`}
                            className="p-1.5 rounded bg-[#10100F] border border-[#2E2C27] text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
                          >
                            <QrMark className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(
                              `rem_${ps.participantId}`,
                              buildUpiReminderText({
                                personName: ps.name,
                                amountPaise: ps.displayTotalPaise,
                                title: session.title || 'Dinner',
                                vpa: payer?.upi_id,
                                roomUrl,
                              })
                            )
                          }
                          className="px-2 py-1 rounded bg-[#10100F] border border-[#2E2C27] text-[10px] font-mono text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
                        >
                          {copiedKey === `rem_${ps.participantId}` ? 'Copied' : 'Remind'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onHostAction({
                              action: 'update_participant',
                              participantId: ps.participantId,
                              patch: {
                                paid: !p?.paid,
                                paid_at: !p?.paid ? new Date().toISOString() : null,
                                paid_source: !p?.paid ? 'host' : null,
                              },
                            })
                          }
                          className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                            p?.paid
                              ? 'bg-[#14261B] border border-[#234730] text-[#4ADE80]'
                              : 'bg-[#D97706] text-[#141413]'
                          }`}
                        >
                          {p?.paid ? 'Settled' : 'Mark Paid'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="pl-5 pr-1 space-y-1 text-xs text-[#A8A296]">
                    {ps.lines.length === 0 ? (
                      <div className="italic text-[#757066]">No items assigned</div>
                    ) : (
                      ps.lines.map((l, idx) => (
                        <div key={idx} className="flex justify-between gap-2">
                          <span>
                            {l.label}
                            {l.ratioLabel ? ` (${l.ratioLabel})` : ''}
                          </span>
                          <span
                            className={`font-mono tabular-nums ${
                              l.amountPaise < 0 ? 'text-[#4ADE80]' : 'text-[#F3EFE6]'
                            }`}
                          >
                            {formatPaise(l.amountPaise, session.currency)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Fun Settle Stats */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            Session Stats (Opt-in)
          </span>
          <label className="inline-flex items-center gap-1.5 text-xs text-[#A8A296] cursor-pointer">
            <input
              type="checkbox"
              checked={session.fun_stats}
              onChange={(e) =>
                onHostAction({
                  action: 'update_session',
                  patch: { fun_stats: e.target.checked },
                })
              }
              className="accent-[#D97706]"
            />
            Enable
          </label>
        </div>
        {session.fun_stats && (
          <div className="space-y-2">
            {badges.length === 0 ? (
              <p className="text-xs text-[#757066]">
                Stats appear once participants mark payments settled.
              </p>
            ) : (
              badges.map((b) => (
                <div
                  key={b.id}
                  className="p-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-xs"
                >
                  <div className="font-semibold text-[#D97706]">{b.title}</div>
                  <div className="text-[#A8A296]">{b.subtitle}</div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* WhatsApp & Image Card Export */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            Export Summary
          </h3>
          <div className="inline-flex rounded bg-[#10100F] border border-[#2E2C27] p-0.5 text-[11px]">
            {(['compact', 'itemized', 'paragraph'] as ExportFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setExportFormat(fmt)}
                className={`px-2 py-1 rounded font-semibold capitalize cursor-pointer ${
                  exportFormat === fmt
                    ? 'bg-[#D97706] text-[#141413]'
                    : 'text-[#A8A296]'
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
        </div>

        <pre className="p-3 rounded bg-[#10100F] border border-[#2E2C27] text-xs font-mono whitespace-pre-wrap text-[#F3EFE6] max-h-52 overflow-y-auto">
          {exportText}
        </pre>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => handleCopyText('wa_export', exportText)}
            className="py-2 px-3 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
          >
            {copiedKey === 'wa_export' ? 'Copied' : 'Copy Text'}
          </button>
          <a
            href={buildWhatsAppShareUrl(exportText)}
            target="_blank"
            rel="noopener noreferrer"
            className="py-2 px-3 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80] text-xs font-bold text-center"
          >
            WhatsApp
          </a>
          <button
            type="button"
            onClick={handleDownloadImageCard}
            className="py-2 px-3 rounded bg-[#10100F] border border-[#2E2C27] text-[#F3EFE6] text-xs font-semibold cursor-pointer"
          >
            Card PNG
          </button>
        </div>
      </div>

      {/* QR Payment Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-sm bg-[#1C1B19] border border-[#2E2C27] rounded-t-lg sm:rounded-lg p-6 space-y-4 text-center">
            <div className="flex items-center justify-between">
              <h4 className="font-display text-lg font-bold text-[#F3EFE6]">
                UPI QR for {qrModal.name}
              </h4>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                aria-label="Close QR dialog"
                className="p-1.5 rounded text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
              >
                <CloseMark className="w-4 h-4" />
              </button>
            </div>
            <div className="font-mono text-2xl font-bold text-[#D97706] tabular-nums">
              {formatPaise(qrModal.amountPaise, session.currency)}
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrModal.qrUrl}
              alt="UPI QR Code"
              className="mx-auto w-52 h-52 rounded border border-[#2E2C27] bg-white p-2"
            />
            <p className="text-xs text-[#A8A296]">
              Scan with GPay, PhonePe, Paytm, or BHIM
            </p>
            <a
              href={qrModal.upiLink}
              className="block w-full py-3 rounded bg-[#D97706] text-[#141413] text-sm font-bold"
            >
              Open UPI App
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
