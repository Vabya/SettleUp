'use client';

import { useState } from 'react';
import { TrashMark } from '@/components/Marks';
import { formatPaise, rupeesToPaise } from '@/lib/split/allocate';
import type { SplitResult } from '@/lib/split/computeSplit';
import type { PreviewEntry, ResolvedActionPayload } from '@/lib/ai/resolver';
import type { Item, SessionSnapshot } from '@/lib/types';

const AVAILABLE_TAGS = [
  'veg',
  'non_veg',
  'alcohol',
  'beverage',
  'starter',
  'main',
  'dessert',
];

interface Props {
  snapshot: SessionSnapshot;
  split: SplitResult;
  hostToken: string;
  onSnapshotChange: (snap: SessionSnapshot) => void;
  onHostAction: (payload: Record<string, unknown>) => Promise<void>;
}

export function InstructAndItemsPanel({
  snapshot,
  split,
  hostToken,
  onSnapshotChange,
  onHostAction,
}: Props) {
  const { session, items, participants, claims, preorders, ops_log } = snapshot;

  const [instruction, setInstruction] = useState('');
  const [parsing, setParsing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<PreviewEntry[]>([]);
  const [parseMode, setParseMode] = useState<'gemini' | 'heuristic' | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const [showAddItem, setShowAddItem] = useState(false);
  const [newName, setNewName] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newRupees, setNewRupees] = useState('');
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRupees, setEditRupees] = useState('');
  const [tagMenuId, setTagMenuId] = useState<string | null>(null);
  const [shareEditor, setShareEditor] = useState<{
    itemId: string;
    participantId: string;
  } | null>(null);

  const [matchingPreorders, setMatchingPreorders] = useState(false);

  const SHARE_PRESETS = [
    { label: '1/4', weight: 0.25 },
    { label: '1/3', weight: 0.3333 },
    { label: '1/2', weight: 0.5 },
    { label: '1x', weight: 1 },
    { label: '2x', weight: 2 },
    { label: '3x', weight: 3 },
  ];

  function formatWeightLabel(w: number): string {
    if (Math.abs(w - 0.25) < 0.01) return '1/4';
    if (Math.abs(w - 1 / 3) < 0.02) return '1/3';
    if (Math.abs(w - 0.5) < 0.01) return '1/2';
    return `${Number(w.toFixed(2))}x`;
  }

  async function handleParse(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!instruction.trim()) return;
    setParseError(null);
    setParsing(true);
    try {
      const res = await fetch('/api/instruct/parse', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-host-token': hostToken,
        },
        body: JSON.stringify({
          sessionId: session.id,
          instruction: instruction.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Parse failed');
      setPreview(data.preview || []);
      setParseMode(data.mode === 'gemini' || data.mode === 'heuristic' ? data.mode : null);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Could not parse');
    } finally {
      setParsing(false);
    }
  }

  async function handleApplyPreview(entriesToApply?: PreviewEntry[]) {
    const targetEntries = entriesToApply ?? preview;
    const readyActions = targetEntries
      .filter((p) => p.status === 'ready' && p.action)
      .map((p) => p.action as ResolvedActionPayload);

    if (readyActions.length === 0) return;
    setApplying(true);
    try {
      const res = await fetch('/api/instruct/apply', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-host-token': hostToken,
        },
        body: JSON.stringify({
          sessionId: session.id,
          actions: readyActions,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Apply failed');
      if (data.snapshot) onSnapshotChange(data.snapshot);
      setPreview([]);
      setParseMode(null);
      setInstruction('');
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Apply failed');
    } finally {
      setApplying(false);
    }
  }

  async function handleAddUnknownPerson(entry: PreviewEntry) {
    if (!entry.suggestedNewPerson) return;
    await onHostAction({
      action: 'add_person',
      name: entry.suggestedNewPerson,
    });
    await handleParse();
  }

  async function handleResolveClarification(entryId: string, itemLabel: string) {
    const nextInstruction = `${instruction.trim()} (${itemLabel})`;
    setInstruction(nextInstruction);
    setPreview((prev) => prev.filter((p) => p.id !== entryId));
  }

  async function handleUndoLast() {
    const res = await fetch(`/api/sessions/${session.id}/undo`, {
      method: 'POST',
      headers: { 'x-host-token': hostToken },
    });
    const data = await res.json();
    if (res.ok && data.snapshot) {
      onSnapshotChange(data.snapshot);
    }
  }

  async function handleAddManualItem(e: React.FormEvent) {
    e.preventDefault();
    const rupees = Number(newRupees);
    const qty = Math.max(1, Number(newQty) || 1);
    if (!newName.trim() || !Number.isFinite(rupees) || rupees <= 0) return;
    const totalPaise = rupeesToPaise(rupees);
    await onHostAction({
      action: 'add_item',
      receiptId: null,
      name: newName.trim(),
      qty,
      unitPricePaise: Math.round(totalPaise / qty),
      lineTotalPaise: totalPaise,
      tags: [],
    });
    setNewName('');
    setNewQty('1');
    setNewRupees('');
    setShowAddItem(false);
  }

  async function handleSaveItemEdit(item: Item) {
    const rupees = Number(editRupees);
    if (!editName.trim() || !Number.isFinite(rupees)) return;
    const totalPaise = rupeesToPaise(rupees);
    await onHostAction({
      action: 'update_item',
      itemId: item.id,
      patch: {
        name: editName.trim(),
        line_total_paise: totalPaise,
        unit_price_paise:
          item.qty > 0 ? Math.round(totalPaise / item.qty) : totalPaise,
      },
    });
    setEditingItemId(null);
  }

  async function handleToggleItemTag(item: Item, tag: string) {
    const has = item.tags.includes(tag);
    const next = has ? item.tags.filter((t) => t !== tag) : [...item.tags, tag];
    await onHostAction({
      action: 'update_item',
      itemId: item.id,
      patch: { tags: next, tags_source: 'user' },
    });
  }

  async function handleRunPreorderMatch() {
    setMatchingPreorders(true);
    try {
      const res = await fetch('/api/preorder/match', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-host-token': hostToken,
        },
        body: JSON.stringify({ mode: 'run', sessionId: session.id }),
      });
      const data = await res.json();
      if (res.ok && data.snapshot) onSnapshotChange(data.snapshot);
    } finally {
      setMatchingPreorders(false);
    }
  }

  async function handleConfirmPreorder(preorderId: string, itemId: string | null) {
    const res = await fetch('/api/preorder/match', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-host-token': hostToken,
      },
      body: JSON.stringify({
        mode: 'confirm_one',
        sessionId: session.id,
        preorderId,
        itemId,
      }),
    });
    const data = await res.json();
    if (res.ok && data.snapshot) onSnapshotChange(data.snapshot);
  }

  async function handleApplyPreordersToClaims() {
    const res = await fetch('/api/preorder/match', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-host-token': hostToken,
      },
      body: JSON.stringify({
        mode: 'apply_to_claims',
        sessionId: session.id,
        moveToOpen: true,
      }),
    });
    const data = await res.json();
    if (res.ok && data.snapshot) onSnapshotChange(data.snapshot);
  }

  const matchedPreordersCount = preorders.filter(
    (p) => p.match_status === 'auto' || p.match_status === 'confirmed'
  ).length;

  return (
    <div className="space-y-4">
      {split.warnings.length > 0 && (
        <div className="rounded-lg bg-[#261F10] border border-[#4F3D17] p-3.5 space-y-1">
          {split.warnings.map((w, i) => (
            <div key={i} className="text-xs font-semibold text-[#FBBF24]">
              [Warning] {w}
            </div>
          ))}
        </div>
      )}

      {/* Pre-order Matcher Card */}
      {preorders.length > 0 && (
        <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-mono uppercase tracking-wider text-[#F3EFE6]">
                Pre-orders ({matchedPreordersCount}/{preorders.length} matched)
              </h3>
              <p className="text-xs text-[#A8A296]">
                Match table pre-orders to scanned receipt lines.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRunPreorderMatch}
                disabled={matchingPreorders || items.length === 0}
                className="px-3 py-1.5 rounded bg-[#D97706] text-[#141413] text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {matchingPreorders ? 'Matching...' : 'Run Matcher'}
              </button>
              {matchedPreordersCount > 0 && (
                <button
                  type="button"
                  onClick={handleApplyPreordersToClaims}
                  className="px-3 py-1.5 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80] text-xs font-bold cursor-pointer"
                >
                  Apply and Open Room
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2 max-h-60 overflow-y-auto">
            {preorders.map((po) => {
              const who =
                participants.find((p) => p.id === po.participant_id)?.name || 'Guest';
              const matchedItem = items.find((i) => i.id === po.matched_item_id);
              return (
                <div
                  key={po.id}
                  className="bg-[#10100F] rounded border border-[#2E2C27] p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <span className="font-bold text-[#F3EFE6]">{who}</span>:{' '}
                    <span className="text-[#A8A296]">&ldquo;{po.raw_text}&rdquo;</span>
                    <span className="ml-1.5 font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#1C1B19] text-[#A8A296]">
                      x{po.qty}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {po.match_status === 'suggested' && matchedItem && (
                      <button
                        type="button"
                        onClick={() => handleConfirmPreorder(po.id, matchedItem.id)}
                        className="px-2 py-1 rounded bg-[#261F10] border border-[#4F3D17] text-[#FBBF24] font-semibold cursor-pointer"
                      >
                        Confirm: {matchedItem.name}?
                      </button>
                    )}
                    <select
                      value={po.matched_item_id || ''}
                      onChange={(e) =>
                        handleConfirmPreorder(po.id, e.target.value || null)
                      }
                      className="px-2 py-1 rounded border border-[#2E2C27] text-xs bg-[#1C1B19] text-[#F3EFE6] max-w-[170px]"
                    >
                      <option value="">Unmatched</option>
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.name} ({formatPaise(it.line_total_paise)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Command Bar: Say Who Had What */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            Say Who Had What
          </h3>
          {ops_log.length > 0 && (
            <button
              type="button"
              onClick={handleUndoLast}
              className="text-xs font-mono text-[#A8A296] hover:text-[#F3EFE6] px-2 py-1 rounded border border-[#2E2C27] cursor-pointer"
            >
              Undo last
            </button>
          )}
        </div>

        <div className="text-[11px] font-mono text-[#757066] leading-relaxed overflow-x-auto whitespace-nowrap">
          <span className="text-[#A8A296]">Item / Name1 Name2</span>
          {' · '}
          <span className="text-[#A8A296]">Item / Name1 1, Name2 0.5</span>
          {' · '}
          <span className="text-[#A8A296]">Item / everyone except Name</span>
          {' · '}
          <span className="text-[#A8A296]">+ Extra Item 150/- / Name1 Name2</span>
        </div>

        <form onSubmit={handleParse} className="space-y-2.5">
          <textarea
            rows={4}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder={'Cheese omelette / Rahul Priya\nMasala kulcha / Rahul 1, Priya 0.5\nDragon chicken / everyone except Priya\n+ Ice cream 150/- / Rahul Priya'}
            className="w-full px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {['rest split among all', 'non-drinkers skip beer'].map((quick) => (
                <button
                  key={quick}
                  type="button"
                  onClick={() => setInstruction(quick)}
                  className="px-2 py-1 rounded bg-[#10100F] border border-[#2E2C27] hover:border-[#47443C] text-[11px] font-mono text-[#A8A296] cursor-pointer"
                >
                  {quick}
                </button>
              ))}
            </div>
            <button
              type="submit"
              disabled={parsing || !instruction.trim()}
              className="px-4 py-2 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-xs font-bold disabled:opacity-50 shrink-0 cursor-pointer"
            >
              {parsing ? 'Parsing...' : 'Preview Changes'}
            </button>
          </div>
        </form>

        {parseError && (
          <div className="text-xs font-medium text-[#F87171]">{parseError}</div>
        )}

        {preview.length > 0 && (
          <div className="rounded border border-[#2E2C27] bg-[#10100F] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#A8A296]">
                Diff Preview (Unapplied)
              </div>
              {parseMode && (
                <span
                  className={`px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase tracking-wider ${
                    parseMode === 'gemini'
                      ? 'border-[#4F3D17] bg-[#261F10] text-[#FBBF24]'
                      : 'border-[#2E2C27] bg-[#1C1B19] text-[#A8A296]'
                  }`}
                >
                  {parseMode === 'gemini' ? 'Gemini AI' : 'Local Parser'}
                </span>
              )}
            </div>
            <div className="space-y-1.5 max-h-80 overflow-y-auto">
              {preview.map((entry) => (
                <div
                  key={entry.id}
                  className={`px-3 py-2 rounded text-xs flex flex-col gap-1.5 border ${
                    entry.status === 'ready'
                      ? entry.symbol === '⚑'
                        ? 'bg-[#261F10] text-[#FBBF24] border-[#4F3D17]'
                        : 'bg-[#14261B] text-[#4ADE80] border-[#234730]'
                      : 'bg-[#1C1B19] text-[#F3EFE6] border-[#47443C]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      <span className="mr-1.5 font-mono font-bold">
                        [{entry.symbol === '⚑' ? 'RULE' : entry.symbol}]
                      </span>
                      <span className="text-[#F3EFE6]">{entry.summary}</span>
                    </span>
                    {entry.detail && (
                      <span className="font-mono font-bold tabular-nums shrink-0">
                        {entry.detail}
                      </span>
                    )}
                  </div>

                  {entry.status === 'new_person' && entry.suggestedNewPerson && (
                    <div>
                      <button
                        type="button"
                        onClick={() => handleAddUnknownPerson(entry)}
                        className="px-2.5 py-1 rounded bg-[#D97706] text-[#141413] text-[11px] font-bold cursor-pointer"
                      >
                        + Add {entry.suggestedNewPerson}
                      </button>
                    </div>
                  )}

                  {entry.status === 'clarify' &&
                    entry.clarifyOptions &&
                    entry.clarifyOptions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {entry.clarifyOptions.map((opt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() =>
                              handleResolveClarification(entry.id, opt.label)
                            }
                            className="px-2.5 py-1 rounded bg-[#252420] border border-[#47443C] hover:border-[#D97706] text-[#F3EFE6] text-[11px] font-mono cursor-pointer"
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPreview([])}
                className="px-3 py-1.5 rounded text-xs font-semibold text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={applying || !preview.some((p) => p.status === 'ready')}
                onClick={() => handleApplyPreview()}
                className="px-4 py-1.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {applying ? 'Applying...' : 'Apply Changes'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Items & Tap-to-Assign Grid */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
              Line Items ({items.length})
            </h3>
            {split.unassignedPaise > 0 && (
              <p className="text-xs font-mono text-[#FBBF24] mt-0.5">
                Unassigned: {formatPaise(split.unassignedPaise, session.currency)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowAddItem((s) => !s)}
            className="px-3 py-1.5 rounded bg-[#10100F] text-[#D97706] border border-[#2E2C27] hover:border-[#D97706] text-xs font-bold cursor-pointer"
          >
            + Add Item
          </button>
        </div>

        {showAddItem && (
          <form
            onSubmit={handleAddManualItem}
            className="p-3 rounded bg-[#10100F] border border-[#2E2C27] space-y-2"
          >
            <div className="grid grid-cols-12 gap-2">
              <input
                type="text"
                placeholder="Off-receipt item (e.g. Auto fare)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                className="col-span-6 px-2.5 py-1.5 rounded border border-[#2E2C27] text-xs bg-[#1C1B19] text-[#F3EFE6]"
              />
              <input
                type="number"
                min="1"
                placeholder="Qty"
                value={newQty}
                onChange={(e) => setNewQty(e.target.value)}
                className="col-span-2 px-2 py-1.5 rounded border border-[#2E2C27] text-xs font-mono bg-[#1C1B19] text-[#F3EFE6]"
              />
              <input
                type="number"
                step="0.01"
                placeholder="Total"
                value={newRupees}
                onChange={(e) => setNewRupees(e.target.value)}
                required
                className="col-span-4 px-2.5 py-1.5 rounded border border-[#2E2C27] text-xs font-mono bg-[#1C1B19] text-[#F3EFE6]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddItem(false)}
                className="px-2.5 py-1 text-xs text-[#A8A296] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
              >
                Add Item
              </button>
            </div>
          </form>
        )}

        {items.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#757066]">
            No items yet. Upload a receipt or use + Add Item above.
          </div>
        ) : (
          <div className="space-y-2.5">
            {items.map((item) => {
              const itemClaims = claims.filter((c) => c.item_id === item.id);
              const excludedMap = new Map(
                split.excludedFromItems
                  .filter((e) => e.itemId === item.id)
                  .map((e) => [e.participantId, e.reason])
              );
              const isUnassigned = split.unassignedItems.some(
                (u) => u.itemId === item.id
              );

              return (
                <div
                  key={item.id}
                  className={`rounded border p-3 space-y-2.5 ${
                    isUnassigned
                      ? 'border-[#4F3D17] bg-[#261F10]/50'
                      : 'border-[#2E2C27] bg-[#10100F]'
                  }`}
                >
                  {editingItemId === item.id ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="flex-1 px-2.5 py-1 rounded border border-[#47443C] bg-[#1C1B19] text-sm text-[#F3EFE6]"
                      />
                      <input
                        type="number"
                        step="0.01"
                        value={editRupees}
                        onChange={(e) => setEditRupees(e.target.value)}
                        className="w-24 px-2.5 py-1 rounded border border-[#47443C] bg-[#1C1B19] text-sm font-mono text-[#F3EFE6]"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveItemEdit(item)}
                        className="px-3 py-1 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingItemId(null)}
                        className="px-2 py-1 text-xs text-[#A8A296] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-sm text-[#F3EFE6]">
                            {item.name}
                          </span>
                          {item.qty !== 1 && (
                            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#1C1B19] border border-[#2E2C27] text-[#A8A296]">
                              x{item.qty}
                            </span>
                          )}
                          {item.receipt_id === null && (
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border border-[#47443C] text-[#A8A296]">
                              Off-receipt
                            </span>
                          )}
                          {item.tags.map((t) => (
                            <span
                              key={t}
                              className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${
                                t === 'alcohol'
                                  ? 'border-[#522323] bg-[#281414] text-[#F87171]'
                                  : t === 'veg'
                                    ? 'border-[#234730] bg-[#14261B] text-[#4ADE80]'
                                    : 'border-[#2E2C27] bg-[#1C1B19] text-[#A8A296]'
                              }`}
                            >
                              {t.replace(/_/g, ' ')}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono font-bold text-sm text-[#F3EFE6] tabular-nums mr-1">
                          {formatPaise(item.line_total_paise, session.currency)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setTagMenuId(tagMenuId === item.id ? null : item.id)
                          }
                          className="px-1.5 py-0.5 rounded border border-[#2E2C27] text-[10px] font-mono text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
                        >
                          Tag
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingItemId(item.id);
                            setEditName(item.name);
                            setEditRupees((item.line_total_paise / 100).toFixed(2));
                          }}
                          className="px-1.5 py-0.5 rounded border border-[#2E2C27] text-[10px] font-mono text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onHostAction({ action: 'delete_item', itemId: item.id })
                          }
                          aria-label={`Delete ${item.name}`}
                          className="p-1 rounded text-[#757066] hover:text-[#F87171] cursor-pointer"
                        >
                          <TrashMark className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {tagMenuId === item.id && (
                    <div className="flex flex-wrap gap-1.5 pt-1.5 border-t border-[#2E2C27]">
                      {AVAILABLE_TAGS.map((tag) => {
                        const active = item.tags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => handleToggleItemTag(item, tag)}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase border cursor-pointer ${
                              active
                                ? 'bg-[#D97706] text-[#141413] border-[#D97706] font-bold'
                                : 'bg-[#1C1B19] text-[#A8A296] border-[#2E2C27]'
                            }`}
                          >
                            {tag.replace(/_/g, ' ')}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Participant Chips */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onHostAction({
                          action:
                            itemClaims.length === participants.length
                              ? 'clear_item_claims'
                              : 'assign_all_to_item',
                          itemId: item.id,
                        })
                      }
                      className={`px-2.5 py-1 rounded text-xs font-mono border cursor-pointer ${
                        participants.length > 0 &&
                        itemClaims.length === participants.length
                          ? 'bg-[#F3EFE6] text-[#141413] border-[#F3EFE6] font-bold'
                          : 'bg-[#1C1B19] text-[#A8A296] border-[#2E2C27] hover:text-[#F3EFE6]'
                      }`}
                    >
                      All
                    </button>

                    {participants.map((p) => {
                      const claim = itemClaims.find((c) => c.participant_id === p.id);
                      const excludedReason = excludedMap.get(p.id);

                      if (excludedReason) {
                        return (
                          <span
                            key={p.id}
                            title={excludedReason}
                            className="px-2.5 py-1 rounded text-xs font-medium bg-[#1C1B19] text-[#757066] line-through border border-[#2E2C27]"
                          >
                            {p.name}
                          </span>
                        );
                      }

                      return (
                        <div key={p.id} className="inline-flex items-center">
                          <button
                            type="button"
                            onClick={() =>
                              onHostAction({
                                action: 'set_claim',
                                itemId: item.id,
                                participantId: p.id,
                                weight: claim ? 0 : 1,
                              })
                            }
                            className={`px-2.5 py-1 text-xs font-semibold border cursor-pointer ${
                              claim
                                ? 'bg-[#D97706] text-[#141413] border-[#D97706] rounded-l'
                                : 'bg-[#1C1B19] text-[#A8A296] border-[#2E2C27] hover:text-[#F3EFE6] rounded'
                            }`}
                          >
                            {p.name}
                          </button>
                          {claim && (
                            <button
                              type="button"
                              onClick={() =>
                                setShareEditor((cur) =>
                                  cur?.itemId === item.id &&
                                  cur?.participantId === p.id
                                    ? null
                                    : { itemId: item.id, participantId: p.id }
                                )
                              }
                              title="Tap to set 1/2, 1/3, 1/4, or 2x share"
                              className="px-1.5 py-1 text-[11px] font-mono font-bold bg-[#B45309] text-[#F3EFE6] border border-l-0 border-[#D97706] rounded-r hover:bg-[#92400E] cursor-pointer"
                            >
                              {formatWeightLabel(claim.weight)}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Inline 1/n & Multi-portion Share Picker */}
                  {shareEditor?.itemId === item.id && (
                    <div className="pt-2 border-t border-[#2E2C27] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-[11px] text-[#A8A296]">
                        Portion for{' '}
                        <strong className="text-[#F3EFE6]">
                          {participants.find((x) => x.id === shareEditor.participantId)?.name}
                        </strong>
                        :
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {SHARE_PRESETS.map((preset) => {
                          const currentClaim = itemClaims.find(
                            (c) => c.participant_id === shareEditor.participantId
                          );
                          const isSelected =
                            currentClaim &&
                            Math.abs(currentClaim.weight - preset.weight) < 0.02;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => {
                                onHostAction({
                                  action: 'set_claim',
                                  itemId: item.id,
                                  participantId: shareEditor.participantId,
                                  weight: preset.weight,
                                });
                                setShareEditor(null);
                              }}
                              className={`px-2 py-1 rounded font-mono text-[11px] font-bold border cursor-pointer ${
                                isSelected
                                  ? 'bg-[#D97706] text-[#141413] border-[#D97706]'
                                  : 'bg-[#1C1B19] text-[#F3EFE6] border-[#2E2C27] hover:border-[#D97706]'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => setShareEditor(null)}
                          className="px-2 py-1 text-[11px] font-mono text-[#757066] hover:text-[#F3EFE6] cursor-pointer"
                        >
                          Done
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
