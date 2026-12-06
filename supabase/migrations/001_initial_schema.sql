-- SettleUp Initial Schema (§3 of implementation.md)
-- Integer paise everywhere; host_token stored only as SHA-256 hash.

create extension if not exists pgcrypto;

create table if not exists sessions (
  id uuid primary key,
  host_token_hash text not null,
  share_slug text unique not null,
  title text,
  currency text not null default 'INR',
  tax_mode text not null default 'proportional' check (tax_mode in ('proportional', 'equal')),
  tip_mode text not null default 'proportional' check (tip_mode in ('proportional', 'equal')),
  discount_mode text not null default 'proportional' check (discount_mode in ('proportional', 'equal')),
  round_up_display boolean not null default false,
  round_off_mode text not null default 'payer' check (round_off_mode in ('payer', 'spread')),
  exclude_off_receipt_from_tax boolean not null default false,
  audit_overridden boolean not null default false,
  status text not null default 'open' check (status in ('preorder', 'open', 'locked', 'settled')),
  payer_participant_id uuid,
  fun_stats boolean not null default false,
  created_at timestamptz not null default now(),
  locked_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 days')
);

create table if not exists participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  name text not null,
  aliases text[] not null default '{}',
  tags text[] not null default '{}',
  upi_id text,
  paid boolean not null default false,
  paid_at timestamptz,
  paid_source text check (paid_source in ('host', 'self')),
  stats_opt_out boolean not null default false
);

create table if not exists receipts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  idempotency_key text,
  merchant text,
  image_path text,
  printed_subtotal_paise int,
  printed_total_paise int,
  extraction_json jsonb,
  audit_status text not null default 'unchecked' check (audit_status in ('ok', 'mismatch', 'unchecked')),
  created_at timestamptz not null default now()
);

create unique index if not exists receipts_session_idempotency_idx
  on receipts(session_id, idempotency_key)
  where idempotency_key is not null;

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  receipt_id uuid references receipts(id) on delete set null,
  name text not null,
  qty numeric not null default 1,
  unit_price_paise int not null,
  line_total_paise int not null,
  tags text[] not null default '{}',
  tags_source text not null default 'ai' check (tags_source in ('ai', 'user')),
  source text not null default 'receipt' check (source in ('receipt', 'manual')),
  line_discount_paise int not null default 0
);

create table if not exists charges (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  receipt_id uuid references receipts(id) on delete set null,
  kind text not null check (kind in ('tax', 'service', 'tip', 'delivery', 'discount', 'roundoff')),
  label text,
  amount_paise int not null,
  mode text check (mode in ('proportional', 'equal'))
);

create table if not exists claims (
  item_id uuid not null references items(id) on delete cascade,
  participant_id uuid not null references participants(id) on delete cascade,
  weight numeric not null default 1 check (weight > 0),
  origin text not null default 'manual' check (origin in ('manual', 'preorder', 'ai')),
  primary key (item_id, participant_id)
);

create table if not exists rules (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  kind text not null check (kind in ('exclude', 'treat')),
  definition jsonb not null,
  source_text text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists preorders (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  participant_id uuid not null references participants(id) on delete cascade,
  raw_text text not null,
  name_norm text,
  qty numeric not null default 1,
  price_hint_paise int,
  shared_with uuid[] not null default '{}',
  matched_item_id uuid references items(id) on delete set null,
  match_confidence real,
  match_status text not null default 'pending' check (match_status in ('pending', 'auto', 'suggested', 'confirmed', 'unmatched'))
);

create table if not exists ops_log (
  id bigserial primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  op jsonb not null,
  inverse jsonb,
  source text not null default 'ui' check (source in ('text', 'ui', 'preorder', 'system')),
  created_at timestamptz not null default now()
);

create table if not exists settle_events (
  id bigserial primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  participant_id uuid references participants(id) on delete set null,
  kind text not null check (kind in ('requested', 'paid_marked', 'fronted')),
  amount_paise int,
  at timestamptz not null default now()
);

-- Indexes for common session lookups
create index if not exists participants_session_idx on participants(session_id);
create index if not exists items_session_idx on items(session_id);
create index if not exists charges_session_idx on charges(session_id);
create index if not exists rules_session_idx on rules(session_id);
create index if not exists preorders_session_idx on preorders(session_id);
create index if not exists ops_log_session_idx on ops_log(session_id);
create index if not exists settle_events_session_idx on settle_events(session_id);

-- Row-Level Security
alter table sessions enable row level security;
alter table participants enable row level security;
alter table receipts enable row level security;
alter table items enable row level security;
alter table charges enable row level security;
alter table claims enable row level security;
alter table rules enable row level security;
alter table preorders enable row level security;
alter table ops_log enable row level security;
alter table settle_events enable row level security;

-- Public read access for shared rooms (API routes enforce share_slug scoping and strip host_token_hash)
create policy "Public read sessions" on sessions for select using (expires_at > now());
create policy "Public read participants" on participants for select using (true);
create policy "Public read receipts" on receipts for select using (true);
create policy "Public read items" on items for select using (true);
create policy "Public read charges" on charges for select using (true);
create policy "Public read claims" on claims for select using (true);
create policy "Public read rules" on rules for select using (true);
create policy "Public read preorders" on preorders for select using (true);
create policy "Public read settle_events" on settle_events for select using (true);

-- Guest claim & preorder writes while session is open/preorder
create policy "Guest upsert claims when open" on claims
  for all using (
    exists (
      select 1 from items i
      join sessions s on s.id = i.session_id
      where i.id = claims.item_id and s.status in ('preorder', 'open')
    )
  )
  with check (
    exists (
      select 1 from items i
      join sessions s on s.id = i.session_id
      where i.id = claims.item_id and s.status in ('preorder', 'open')
    )
  );

create policy "Guest write preorders when preorder" on preorders
  for all using (
    exists (
      select 1 from sessions s
      where s.id = preorders.session_id and s.status = 'preorder'
    )
  )
  with check (
    exists (
      select 1 from sessions s
      where s.id = preorders.session_id and s.status = 'preorder'
    )
  );

-- Enable Realtime on live room tables
do $$
begin
  alter publication supabase_realtime add table sessions, participants, items, charges, claims, rules, preorders;
exception when duplicate_object then null;
end $$;

-- Private storage bucket for receipt photos
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 8388608, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;
