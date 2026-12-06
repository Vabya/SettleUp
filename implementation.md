# SettleUp: Implementation Plan

*Snap the bill, tell it who had what, share exact amounts. AI receipt reader + natural-language bill splitter.*

**Feature scope in this plan**

| Area | Features |
|---|---|
| Core | Receipt photo → itemized data · natural-language assignment (text) · exact split engine · math audit · WhatsApp export |
| Splitting | Off-receipt & multi-bill items · proportional/equal tax, tip, discount · **category rules & treat mode** |
| Social | Live "Claim Your Dish" room · **pre-order mode** · UPI payment links/QR · mark-paid tracking |
| Capture | Client-side image prep · **offline capture queue** |
| Engagement | **Fun settle stats** (opt-in, positive-only) |
| Deferred | Voice input (see §20) |

---

## 1. What changed from the original blueprint

| Original | Optimized | Why |
|---|---|---|
| "AI calculates the split" (implied) | **LLM never does math.** It outputs structured *operations*; a deterministic engine computes everything | LLMs make arithmetic errors; money needs exact results |
| Floats / rupees | **Integer paise everywhere** | Avoids floating-point bugs |
| Next.js *or* FastAPI, Supabase *or* Firebase, R2 *or* Supabase Storage | **One stack: Next.js + Supabase + Gemini** | Fewer moving parts, one auth model |
| Server-side deskew/lighting correction | **Client-side resize + EXIF fix only** | Multimodal model handles skew; cheaper and faster |
| LLM rewrites the whole state | **LLM emits ops; user previews a diff before applying** | Safe, undoable, debuggable |
| Claim link as a late feature | **Session / participants / claims model from day 1** | Pre-order, claim room and stats all depend on it |
| Auto-confirmed payments (implied) | **UPI link + QR, manual "mark paid"** | UPI has no webhook for personal payments |
| Voice input | **Removed for now** | Text covers the core flow; voice can plug in later (§20) |

---

## 2. Architecture

```
Browser (Next.js PWA, Tailwind)
  ├─ Camera / gallery → client resize (≤1600px JPEG)
  ├─ Offline capture queue (IndexedDB + service worker)      §9
  ├─ Instruction text box → ops → diff preview               §4.3
  ├─ Pure TS split engine (same code as server)              §5
  └─ Supabase Realtime (claim room, pre-orders)              §7, §8
        │
Next.js Route Handlers (secrets stay server-side)
  ├─ POST /api/receipt/extract      Gemini vision → validated JSON
  ├─ POST /api/instruct/parse       Gemini text   → validated ops[]
  └─ POST /api/preorder/match       match pre-orders ↔ receipt items
        │
Supabase: Postgres + Storage + Realtime + anonymous auth
```

**Core principle: one pure function, `computeSplit(session) → perPersonTotals + breakdown`.** Everything else (AI, UI, sharing, rules, stats) produces inputs for it or reads outputs from it.

---

## 3. Data model

