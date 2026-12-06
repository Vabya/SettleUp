# SettleUp

**Snap the bill, tell it who had what, share exact amounts.**

SettleUp is an adaptive mobile and desktop group bill-splitting web app built with **Next.js (App Router)**, **Supabase**, and **Google Gemini**. Every calculation runs in a deterministic integer-paise split engine using largest-remainder rounding: AI reads receipts and parses instructions into structured operations, never math.

## Key Features
- **Instant Receipt Extraction:** Upload 1–4 receipt photos (with client-side HEIC/EXIF/resize prep and lightbox rotate/zoom); Gemini extracts items, taxes, discounts, and tags in the background.
- **Math Audit:** Automatically checks `items + charges` against the printed bill total and flags discrepancies.
- **Natural-Language & Tap Assignment:** Assign by tapping names (with `1/4`, `1/3`, `1/2`, `1x`, `2x`, `3x` portions), pasting text blocks, or typing rules (*"non-drinkers skip beer"*, *"Riya is free"*) with a diff preview and undo log.
- **Pre-order & Live Claim Room:** Share one link (`/s/[slug]`) with zero login. Guests log pre-orders before the bill arrives or tap dishes live on their phones.
- **UPI Payment & Export:** Built-in UPI deep links, client-side QR codes, mark-paid tracking, WhatsApp summaries (Compact, Itemized, Paragraph), and PNG card export.
- **Offline Capture Queue:** Photograph receipts without signal; photos queue in IndexedDB and sync automatically once back online.

## Tech Stack
- **Frontend:** Next.js 16, React 19, TypeScript, Tailwind CSS
- **Backend & Realtime:** Next.js Route Handlers, Supabase (PostgreSQL, Storage, Realtime)
- **AI:** `@google/genai` (`gemini-3.5-flash-lite`) + Zod validation
- **Testing:** Vitest + `fast-check` property-based tests

## Local Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env.local` and add your Supabase and Gemini API keys (or leave blank to run with local JSON dev fallback).
3. Run `supabase/migrations/001_initial_schema.sql` in your Supabase SQL Editor.
4. Start the dev server:
   ```bash
   npm run dev
   ```
5. Run tests:
   ```bash
   npm test
   ```
