'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { LedgerSkeleton } from '@/components/LedgerSkeleton';
import { ArrowLeftMark, CameraMark, CloseMark, ZoomMark } from '@/components/Marks';
import { ReceiptLightbox } from '@/components/ReceiptLightbox';
import {
  generateClientToken,
  saveHostSessionMeta,
} from '@/lib/client/sessionStore';
import { prepareReceiptImage, type PreparedImage } from '@/lib/image/prep';
import {
  enqueueCapture,
  saveLocalSessionCache,
} from '@/lib/offline/queue';
import type { SessionSnapshot } from '@/lib/types';

function NewSessionContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialMode =
    searchParams.get('mode') === 'preorder' ? 'preorder' : 'receipt';

  const [mode, setMode] = useState<'receipt' | 'preorder'>(initialMode);
  const [title, setTitle] = useState('');
  const [hostName, setHostName] = useState('You');
  const [upiId, setUpiId] = useState('');
  const [friendsText, setFriendsText] = useState('');
  const [images, setImages] = useState<PreparedImage[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);

  // Lightbox preview for uploaded receipt thumbnails
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  // Immediate background extraction state
  const [extractStatus, setExtractStatus] = useState<
    'idle' | 'reading' | 'ready' | 'error'
  >('idle');
  const [extractedItemsCount, setExtractedItemsCount] = useState<number>(0);

  const sessionIdRef = useRef<string | null>(null);
  const hostTokenRef = useRef<string | null>(null);
  const shareSlugRef = useRef<string | null>(null);
  const bgChainRef = useRef<Promise<void>>(Promise.resolve());

  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  function startBackgroundExtraction(preparedBatch: PreparedImage[]) {
    if (!navigator.onLine || preparedBatch.length === 0) return;

    setExtractStatus('reading');
    setError(null);

    bgChainRef.current = bgChainRef.current.then(async () => {
      try {
        if (!sessionIdRef.current || !hostTokenRef.current) {
          const sid = crypto.randomUUID();
          const tok = generateClientToken(24);
          const createRes = await fetch('/api/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: sid,
              hostToken: tok,
              title: title.trim() || 'Dinner Bill',
              status: 'open',
              hostName: hostName.trim() || 'You',
              upiId: upiId.trim() || undefined,
            }),
          });
          const createData = await createRes.json();
          if (!createRes.ok) {
            throw new Error(createData.error || 'Could not initialize session');
          }
          sessionIdRef.current = createData.snapshot.session.id;
          hostTokenRef.current = createData.hostToken;
          shareSlugRef.current = createData.snapshot.session.share_slug;
          saveHostSessionMeta({
            id: createData.snapshot.session.id,
            hostToken: createData.hostToken,
            shareSlug: createData.snapshot.session.share_slug,
            title: createData.snapshot.session.title || 'Dinner Bill',
            createdAt: createData.snapshot.session.created_at,
          });
        }

        const exRes = await fetch('/api/receipt/extract', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-host-token': hostTokenRef.current!,
          },
          body: JSON.stringify({
            sessionId: sessionIdRef.current!,
            images: preparedBatch.map((i) => ({
              mimeType: i.mimeType,
              base64: i.base64,
              dataUrl: i.dataUrl,
            })),
          }),
        });
        const exData = await exRes.json();
        if (!exRes.ok) {
          throw new Error(exData.error || 'Receipt extraction failed');
        }

        if (exData.snapshot) {
          setExtractedItemsCount(exData.snapshot.items?.length ?? 0);
          if (
            !title.trim() &&
            exData.snapshot.session?.title &&
            exData.snapshot.session.title !== 'Dinner Bill'
          ) {
            setTitle(exData.snapshot.session.title);
          }
          saveHostSessionMeta({
            id: exData.snapshot.session.id,
            hostToken: hostTokenRef.current!,
            shareSlug: exData.snapshot.session.share_slug,
            title: exData.snapshot.session.title || 'Dinner Bill',
            createdAt: exData.snapshot.session.created_at,
          });
        }
        setExtractStatus('ready');
      } catch (err) {
        setExtractStatus('error');
        setError(err instanceof Error ? err.message : 'Background read failed');
      }
    });
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setError(null);
    setPreparing(true);
    try {
      const remaining = 4 - images.length;
      const picked = Array.from(files).slice(0, remaining);
      const prepared: PreparedImage[] = [];
      for (const f of picked) {
        prepared.push(await prepareReceiptImage(f));
      }
      setImages((prev) => [...prev, ...prepared].slice(0, 4));
      setPreparing(false);

      if (mode === 'receipt' && prepared.length > 0 && navigator.onLine) {
        startBackgroundExtraction(prepared);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to prepare image');
      setPreparing(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    const participantNames = friendsText
      .split(/[,.\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!navigator.onLine) {
      try {
        const clientSessionId = crypto.randomUUID();
        const clientHostToken = generateClientToken(24);
        const now = new Date().toISOString();
        const hostPid = crypto.randomUUID();
        const participants = [
          {
            id: hostPid,
            session_id: clientSessionId,
            name: hostName.trim() || 'You',
            aliases: [],
            tags: [],
            upi_id: upiId.trim() || null,
            paid: false,
            paid_at: null,
            paid_source: null,
            stats_opt_out: false,
          },
          ...participantNames
            .filter(
              (n) => n.toLowerCase() !== (hostName.trim() || 'you').toLowerCase()
            )
            .map((name) => ({
              id: crypto.randomUUID(),
              session_id: clientSessionId,
              name,
              aliases: [],
              tags: [],
              upi_id: null,
              paid: false,
              paid_at: null,
              paid_source: null,
              stats_opt_out: false,
            })),
        ];

        const offlineSnapshot: SessionSnapshot = {
          session: {
            id: clientSessionId,
            share_slug: `offline-${clientSessionId.slice(0, 8)}`,
            title: title.trim() || 'Offline Bill',
            currency: 'INR',
            tax_mode: 'proportional',
            tip_mode: 'proportional',
            discount_mode: 'proportional',
            round_up_display: false,
            round_off_mode: 'payer',
            exclude_off_receipt_from_tax: true,
            audit_overridden: false,
            status: mode === 'preorder' ? 'preorder' : 'open',
            payer_participant_id: hostPid,
            fun_stats: false,
            created_at: now,
            locked_at: null,
            expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
          },
          participants,
          receipts: [],
          items: [],
          charges: [],
          claims: [],
          rules: [],
          preorders: [],
          ops_log: [],
          settle_events: [],
        };

        await saveLocalSessionCache({
          sessionId: clientSessionId,
          hostToken: clientHostToken,
          snapshot: offlineSnapshot,
          updatedAt: Date.now(),
          pendingSync: true,
        });

        for (const img of images) {
          await enqueueCapture({
            sessionId: clientSessionId,
            hostToken: clientHostToken,
            blob: img.blob,
            status: 'queued',
          });
        }

        saveHostSessionMeta({
          id: clientSessionId,
          hostToken: clientHostToken,
          shareSlug: offlineSnapshot.session.share_slug,
          title: offlineSnapshot.session.title || 'Offline Bill',
          createdAt: now,
        });

        router.push(`/host/${clientSessionId}`);
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Offline save failed');
        setSubmitting(false);
        return;
      }
    }

    try {
      await bgChainRef.current;

      if (sessionIdRef.current && hostTokenRef.current) {
        const sid = sessionIdRef.current;
        const tok = hostTokenRef.current;

        const currentRes = await fetch(`/api/sessions/${sid}`);
        if (currentRes.ok) {
          const { snapshot: cur } = (await currentRes.json()) as {
            snapshot: SessionSnapshot;
          };
          if (title.trim() && title.trim() !== cur.session.title) {
            await fetch(`/api/sessions/${sid}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', 'x-host-token': tok },
              body: JSON.stringify({
                action: 'update_session',
                patch: { title: title.trim() },
                lightweight: true,
              }),
            });
          }

          const hostParticipant = cur.participants[0];
          if (hostParticipant) {
            const pPatch: Record<string, unknown> = {};
            if (hostName.trim() && hostName.trim() !== hostParticipant.name) {
              pPatch.name = hostName.trim();
            }
            if (upiId.trim() && upiId.trim() !== (hostParticipant.upi_id || '')) {
              pPatch.upi_id = upiId.trim();
            }
            if (Object.keys(pPatch).length > 0) {
              await fetch(`/api/sessions/${sid}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'x-host-token': tok },
                body: JSON.stringify({
                  action: 'update_participant',
                  participantId: hostParticipant.id,
                  patch: pPatch,
                }),
              });
            }
          }

          const missingFriends = participantNames.filter(
            (friend) =>
              !cur.participants.some(
                (p) => p.name.toLowerCase() === friend.toLowerCase()
              ) &&
              friend.toLowerCase() !== (hostName.trim() || 'you').toLowerCase()
          );
          if (missingFriends.length > 0) {
            const addRes = await fetch(`/api/sessions/${sid}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', 'x-host-token': tok },
              body: JSON.stringify({
                action: 'add_participants_batch',
                names: missingFriends,
              }),
            });
            const addData = await addRes.json().catch(() => ({}));
            if (!addRes.ok) {
              throw new Error(addData.error || 'Failed to add friends');
            }
            if (addData.snapshot) {
              await saveLocalSessionCache({
                sessionId: sid,
                hostToken: tok,
                snapshot: addData.snapshot,
                updatedAt: Date.now(),
                pendingSync: false,
              });
            }
          } else {
            await saveLocalSessionCache({
              sessionId: sid,
              hostToken: tok,
              snapshot: cur,
              updatedAt: Date.now(),
              pendingSync: false,
            });
          }
        }

        saveHostSessionMeta({
          id: sid,
          hostToken: tok,
          shareSlug: shareSlugRef.current || sid.slice(0, 12),
          title: title.trim() || 'Dinner Bill',
          createdAt: new Date().toISOString(),
        });

        router.push(`/host/${sid}`);
        return;
      }

      const clientSessionId = crypto.randomUUID();
      const clientHostToken = generateClientToken(24);
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: clientSessionId,
          hostToken: clientHostToken,
          title:
            title.trim() ||
            (mode === 'preorder' ? 'Table Pre-order' : 'Dinner Bill'),
          status: mode === 'preorder' ? 'preorder' : 'open',
          hostName: hostName.trim() || 'You',
          upiId: upiId.trim() || undefined,
          participantNames,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create session');

      const { snapshot, hostToken } = data;
      await saveLocalSessionCache({
        sessionId: snapshot.session.id,
        hostToken,
        snapshot,
        updatedAt: Date.now(),
        pendingSync: false,
      });
      saveHostSessionMeta({
        id: snapshot.session.id,
        hostToken,
        shareSlug: snapshot.session.share_slug,
        title: snapshot.session.title || 'Dinner Bill',
        createdAt: snapshot.session.created_at,
      });

      router.push(`/host/${snapshot.session.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#141413] text-[#F3EFE6] flex flex-col">
      <header className="sticky top-0 z-20 bg-[#141413] border-b border-[#2E2C27]">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#A8A296] hover:text-[#F3EFE6]"
          >
            <ArrowLeftMark className="w-4 h-4" /> Home
          </Link>
          <span className="font-display text-base font-bold text-[#F3EFE6]">
            New Bill Session
          </span>
          <div className="w-16 flex justify-end">
            {!isOnline && (
              <span className="px-2 py-0.5 rounded text-[11px] font-mono uppercase bg-[#261F10] text-[#FBBF24] border border-[#4F3D17]">
                Offline
              </span>
            )}
          </div>
        </div>
      </header>

      {!isOnline && (
        <div className="bg-[#261F10] border-b border-[#4F3D17] px-4 py-2 text-center text-xs text-[#FBBF24]">
          Offline mode: photos stay queued on this device and extract automatically when connection returns.
        </div>
      )}

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-6 sm:py-10">
        <div className="max-w-md mx-auto lg:mx-0 mb-6 grid grid-cols-2 border border-[#2E2C27] rounded bg-[#10100F] p-1">
          <button
            type="button"
            onClick={() => setMode('receipt')}
            className={`py-2 px-3 rounded text-xs font-bold tracking-wide transition-colors cursor-pointer ${mode === 'receipt'
              ? 'bg-[#D97706] text-[#141413]'
              : 'text-[#A8A296] hover:text-[#F3EFE6]'
              }`}
          >
            Add a Bill / Receipt
          </button>
          <button
            type="button"
            onClick={() => setMode('preorder')}
            className={`py-2 px-3 rounded text-xs font-bold tracking-wide transition-colors cursor-pointer ${mode === 'preorder'
              ? 'bg-[#D97706] text-[#141413]'
              : 'text-[#A8A296] hover:text-[#F3EFE6]'
              }`}
          >
            Start Pre-order Table
          </button>
        </div>

        <form
          onSubmit={handleCreate}
          className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
        >
          {mode === 'receipt' && (
            <div className="lg:col-span-6 rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-5 space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#F3EFE6]">
                  Receipt Photos (1 to 4 pages)
                </h2>
                <p className="text-xs text-[#A8A296] mt-1">
                  Reading starts immediately upon upload. Tap any photo to enlarge or rotate.
                </p>
              </div>

              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />
              <input
                ref={galleryRef}
                type="file"
                accept="image/*,.heic,.heif"
                multiple
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => cameraRef.current?.click()}
                  disabled={preparing || images.length >= 4}
                  className="py-4 px-3 rounded border border-dashed border-[#D97706]/60 bg-[#10100F] text-[#F3EFE6] font-semibold text-xs flex flex-col items-center justify-center gap-2 hover:border-[#D97706] disabled:opacity-50 cursor-pointer"
                >
                  <CameraMark className="w-5 h-5 text-[#D97706]" />
                  <span>Take Photo</span>
                </button>
                <button
                  type="button"
                  onClick={() => galleryRef.current?.click()}
                  disabled={preparing || images.length >= 4}
                  className="py-4 px-3 rounded border border-dashed border-[#47443C] bg-[#10100F] text-[#A8A296] font-semibold text-xs flex flex-col items-center justify-center gap-2 hover:text-[#F3EFE6] hover:border-[#757066] disabled:opacity-50 cursor-pointer"
                >
                  <span className="font-mono text-sm text-[#F3EFE6]">[+]</span>
                  <span>Choose Gallery</span>
                </button>
              </div>

              {preparing && (
                <div className="text-xs font-mono text-[#D97706]">
                  Compressing and fixing orientation...
                </div>
              )}

              {extractStatus === 'reading' && (
                <div className="p-2.5 rounded bg-[#261F10] border border-[#4F3D17] text-xs font-mono text-[#FBBF24]">
                  Reading receipt in background...
                </div>
              )}

              {extractStatus === 'ready' && (
                <div className="p-2.5 rounded bg-[#14261B] border border-[#234730] text-xs font-mono text-[#4ADE80]">
                  Receipt read complete ({extractedItemsCount} items extracted). Ready to open bill split.
                </div>
              )}

              {images.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  {images.map((img, i) => (
                    <div
                      key={i}
                      className="relative aspect-[3/4] rounded overflow-hidden border border-[#2E2C27] bg-[#10100F]"
                    >
                      <button
                        type="button"
                        onClick={() => setLightboxIdx(i)}
                        aria-label={`Enlarge receipt page ${i + 1}`}
                        className="block w-full h-full cursor-zoom-in"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={img.dataUrl}
                          alt={`Receipt page ${i + 1}`}
                          className="w-full h-full object-cover"
                        />
                      </button>
                      <span className="pointer-events-none absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-[#141413]/90 text-[#F3EFE6] font-mono text-[10px]">
                        P{i + 1} · {Math.round(img.blob.size / 1024)}KB
                      </span>
                      <button
                        type="button"
                        onClick={() => setLightboxIdx(i)}
                        aria-label={`Zoom receipt page ${i + 1}`}
                        className="absolute bottom-1.5 right-1.5 p-1 rounded bg-[#141413]/90 text-[#F3EFE6] hover:text-[#D97706] cursor-pointer"
                      >
                        <ZoomMark className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setImages((prev) => prev.filter((_, idx) => idx !== i))
                        }
                        aria-label={`Remove page ${i + 1}`}
                        className="absolute top-1.5 right-1.5 w-6 h-6 rounded bg-[#141413]/90 text-[#F3EFE6] flex items-center justify-center hover:bg-[#B91C1C] cursor-pointer"
                      >
                        <CloseMark className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <p className="text-xs text-[#757066] border-t border-[#2E2C27] pt-3">
                You can also leave photos empty to enter items manually.
              </p>
            </div>
          )}

          {/* Table & Payer Details */}
          <div
            className={`${mode === 'receipt' ? 'lg:col-span-6' : 'lg:col-span-8 lg:col-start-3'
              } rounded-lg bg-[#1C1B19] border border-[#2E2C27] p-5 space-y-4`}
          >
            <div>
              <h2 className="font-display text-lg font-bold text-[#F3EFE6]">
                {mode === 'preorder' ? 'Pre-order Room Details' : 'Table and Payer Details'}
              </h2>
              <p className="text-xs text-[#A8A296] mt-1">
                {mode === 'preorder'
                  ? 'Share the room link while seated. Friends log dishes before the bill arrives.'
                  : 'Optional. You can add or rename people anytime inside the bill split.'}
              </p>
            </div>

            <div className="space-y-3.5">
              <div>
                <label htmlFor="bill-title" className="block text-xs font-mono uppercase text-[#A8A296] mb-1">
                  Bill or Table Title
                </label>
                <input
                  id="bill-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Hotel Inn Lunch"
                  className="w-full px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="host-name" className="block text-xs font-mono uppercase text-[#A8A296] mb-1">
                    Who Paid / Host
                  </label>
                  <input
                    id="host-name"
                    type="text"
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    placeholder="Your name"
                    className="w-full px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
                  />
                </div>
                <div>
                  <label htmlFor="upi-id" className="block text-xs font-mono uppercase text-[#A8A296] mb-1">
                    UPI ID (Optional)
                  </label>
                  <input
                    id="upi-id"
                    type="text"
                    value={upiId}
                    onChange={(e) => setUpiId(e.target.value)}
                    placeholder="name@okicici"
                    className="w-full px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm font-mono text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="friends-list" className="block text-xs font-mono uppercase text-[#A8A296] mb-1">
                  Friends (Comma-separated, optional)
                </label>
                <textarea
                  id="friends-list"
                  rows={2}
                  value={friendsText}
                  onChange={(e) => setFriendsText(e.target.value)}
                  placeholder="Add friends sharing this bill, separated by commas (e.g. Rahul, Priya)"
                  className="w-full px-3 py-2.5 rounded bg-[#10100F] border border-[#2E2C27] text-sm text-[#F3EFE6] placeholder:text-[#757066] focus:outline-none focus:border-[#D97706]"
                />
              </div>
            </div>

            {error && (
              <div className="p-3 rounded bg-[#281414] border border-[#522323] text-xs font-medium text-[#F87171]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || preparing}
              className="w-full py-3.5 px-5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] font-bold text-sm disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting
                ? extractStatus === 'reading'
                  ? 'Finishing receipt read...'
                  : 'Opening bill split...'
                : mode === 'preorder'
                  ? 'Open Pre-order Room'
                  : extractStatus === 'ready'
                    ? `Open Bill Split (${extractedItemsCount} items ready)`
                    : images.length > 0 && !isOnline
                      ? 'Queue Photo Offline and Continue'
                      : 'Open Bill Split'}
            </button>
          </div>
        </form>
      </main>

      <ReceiptLightbox
        open={lightboxIdx !== null}
        initialIndex={lightboxIdx ?? 0}
        onClose={() => setLightboxIdx(null)}
        pages={images.map((img, idx) => ({
          label: `Receipt Page ${idx + 1}`,
          src: img.dataUrl,
        }))}
      />
    </div>
  );
}

export default function NewSessionPage() {
  return (
    <Suspense fallback={<LedgerSkeleton variant="form" />}>
      <NewSessionContent />
    </Suspense>
  );
}