```sql
create table sessions (
  id uuid primary key,                       -- client-generated (enables offline creation, §9)
  host_token_hash text not null,             -- hash of secret kept in host's browser
  share_slug text unique not null,           -- random, ≥10 chars
  title text,
  currency text default 'INR',
  tax_mode text default 'proportional',      -- 'proportional' | 'equal'
  tip_mode text default 'proportional',
  discount_mode text default 'proportional',
  status text default 'open',                -- 'preorder' | 'open' | 'locked' | 'settled'
  payer_participant_id uuid,                 -- who paid the restaurant
  fun_stats boolean default false,           -- opt-in, §14
  created_at timestamptz default now(),
  locked_at timestamptz,                     -- when payment requests went out
  expires_at timestamptz default now() + interval '30 days'
);

create table participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions on delete cascade,
  name text not null,
  aliases text[] default '{}',               -- "Ash", "Ashirbad" → same person
  tags text[] default '{}',                  -- 'non_drinker', 'vegetarian', …
  upi_id text,                               -- payer only
  paid boolean default false,
  paid_at timestamptz,
  paid_source text,                          -- 'host' | 'self'
  stats_opt_out boolean default false
);

create table receipts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions on delete cascade,
  image_path text,
  printed_total_paise int,
  extraction_json jsonb,
  audit_status text                          -- 'ok' | 'mismatch' | 'unchecked'
);

create table items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions on delete cascade,
  receipt_id uuid references receipts,       -- null = off-receipt item
  name text not null,
  qty numeric default 1,
  unit_price_paise int not null,
  line_total_paise int not null,
  tags text[] default '{}',                  -- 'alcohol','beverage','dessert','veg','non_veg',…
  tags_source text default 'ai',             -- 'ai' | 'user'
  source text default 'receipt'              -- 'receipt' | 'manual'
);

create table charges (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions on delete cascade,
  receipt_id uuid references receipts,
  kind text not null,                        -- 'tax'|'service'|'tip'|'delivery'|'discount'|'roundoff'
  label text,
  amount_paise int not null,                 -- discounts negative
  mode text                                  -- per-charge override, nullable
);

create table claims (
  item_id uuid references items on delete cascade,
  participant_id uuid references participants on delete cascade,
  weight numeric not null default 1,
  origin text default 'manual',              -- 'manual' | 'preorder' | 'ai'
  primary key (item_id, participant_id)
);

-- Category rules and treats (§6)
create table rules (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions on delete cascade,
  kind text not null,                        -- 'exclude' | 'treat'
  definition jsonb not null,                 -- Zod-validated, see §6
  source_text text,                          -- the sentence that created it
  active boolean default true,
  created_at timestamptz default now()
);

-- Pre-order mode (§7)
create table preorders (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions on delete cascade,
  participant_id uuid references participants on delete cascade,
  raw_text text not null,                    -- "2 paneer tikka"
  name_norm text,                            -- normalized item name
  qty numeric default 1,
  shared_with uuid[] default '{}',           -- other participants sharing this dish
  matched_item_id uuid references items,
  match_confidence real,
  match_status text default 'pending'        -- 'pending' | 'auto' | 'suggested' | 'confirmed' | 'unmatched'
);

-- Operation log: undo/redo + audit trail
create table ops_log (
  id bigserial primary key,
  session_id uuid references sessions on delete cascade,
  op jsonb not null,
  inverse jsonb,
  source text,                               -- 'text' | 'ui' | 'preorder' | 'system'
  created_at timestamptz default now()
);

-- Timestamps for stats (§14)
create table settle_events (
  id bigserial primary key,
  session_id uuid references sessions on delete cascade,
  participant_id uuid references participants,
  kind text not null,                        -- 'requested' | 'paid_marked' | 'fronted'
  amount_paise int,
  at timestamptz default now()
);
```

**Row-level security:** anyone with `share_slug` can read the session, write `claims` and `preorders` for their own `participant_id` while the session is `preorder`/`open`. Everything else (items, charges, rules, status, payment info) goes through server routes that check the host token.

---

## 4. The AI layer

### 4.1 Receipt extraction

Gemini Flash-class vision model with **JSON-schema constrained output**:

```json
{
  "merchant": "string",
  "items": [{
    "name": "string", "qty": 1, "unit_price": 0.0, "line_total": 0.0,
    "tags": ["alcohol|beverage|dessert|starter|main|veg|non_veg"]
  }],
  "charges": [{ "kind": "tax|service|tip|delivery|discount|roundoff", "label": "string", "amount": 0.0 }],
  "subtotal_printed": 0.0,
  "grand_total_printed": 0.0,
  "confidence_notes": ["string"]
}
```

- Prompt rules: *transcribe exactly; use null for illegible digits, never guess; keep CGST/SGST as separate lines; discounts negative; ignore payment-method lines.*
- **Tags are suggestions.** `alcohol` and `beverage` are reliable; `veg`/`non_veg` is a guess from the dish name, so tag only when obvious and let the user correct (`tags_source = 'user'` wins forever).
- Validate with Zod, convert to paise immediately, retry once on schema failure.
- Multiple photos of one long receipt go in **one** request, marked as pages of the same bill.

### 4.2 Receipt verification & math audit

```
itemsSum      = Σ line_total
expectedTotal = itemsSum + Σ charges (discounts negative)
delta         = printed_grand_total − expectedTotal
```

- `|delta| ≤ ₹1` → green; absorb into a round-off charge.
- Otherwise → amber banner: *"Items + charges = ₹1,240, bill says ₹1,340. Missing ₹100."* Actions: **Add missing charge · Edit an item · View image**.
- Also flag: `qty × unit_price ≠ line_total`, duplicate lines, printed subtotal ≠ item sum.
- Sharing/locking is blocked until the audit is green or the host overrides.

