'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { LedgerSkeleton } from '@/components/LedgerSkeleton';
import { ArrowLeftMark, TrashMark } from '@/components/Marks';
import { InstructAndItemsPanel } from '@/components/host/InstructAndItemsPanel';
import { PeopleRulesSettlePanel } from '@/components/host/PeopleRulesSettlePanel';
import { ReceiptAuditAndViewer } from '@/components/host/ReceiptAuditAndViewer';
import {
  getHostTokenForSession,
  removeHostSessionMeta,
  saveHostSessionMeta,
} from '@/lib/client/sessionStore';
import { blobToDataUrl, prepareReceiptImage } from '@/lib/image/prep';
import {
  enqueueCapture,
  getLocalSessionCache,
  listCapturesForSession,
  removeCapture,
  saveLocalSessionCache,
  updateCaptureStatus,
  type QueuedCapture,
} from '@/lib/offline/queue';
import { formatPaise } from '@/lib/split/allocate';
import { computeSplit } from '@/lib/split/computeSplit';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import type { SessionSnapshot, SessionStatus } from '@/lib/types';

type MobileTab = 'items' | 'receipt' | 'people' | 'settle';

function HostWorkspaceContent() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const sessionId = params.id;

  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [hostToken, setHostToken] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [captures, setCaptures] = useState<QueuedCapture[]>([]);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('items');
  const [copiedLink, setCopiedLink] = useState(false);

  const pendingSyncRef = useRef(0);
  const actionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const inFlightSessionRef = useRef<Promise<void> | null>(null);

  const loadSession = useCallback(async () => {
    if (inFlightSessionRef.current) return inFlightSessionRef.current;

    const task = (async () => {
      try {
        const localToken = getHostTokenForSession(sessionId) || '';
        if (localToken) setHostToken(localToken);

        const cached = await getLocalSessionCache(sessionId);
        if (cached) {
          setSnapshot((prev) => prev ?? cached.snapshot);
          if (cached.hostToken && !localToken) setHostToken(cached.hostToken);
          setLoading(false);
          if (!navigator.onLine) return;
        }

        const res = await fetch(`/api/sessions/${sessionId}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          if (cached) return;
          throw new Error('Session not found');
        }
        const data = await res.json();
        setError(null);
        if (pendingSyncRef.current === 0) {
          setSnapshot(data.snapshot);
        }
        if (data.snapshot && (localToken || cached?.hostToken)) {
          await saveLocalSessionCache({
            sessionId,
            hostToken: localToken || cached!.hostToken,
            snapshot: data.snapshot,
            updatedAt: Date.now(),
            pendingSync: false,
          });
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load session');
      } finally {
        setLoading(false);
        inFlightSessionRef.current = null;
      }
    })();

    inFlightSessionRef.current = task;
    return task;
  }, [sessionId]);

  const refreshCaptures = useCallback(async () => {
    const list = await listCapturesForSession(sessionId);
    setCaptures(list);
    return list;
  }, [sessionId]);

  const processCapture = useCallback(
    async (cap: QueuedCapture) => {
      if (!navigator.onLine) return;
      const token = cap.hostToken || hostToken;
      if (!token) return;
      try {
        await updateCaptureStatus(cap.id, {
          status: 'uploading',
          attempts: cap.attempts + 1,
        });
        await refreshCaptures();

        const dataUrl = await blobToDataUrl(cap.blob);
        const base64 = dataUrl.split(',')[1] ?? '';

        const checkRes = await fetch(`/api/sessions/${sessionId}`);
        if (checkRes.status === 404) {
          const cached = await getLocalSessionCache(sessionId);
          await fetch('/api/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: sessionId,
              hostToken: token,
              title: cached?.snapshot.session.title || 'Offline Bill',
              status:
                cached?.snapshot.session.status === 'preorder'
                  ? 'preorder'
                  : 'open',
              participantNames:
                cached?.snapshot.participants.map((p) => p.name) || [],
            }),
          });
        }

        await updateCaptureStatus(cap.id, { status: 'extracting' });
        await refreshCaptures();

        const res = await fetch('/api/receipt/extract', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-host-token': token,
          },
          body: JSON.stringify({
            sessionId,
            idempotencyKey: cap.idempotencyKey,
            images: [{ mimeType: 'image/jpeg', base64, dataUrl }],
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Extraction failed');

        if (data.snapshot) {
          setSnapshot(data.snapshot);
          saveHostSessionMeta({
            id: sessionId,
            hostToken: token,
            shareSlug: data.snapshot.session.share_slug,
            title: data.snapshot.session.title || 'Dinner Bill',
            createdAt: data.snapshot.session.created_at,
          });
        }
        await removeCapture(cap.id);
        await refreshCaptures();
      } catch (err) {
        await updateCaptureStatus(cap.id, {
          status: 'failed',
          error: err instanceof Error ? err.message : 'Sync failed',
        });
        await refreshCaptures();
      }
    },
    [hostToken, refreshCaptures, sessionId]
  );

  const syncPendingCaptures = useCallback(async () => {
    if (!navigator.onLine) return;
    const list = await listCapturesForSession(sessionId);
    for (const cap of list) {
      if (cap.status === 'queued' || cap.status === 'captured') {
        await processCapture(cap);
      }
    }
  }, [processCapture, sessionId]);

  useEffect(() => {
    setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    loadSession();
    refreshCaptures().then(() => {
      if (navigator.onLine) syncPendingCaptures();
    });

    const onOnline = () => {
      setIsOnline(true);
      syncPendingCaptures();
    };
    const onOffline = () => setIsOnline(false);
    const onVis = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        loadSession();
        syncPendingCaptures();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVis);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [loadSession, refreshCaptures, syncPendingCaptures]);

  useEffect(() => {
    const sb = getSupabaseBrowserClient();
    if (sb) {
      const channel = sb
        .channel(`host:${sessionId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'claims' }, () =>
          loadSession()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'preorders', filter: `session_id=eq.${sessionId}` },
          () => loadSession()
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'participants', filter: `session_id=eq.${sessionId}` },
          () => loadSession()
        )
        .subscribe();

      return () => {
        sb.removeChannel(channel);
      };
    }

    const timer = setInterval(() => {
      if (navigator.onLine) loadSession();
    }, 6000);
    return () => clearInterval(timer);
  }, [loadSession, sessionId]);

  const split = useMemo(() => {
    if (!snapshot) return null;
    return computeSplit(snapshot);
  }, [snapshot]);

  async function handleHostAction(payload: Record<string, unknown>) {
    if (!snapshot) return;
    if (!hostToken) {
      alert('Host token missing in this browser. Only the creator browser can edit host settings.');
      return;
    }

    const action = payload.action as string;
    const isLightweight =
      action === 'set_claim' ||
      action === 'assign_all_to_item' ||
      action === 'clear_item_claims' ||
      action === 'update_rule' ||
      (action === 'update_session' &&
        (payload.patch as Record<string, unknown> | undefined)?.status !== 'locked');

    if (isLightweight) {
      // 1. Apply optimistically in 0ms
      setSnapshot((prev) => {
        if (!prev) return prev;
        if (action === 'set_claim') {
          const itemId = payload.itemId as string;
          const participantId = payload.participantId as string;
          const weight = payload.weight as number;
          const filtered = prev.claims.filter(
            (c) => !(c.item_id === itemId && c.participant_id === participantId)
          );
          if (weight <= 0) {
            return { ...prev, claims: filtered };
          }
          return {
            ...prev,
            claims: [
              ...filtered,
              { item_id: itemId, participant_id: participantId, weight, origin: 'manual' },
            ],
          };
        }
        if (action === 'assign_all_to_item') {
          const itemId = payload.itemId as string;
          const rest = prev.claims.filter((c) => c.item_id !== itemId);
          const added = prev.participants.map((p) => ({
            item_id: itemId,
            participant_id: p.id,
            weight: 1,
            origin: 'manual' as const,
          }));
          return { ...prev, claims: [...rest, ...added] };
        }
        if (action === 'clear_item_claims') {
          const itemId = payload.itemId as string;
          return {
            ...prev,
            claims: prev.claims.filter((c) => c.item_id !== itemId),
          };
        }
        if (action === 'update_rule') {
          const ruleId = payload.ruleId as string;
          const patch = payload.patch as Record<string, unknown>;
          return {
            ...prev,
            rules: prev.rules.map((r) =>
              r.id === ruleId ? ({ ...r, ...patch } as typeof r) : r
            ),
          };
        }
        if (action === 'update_session') {
          const patch = payload.patch as Record<string, unknown>;
          return {
            ...prev,
            session: { ...prev.session, ...patch },
          };
        }
        return prev;
      });

      const wirePayload =
        action === 'assign_all_to_item'
          ? {
              ...payload,
              participantIds: snapshot.participants.map((p) => p.id),
              lightweight: true,
            }
          : { ...payload, lightweight: true };

      // 2. Serialize background DB write
      pendingSyncRef.current += 1;
      actionQueueRef.current = actionQueueRef.current
        .then(async () => {
          const res = await fetch(`/api/sessions/${sessionId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'x-host-token': hostToken,
            },
            body: JSON.stringify(wirePayload),
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || 'Sync failed');
          }
        })
        .catch((err) => {
          alert(err instanceof Error ? err.message : 'Action failed');
          loadSession();
        })
        .finally(() => {
          pendingSyncRef.current = Math.max(0, pendingSyncRef.current - 1);
        });
      return;
    }

    const res = await fetch(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-host-token': hostToken,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Action failed');
      return;
    }
    if (data.snapshot) setSnapshot(data.snapshot);
  }

  async function handleUploadReceiptFiles(files: FileList) {
    if (!snapshot || !hostToken) return;
    setUploadingReceipt(true);
    try {
      const preparedList = [];
      for (const f of Array.from(files).slice(0, 4)) {
        preparedList.push(await prepareReceiptImage(f));
      }

      if (!navigator.onLine) {
        for (const p of preparedList) {
          await enqueueCapture({
            sessionId,
            hostToken,
            blob: p.blob,
            status: 'queued',
          });
        }
        await refreshCaptures();
        return;
      }

      const res = await fetch('/api/receipt/extract', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-host-token': hostToken,
        },
        body: JSON.stringify({
          sessionId,
          images: preparedList.map((p) => ({
            mimeType: p.mimeType,
            base64: p.base64,
            dataUrl: p.dataUrl,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Extraction failed');
      if (data.snapshot) setSnapshot(data.snapshot);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingReceipt(false);
    }
  }

  async function handleCopyRoomLink() {
    if (!snapshot) return;
    const hasBlockingMismatch =
      snapshot.receipts.some((r) => r.audit_status === 'mismatch') &&
      !snapshot.session.audit_overridden;

    if (hasBlockingMismatch) {
      alert('Resolve or override the Math Audit mismatch before sharing the room.');
      return;
    }

    const url = `${window.location.origin}/s/${snapshot.session.share_slug}`;
    await navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  }

  async function handleDeleteSession() {
    if (!confirm('Delete this session and all receipt data permanently?')) return;
    await fetch(`/api/sessions/${sessionId}`, {
      method: 'DELETE',
      headers: { 'x-host-token': hostToken },
    });
    removeHostSessionMeta(sessionId);
    router.push('/');
  }

  if (loading) {
    return <LedgerSkeleton variant="workspace" />;
  }

  if (error || !snapshot || !split) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#141413] p-6 text-center space-y-3">
        <p className="text-sm font-semibold text-[#F87171]">
          {error || 'Session not found'}
        </p>
        <Link
          href="/"
          className="px-4 py-2 rounded bg-[#D97706] text-[#141413] text-sm font-bold"
        >
          Back to Home
        </Link>
      </div>
    );
  }

  const { session } = snapshot;

  return (
    <div className="min-h-screen bg-[#141413] text-[#F3EFE6] pb-24 lg:pb-10 flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-[#141413] border-b border-[#2E2C27]">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Link
              href="/"
              aria-label="Back to home"
              className="p-1.5 rounded text-[#A8A296] hover:text-[#F3EFE6] hover:bg-[#1C1B19]"
            >
              <ArrowLeftMark className="w-4 h-4" />
            </Link>
            <input
              type="text"
              defaultValue={session.title || 'Dinner Bill'}
              aria-label="Session title"
              onBlur={(e) => {
                const val = e.target.value.trim();
                if (val && val !== session.title) {
                  handleHostAction({
                    action: 'update_session',
                    patch: { title: val },
                  });
                }
              }}
              className="font-display font-bold text-base text-[#F3EFE6] bg-transparent border border-transparent hover:border-[#2E2C27] focus:border-[#D97706] focus:bg-[#1C1B19] rounded px-2 py-1 truncate max-w-[175px] sm:max-w-xs focus:outline-none"
            />
            {!isOnline && (
              <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase bg-[#261F10] border border-[#4F3D17] text-[#FBBF24]">
                Offline
              </span>
            )}
          </div>

          {/* Desktop Status Stepper */}
          <div className="hidden lg:flex items-center gap-1 bg-[#10100F] border border-[#2E2C27] p-1 rounded text-xs">
            {(
              [
                {
                  id: 'preorder',
                  label: 'Pre-order',
                  hint: 'Guests log orders before the receipt arrives',
                },
                {
                  id: 'open',
                  label: 'Open Claim',
                  hint: 'Host and guests can tap dishes to claim shares',
                },
                {
                  id: 'locked',
                  label: 'Lock and Pay',
                  hint: 'Freezes claims and prompts guests to pay via UPI',
                },
                {
                  id: 'settled',
                  label: 'Settled',
                  hint: 'All payments collected and bill closed',
                },
              ] as Array<{ id: SessionStatus; label: string; hint: string }>
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                title={st.hint}
                onClick={() => {
                  if (
                    st.id === 'locked' &&
                    session.status === 'open' &&
                    split.unassignedItems.length > 0 &&
                    !confirm(
                      `${split.unassignedItems.length} item(s) are still unclaimed. Unlock UPI payment anyway?`
                    )
                  ) {
                    return;
                  }
                  handleHostAction({
                    action: 'update_session',
                    patch: { status: st.id },
                  });
                }}
                className={`px-3 py-1 rounded font-semibold transition-colors cursor-pointer ${
                  session.status === st.id
                    ? 'bg-[#D97706] text-[#141413]'
                    : 'text-[#A8A296] hover:text-[#F3EFE6]'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyRoomLink}
              className="px-3 py-1.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-xs font-bold cursor-pointer"
            >
              {copiedLink ? 'Link Copied' : 'Share Room'}
            </button>
            <Link
              href={`/s/${session.share_slug}`}
              target="_blank"
              className="px-2.5 py-1.5 rounded border border-[#2E2C27] text-xs font-mono text-[#A8A296] hover:text-[#F3EFE6] hover:border-[#47443C]"
            >
              Guest View
            </Link>
            <button
              type="button"
              onClick={handleDeleteSession}
              aria-label="Delete bill"
              className="hidden sm:inline-flex p-2 rounded border border-[#2E2C27] text-[#757066] hover:text-[#F87171] cursor-pointer"
            >
              <TrashMark className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Mobile Status Row */}
        <div className="lg:hidden px-3 py-1.5 bg-[#10100F] border-t border-[#2E2C27] flex items-center justify-between text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-[#757066] font-mono">Status:</span>
            <select
              value={session.status}
              onChange={(e) => {
                const nextStatus = e.target.value;
                if (
                  nextStatus === 'locked' &&
                  session.status === 'open' &&
                  split.unassignedItems.length > 0 &&
                  !confirm(
                    `${split.unassignedItems.length} item(s) are still unclaimed. Unlock UPI payment anyway?`
                  )
                ) {
                  return;
                }
                handleHostAction({
                  action: 'update_session',
                  patch: { status: nextStatus },
                });
              }}
              className="px-2 py-0.5 rounded border border-[#2E2C27] bg-[#1C1B19] font-semibold text-[#D97706]"
            >
              <option value="preorder">Pre-order</option>
              <option value="open">Open Claim</option>
              <option value="locked">Lock and Pay</option>
              <option value="settled">Settled</option>
            </select>
          </div>
          <div className="font-mono font-bold text-[#F3EFE6] tabular-nums">
            Total {formatPaise(split.grandTotalPaise, session.currency)}
          </div>
        </div>
      </header>

      {/* Desktop 3-Column Accounting Workbench */}
      <main className="hidden lg:grid max-w-[1440px] w-full mx-auto px-6 py-6 grid-cols-12 gap-6 items-start">
        <div className="col-span-4 space-y-4">
          <ReceiptAuditAndViewer
            snapshot={snapshot}
            split={split}
            captures={captures}
            isOnline={isOnline}
            onHostAction={handleHostAction}
            onUploadReceiptFiles={handleUploadReceiptFiles}
            onRetryCapture={processCapture}
            uploadingReceipt={uploadingReceipt}
          />
        </div>
        <div className="col-span-4 space-y-4">
          <InstructAndItemsPanel
            snapshot={snapshot}
            split={split}
            hostToken={hostToken}
            onSnapshotChange={setSnapshot}
            onHostAction={handleHostAction}
          />
        </div>
        <div className="col-span-4 space-y-4">
          <PeopleRulesSettlePanel
            snapshot={snapshot}
            split={split}
            onHostAction={handleHostAction}
          />
        </div>
      </main>

      {/* Phone Tabbed Workspace */}
      <main className="lg:hidden flex-1 px-3 py-4 max-w-xl w-full mx-auto">
        {mobileTab === 'items' && (
          <InstructAndItemsPanel
            snapshot={snapshot}
            split={split}
            hostToken={hostToken}
            onSnapshotChange={setSnapshot}
            onHostAction={handleHostAction}
          />
        )}
        {mobileTab === 'receipt' && (
          <ReceiptAuditAndViewer
            snapshot={snapshot}
            split={split}
            captures={captures}
            isOnline={isOnline}
            onHostAction={handleHostAction}
            onUploadReceiptFiles={handleUploadReceiptFiles}
            onRetryCapture={processCapture}
            uploadingReceipt={uploadingReceipt}
          />
        )}
        {mobileTab === 'people' && (
          <PeopleRulesSettlePanel
            snapshot={snapshot}
            split={split}
            onHostAction={handleHostAction}
          />
        )}
        {mobileTab === 'settle' && (
          <div className="space-y-4">
            <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-mono uppercase text-[#A8A296]">
                  Guest Claim Room
                </div>
                <div className="text-sm font-mono font-bold text-[#F3EFE6] truncate">
                  /s/{session.share_slug}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopyRoomLink}
                className="px-3 py-2 rounded bg-[#D97706] text-[#141413] text-xs font-bold shrink-0 cursor-pointer"
              >
                {copiedLink ? 'Copied' : 'Copy Link'}
              </button>
            </div>
            <PeopleRulesSettlePanel
              snapshot={snapshot}
              split={split}
              onHostAction={handleHostAction}
            />
          </div>
        )}
      </main>

      {/* Phone Bottom Navigation */}
      <nav
        aria-label="Mobile workspace sections"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#1C1B19] border-t border-[#2E2C27] grid grid-cols-4 h-14"
      >
        {(
          [
            { id: 'items', label: 'Items' },
            { id: 'receipt', label: 'Receipt' },
            { id: 'people', label: 'People' },
            { id: 'settle', label: 'Settle' },
          ] as const
        ).map((tab) => {
          const active = mobileTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMobileTab(tab.id)}
              className={`flex items-center justify-center text-xs font-mono uppercase tracking-wider border-t-2 cursor-pointer ${
                active
                  ? 'border-[#D97706] text-[#D97706] font-bold bg-[#141413]'
                  : 'border-transparent text-[#A8A296]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default function HostWorkspacePage() {
  return (
    <Suspense fallback={<LedgerSkeleton variant="workspace" />}>
      <HostWorkspaceContent />
    </Suspense>
  );
}
