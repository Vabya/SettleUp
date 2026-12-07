'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { LedgerSkeleton } from '@/components/LedgerSkeleton';
import { CheckMark, ChevronMark, QrMark, TrashMark } from '@/components/Marks';
import {
  getGuestParticipantId,
  saveGuestParticipantId,
} from '@/lib/client/sessionStore';
import { buildUpiDeepLink, generateUpiQrDataUrl } from '@/lib/pay/upi';
import { formatPaise } from '@/lib/split/allocate';
import { computeSplit } from '@/lib/split/computeSplit';
import { computeSessionBadges } from '@/lib/stats/badges';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  isParticipantReady,
  withParticipantReadyTag,
  type SessionSnapshot,
} from '@/lib/types';

function PublicRoomContent() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;

  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [myParticipantId, setMyParticipantId] = useState<string | null>(null);
  const [newGuestName, setNewGuestName] = useState('');
  const [joining, setJoining] = useState(false);

  const [preorderText, setPreorderText] = useState('');
  const [preorderSharedWith, setPreorderSharedWith] = useState<string[]>([]);

  const [showMobileBreakdown, setShowMobileBreakdown] = useState(false);
  const [showMobileQr, setShowMobileQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [flagMessage, setFlagMessage] = useState<string | null>(null);

  const pendingSyncRef = useRef(0);
  const actionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const inFlightRoomRef = useRef<Promise<void> | null>(null);

  const loadRoom = useCallback(async () => {
    if (inFlightRoomRef.current) return inFlightRoomRef.current;

    const task = (async () => {
      try {
        let res = await fetch(`/api/rooms/${slug}`, { cache: 'no-store' });
        if (res.status >= 500) {
          res = await fetch(`/api/rooms/${slug}`, { cache: 'no-store' });
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Room not found');
        setError(null);
        if (pendingSyncRef.current === 0) {
          setSnapshot(data.snapshot);
          try {
            sessionStorage.setItem(
              `settleup_room_${slug}`,
              JSON.stringify(data.snapshot)
            );
          } catch {
            // Ignore quota errors
          }
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load room');
      } finally {
        setLoading(false);
        inFlightRoomRef.current = null;
      }
    })();

    inFlightRoomRef.current = task;
    return task;
  }, [slug]);

  useEffect(() => {
    const savedId = getGuestParticipantId(slug);
    if (savedId) setMyParticipantId(savedId);

    // Hydrate instantly from sessionStorage if available while fetching fresh data
    try {
      const cached = sessionStorage.getItem(`settleup_room_${slug}`);
      if (cached) {
        setSnapshot(JSON.parse(cached) as SessionSnapshot);
        setLoading(false);
      }
    } catch {
      // Ignore parse errors
    }

    loadRoom();
  }, [loadRoom, slug]);

  useEffect(() => {
    if (!snapshot?.session.id) return;
    const sb = getSupabaseBrowserClient();
    if (sb) {
      const channel = sb
        .channel(`room:${slug}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'claims' }, () =>
          loadRoom()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'items', filter: `session_id=eq.${snapshot.session.id}` },
          () => loadRoom()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'preorders', filter: `session_id=eq.${snapshot.session.id}` },
          () => loadRoom()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'sessions', filter: `id=eq.${snapshot.session.id}` },
          () => loadRoom()
        )
        .subscribe();

      return () => {
        sb.removeChannel(channel);
      };
    }

    const timer = setInterval(loadRoom, 4500);
    return () => clearInterval(timer);
  }, [loadRoom, slug, snapshot?.session.id]);

  const split = useMemo(() => {
    if (!snapshot) return null;
    return computeSplit(snapshot);
  }, [snapshot]);

  const me = useMemo(() => {
    if (!snapshot || !myParticipantId) return null;
    return snapshot.participants.find((p) => p.id === myParticipantId) ?? null;
  }, [myParticipantId, snapshot]);

  const mySplit = useMemo(() => {
    if (!split || !me) return null;
    return split.byParticipantId[me.id] ?? null;
  }, [me, split]);

  const payer = useMemo(() => {
    if (!snapshot) return null;
    return (
      snapshot.participants.find(
        (p) => p.id === snapshot.session.payer_participant_id
      ) ?? null
    );
  }, [snapshot]);

  const upiLink = useMemo(() => {
    if (!payer?.upi_id || !mySplit || mySplit.displayTotalPaise <= 0) return null;
    return buildUpiDeepLink({
      vpa: payer.upi_id,
      payeeName: payer.name,
      amountPaise: mySplit.displayTotalPaise,
      note: `SettleUp · ${snapshot?.session.title || 'Dinner'}`,
    });
  }, [mySplit, payer, snapshot?.session.title]);

  useEffect(() => {
    if (!upiLink) {
      setQrDataUrl(null);
      return;
    }
    generateUpiQrDataUrl(upiLink)
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(null));
  }, [upiLink]);

  async function roomPost(body: Record<string, unknown>) {
    const action = body.action as string;
    if (
      action === 'toggle_claim' ||
      action === 'set_tags' ||
      action === 'confirm_claims'
    ) {
      setSnapshot((prev) => {
        if (!prev) return prev;
        if (action === 'toggle_claim') {
          const itemId = body.itemId as string;
          const participantId = body.participantId as string;
          const weight = body.weight as number;
          const filtered = prev.claims.filter(
            (c) => !(c.item_id === itemId && c.participant_id === participantId)
          );
          const nextClaims =
            weight <= 0
              ? filtered
              : [
                  ...filtered,
                  { item_id: itemId, participant_id: participantId, weight, origin: 'manual' as const },
                ];
          return {
            ...prev,
            claims: nextClaims,
            participants: prev.participants.map((p) =>
              p.id === participantId
                ? { ...p, tags: withParticipantReadyTag(p.tags, false) }
                : p
            ),
          };
        }
        if (action === 'set_tags') {
          const participantId = body.participantId as string;
          const tags = body.tags as string[];
          return {
            ...prev,
            participants: prev.participants.map((p) =>
              p.id === participantId ? { ...p, tags } : p
            ),
          };
        }
        if (action === 'confirm_claims') {
          const participantId = body.participantId as string;
          const confirmed = Boolean(body.confirmed);
          return {
            ...prev,
            participants: prev.participants.map((p) =>
              p.id === participantId
                ? { ...p, tags: withParticipantReadyTag(p.tags, confirmed) }
                : p
            ),
          };
        }
        return prev;
      });

      pendingSyncRef.current += 1;
      actionQueueRef.current = actionQueueRef.current
        .then(async () => {
          const res = await fetch(`/api/rooms/${slug}/claim`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, lightweight: true }),
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || 'Action failed');
          }
        })
        .catch((err) => {
          alert(err instanceof Error ? err.message : 'Action failed');
          loadRoom();
        })
        .finally(() => {
          pendingSyncRef.current = Math.max(0, pendingSyncRef.current - 1);
        });
      return { ok: true };
    }

    const res = await fetch(`/api/rooms/${slug}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Action failed');
      return null;
    }
    if (data.snapshot) setSnapshot(data.snapshot);
    return data;
  }

  async function handleJoinNew(e: React.FormEvent) {
    e.preventDefault();
    if (!newGuestName.trim()) return;
    setJoining(true);
    try {
      const data = await roomPost({ action: 'join', name: newGuestName.trim() });
      if (data?.participant?.id) {
        setMyParticipantId(data.participant.id);
        saveGuestParticipantId(slug, data.participant.id);
        setNewGuestName('');
      }
    } finally {
      setJoining(false);
    }
  }

  async function handleSelectExisting(id: string) {
    setMyParticipantId(id);
    saveGuestParticipantId(slug, id);
  }

  async function handleToggleMyTag(tag: string) {
    if (!me) return;
    const next = me.tags.includes(tag)
      ? me.tags.filter((t) => t !== tag)
      : [...me.tags, tag];
    await roomPost({ action: 'set_tags', participantId: me.id, tags: next });
  }

  async function handleAddPreorder(e: React.FormEvent) {
    e.preventDefault();
    if (!me || !preorderText.trim()) return;
    const res = await fetch(`/api/rooms/${slug}/preorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participantId: me.id,
        rawText: preorderText.trim(),
        sharedWith: preorderSharedWith,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Could not add pre-order');
      return;
    }
    if (data.snapshot) setSnapshot(data.snapshot);
    setPreorderText('');
    setPreorderSharedWith([]);
  }

  async function handleDeletePreorder(preorderId: string) {
    if (!me) return;
    const res = await fetch(
      `/api/rooms/${slug}/preorder?preorderId=${preorderId}&participantId=${me.id}`,
      { method: 'DELETE' }
    );
    const data = await res.json();
    if (res.ok && data.snapshot) setSnapshot(data.snapshot);
  }

  if (loading) {
    return <LedgerSkeleton variant="room" />;
  }

  if (error || !snapshot || !split) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#141413] p-6 text-center space-y-3">
        <p className="text-sm font-semibold text-[#F87171]">
          {error || 'Room not found'}
        </p>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setError(null);
            loadRoom();
          }}
          className="px-4 py-2 rounded bg-[#D97706] text-[#141413] text-xs font-bold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const { session, participants, items, claims, preorders } = snapshot;
  const isLockedOrSettled =
    session.status === 'locked' || session.status === 'settled';
  const myConfirmed = me ? isParticipantReady(me) : false;
  const isClaimEditLocked =
    isLockedOrSettled || (session.status === 'open' && myConfirmed);
  const myClaimedItemsCount = me
    ? claims.filter((c) => c.participant_id === me.id && c.weight > 0).length
    : 0;
  const isPayer = payer && me ? me.id === payer.id : false;
  const canPay =
    isLockedOrSettled && !isPayer && (mySplit?.displayTotalPaise ?? 0) > 0;
  const badges = computeSessionBadges(snapshot, split);

  if (!me) {
    return (
      <div className="min-h-screen bg-[#141413] text-[#F3EFE6] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-6 space-y-5">
          <div className="space-y-1.5 border-b border-[#2E2C27] pb-4">
            <span className="inline-block font-mono text-[11px] uppercase tracking-wider text-[#D97706]">
              {session.status === 'preorder' ? 'Pre-order Table' : 'Claim Your Dish'}
            </span>
            <h1 className="font-display text-2xl font-bold text-[#F3EFE6]">
              {session.title || 'Dinner Bill'}
            </h1>
            <p className="text-xs text-[#A8A296]">
              Select your name below or join as a new person. No account required.
            </p>
          </div>

          {participants.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              {participants.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectExisting(p.id)}
                  className="py-3 px-3 rounded border border-[#2E2C27] bg-[#10100F] hover:border-[#D97706] text-sm font-semibold text-[#F3EFE6] transition-colors cursor-pointer"
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={handleJoinNew}
            className="pt-3 border-t border-[#2E2C27] space-y-2"
          >
            <label
              htmlFor="new-guest-name"
              className="block text-xs font-mono uppercase text-[#A8A296]"
            >
              Not on the list?
            </label>
            <div className="flex gap-2">
              <input
                id="new-guest-name"
                type="text"
                value={newGuestName}
                onChange={(e) => setNewGuestName(e.target.value)}
                placeholder="Enter your name"
                required
                className="flex-1 px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
              />
              <button
                type="submit"
                disabled={joining}
                className="px-4 py-2.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-sm font-bold cursor-pointer"
              >
                Join
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#141413] text-[#F3EFE6] pb-36 lg:pb-12">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 bg-[#141413] border-b border-[#2E2C27]">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display font-bold text-base text-[#F3EFE6] truncate">
              {session.title || 'Dinner Bill'}
            </h1>
            <p className="text-[11px] text-[#A8A296]">
              Viewing as <strong className="text-[#F3EFE6]">{me.name}</strong>{' '}
              <button
                type="button"
                onClick={() => setMyParticipantId(null)}
                className="text-[#D97706] underline underline-offset-2 ml-1 cursor-pointer"
              >
                Switch
              </button>
            </p>
          </div>
          <span className="px-2.5 py-1 rounded border border-[#2E2C27] bg-[#1C1B19] font-mono text-[11px] uppercase text-[#D97706]">
            {session.status}
          </span>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left/Main Column */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-3.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono uppercase text-[#A8A296]">
              Dietary Preferences
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleToggleMyTag('non_drinker')}
                className={`px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer ${
                  me.tags.includes('non_drinker')
                    ? 'bg-[#261F10] text-[#FBBF24] border-[#4F3D17]'
                    : 'bg-[#10100F] text-[#A8A296] border-[#2E2C27]'
                }`}
              >
                {me.tags.includes('non_drinker') ? 'Non-drinker (active)' : "I don't drink"}
              </button>
              <button
                type="button"
                onClick={() => handleToggleMyTag('vegetarian')}
                className={`px-3 py-1.5 rounded text-xs font-semibold border cursor-pointer ${
                  me.tags.includes('vegetarian')
                    ? 'bg-[#14261B] text-[#4ADE80] border-[#234730]'
                    : 'bg-[#10100F] text-[#A8A296] border-[#2E2C27]'
                }`}
              >
                {me.tags.includes('vegetarian') ? 'Vegetarian (active)' : "I'm vegetarian"}
              </button>
            </div>
          </div>

          {split.treatConfirmations.length > 0 && (
            <div className="rounded-lg bg-[#261F10] border border-[#4F3D17] p-3.5 space-y-1">
              <div className="text-xs font-mono uppercase text-[#FBBF24]">
                Active Treats at This Table
              </div>
              {split.treatConfirmations.map((tc) => (
                <div key={tc.ruleId} className="text-xs text-[#F3EFE6]">
                  {tc.summary}
                </div>
              ))}
            </div>
          )}

          {flagMessage && (
            <div className="rounded-lg bg-[#14261B] border border-[#234730] px-3.5 py-2.5 text-xs font-medium text-[#4ADE80]">
              {flagMessage}
            </div>
          )}

          {/* Pre-order Mode */}
          {session.status === 'preorder' && (
            <div className="space-y-4">
              <form
                onSubmit={handleAddPreorder}
                className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-3"
              >
                <h2 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
                  Log What You Ordered
                </h2>
                <input
                  type="text"
                  value={preorderText}
                  onChange={(e) => setPreorderText(e.target.value)}
                  placeholder='e.g. "2 paneer tikka" or "masala chai"'
                  required
                  className="w-full px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
                />

                {participants.length > 1 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-mono text-[#757066]">
                      Sharing this dish with (optional):
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {participants
                        .filter((p) => p.id !== me.id)
                        .map((p) => {
                          const selected = preorderSharedWith.includes(p.id);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() =>
                                setPreorderSharedWith((prev) =>
                                  selected
                                    ? prev.filter((id) => id !== p.id)
                                    : [...prev, p.id]
                                )
                              }
                              className={`px-2.5 py-1 rounded text-xs font-semibold border cursor-pointer ${
                                selected
                                  ? 'bg-[#D97706] text-[#141413] border-[#D97706]'
                                  : 'bg-[#10100F] text-[#A8A296] border-[#2E2C27]'
                              }`}
                            >
                              {p.name}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="w-full py-2.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-sm font-bold cursor-pointer"
                >
                  Log Order
                </button>
              </form>

              <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 space-y-2.5">
                <h3 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
                  Table Pre-orders ({preorders.length})
                </h3>
                {preorders.length === 0 ? (
                  <p className="text-xs text-[#757066]">
                    No orders logged yet. Add yours above while waiting for the bill.
                  </p>
                ) : (
                  <div className="divide-y divide-[#2E2C27]">
                    {preorders.map((po) => {
                      const who =
                        participants.find((p) => p.id === po.participant_id)
                          ?.name || 'Guest';
                      const sharedNames = po.shared_with
                        .map((id) => participants.find((p) => p.id === id)?.name)
                        .filter(Boolean)
                        .join(', ');
                      return (
                        <div
                          key={po.id}
                          className="py-2 flex items-center justify-between gap-2 text-sm"
                        >
                          <div>
                            <span className="font-semibold text-[#F3EFE6]">{who}</span>
                            <span className="text-[#A8A296]">: {po.raw_text}</span>
                            {sharedNames && (
                              <div className="text-[11px] font-mono text-[#D97706]">
                                Shared with {sharedNames}
                              </div>
                            )}
                          </div>
                          {po.participant_id === me.id && (
                            <button
                              type="button"
                              onClick={() => handleDeletePreorder(po.id)}
                              aria-label="Delete pre-order"
                              className="p-1.5 text-[#757066] hover:text-[#F87171] cursor-pointer"
                            >
                              <TrashMark className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Live Claim Your Dish */}
          {session.status !== 'preorder' && (
            <div className="space-y-2.5">
              {isLockedOrSettled && (
                <div className="rounded-lg bg-[#261F10] border border-[#4F3D17] p-3.5 text-xs font-semibold text-[#FBBF24]">
                  Bill is verified and locked by the host. Review your total and pay below.
                </div>
              )}

              {session.status === 'open' && myConfirmed && (
                <div className="rounded-lg bg-[#14261B] border border-[#234730] p-3.5 flex items-center justify-between gap-3">
                  <div className="text-xs text-[#4ADE80] font-medium">
                    Selections saved ({myClaimedItemsCount} item
                    {myClaimedItemsCount === 1 ? '' : 's'}). UPI QR &amp; pay link unlock once the host verifies the bill.
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      roomPost({
                        action: 'confirm_claims',
                        participantId: me.id,
                        confirmed: false,
                      })
                    }
                    className="px-2.5 py-1.5 rounded bg-[#10100F] border border-[#234730] text-[11px] font-semibold text-[#F3EFE6] shrink-0 cursor-pointer"
                  >
                    Edit Selections
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
                  Tap What You Had ({items.length} items)
                </h2>
                {split.unassignedItems.length > 0 && (
                  <span className="text-xs font-mono text-[#FBBF24]">
                    {split.unassignedItems.length} unclaimed
                  </span>
                )}
              </div>

              {items.map((item) => {
                const itemClaims = claims.filter((c) => c.item_id === item.id);
                const myClaim = itemClaims.find((c) => c.participant_id === me.id);
                const myExclusion = split.excludedFromItems.find(
                  (e) => e.itemId === item.id && e.participantId === me.id
                );
                const othersCount = itemClaims.filter(
                  (c) => c.participant_id !== me.id
                ).length;

                if (myExclusion) {
                  return (
                    <div
                      key={item.id}
                      className="rounded-lg border border-[#2E2C27] bg-[#1C1B19]/60 p-4 flex items-center justify-between gap-3 opacity-75"
                    >
                      <div>
                        <div className="font-semibold text-sm text-[#757066] line-through">
                          {item.name}
                        </div>
                        <div className="text-xs text-[#757066]">{myExclusion.reason}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setFlagMessage(
                            `Flagged "${item.name}": ask the host to adjust the tag or toggle your preference above.`
                          )
                        }
                        className="px-2.5 py-1.5 rounded bg-[#10100F] border border-[#2E2C27] text-xs font-semibold text-[#A8A296] shrink-0 cursor-pointer"
                      >
                        This is wrong
                      </button>
                    </div>
                  );
                }

                return (
                  <div
                    key={item.id}
                    className={`rounded-lg border p-4 transition-colors ${
                      myClaim
                        ? 'bg-[#261F10]/60 border-[#D97706]'
                        : 'bg-[#1C1B19] border-[#2E2C27] hover:border-[#47443C]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <button
                        type="button"
                        disabled={isClaimEditLocked}
                        onClick={() =>
                          roomPost({
                            action: 'toggle_claim',
                            participantId: me.id,
                            itemId: item.id,
                            weight: myClaim ? 0 : 1,
                          })
                        }
                        className="flex-1 text-left cursor-pointer disabled:cursor-default"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`w-5 h-5 rounded flex items-center justify-center border ${
                              myClaim
                                ? 'bg-[#D97706] border-[#D97706] text-[#141413]'
                                : 'border-[#47443C] bg-[#10100F]'
                            }`}
                          >
                            {myClaim && <CheckMark className="w-3.5 h-3.5" />}
                          </span>
                          <span className="font-semibold text-sm sm:text-base text-[#F3EFE6]">
                            {item.name}
                          </span>
                        </div>
                        <div className="text-xs text-[#A8A296] mt-1 pl-7">
                          {itemClaims.length === 0
                            ? 'Unclaimed. Tap if you had this.'
                            : myClaim && othersCount > 0
                              ? `Shared with ${othersCount} other${othersCount > 1 ? 's' : ''}`
                              : myClaim
                                ? 'Only you'
                                : `Claimed by ${itemClaims
                                    .map(
                                      (c) =>
                                        participants.find((p) => p.id === c.participant_id)
                                          ?.name
                                    )
                                    .filter(Boolean)
                                    .join(', ')}`}
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-bold text-sm text-[#F3EFE6] tabular-nums">
                          {formatPaise(item.line_total_paise, session.currency)}
                        </span>
                      </div>
                    </div>

                    {myClaim && !isClaimEditLocked && (
                      <div className="mt-2.5 pt-2.5 border-t border-[#2E2C27] flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-[#A8A296]">
                          Your portion:
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {[
                            { label: '1/4', weight: 0.25 },
                            { label: '1/3', weight: 0.3333 },
                            { label: '1/2', weight: 0.5 },
                            { label: '1x', weight: 1 },
                            { label: '2x', weight: 2 },
                          ].map((preset) => {
                            const selected =
                              Math.abs(myClaim.weight - preset.weight) < 0.02;
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() =>
                                  roomPost({
                                    action: 'toggle_claim',
                                    participantId: me.id,
                                    itemId: item.id,
                                    weight: preset.weight,
                                  })
                                }
                                className={`px-2 py-1 rounded font-mono text-[11px] font-bold border cursor-pointer ${
                                  selected
                                    ? 'bg-[#D97706] text-[#141413] border-[#D97706]'
                                    : 'bg-[#10100F] text-[#F3EFE6] border-[#2E2C27] hover:border-[#D97706]'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Desktop Sticky Right Ledger */}
        <aside className="hidden lg:block lg:col-span-5 sticky top-20 space-y-4">
          <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
                Your Share
              </span>
              {me.paid && (
                <span className="px-2 py-0.5 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80] font-mono text-[11px] uppercase">
                  Marked Paid
                </span>
              )}
            </div>

            <div className="font-display text-4xl font-bold text-[#F3EFE6] tabular-nums">
              {formatPaise(mySplit?.displayTotalPaise ?? 0, session.currency)}
            </div>

            {mySplit && mySplit.lines.length > 0 && (
              <div className="border-t border-[#2E2C27] pt-3 space-y-1.5 text-xs text-[#A8A296] max-h-60 overflow-y-auto">
                {mySplit.lines.map((l, idx) => (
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
                ))}
              </div>
            )}

            {session.status === 'open' && (
              <div className="pt-3 border-t border-[#2E2C27] space-y-2.5">
                <div className="flex items-center justify-between text-xs text-[#A8A296]">
                  <span>Selected items</span>
                  <span className="font-mono text-[#F3EFE6] tabular-nums">
                    {myClaimedItemsCount} of {items.length}
                  </span>
                </div>

                {split.unassignedItems.length > 0 && (
                  <div className="p-2.5 rounded bg-[#261F10] border border-[#4F3D17] text-xs text-[#FBBF24]">
                    {split.unassignedItems.length} item
                    {split.unassignedItems.length > 1 ? 's' : ''} still unclaimed on this bill; totals may change until verified.
                  </div>
                )}

                {myClaimedItemsCount === 0 && (
                  <p className="text-xs text-[#757066]">
                    Tap the dishes you had on the left before verifying.
                  </p>
                )}

                {!myConfirmed ? (
                  <button
                    type="button"
                    onClick={() =>
                      roomPost({
                        action: 'confirm_claims',
                        participantId: me.id,
                        confirmed: true,
                      })
                    }
                    className="w-full py-3 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-sm font-bold cursor-pointer"
                  >
                    Done / Verify My Items
                  </button>
                ) : (
                  <div className="space-y-2">
                    <div className="p-3 rounded bg-[#14261B] border border-[#234730] text-xs text-[#4ADE80] leading-relaxed">
                      Selections saved. UPI QR &amp; pay link unlock once the host verifies the bill.
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        roomPost({
                          action: 'confirm_claims',
                          participantId: me.id,
                          confirmed: false,
                        })
                      }
                      className="w-full py-2 rounded bg-[#10100F] border border-[#2E2C27] hover:border-[#47443C] text-xs font-semibold text-[#A8A296] hover:text-[#F3EFE6] cursor-pointer"
                    >
                      Edit Selections
                    </button>
                  </div>
                )}
              </div>
            )}

            {canPay && (
              <div className="pt-3 border-t border-[#2E2C27] space-y-3 text-center">
                {qrDataUrl ? (
                  <div className="space-y-2">
                    <div className="text-xs font-mono text-[#A8A296] flex items-center justify-center gap-1.5">
                      <QrMark className="w-3.5 h-3.5 text-[#D97706]" />
                      Scan to pay {payer?.name} ({payer?.upi_id})
                    </div>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrDataUrl}
                      alt="UPI QR"
                      className="mx-auto w-44 h-44 rounded border border-[#2E2C27] bg-white p-2"
                    />
                    {upiLink && !me.paid && (
                      <a
                        href={upiLink}
                        className="block w-full py-2.5 rounded bg-[#10100F] border border-[#2E2C27] hover:border-[#D97706] text-xs font-bold text-[#F3EFE6]"
                      >
                        Open UPI App ({formatPaise(mySplit?.displayTotalPaise ?? 0, session.currency)})
                      </a>
                    )}
                  </div>
                ) : (
                  <div className="text-xs text-[#757066]">
                    Pay {payer?.name} once the host adds a UPI ID.
                  </div>
                )}

                {!me.paid && (
                  <button
                    type="button"
                    onClick={() =>
                      roomPost({ action: 'mark_self_paid', participantId: me.id })
                    }
                    className="w-full py-3 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-sm font-bold cursor-pointer"
                  >
                    Mark as Paid ({formatPaise(mySplit?.displayTotalPaise ?? 0, session.currency)})
                  </button>
                )}
              </div>
            )}

            {session.fun_stats && (
              <div className="pt-3 border-t border-[#2E2C27] space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono uppercase text-[#A8A296]">
                    Session Stats
                  </span>
                  <label className="flex items-center gap-1.5 text-[11px] text-[#757066] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={me.stats_opt_out}
                      onChange={(e) =>
                        roomPost({
                          action: 'opt_out_stats',
                          participantId: me.id,
                          optOut: e.target.checked,
                        })
                      }
                      className="accent-[#D97706]"
                    />
                    Opt out
                  </label>
                </div>
                {badges.map((b) => (
                  <div
                    key={b.id}
                    className="p-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-xs"
                  >
                    <span className="font-semibold text-[#D97706]">{b.title}:</span>{' '}
                    <span className="text-[#A8A296]">{b.subtitle}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* Phone Sticky Bottom Total & UPI Footer */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#1C1B19] border-t border-[#2E2C27]">
        {showMobileBreakdown && mySplit && (
          <div className="px-4 py-3 border-b border-[#2E2C27] max-h-56 overflow-y-auto space-y-1.5 text-xs bg-[#10100F]">
            <div className="font-mono uppercase text-[11px] text-[#A8A296] mb-1">
              Line Breakdown
            </div>
            {mySplit.lines.length === 0 ? (
              <div className="text-[#757066]">Tap items above to see your share.</div>
            ) : (
              mySplit.lines.map((l, idx) => (
                <div key={idx} className="flex justify-between">
                  <span className="text-[#A8A296]">
                    {l.label}
                    {l.ratioLabel ? ` (${l.ratioLabel})` : ''}
                  </span>
                  <span className="font-mono font-semibold text-[#F3EFE6] tabular-nums">
                    {formatPaise(l.amountPaise, session.currency)}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {showMobileQr && canPay && qrDataUrl && (
          <div className="px-4 py-3 border-b border-[#2E2C27] bg-[#10100F] text-center space-y-2">
            <div className="text-[11px] font-mono text-[#A8A296]">
              Scan to pay {payer?.name} ({payer?.upi_id})
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrDataUrl}
              alt="UPI QR"
              className="mx-auto w-40 h-40 rounded border border-[#2E2C27] bg-white p-1.5"
            />
          </div>
        )}

        {session.status === 'open' && myConfirmed && (
          <div className="px-4 py-1.5 border-b border-[#234730] bg-[#14261B] text-[11px] text-[#4ADE80] text-center">
            Selections saved. UPI QR &amp; pay link unlock once the host verifies the bill.
          </div>
        )}

        <div className="px-4 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setShowMobileBreakdown((s) => !s)}
            className="text-left cursor-pointer"
          >
            <div className="text-[11px] font-mono uppercase text-[#A8A296] flex items-center gap-1">
              Your total
              <ChevronMark up={!showMobileBreakdown} className="w-3.5 h-3.5" />
            </div>
            <div className="font-display text-xl font-bold text-[#F3EFE6] tabular-nums">
              {formatPaise(mySplit?.displayTotalPaise ?? 0, session.currency)}
            </div>
          </button>

          <div className="flex items-center gap-2">
            {session.status === 'open' && !myConfirmed && (
              <button
                type="button"
                onClick={() =>
                  roomPost({
                    action: 'confirm_claims',
                    participantId: me.id,
                    confirmed: true,
                  })
                }
                className="px-3.5 py-2.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-xs font-bold cursor-pointer"
              >
                Done / Verify My Items
              </button>
            )}
            {session.status === 'open' && myConfirmed && (
              <button
                type="button"
                onClick={() =>
                  roomPost({
                    action: 'confirm_claims',
                    participantId: me.id,
                    confirmed: false,
                  })
                }
                className="px-3 py-2 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80] text-xs font-semibold cursor-pointer"
              >
                Ready · Edit
              </button>
            )}
            {canPay && qrDataUrl && (
              <button
                type="button"
                onClick={() => setShowMobileQr((s) => !s)}
                className="px-2.5 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-[#F3EFE6] text-xs font-semibold cursor-pointer"
              >
                {showMobileQr ? 'Hide QR' : 'QR'}
              </button>
            )}
            {canPay && upiLink && !me.paid && (
              <a
                href={upiLink}
                className="px-4 py-2.5 rounded bg-[#D97706] text-[#141413] text-xs font-bold"
              >
                Pay {formatPaise(mySplit?.displayTotalPaise ?? 0, session.currency)}
              </a>
            )}
            {canPay && !me.paid && (
              <button
                type="button"
                onClick={() =>
                  roomPost({ action: 'mark_self_paid', participantId: me.id })
                }
                className="px-3.5 py-2.5 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80] text-xs font-bold cursor-pointer"
              >
                I Paid
              </button>
            )}
            {me.paid && (
              <span className="px-3 py-2 rounded bg-[#14261B] border border-[#234730] text-[#4ADE80] font-mono text-xs uppercase">
                Paid
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PublicRoomPage() {
  return (
    <Suspense fallback={<LedgerSkeleton variant="room" />}>
      <PublicRoomContent />
    </Suspense>
  );
}