### 4.3 Natural-language assignment (text)

The model returns **operations**, never totals:

```ts
type Op =
  | { op: "assign";      item: string; people: string[]; weights?: number[] }
  | { op: "assign_all";  item: string }
  | { op: "add_item";    name: string; amount: number; people: string[] | "all"; tags?: string[] }
  | { op: "add_charge";  kind: string; amount: number; people: string[] | "all" }
  | { op: "unassign";    item: string; people: string[] }
  | { op: "set_mode";    target: "tax" | "tip" | "discount"; mode: "proportional" | "equal" }
  | { op: "add_person";  name: string }
  | { op: "set_tag";     person: string; tag: string; value: boolean }          // "Amit and Riya don't drink"
  | { op: "exclude";     who: string[] | { tag: string }; scope: Scope }         // §6
  | { op: "treat";       beneficiaries: string[] | "all"; coverers: string[] | "everyone_else";
                         scope: Scope; split?: "equal" | "proportional" }        // §6
  | { op: "ambiguous";   question: string; options: string[] };

type Scope = "all" | { tag: string } | { item: string };
```

**Pipeline**

1. Input: instruction text.
2. Send the model the **current items (with ids), participants (with aliases and tags), existing rules, and the instruction.** Grounding in real ids kills most hallucination.
3. Model returns `Op[]` (schema-constrained).
4. **Resolver** (deterministic): fuzzy-match items → ids and people → participants (token-set ratio ≥ ~0.8). Unknown names → "Add *Kritesh* as a new person?" Low confidence → clarification chip, never a guess.
5. **Diff preview**, not prose:

   ```
   ✓ Cheese Corn Omelette  → Sarenya, Amrit        (₹90 each)
   ✓ Plain Maggi           → Everyone (4)          (₹35 each)
   + Red Sauce Pasta ₹300 (new) → Vabya, Ashirbad, Kritesh
   ⚑ Rule: Amit, Riya excluded from Alcohol items
   ? "Coke" matches 2 items: [Coke 300ml] [Coke 600ml]
   [Apply]  [Edit]  [Undo last]
   ```
6. Apply writes to `ops_log` with an inverse, so Undo/Redo is trivial.

**Shorthand to support deterministically:** "rest split among all" → every *unassigned* item → all participants. "Amrit had two of the three momos" → `weights: [2, 1]`.

---

## 5. The split engine (deterministic, heavily tested)

### 5.1 Pipeline

```
1. Effective claims    claims (weights) per item
2. Apply exclusions    remove excluded people from claim sets (rules.kind = 'exclude')
                       → claim set empty? item becomes "unassigned" + warning
3. Item shares         allocate(line_total, weights) per item
4. Charge allocation   tax / service / tip / delivery / discount
                       proportional (by item subtotal) or equal (by headcount), per-charge override
5. Gross per person    items + charges, each as a traceable line
6. Apply treats        move a beneficiary's covered lines to coverers (rules.kind = 'treat')
7. Round-off & output  per-person total + line-level breakdown
```

Why this order: charges are allocated **before** treats, so a treated person's tax share is computed from what they actually ate, then moved with the rest of their bill. Every amount is kept as a *line* (item share, tax share, "covered for Riya") so the UI can always show how a total was built.

### 5.2 Rules of the engine

