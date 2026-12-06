'use client';

import { useEffect, useState } from 'react';
import { CloseMark } from '@/components/Marks';

export interface LightboxPage {
  label: string;
  src: string;
}

interface Props {
  pages: LightboxPage[];
  initialIndex?: number;
  open: boolean;
  onClose: () => void;
}

export function ReceiptLightbox({
  pages,
  initialIndex = 0,
  open,
  onClose,
}: Props) {
  const [index, setIndex] = useState(initialIndex);
  const [zoomed, setZoomed] = useState(false);
  const [rotationDeg, setRotationDeg] = useState(0);

  useEffect(() => {
    setIndex(initialIndex);
    setZoomed(false);
    setRotationDeg(0);
  }, [initialIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open || pages.length === 0) return null;

  const current = pages[index] ?? pages[0];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Enlarged receipt photo"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/90 flex flex-col p-3 sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#2E2C27]"
      >
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs uppercase text-[#F3EFE6]">
            {current.label}
          </span>
          {pages.length > 1 && (
            <div className="flex gap-1">
              {pages.map((p, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setIndex(idx)}
                  className={`px-2 py-0.5 rounded text-xs font-mono cursor-pointer ${
                    idx === index
                      ? 'bg-[#D97706] text-[#141413] font-bold'
                      : 'bg-[#1C1B19] text-[#A8A296] border border-[#2E2C27]'
                  }`}
                >
                  P{idx + 1}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRotationDeg((d) => (d + 90) % 360)}
            className="px-2.5 py-1 rounded bg-[#1C1B19] border border-[#2E2C27] text-xs font-mono text-[#F3EFE6] hover:border-[#D97706] cursor-pointer"
          >
            Rotate ({rotationDeg} deg)
          </button>
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="px-2.5 py-1 rounded bg-[#1C1B19] border border-[#2E2C27] text-xs font-mono text-[#F3EFE6] hover:border-[#D97706] cursor-pointer"
          >
            {zoomed ? 'Fit' : 'Zoom 2x'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close enlarged receipt"
            className="p-1.5 rounded bg-[#1C1B19] border border-[#2E2C27] text-[#F3EFE6] hover:border-[#D97706] cursor-pointer"
          >
            <CloseMark className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        onClick={(e) => e.stopPropagation()}
        className="flex-1 overflow-auto flex items-center justify-center pt-3"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={current.src}
          alt={current.label}
          onClick={() => setZoomed((z) => !z)}
          style={{
            transform: `rotate(${rotationDeg}deg) scale(${zoomed ? 1.8 : 1})`,
          }}
          className="max-h-[82vh] max-w-full object-contain transition-transform duration-150 cursor-zoom-in"
        />
      </div>
    </div>
  );
}
