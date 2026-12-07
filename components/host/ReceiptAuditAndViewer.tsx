'use client';

import { useRef, useState } from 'react';
import { CameraMark, TrashMark, ZoomMark } from '@/components/Marks';
import { ReceiptLightbox } from '@/components/ReceiptLightbox';
import { formatPaise, rupeesToPaise } from '@/lib/split/allocate';
import { auditReceipt } from '@/lib/split/audit';
import type { SplitResult } from '@/lib/split/computeSplit';
import type { QueuedCapture } from '@/lib/offline/queue';
import type { ChargeKind, ChargeMode, SessionSnapshot } from '@/lib/types';

interface Props {
  snapshot: SessionSnapshot;
  split: SplitResult;
  captures: QueuedCapture[];
  isOnline: boolean;
  onHostAction: (payload: Record<string, unknown>) => Promise<void>;
  onUploadReceiptFiles: (files: FileList) => Promise<void>;
  onRetryCapture: (capture: QueuedCapture) => Promise<void>;
  uploadingReceipt: boolean;
}

export function ReceiptAuditAndViewer({
  snapshot,
  split,
  captures,
  isOnline,
  onHostAction,
  onUploadReceiptFiles,
  onRetryCapture,
  uploadingReceipt,
}: Props) {
  const { session, receipts, items, charges, participants } = snapshot;
  const [selectedReceiptIdx, setSelectedReceiptIdx] = useState(0);
  const [enlarged, setEnlarged] = useState(false);
  const [showAddCharge, setShowAddCharge] = useState(false);
  const [chargeKind, setChargeKind] = useState<ChargeKind>('tip');
  const [chargeLabel, setChargeLabel] = useState('');
  const [chargeRupees, setChargeRupees] = useState('');
  const [chargeReceiptId, setChargeReceiptId] = useState<string | null>(null);
  const [tipPercentInput, setTipPercentInput] = useState('');

  const fileRef = useRef<HTMLInputElement>(null);
  const activeReceipt = receipts[selectedReceiptIdx] ?? receipts[0] ?? null;

  const receiptAudits = receipts.map((r) => {
    const rItems = items.filter((i) => i.receipt_id === r.id);
    const rCharges = charges.filter((c) => c.receipt_id === r.id);
    return {
      receipt: r,
      audit: auditReceipt(r, rItems, rCharges, session.currency),
    };
  });

  const hasMismatch = receiptAudits.some((a) => a.audit.status === 'mismatch');

  const sortedByTotal = [...split.perPerson].sort(
    (a, b) => a.itemSubtotalPaise - b.itemSubtotalPaise
  );
  const lowestPerson = sortedByTotal[0];
  const highestPerson = sortedByTotal[sortedByTotal.length - 1];
  const taxChargesTotal = charges
    .filter((c) => c.kind === 'tax')
    .reduce((s, c) => s + c.amount_paise, 0);

  let taxImpactHint = '';
  if (
    taxChargesTotal > 0 &&
    lowestPerson &&
    highestPerson &&
    lowestPerson.participantId !== highestPerson.participantId
  ) {
    const loTax =
      split.byParticipantId[lowestPerson.participantId]?.chargesTotalPaise ?? 0;
    const hiTax =
      split.byParticipantId[highestPerson.participantId]?.chargesTotalPaise ?? 0;
    taxImpactHint = `${session.tax_mode === 'proportional' ? 'Proportional' : 'Equal'}: ${lowestPerson.name} pays ${formatPaise(loTax, session.currency)} charges, ${highestPerson.name} pays ${formatPaise(hiTax, session.currency)}.`;
  }

  async function handleAddChargeSubmit(e: React.FormEvent) {
    e.preventDefault();
    const num = Number(chargeRupees);
    if (!Number.isFinite(num)) return;
    const paise =
      chargeKind === 'discount'
        ? -Math.abs(rupeesToPaise(num))
        : rupeesToPaise(num);
    await onHostAction({
      action: 'add_charge',
      receiptId: chargeReceiptId,
      kind: chargeKind,
      label: chargeLabel.trim() || chargeKind.toUpperCase(),
      amountPaise: paise,
    });
    setChargeLabel('');
    setChargeRupees('');
    setChargeReceiptId(null);
    setShowAddCharge(false);
  }

  async function handleAddTipPercent(pct: number) {
    const tipPaise = Math.round((split.itemsTotalPaise * pct) / 100);
    if (tipPaise <= 0) return;
    await onHostAction({
      action: 'add_charge',
      receiptId: null,
      kind: 'tip',
      label: `Tip ${pct}%`,
      amountPaise: tipPaise,
    });
  }

  return (
    <div className="space-y-4">
      {/* Math Audit Banners */}
      {receiptAudits.map(({ receipt, audit }) => (
        <div
          key={receipt.id}
          className={`rounded-lg border p-3.5 space-y-2 ${
            audit.status === 'ok'
              ? 'bg-[#14261B] border-[#234730] text-[#4ADE80]'
              : audit.status === 'mismatch'
                ? 'bg-[#261F10] border-[#4F3D17] text-[#FBBF24]'
                : 'bg-[#1C1B19] border-[#2E2C27] text-[#A8A296]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider font-bold">
              {receipt.merchant || 'Receipt'} · Math Audit
            </span>
            <span className="font-mono text-[11px] uppercase px-1.5 py-0.5 rounded border border-current">
              {audit.status}
            </span>
          </div>
          <p className="text-xs font-semibold text-[#F3EFE6]">{audit.message}</p>

          {audit.flags.length > 0 && (
            <ul className="text-xs space-y-1 list-disc pl-4 text-[#A8A296]">
              {audit.flags.map((f, idx) => (
                <li key={idx}>{f}</li>
              ))}
            </ul>
          )}

          {audit.status === 'mismatch' && (
            <div className="flex flex-wrap gap-2 pt-1">
              {audit.deltaPaise != null && Math.abs(audit.deltaPaise) <= 100 && (
                <button
                  type="button"
                  onClick={() =>
                    onHostAction({ action: 'absorb_roundoff', receiptId: receipt.id })
                  }
                  className="px-2.5 py-1 rounded bg-[#141413] border border-[#4F3D17] text-xs font-semibold text-[#FBBF24] hover:border-[#FBBF24] cursor-pointer"
                >
                  Absorb round-off
                </button>
              )}
              {audit.deltaPaise != null && audit.deltaPaise > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setChargeKind('tax');
                    setChargeLabel('Missing receipt charge');
                    setChargeRupees((audit.deltaPaise! / 100).toFixed(2));
                    setChargeReceiptId(receipt.id);
                    setShowAddCharge(true);
                  }}
                  className="px-2.5 py-1 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
                >
                  + Add missing {formatPaise(audit.deltaPaise, session.currency)}
                </button>
              )}
              {!session.audit_overridden && (
                <button
                  type="button"
                  onClick={() =>
                    onHostAction({
                      action: 'update_session',
                      patch: { audit_overridden: true },
                    })
                  }
                  className="px-2.5 py-1 rounded bg-[#141413] border border-[#2E2C27] text-xs font-semibold text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
                >
                  Override and allow share
                </button>
              )}
            </div>
          )}
        </div>
      ))}

      {hasMismatch && session.audit_overridden && (
        <div className="text-xs font-mono text-[#FBBF24] px-1">
          Audit warning overridden by host.
        </div>
      )}

      {/* Offline Capture Queue */}
      {captures.length > 0 && (
        <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-2">
          <div className="font-mono text-[11px] uppercase tracking-wider text-[#FBBF24]">
            Offline Capture Queue ({captures.length})
          </div>
          <div className="space-y-2">
            {captures.map((cap) => (
              <div
                key={cap.id}
                className="flex items-center justify-between gap-2 text-xs p-2.5 rounded bg-[#10100F] border border-[#2E2C27]"
              >
                <span className="text-[#F3EFE6]">
                  {cap.status === 'queued' && !isOnline
                    ? 'Saved on device. Waiting for connection.'
                    : cap.status === 'uploading' || cap.status === 'extracting'
                      ? 'Reading bill...'
                      : cap.status === 'ready'
                        ? 'Ready to review'
                        : cap.status === 'failed'
                          ? `Failed: ${cap.error || 'Retry needed'}`
                          : 'Saved. Ready to sync.'}
                </span>
                {(cap.status === 'failed' || (cap.status === 'queued' && isOnline)) && (
                  <button
                    type="button"
                    onClick={() => onRetryCapture(cap)}
                    className="px-2.5 py-1 rounded bg-[#D97706] text-[#141413] font-bold cursor-pointer"
                  >
                    Sync now
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Receipt Image Viewer */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            Receipt Photos ({receipts.length}/4)
          </h3>
          <div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*,.heic,.heif"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) onUploadReceiptFiles(e.target.files);
                e.target.value = '';
              }}
            />
            {receipts.length < 4 && (
              <button
                type="button"
                disabled={uploadingReceipt}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold bg-[#10100F] text-[#F3EFE6] border border-[#2E2C27] hover:border-[#D97706] disabled:opacity-50 cursor-pointer"
              >
                <CameraMark className="w-3.5 h-3.5 text-[#D97706]" />
                {uploadingReceipt ? 'Reading...' : '+ Add Bill'}
              </button>
            )}
          </div>
        </div>

        {receipts.length > 1 && (
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
            {receipts.map((r, idx) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedReceiptIdx(idx)}
                className={`px-2.5 py-1 rounded text-xs font-mono shrink-0 cursor-pointer ${
                  idx === selectedReceiptIdx
                    ? 'bg-[#D97706] text-[#141413] font-bold'
                    : 'bg-[#10100F] text-[#A8A296] border border-[#2E2C27]'
                }`}
              >
                {r.merchant || `Bill ${idx + 1}`}
              </button>
            ))}
          </div>
        )}

        {activeReceipt?.image_data_url ? (
          <div className="relative rounded overflow-hidden border border-[#2E2C27] bg-[#10100F] group">
            <button
              type="button"
              onClick={() => setEnlarged(true)}
              aria-label="Enlarge receipt image"
              className="block w-full text-left cursor-zoom-in"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={activeReceipt.image_data_url}
                alt="Scanned receipt"
                className="w-full max-h-72 object-contain mx-auto"
              />
            </button>
            <button
              type="button"
              onClick={() => setEnlarged(true)}
              aria-label="Enlarge receipt"
              className="absolute bottom-2 right-2 px-2 py-1.5 rounded bg-[#141413]/90 border border-[#2E2C27] text-[#F3EFE6] hover:border-[#D97706] inline-flex items-center gap-1.5 text-[11px] font-mono cursor-pointer"
            >
              <ZoomMark className="w-3.5 h-3.5" />
              Enlarge
            </button>
          </div>
        ) : (
          <div className="rounded border border-dashed border-[#2E2C27] bg-[#10100F] p-5 text-center text-xs text-[#757066]">
            No receipt photo attached. Use <strong className="text-[#A8A296]">+ Add Bill</strong> to upload or queue offline.
          </div>
        )}
      </div>

      {/* Tax, Tip & Discounts Panel */}
      <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
            Tax, Tip and Discounts
          </h3>
          <button
            type="button"
            onClick={() => {
              setChargeReceiptId(null);
              setShowAddCharge((s) => !s);
            }}
            className="text-xs font-semibold text-[#D97706] hover:text-[#E58A17] cursor-pointer"
          >
            + Add charge
          </button>
        </div>

        <div className="space-y-2">
          {(
            [
              { key: 'tax_mode', label: 'Tax / GST', value: session.tax_mode },
              { key: 'tip_mode', label: 'Tip / Service', value: session.tip_mode },
              { key: 'discount_mode', label: 'Discounts', value: session.discount_mode },
            ] as const
          ).map((row) => (
            <div
              key={row.key}
              className="flex items-center justify-between text-xs py-1"
            >
              <span className="font-medium text-[#F3EFE6]">{row.label}</span>
              <div className="inline-flex rounded bg-[#10100F] border border-[#2E2C27] p-0.5">
                {(['proportional', 'equal'] as ChargeMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      onHostAction({
                        action: 'update_session',
                        patch: { [row.key]: m },
                      })
                    }
                    className={`px-2.5 py-1 rounded text-[11px] font-semibold capitalize cursor-pointer ${
                      row.value === m
                        ? 'bg-[#D97706] text-[#141413]'
                        : 'text-[#A8A296] hover:text-[#F3EFE6]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {taxImpactHint && (
          <div className="text-[11px] font-mono text-[#A8A296] bg-[#10100F] border border-[#2E2C27] rounded px-3 py-2">
            {taxImpactHint}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-[11px] font-mono text-[#757066] mr-1">
            Quick tip:
          </span>
          {[5, 10, 15].map((pct) => (
            <button
              key={pct}
              type="button"
              onClick={() => handleAddTipPercent(pct)}
              className="px-2 py-1 rounded text-[11px] font-mono bg-[#10100F] border border-[#2E2C27] hover:border-[#D97706] text-[#F3EFE6] cursor-pointer"
            >
              +{pct}%
            </button>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const v = Number(tipPercentInput);
              if (v > 0) {
                handleAddTipPercent(v);
                setTipPercentInput('');
              }
            }}
            className="inline-flex"
          >
            <input
              type="number"
              min="1"
              max="50"
              placeholder="%"
              aria-label="Custom tip percentage"
              value={tipPercentInput}
              onChange={(e) => setTipPercentInput(e.target.value)}
              className="w-12 px-2 py-1 rounded bg-[#10100F] border border-[#2E2C27] text-[11px] font-mono text-[#F3EFE6]"
            />
          </form>
        </div>

        {charges.length > 0 && (
          <div className="divide-y divide-[#2E2C27] border-t border-[#2E2C27] pt-2">
            {charges.map((c) => (
              <div
                key={c.id}
                className="py-1.5 flex items-center justify-between text-xs gap-2"
              >
                <div className="min-w-0">
                  <span className="font-medium text-[#F3EFE6]">
                    {c.label || c.kind}
                  </span>
                  <span className="ml-2 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#10100F] border border-[#2E2C27] text-[#A8A296]">
                    {c.kind}
                  </span>
                  {c.receipt_id === null && receipts.length > 0 && (
                    <span className="ml-1.5 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#10100F] border border-[#2E2C27] text-[#757066]">
                      off receipt
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      c.amount_paise < 0 ? 'text-[#4ADE80]' : 'text-[#F3EFE6]'
                    }`}
                  >
                    {formatPaise(c.amount_paise, session.currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onHostAction({ action: 'delete_charge', chargeId: c.id })
                    }
                    aria-label={`Delete ${c.label || c.kind}`}
                    className="p-1 rounded text-[#757066] hover:text-[#F87171] cursor-pointer"
                  >
                    <TrashMark className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {showAddCharge && (
          <form
            onSubmit={handleAddChargeSubmit}
            className="p-3 rounded bg-[#10100F] border border-[#2E2C27] space-y-2"
          >
            <div className="grid grid-cols-3 gap-2">
              <select
                value={chargeKind}
                onChange={(e) => setChargeKind(e.target.value as ChargeKind)}
                className="px-2 py-1.5 rounded border border-[#2E2C27] text-xs bg-[#1C1B19] text-[#F3EFE6]"
              >
                <option value="tax">Tax / GST</option>
                <option value="service">Service</option>
                <option value="tip">Tip</option>
                <option value="delivery">Delivery</option>
                <option value="discount">Discount</option>
                <option value="roundoff">Round-off</option>
              </select>
              <input
                type="text"
                placeholder="Label"
                value={chargeLabel}
                onChange={(e) => setChargeLabel(e.target.value)}
                className="px-2 py-1.5 rounded border border-[#2E2C27] text-xs bg-[#1C1B19] text-[#F3EFE6]"
              />
              <input
                type="number"
                step="0.01"
                placeholder="Amount"
                value={chargeRupees}
                onChange={(e) => setChargeRupees(e.target.value)}
                required
                className="px-2 py-1.5 rounded border border-[#2E2C27] text-xs font-mono bg-[#1C1B19] text-[#F3EFE6]"
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-0.5">
              {receipts.length > 0 ? (
                <label className="flex items-center gap-1.5 text-[11px] text-[#A8A296] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={chargeReceiptId !== null}
                    onChange={(e) =>
                      setChargeReceiptId(
                        e.target.checked ? activeReceipt?.id ?? null : null
                      )
                    }
                    className="accent-[#D97706]"
                  />
                  <span>Part of printed receipt (include in audit)</span>
                </label>
              ) : (
                <span />
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setChargeReceiptId(null);
                    setShowAddCharge(false);
                  }}
                  className="px-2.5 py-1 text-xs text-[#A8A296] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3 py-1 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
                >
                  Save Charge
                </button>
              </div>
            </div>
          </form>
        )}

        <div className="pt-2 border-t border-[#2E2C27] space-y-2 text-xs text-[#A8A296]">
          <label className="flex items-center justify-between cursor-pointer">
            <span>Exclude off-receipt items from tax &amp; discounts</span>
            <input
              type="checkbox"
              checked={session.exclude_off_receipt_from_tax}
              onChange={(e) =>
                onHostAction({
                  action: 'update_session',
                  patch: { exclude_off_receipt_from_tax: e.target.checked },
                })
              }
              className="accent-[#D97706]"
            />
          </label>
          <div className="flex items-center justify-between">
            <span>Receipt round-off goes to</span>
            <select
              value={session.round_off_mode}
              onChange={(e) =>
                onHostAction({
                  action: 'update_session',
                  patch: { round_off_mode: e.target.value },
                })
              }
              className="px-2 py-1 rounded border border-[#2E2C27] bg-[#10100F] text-xs text-[#F3EFE6]"
            >
              <option value="payer">
                Payer ({participants.find((p) => p.id === session.payer_participant_id)?.name || 'Host'})
              </option>
              <option value="spread">Spread equally</option>
            </select>
          </div>
        </div>
      </div>

      <ReceiptLightbox
        open={enlarged}
        initialIndex={selectedReceiptIdx}
        onClose={() => setEnlarged(false)}
        pages={receipts
          .filter((r) => Boolean(r.image_data_url))
          .map((r, i) => ({
            label: r.merchant || `Receipt P${i + 1}`,
            src: r.image_data_url!,
          }))}
      />
    </div>
  );
}