1. Item share = `line_total × weight_i / Σweights` via `allocate`.
2. Unassigned items stay visible as **"Unassigned ₹X"**; money is never silently dropped.
3. Proportional charge share = `charge × (person's item subtotal / Σ assigned subtotals)`; equal = `charge / headcount`.
4. A line-item discount sticks to that item's claimants; bill-level discounts follow the discount mode.
5. Round-off from the receipt goes to the payer or is spread (host's choice).
6. Off-receipt items are items with `receipt_id = null`; optionally excluded from tax allocation.
7. **Treat validation:** a person cannot be both beneficiary and coverer, and chains (A covers B, C covers A) are rejected, so there are no cycles.

### 5.3 Rounding: largest-remainder

```ts
export function allocate(totalPaise: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) throw new Error("No weights");
  const raw    = weights.map(w => (totalPaise * w) / sum);
  const floors = raw.map(Math.floor);
  let leftover = totalPaise - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);   // stable tie-break
  for (let k = 0; leftover > 0; k++, leftover--) floors[order[k].i] += 1;
  return floors;
}
```

**Invariant (property-based test, run in CI):** `Σ personTotals === Σ items + Σ charges`, including with rules and treats active.

### 5.4 Display rounding

Internally exact paise. Optionally round each payment request up to the next ₹1 and show the host's surplus explicitly ("surplus ₹2"). Toggle, off by default.

---

## 6. Category rules & treat mode

Two rule kinds, both stored in `rules.definition` and created from text ("non-drinkers don't pay for the beer") or from a small rules panel.

### 6.1 Exclude rules

*"Non-drinkers don't pay for the beer." · "Vegetarians skip non-veg items." · "Amit doesn't share the dessert."*

```json
{ "who": { "tag": "non_drinker" }, "scope": { "tag": "alcohol" } }
{ "who": ["p_amit"],              "scope": { "item": "i_cheesecake" } }
```

- `who` is explicit people **or** a participant tag. Tags are set from the participant chip ("doesn't drink") or text ("Amit and Riya don't drink" → `set_tag`).
- `scope` is all items with an item tag, or one item.
- Effect: excluded people are removed from claim sets in engine step 2. If *everyone* claiming an item is excluded, the item turns into an **unassigned + warning** chip ("Beer is only claimed by non-drinkers; assign it to someone").
- In the claim room, excluded people see the item **greyed out with the reason** and a "this is wrong" button that pings the host.

### 6.2 Treat mode

*"Birthday person is free, the rest split their share." · "I'll cover Rahul and Meera." · "I'm buying everyone's drinks."*

```json
{
  "beneficiaries": ["p_riya"],          // or "all"
  "coverers": "everyone_else",          // or explicit ["p_kritesh"]
  "scope": "all",                       // or { "tag": "beverage" } or { "item": "i_cake" }
  "split": "equal"                      // how multiple coverers share it: equal | proportional
}
```

- The beneficiary's covered lines (item shares **plus their share of tax/service**) move to coverers via `allocate`, so totals still sum exactly.
- Beneficiaries' breakdown shows *"Covered by Amrit, Sarenya, Vabya: −₹610"*; coverers' shows *"Covering Riya: +₹203"*, so nobody wonders where the extra rupees came from.
- Default for "rest split their share": `split = equal`; one tap switches to proportional.
- **Dispute guardrail:** treats are visible to everyone in the claim room before payment requests go out, and the host sees a confirmation summary ("Riya pays ₹0 · 3 others pay ₹203 more").

### 6.3 UI

- A **Rules** card on the host screen lists active rules in plain English with toggles (each rule keeps its `source_text`), so a rule can be disabled without deleting.
- Rules are previewed in the same diff view as other ops (§4.3).
- Tag corrections (e.g. AI wrongly tagged a mocktail as alcohol) are one tap on the item; user tags override AI tags permanently for that item.

---

## 7. Pre-order mode

**Idea:** share the link when you sit down. Everyone records what they ordered before the bill exists. When the receipt is scanned, SettleUp matches pre-orders to bill lines, so most assignment is already done.

### 7.1 Flow

1. Host taps **Start a table** → session with `status = 'preorder'`, link ready to share. No receipt required.
2. Friends open the link, pick or enter their name, and add what they're having as free text: *"2 paneer tikka"*, *"half of Amrit's pizza"*, *"masala chai"*. No login.
3. Host scans the receipt when it arrives → extraction → audit as usual.
4. SettleUp runs the **matcher** (§7.2) and shows a review screen: **"Matched 9 of 11 items · 2 need you."**
5. Confirmed matches become `claims` with `origin = 'preorder'`; session moves to `open` and the *same link* becomes the claim room.

### 7.2 Matching algorithm

Deterministic first, LLM only for the leftovers:

1. **Normalize** both sides (lowercase, strip quantity words, punctuation, common abbreviations: "pnr" → "paneer", "chk" → "chicken").
2. **Score** each (pre-order, receipt item) pair: token-set similarity + tag agreement bonus (both look like drinks) + optional price hint if the friend mentioned one.
3. **Thresholds:** `≥ 0.85` auto-match · `0.5–0.85` suggested (host confirms with one tap) · `< 0.5` unmatched.
4. **LLM assist** for ambiguous leftovers only. Send unmatched pre-orders and unmatched receipt items *with ids*; model returns `{preorder_id, item_id, confidence}` pairs; the resolver validates the ids exist and never accepts a match to an already-fully-claimed item without flagging it.
5. **Quantity reconciliation** per receipt line (e.g. "Maggi × 3"):
   - pre-orders sum = qty → claims weighted by each person's qty
   - pre-orders < qty → remaining portions shown as *unclaimed portion*
   - pre-orders > qty → **over-claimed** flag for the host
6. **Shared dishes:** `shared_with` creates equal weights across the people involved for that portion.

### 7.3 Edge cases

- Receipt items nobody pre-ordered → stay unassigned, flagged "claim these" in the room.
- Pre-orders that match nothing (item cancelled/out of stock) → listed under **Unmatched**, host can map or dismiss.
- Late arrivals → can add pre-orders any time while `status = 'preorder'`, and claims afterward.
- **Stretch:** host snaps the *menu* instead; the extraction pipeline turns it into tap-to-select options for friends, which improves matching because names come from the menu.

---

## 8. Live "Claim Your Dish" room

Same link as pre-order; behavior depends on `status`.

**Friend experience (no install, no login)**
1. Open link → pick name, or "I'm new". Optional toggles: *I don't drink · I'm vegetarian* (sets participant tags).
2. See all items as large tap targets. Pre-ordered items arrive pre-selected.
3. Tap what they ate; shared items show a stepper ("shared with 2 others").
4. Sticky footer shows **their running total** and breakdown, live.

**Implementation**
- Supabase Realtime channel per session on `claims`, `items`, `charges`, `rules`, `sessions`.
- Claims are separate rows → two friends tapping at once never overwrite each other (`upsert` on `(item_id, participant_id)`).
- Identity without accounts: `participant_id` in `localStorage` + cookie. Host can **merge** duplicates.
- Host controls: lock, see who hasn't claimed, see unassigned/over-claimed items, override any claim.
- Soft rate limits per slug.

---

## 9. Offline capture

**Goal:** you can photograph the receipt with no signal (restaurant basement, roaming) and extraction runs automatically once you're back online.

**Honest scope:** capture, queueing, manual edits, and the split engine work offline. **AI extraction, instruction parsing and the claim room need a connection.** The offline win is *never losing the receipt* and not having to remember to retry.

### 9.1 Design

- **PWA:** installable, app shell cached with a service worker (Serwist/Workbox for Next.js).
- **Local-first session creation:** the client generates `session.id` and `host_token`; the server stores only the token hash on first sync. No ID remapping needed later.
- **Capture queue** in IndexedDB (via `idb`):

```
captured → queued → uploading → extracting → ready
                         ↓           ↓
                       failed (retry with backoff, manual retry button)
```

  Each entry: `{ id, sessionId, blob (compressed JPEG), createdAt, attempts, status }`.
- **Idempotency key** = hash(image bytes + sessionId). Retries can't create duplicate receipts or double-bill the AI.
- **Sync triggers:** `online` event, `visibilitychange` (app foregrounded), app open, plus the **Background Sync API** where supported (Chromium/Android).
- **Persistence:** call `navigator.storage.persist()`; cap the queue (e.g. 10 images × ~300 KB).

### 9.2 UX

- Receipt thumbnail with a clear state chip: *Saved on this phone · Waiting for connection*, then *Reading bill…*, then *Ready to review*.
- A banner when offline: *"You're offline. Photos are saved and will be read when you're back online."*
- Host can add participants and manual items offline; the engine recalculates locally.
- When extraction finishes while the app is open → toast + badge. (Web push for "ready" is a later nicety, not MVP.)

### 9.3 Known limits to tell users

- **iOS Safari has no Background Sync**, so the app has to be opened to sync. Installed (Add to Home Screen) PWAs keep storage more reliably than browser tabs, which can be evicted after about a week of inactivity. Show "Sync soon" if a queued item is more than a day old.
- Two devices editing one offline session → last write wins; assume a single host device.

---

## 10. Payments: UPI links and QR

A web app can create payment *requests* but can't know whether payment happened.

- Deep link: `upi://pay?pa=<vpa>&pn=<name>&am=<amount>&cu=INR&tn=<note>`
- Mobile: **"Pay ₹425"** button opens the UPI app chooser. Desktop: same string as QR (`qrcode` package, client-side).
- Host enters their UPI ID once per session; never guessed or stored beyond the session.
- Amount per person comes from `computeSplit`; note = "SettleUp · Dinner at <Merchant>".
- **Settlement tracking:** *Mark paid* (host) and *I've paid* (friend self-report, host confirms). Both write `paid_at`, `paid_source`, and a `settle_events` row. Header shows "₹1,275 of ₹1,700 collected."
- **Reminder text** generator for WhatsApp: *"Hey Rahul, ₹425 pending for Saturday's dinner 🙏 <pay link>"*.
- Generic UPI covers GPay/PhonePe/Paytm/BHIM; payment-gateway integrations are a later decision.

---

## 11. WhatsApp-ready export

`navigator.clipboard.writeText` plus a `https://wa.me/?text=` share button.

**Compact list**
```
🍽️ Dinner at Odisha Hotel, 6 Dec
Total ₹2,340 (paid by Kritesh)

• Amrit: ₹610
• Sarenya: ₹545
• Vabya: ₹720
• Ashirbad: ₹465

Tax & service split proportionally.
Pay Kritesh: kritesh@upi
```

**Itemized**
```
Amrit — ₹610
  Cheese Corn Omelette ½   ₹90
  Plain Maggi ¼            ₹35
  Share of GST 5%          ₹29
  Covering Riya (birthday) ₹…
```

**Paragraph mode** for people who prefer prose. Optional **image card** export (`html-to-image`). Test pasted output on Android and iOS.

---

## 12. Tax, tip and discount UX

- One panel, three rows (Tax, Tip/Service, Discount), each a **Proportional | Equal** toggle; totals update instantly (client-side engine).
- One-line impact hint: *"Proportional: Amrit pays ₹40 tax, Vabya ₹70."*
- **India specifics:** CGST/SGST shown as one GST group; service charge is optional, so make it easy to **remove** ("Service charge removed → bill drops ₹117"); mixed 5%/18% rates are allocated to their own items when the receipt itemizes them.
- Tip added after the receipt: type `10%` or a flat amount.

---

## 13. Image handling (client-side)

1. `<input type="file" accept="image/*" capture="environment">` for camera; normal picker for gallery.
2. HEIC → JPEG (`heic2any`) if needed.
3. Fix EXIF orientation; downscale to ~1600px long edge, JPEG quality ~0.8 (≈200–400 KB).
4. Optional crop/rotate as a "retake" affordance, never a required step.
5. Private Supabase Storage bucket, short-lived signed URLs, auto-delete when the session expires (30 days default; host can delete sooner).
6. Side-by-side image viewer in the audit step (stretch: bounding boxes to highlight the tapped line).

---

## 14. Fun settle stats

**Principle:** light, optional, **positive-only**. Money between friends is sensitive, so there is no "slowest payer" or any shaming leaderboard.

### 14.1 Badges

| Badge | Definition |
|---|---|
| ⚡ **Speed Settler** | Shortest time from `requested` to `paid_marked` in the session (or most-often fastest in a group) |
| 🎩 **Most Generous Host** | Fronted the bill most often / for the largest total in the group |
| 🎯 **Exact Change** | Paid the exact amount with no partial payments |
| 🔥 **Streak** | Paid within 24 hours on N consecutive sessions |

### 14.2 Rules

- Controlled by `sessions.fun_stats` (**off by default**; host enables). Any person can set `stats_opt_out` and is then never named.
- Data comes from `settle_events`: `requested` (when the host locks and shares), `paid_marked` (host mark or friend self-report), `fronted` (payer + amount).
- **Accuracy caveat:** if the host batch-marks payments, timestamps are noisy. Prefer the friend's self-report time when it exists, and label the badge "fastest to settle" rather than claiming precise payment time.
- **Per-session stats** need no accounts (shown on the settled screen: *"Riya settled in 4 min ⚡"*).
- **Group-level stats** (streaks, most generous host over time) need persistent identity, so they ship with accounts and groups in Phase 4.
- Shown as small cards on the "All settled 🎉" screen and in the group page, never in the payment request itself.

---

## 15. Security, privacy, abuse, cost

- All Gemini calls **server-side**; key never reaches the browser.
- **Rate limits:** e.g. 10 extractions/hour/IP, 60 parses/hour/session; Cloudflare Turnstile on first upload for anonymous users.
- Uploads: type and size checks (≤ 8 MB), max 4 images per session.
- Receipts may show card digits, phone numbers, names: no raw-image logging, private storage, clear retention message in the UI.
- `share_slug` and `host_token` cryptographically random (≥ 96 bits); the server stores only the token hash.
- Pre-order and claim writes are scoped to the writer's own `participant_id`; everything else is host-only.
- Cost: one Flash-class extraction on a 1600px image plus a few parse calls is a small fraction of a rupee per session. Set a monthly spend cap and alert; cache by image hash.

---

## 16. Testing strategy

1. **Golden receipt set (30 → 100):** thermal paper, crumpled, rotated, Hindi/Odia mix, handwritten kitchen slips, Swiggy/Zomato screenshots. Score item accuracy, price accuracy, tag accuracy, total match.
2. **Engine unit + property tests (Vitest + fast-check):**
   - sum invariant with and without rules/treats
   - no negative shares; rounding stability; 1-person and 20-person tables
   - exclusion leaving an item with no claimants
   - treat chains/cycles rejected; treat + proportional charges stay exact
3. **Instruction-parse eval (~100 labelled sentences)**, including rule phrasing: *"non-drinkers skip the beer"*, *"birthday boy is free"*, *"I'll get everyone's drinks"*, *"everyone except Amit had the soup"*. Run on every prompt change.
4. **Pre-order matching eval:** 40 table scenarios (typos, abbreviations, shared dishes, over/under-ordering) → expected matches and flags; track auto-match precision (target ≥ 98%, since wrong auto-matches are worse than asking).
5. **Offline test matrix:** airplane mode capture → reconnect; kill app mid-upload; duplicate retries; storage eviction; iOS Safari vs installed PWA vs Android Chrome.
6. **E2E (Playwright):** pre-order from 2 browser contexts → scan (mocked model) → matcher → claim room → totals match.
7. **Real-device pass:** camera, clipboard, UPI deep links on Android Chrome and iOS Safari.

**MVP targets:** ≥ 95% item prices correct on the golden set · 100% of splits sum exactly · p95 extraction < 8 s · parse is correct-or-asks-clarification ≥ 95% · pre-order auto-match precision ≥ 98%.

---

## 17. Roadmap

### Phase 0: Foundations (2–3 days)
- [ ] Repo: Next.js (App Router) + TypeScript + Tailwind + Vitest + fast-check
- [ ] Supabase project, schema from §3, anonymous sessions
- [ ] `allocate` + `computeSplit` with the §5.1 pipeline stubbed for exclusions/treats; property tests **before any UI**
- [ ] First 30 golden receipts

### Phase 1: Core MVP (1–1.5 weeks): *"snap, say, share"*
- [ ] Upload + client compression (§13)
- [ ] Gemini extraction, schema validation, item tags (§4.1)
- [ ] **Math audit banner** + inline edit of items/charges (§4.2)
- [ ] Text-box assignment → ops → resolver → **diff preview → apply/undo** (§4.3)
- [ ] Proportional/equal toggles for tax, tip, discount (§12)
- [ ] WhatsApp copy, both formats (§11)
- [ ] Manual add of an off-receipt item
- No login; session lives at a private URL.

**Exit:** a stranger splits a real 6-person bill in under 2 minutes with correct totals.

### Phase 2: Smart splitting and offline capture (1.5–2 weeks)
- [ ] Tap-to-assign grid as the visual alternative / correction layer
- [ ] Multi-receipt sessions with per-receipt audit
- [ ] Weighted shares ("2 of 3 momos"), clarification chips
- [ ] **Participant tags + item tags UI; exclude rules (§6.1)**
- [ ] **Treat mode with breakdown lines and confirmation summary (§6.2)**
- [ ] Rules panel with plain-English list and toggles
- [ ] **PWA shell + offline capture queue + auto-extract on reconnect (§9)**

### Phase 3: Social, pre-order and payments (2–2.5 weeks)
- [ ] Share link + claim room with Realtime (§8)
- [ ] **Pre-order mode: table start, free-text entries, matcher, review screen (§7)**
- [ ] Participant identity, merge, lock, unassigned/over-claimed handling
- [ ] UPI deep links + QR per person, mark paid / I've paid (§10)
- [ ] Reminder text, image-card export
- [ ] Capture `settle_events` from day one so stats have history later

### Phase 4: Retention (ongoing)
- [ ] Optional accounts (magic link / Google), history, saved friend lists
- [ ] Recurring groups with default names/aliases/tags (e.g. "Hostel gang": Amit = non-drinker)
- [ ] **Fun settle stats and badges (§14)**, per-session first, then group-level
- [ ] Running balances across sessions
- [ ] Hindi/Odia instruction parsing
- [ ] Menu-photo capture for pre-order, web push for "receipt ready"

---

## 18. Project structure

```
/app
  /(host)/new/page.tsx              start a table or upload a receipt
  /(host)/s/[id]/page.tsx           host editor: items, audit, instruct, rules, settings
  /s/[slug]/page.tsx                public room: pre-order → claim → pay
  /api/receipt/extract/route.ts
  /api/instruct/parse/route.ts
  /api/preorder/match/route.ts
/lib
  /split/allocate.ts
  /split/computeSplit.ts            pipeline of §5.1
  /split/rules.ts                   exclude + treat application, validation
  /split/audit.ts
  /ai/schemas.ts                    Zod: receipt, ops, rule definitions
  /ai/gemini.ts                     client, retries, timeouts
  /ai/resolver.ts                   fuzzy item/person matching
  /preorder/matcher.ts              normalize, score, reconcile quantities
  /offline/queue.ts                 IndexedDB capture queue + sync
  /export/whatsapp.ts
  /pay/upi.ts
  /stats/badges.ts
/tests
  /golden-receipts/*.jpg + *.json
  /parse-eval/cases.json
  /preorder-eval/scenarios.json
```

---

## 19. Key risks and mitigations

| Risk | Mitigation |
|---|---|
| Model misreads a price | Audit banner, inline edit, side-by-side image, golden-set regression |
| Wrong person/item from text instruction | Fuzzy resolver + diff preview + clarification chips; never auto-apply low confidence |
| Totals off by a paisa | Integer paise, largest-remainder, invariant tests (including rules/treats) |
| AI mis-tags a dish (veg vs non-veg, mocktail vs cocktail) | Tags are suggestions; one-tap user override; rules preview before applying |
| Exclusion leaves an item with no payer | Unassigned warning, blocks lock until resolved |
| Treat feels unfair or surprising | Visible breakdown lines on both sides + confirmation summary before payment requests |
| Pre-order wrongly auto-matched | High auto threshold, suggestions need one tap, quantity reconciliation flags |
| Offline queue lost (storage eviction, iOS) | Persist request, install-as-PWA nudge, "sync soon" warning, retry button |
| Duplicate uploads on flaky networks | Idempotency key per image + session |
| Stats cause awkwardness | Off by default, positive-only badges, per-person opt-out |
| Public link abuse | Random slugs, scoped writes, rate limits, expiry |
| UPI payment can't be verified | Honest "mark paid" model |
| API cost spikes | Downscale, cache by image hash, per-IP limits, spend cap |

---

## 20. Deferred: voice input

Voice is intentionally out of scope for now. The design leaves a clean seam for it: the instruction pipeline is `text → ops → resolver → diff preview`, so voice later becomes just *another way to produce the text* (browser speech recognition, with an audio-transcription fallback for Safari and noisy rooms, and an editable transcript before parsing). Nothing in the engine, schema or UI needs to change. Pre-order entries and rules could also accept it. Revisit after Phase 3 once typed usage data shows where typing is the bottleneck.

---

## 21. Suggested first week

| Day | Deliverable |
|---|---|
| 1 | Repo, Supabase schema, `allocate` + `computeSplit` + tests green |
| 2 | Upload + compression + extraction endpoint returning validated JSON with tags |
| 3 | Items/charges editor + audit banner |
| 4 | Instruction parsing → ops → resolver → diff preview |
| 5 | Tax/tip toggles, WhatsApp export, deploy to Vercel as **SettleUp** |
| 6–7 | Test on 20 real receipts with friends; fix the top 5 failures |

Ship the Phase 1 URL at the next group dinner. Their corrections are your best test data.
