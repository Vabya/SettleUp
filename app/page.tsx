'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRightMark, CameraMark, TrashMark } from '@/components/Marks';
import {
  listHostSessionsMeta,
  removeHostSessionMeta,
  saveHostSessionMeta,
  type StoredHostSession,
} from '@/lib/client/sessionStore';

export default function HomePage() {
  const router = useRouter();
  const [recent, setRecent] = useState<StoredHostSession[]>([]);
  const [creatingSample, setCreatingSample] = useState(false);

  useEffect(() => {
    setRecent(listHostSessionsMeta());
  }, []);

  async function handleLaunchSample() {
    setCreatingSample(true);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Odisha Spice Kitchen (Sample)',
          status: 'open',
          hostName: 'Kritesh',
          upiId: 'kritesh@upi',
          participantNames: ['Amrit', 'Sarenya', 'Vabya', 'Amit', 'Riya'],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create sample');

      const { snapshot, hostToken } = data;
      const sid = snapshot.session.id;

      const sampleItems = [
        { name: 'Cheese Corn Omelette', qty: 1, unitPricePaise: 18000, lineTotalPaise: 18000, tags: ['non_veg', 'starter'] },
        { name: 'Paneer Tikka Masala', qty: 1, unitPricePaise: 32000, lineTotalPaise: 32000, tags: ['veg', 'main'] },
        { name: 'Butter Garlic Naan', qty: 4, unitPricePaise: 6000, lineTotalPaise: 24000, tags: ['veg', 'main'] },
        { name: 'Kingfisher Ultra Pint', qty: 2, unitPricePaise: 22000, lineTotalPaise: 44000, tags: ['alcohol', 'beverage'] },
        { name: 'Masala Chai', qty: 2, unitPricePaise: 5000, lineTotalPaise: 10000, tags: ['beverage'] },
      ];
      for (const item of sampleItems) {
        await fetch(`/api/sessions/${sid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-host-token': hostToken },
          body: JSON.stringify({ action: 'add_item', ...item }),
        });
      }
      await fetch(`/api/sessions/${sid}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-host-token': hostToken },
        body: JSON.stringify({
          action: 'add_charge',
          kind: 'tax',
          label: 'GST 5%',
          amountPaise: 6400,
        }),
      });
      await fetch(`/api/sessions/${sid}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-host-token': hostToken },
        body: JSON.stringify({
          action: 'add_charge',
          kind: 'service',
          label: 'Service Charge 5%',
          amountPaise: 6400,
        }),
      });

      saveHostSessionMeta({
        id: sid,
        hostToken,
        shareSlug: snapshot.session.share_slug,
        title: snapshot.session.title || 'Odisha Spice Kitchen (Sample)',
        createdAt: snapshot.session.created_at,
      });

      router.push(`/host/${sid}`);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not create sample bill');
    } finally {
      setCreatingSample(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#141413] text-[#F3EFE6]">
      {/* Masthead */}
      <header className="border-b border-[#2E2C27] bg-[#141413]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-baseline gap-3">
            <span className="font-display text-xl font-bold tracking-tight text-[#F3EFE6]">
              SettleUp
            </span>
            <span className="hidden sm:inline text-xs font-mono uppercase tracking-wider text-[#757066]">
              Group Bill Ledger
            </span>
          </div>
          <nav className="flex items-center gap-3" aria-label="Primary">
            <Link
              href="/new?mode=preorder"
              className="hidden sm:inline-block px-3 py-1.5 text-xs font-semibold text-[#A8A296] hover:text-[#F3EFE6] border border-[#2E2C27] rounded hover:border-[#47443C] transition-colors"
            >
              Start a Table
            </Link>
            <Link
              href="/new?mode=receipt"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] text-xs font-bold transition-colors"
            >
              Add a Bill
              <ArrowRightMark className="w-3.5 h-3.5" />
            </Link>
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-start">
          {/* Left: Introduction & Entry Actions */}
          <section className="lg:col-span-7 space-y-8">
            <div className="space-y-4">
              <p className="text-xs font-mono uppercase tracking-widest text-[#D97706]">
                Deterministic Bill Splitting
              </p>
              <h1 className="font-display text-3xl sm:text-5xl text-[#F3EFE6] leading-[1.12]">
                Read the receipt once. Settle every paisa cleanly.
              </h1>
              <p className="text-sm sm:text-base text-[#A8A296] leading-relaxed max-w-xl">
                Built for dim restaurant tables and late-night reconciliations. Photograph a bill
                (even rotated or offline), write who shared what in plain text, and send friends a
                single link with exact UPI totals.
              </p>
            </div>

            {/* Primary Actions: leads directly to /new */}
            <div className="flex flex-col sm:flex-row gap-3">
              <Link
                href="/new?mode=receipt"
                className="inline-flex items-center justify-between sm:justify-center gap-2.5 px-5 py-3.5 rounded bg-[#D97706] hover:bg-[#E58A17] text-[#141413] font-bold text-sm transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <CameraMark className="w-4 h-4" />
                  Add a Bill or Receipt
                </span>
                <ArrowRightMark className="w-4 h-4" />
              </Link>

              <Link
                href="/new?mode=preorder"
                className="inline-flex items-center justify-between sm:justify-center gap-2.5 px-5 py-3.5 rounded bg-[#1C1B19] hover:bg-[#252420] text-[#F3EFE6] border border-[#2E2C27] hover:border-[#47443C] font-semibold text-sm transition-colors"
              >
                <span>Start a Pre-order Table</span>
                <ArrowRightMark className="w-4 h-4 text-[#A8A296]" />
              </Link>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-[#757066]">
              <button
                type="button"
                onClick={handleLaunchSample}
                disabled={creatingSample}
                className="text-[#A8A296] hover:text-[#F3EFE6] underline underline-offset-4 disabled:opacity-50 cursor-pointer"
              >
                {creatingSample ? 'Creating sample bill...' : 'Load sample bill (Odisha Spice Kitchen)'}
              </button>
              <span aria-hidden="true">·</span>
              <span>No account needed</span>
              <span aria-hidden="true">·</span>
              <span>Offline photo queue supported</span>
            </div>

            {/* Numbered Ledger Flow (replaces generic feature cards) */}
            <div className="pt-4 border-t border-[#2E2C27] divide-y divide-[#2E2C27]">
              <div className="py-3.5 grid grid-cols-12 gap-3 items-baseline">
                <span className="col-span-2 sm:col-span-1 font-mono text-xs text-[#D97706]">01</span>
                <div className="col-span-10 sm:col-span-11">
                  <h2 className="text-sm font-semibold text-[#F3EFE6]">Capture and audit</h2>
                  <p className="text-xs text-[#A8A296] mt-0.5">
                    Extracts dishes, GST, and service charges into integer paise and flags any gap against the printed bill total.
                  </p>
                </div>
              </div>
              <div className="py-3.5 grid grid-cols-12 gap-3 items-baseline">
                <span className="col-span-2 sm:col-span-1 font-mono text-xs text-[#D97706]">02</span>
                <div className="col-span-10 sm:col-span-11">
                  <h2 className="text-sm font-semibold text-[#F3EFE6]">Assign by text or tap</h2>
                  <p className="text-xs text-[#A8A296] mt-0.5">
                    Paste rough notes, add off-receipt items, exclude non-drinkers, or cover someone&apos;s share. Every edit previews before applying and stays undoable.
                  </p>
                </div>
              </div>
              <div className="py-3.5 grid grid-cols-12 gap-3 items-baseline">
                <span className="col-span-2 sm:col-span-1 font-mono text-xs text-[#D97706]">03</span>
                <div className="col-span-10 sm:col-span-11">
                  <h2 className="text-sm font-semibold text-[#F3EFE6]">Claim room and UPI settle</h2>
                  <p className="text-xs text-[#A8A296] mt-0.5">
                    Friends tap what they ate from their own phone, see exact line breakdowns, and pay via UPI deep link or QR code.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Right: Recent Bills Ledger */}
          <aside className="lg:col-span-5">
            <div className="rounded-lg bg-[#1C1B19] border border-[#2E2C27] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#2E2C27] flex items-center justify-between">
                <h2 className="text-xs font-mono uppercase tracking-wider text-[#A8A296]">
                  Recent Sessions
                </h2>
                <span className="text-xs font-mono text-[#757066] tabular-nums">
                  {recent.length}
                </span>
              </div>

              {recent.length === 0 ? (
                <div className="p-6 text-xs text-[#757066] leading-relaxed">
                  No bills saved in this browser yet. Start with{' '}
                  <Link href="/new" className="text-[#D97706] hover:underline">
                    Add a Bill
                  </Link>{' '}
                  or load the sample bill to inspect the workspace.
                </div>
              ) : (
                <ul className="divide-y divide-[#2E2C27]">
                  {recent.slice(0, 8).map((s) => (
                    <li
                      key={s.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#252420] transition-colors"
                    >
                      <Link href={`/host/${s.id}`} className="flex-1 min-w-0">
                        <div className="text-sm font-semibold text-[#F3EFE6] truncate">
                          {s.title}
                        </div>
                        <div className="text-xs font-mono text-[#757066] mt-0.5">
                          /s/{s.shareSlug} ·{' '}
                          {new Date(s.createdAt).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                          })}
                        </div>
                      </Link>
                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          href={`/s/${s.shareSlug}`}
                          className="px-2.5 py-1 rounded text-xs font-mono text-[#A8A296] border border-[#2E2C27] hover:border-[#47443C] hover:text-[#F3EFE6]"
                        >
                          Room
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            removeHostSessionMeta(s.id);
                            setRecent(listHostSessionsMeta());
                          }}
                          aria-label={`Remove ${s.title}`}
                          className="p-1.5 rounded text-[#757066] hover:text-[#F87171] cursor-pointer"
                        >
                          <TrashMark className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
