import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSupabaseServerClient, isSupabaseServerConfigured } from '@/lib/supabase/server';
import { generateHostToken, generateShareSlug, hashHostToken } from './crypto';
import type {
  AuditStatus,
  Charge,
  Claim,
  Item,
  OpsLogEntry,
  Participant,
  Preorder,
  PublicSession,
  Receipt,
  Rule,
  Session,
  SessionSnapshot,
  SessionStatus,
  SettleEvent,
} from '@/lib/types';

interface LocalDbState {
  sessions: Session[];
  participants: Participant[];
  receipts: Receipt[];
  items: Item[];
  charges: Charge[];
  claims: Claim[];
  rules: Rule[];
  preorders: Preorder[];
  ops_log: OpsLogEntry[];
  settle_events: SettleEvent[];
  nextOpId: number;
  nextEventId: number;
}

const DATA_DIR = path.join(process.cwd(), '.settleup-data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

let writeLock: Promise<void> = Promise.resolve();

function withFileLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let release!: () => void;
  writeLock = new Promise<void>((res) => {
    release = res;
  });
  return prev.then(fn).finally(() => release());
}

async function readLocalDb(): Promise<LocalDbState> {
  try {
    const raw = await fs.readFile(DB_PATH, 'utf-8');
    return JSON.parse(raw) as LocalDbState;
  } catch {
    return {
      sessions: [],
      participants: [],
      receipts: [],
      items: [],
      charges: [],
      claims: [],
      rules: [],
      preorders: [],
      ops_log: [],
      settle_events: [],
      nextOpId: 1,
      nextEventId: 1,
    };
  }
}

async function writeLocalDb(state: LocalDbState): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(DB_PATH, JSON.stringify(state, null, 2), 'utf-8');
}

function toPublicSession(s: Session): PublicSession {
  const { host_token_hash: _ignored, ...rest } = s;
  void _ignored;
  return rest;
}

function buildSnapshotFromLocal(
  db: LocalDbState,
  session: Session
): SessionSnapshot {
  const sid = session.id;
  return {
    session: toPublicSession(session),
    participants: db.participants.filter((p) => p.session_id === sid),
    receipts: db.receipts.filter((r) => r.session_id === sid),
    items: db.items.filter((i) => i.session_id === sid),
    charges: db.charges.filter((c) => c.session_id === sid),
    claims: db.claims.filter((cl) =>
      db.items.some((i) => i.session_id === sid && i.id === cl.item_id)
    ),
    rules: db.rules.filter((r) => r.session_id === sid),
    preorders: db.preorders.filter((p) => p.session_id === sid),
    ops_log: db.ops_log.filter((o) => o.session_id === sid),
    settle_events: db.settle_events.filter((e) => e.session_id === sid),
  };
}

export interface CreateSessionInput {
  id?: string;
  hostToken?: string;
  title?: string | null;
  status?: SessionStatus;
  participantNames?: string[];
  hostName?: string;
  upiId?: string | null;
}

export async function createSession(input: CreateSessionInput): Promise<{
  snapshot: SessionSnapshot;
  hostToken: string;
}> {
  const id = input.id || crypto.randomUUID();
  const hostToken = input.hostToken || generateHostToken();
  const hostTokenHash = hashHostToken(hostToken);
  const shareSlug = generateShareSlug(12);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  const initialParticipants: Participant[] = [];
  const names = (input.participantNames ?? [])
    .map((n) => n.trim())
    .filter(Boolean);
  const hostName = input.hostName?.trim();
  if (hostName && !names.some((n) => n.toLowerCase() === hostName.toLowerCase())) {
    names.unshift(hostName);
  }

  for (let i = 0; i < names.length; i++) {
    const isHost = hostName ? names[i].toLowerCase() === hostName.toLowerCase() : i === 0;
    initialParticipants.push({
      id: crypto.randomUUID(),
      session_id: id,
      name: names[i],
      aliases: [],
      tags: [],
      upi_id: isHost && input.upiId ? input.upiId : null,
      paid: false,
      paid_at: null,
      paid_source: null,
      stats_opt_out: false,
    });
  }

  const payerId = initialParticipants[0]?.id ?? null;

  const session: Session = {
    id,
    host_token_hash: hostTokenHash,
    share_slug: shareSlug,
    title: input.title?.trim() || 'Dinner Bill',
    currency: 'INR',
    tax_mode: 'proportional',
    tip_mode: 'proportional',
    discount_mode: 'proportional',
    round_up_display: false,
    round_off_mode: 'payer',
    exclude_off_receipt_from_tax: false,
    audit_overridden: false,
    status: input.status ?? 'open',
    payer_participant_id: payerId,
    fun_stats: false,
    created_at: now,
    locked_at: null,
    expires_at: expiresAt,
  };

  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { error: sErr } = await sb.from('sessions').insert(session);
    if (sErr) throw new Error(`Supabase createSession failed: ${sErr.message}`);
    if (initialParticipants.length > 0) {
      const { error: pErr } = await sb
        .from('participants')
        .insert(initialParticipants);
      if (pErr) throw new Error(`Supabase participants insert failed: ${pErr.message}`);
    }
    const snap = await getSessionSnapshotById(id);
    if (!snap) throw new Error('Failed to load newly created session');
    return { snapshot: snap, hostToken };
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    db.sessions.push(session);
    db.participants.push(...initialParticipants);
    await writeLocalDb(db);
    return {
      snapshot: buildSnapshotFromLocal(db, session),
      hostToken,
    };
  });
}

const hostHashCache = new Map<string, string>();
const signedUrlCache = new Map<string, { url: string; exp: number }>();

const HOST_SNAPSHOT_SELECT =
  '*, participants(*), receipts(id,session_id,idempotency_key,merchant,image_path,printed_subtotal_paise,printed_total_paise,audit_status,created_at), items(*, claims(*)), charges(*), rules(*), preorders(*), ops_log(*), settle_events(*)';

const ROOM_SNAPSHOT_SELECT =
  '*, participants(*), receipts(id,session_id,idempotency_key,merchant,image_path,printed_subtotal_paise,printed_total_paise,audit_status,created_at), items(*, claims(*)), charges(*), rules(*), preorders(*), settle_events(*)';

type EmbeddedItemRow = Item & { claims?: Claim[] };
type EmbeddedSessionRow = Session & {
  participants?: Participant[];
  receipts?: Receipt[];
  items?: EmbeddedItemRow[];
  charges?: Charge[];
  rules?: Rule[];
  preorders?: Preorder[];
  ops_log?: OpsLogEntry[];
  settle_events?: SettleEvent[];
};

async function mapEmbeddedRowToSnapshot(
  row: EmbeddedSessionRow,
  includeSignedUrls: boolean
): Promise<SessionSnapshot> {
  if (row.host_token_hash) {
    hostHashCache.set(row.id, row.host_token_hash);
  }

  const rawItems = row.items ?? [];
  const claims: Claim[] = [];
  const items: Item[] = rawItems.map((it) => {
    if (Array.isArray(it.claims)) {
      claims.push(...it.claims);
    }
    const { claims: _c, ...rest } = it;
    void _c;
    return rest;
  });

  const receipts = (row.receipts ?? []) as Receipt[];
  if (includeSignedUrls && receipts.length > 0 && isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const now = Date.now();
    await Promise.all(
      receipts.map(async (r) => {
        if (!r.image_path || r.image_data_url) return;
        const cached = signedUrlCache.get(r.image_path);
        if (cached && cached.exp > now) {
          r.image_data_url = cached.url;
          return;
        }
        const { data: signed } = await sb.storage
          .from('receipts')
          .createSignedUrl(r.image_path, 3600);
        if (signed?.signedUrl) {
          r.image_data_url = signed.signedUrl;
          signedUrlCache.set(r.image_path, {
            url: signed.signedUrl,
            exp: now + 30 * 60 * 1000,
          });
        }
      })
    );
  }

  const ops = [...(row.ops_log ?? [])].sort((a, b) => a.id - b.id);
  const events = [...(row.settle_events ?? [])].sort((a, b) => a.id - b.id);

  return {
    session: toPublicSession(row),
    participants: row.participants ?? [],
    receipts,
    items,
    charges: row.charges ?? [],
    claims,
    rules: row.rules ?? [],
    preorders: row.preorders ?? [],
    ops_log: ops,
    settle_events: events,
  };
}

export async function getSessionSnapshotById(
  id: string
): Promise<SessionSnapshot | null> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('sessions')
      .select(HOST_SNAPSHOT_SELECT)
      .eq('id', id)
      .maybeSingle();
    if (error) {
      throw new Error(`Database connection error: ${error.message}`);
    }
    if (!data) return null;
    return mapEmbeddedRowToSnapshot(data as EmbeddedSessionRow, true);
  }

  const db = await readLocalDb();
  const session = db.sessions.find((s) => s.id === id);
  if (!session) return null;
  return buildSnapshotFromLocal(db, session);
}

export async function getSessionSnapshotBySlug(
  slug: string
): Promise<SessionSnapshot | null> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('sessions')
      .select(ROOM_SNAPSHOT_SELECT)
      .eq('share_slug', slug)
      .maybeSingle();
    if (error) {
      throw new Error(`Database connection error: ${error.message}`);
    }
    if (!data) return null;
    return mapEmbeddedRowToSnapshot(data as EmbeddedSessionRow, false);
  }

  const db = await readLocalDb();
  const session = db.sessions.find((s) => s.share_slug === slug);
  if (!session) return null;
  return buildSnapshotFromLocal(db, session);
}

export async function verifyHostToken(
  sessionId: string,
  hostToken: string | null | undefined
): Promise<boolean> {
  if (!hostToken) return false;
  const hash = hashHostToken(hostToken);

  if (isSupabaseServerConfigured()) {
    const cached = hostHashCache.get(sessionId);
    if (cached) return cached === hash;

    const sb = getSupabaseServerClient()!;
    const { data } = await sb
      .from('sessions')
      .select('host_token_hash')
      .eq('id', sessionId)
      .maybeSingle();
    if (data?.host_token_hash) {
      hostHashCache.set(sessionId, data.host_token_hash);
    }
    return data?.host_token_hash === hash;
  }

  const db = await readLocalDb();
  const s = db.sessions.find((x) => x.id === sessionId);
  return s?.host_token_hash === hash;
}

export async function updateSession(
  sessionId: string,
  patch: Partial<Omit<Session, 'id' | 'host_token_hash' | 'share_slug' | 'created_at'>>
): Promise<PublicSession> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('sessions')
      .update(patch)
      .eq('id', sessionId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return toPublicSession(data as Session);
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.sessions.findIndex((s) => s.id === sessionId);
    if (idx === -1) throw new Error('Session not found');
    db.sessions[idx] = { ...db.sessions[idx], ...patch };
    await writeLocalDb(db);
    return toPublicSession(db.sessions[idx]);
  });
}

export async function deleteSession(sessionId: string): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb.from('sessions').delete().eq('id', sessionId);
    return;
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    const itemIds = new Set(db.items.filter((i) => i.session_id === sessionId).map((i) => i.id));
    db.sessions = db.sessions.filter((s) => s.id !== sessionId);
    db.participants = db.participants.filter((p) => p.session_id !== sessionId);
    db.receipts = db.receipts.filter((r) => r.session_id !== sessionId);
    db.items = db.items.filter((i) => i.session_id !== sessionId);
    db.charges = db.charges.filter((c) => c.session_id !== sessionId);
    db.claims = db.claims.filter((c) => !itemIds.has(c.item_id));
    db.rules = db.rules.filter((r) => r.session_id !== sessionId);
    db.preorders = db.preorders.filter((p) => p.session_id !== sessionId);
    db.ops_log = db.ops_log.filter((o) => o.session_id !== sessionId);
    db.settle_events = db.settle_events.filter((e) => e.session_id !== sessionId);
    await writeLocalDb(db);
  });
}

export async function addParticipant(
  sessionId: string,
  input: { name: string; aliases?: string[]; tags?: string[]; upi_id?: string | null }
): Promise<Participant> {
  const participant: Participant = {
    id: crypto.randomUUID(),
    session_id: sessionId,
    name: input.name.trim(),
    aliases: input.aliases ?? [],
    tags: input.tags ?? [],
    upi_id: input.upi_id ?? null,
    paid: false,
    paid_at: null,
    paid_source: null,
    stats_opt_out: false,
  };

  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('participants')
      .insert(participant)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Participant;
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    db.participants.push(participant);
    await writeLocalDb(db);
    return participant;
  });
}

export async function addParticipantsBatch(
  sessionId: string,
  names: string[]
): Promise<Participant[]> {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) return [];
  const rows: Participant[] = clean.map((name) => ({
    id: crypto.randomUUID(),
    session_id: sessionId,
    name,
    aliases: [],
    tags: [],
    upi_id: null,
    paid: false,
    paid_at: null,
    paid_source: null,
    stats_opt_out: false,
  }));

  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('participants')
      .insert(rows)
      .select('*');
    if (error) throw new Error(error.message);
    return (data ?? []) as Participant[];
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    db.participants.push(...rows);
    await writeLocalDb(db);
    return rows;
  });
}

export async function updateParticipant(
  sessionId: string,
  participantId: string,
  patch: Partial<Omit<Participant, 'id' | 'session_id'>>
): Promise<Participant> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('participants')
      .update(patch)
      .eq('id', participantId)
      .eq('session_id', sessionId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Participant;
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.participants.findIndex(
      (p) => p.id === participantId && p.session_id === sessionId
    );
    if (idx === -1) throw new Error('Participant not found');
    db.participants[idx] = { ...db.participants[idx], ...patch };
    await writeLocalDb(db);
    return db.participants[idx];
  });
}

export async function deleteParticipant(
  sessionId: string,
  participantId: string
): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb
      .from('participants')
      .delete()
      .eq('id', participantId)
      .eq('session_id', sessionId);
    return;
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    db.participants = db.participants.filter(
      (p) => !(p.id === participantId && p.session_id === sessionId)
    );
    db.claims = db.claims.filter((c) => c.participant_id !== participantId);
    db.preorders = db.preorders.filter((p) => p.participant_id !== participantId);
    await writeLocalDb(db);
  });
}

export async function mergeParticipants(
  sessionId: string,
  sourceId: string,
  targetId: string
): Promise<void> {
  if (sourceId === targetId) return;
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data: srcClaims } = await sb
      .from('claims')
      .select('*')
      .eq('participant_id', sourceId);
    const { data: tgtClaims } = await sb
      .from('claims')
      .select('*')
      .eq('participant_id', targetId);
    const tgtByItem = new Map((tgtClaims ?? []).map((c) => [c.item_id, c]));
    for (const sc of srcClaims ?? []) {
      const existing = tgtByItem.get(sc.item_id);
      if (existing) {
        await sb
          .from('claims')
          .update({ weight: Number(existing.weight) + Number(sc.weight) })
          .eq('item_id', sc.item_id)
          .eq('participant_id', targetId);
      } else {
        await sb.from('claims').insert({
          item_id: sc.item_id,
          participant_id: targetId,
          weight: sc.weight,
          origin: sc.origin,
        });
      }
    }
    await sb
      .from('preorders')
      .update({ participant_id: targetId })
      .eq('participant_id', sourceId)
      .eq('session_id', sessionId);
    await sb
      .from('participants')
      .delete()
      .eq('id', sourceId)
      .eq('session_id', sessionId);
    return;
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    const src = db.participants.find((p) => p.id === sourceId && p.session_id === sessionId);
    const tgt = db.participants.find((p) => p.id === targetId && p.session_id === sessionId);
    if (!src || !tgt) throw new Error('Participant not found');

    if (!tgt.aliases.includes(src.name)) {
      tgt.aliases = [...tgt.aliases, src.name, ...src.aliases];
    }
    tgt.tags = Array.from(new Set([...tgt.tags, ...src.tags]));

    const srcClaims = db.claims.filter((c) => c.participant_id === sourceId);
    for (const sc of srcClaims) {
      const existing = db.claims.find(
        (c) => c.item_id === sc.item_id && c.participant_id === targetId
      );
      if (existing) {
        existing.weight += sc.weight;
      } else {
        db.claims.push({ ...sc, participant_id: targetId });
      }
    }
    db.claims = db.claims.filter((c) => c.participant_id !== sourceId);
    for (const po of db.preorders) {
      if (po.session_id === sessionId && po.participant_id === sourceId) {
        po.participant_id = targetId;
      }
    }
    db.participants = db.participants.filter((p) => p.id !== sourceId);
    await writeLocalDb(db);
  });
}

export async function createReceiptWithItems(input: {
  sessionId: string;
  idempotencyKey: string;
  merchant: string | null;
  imageDataUrl?: string | null;
  imageBytesBase64?: string | null;
  printedSubtotalPaise: number | null;
  printedTotalPaise: number | null;
  extractionJson: unknown;
  auditStatus: AuditStatus;
  items: Array<Omit<Item, 'id' | 'session_id' | 'receipt_id'>>;
  charges: Array<Omit<Charge, 'id' | 'session_id' | 'receipt_id'>>;
}): Promise<{ receipt: Receipt; items: Item[]; charges: Charge[]; deduplicated: boolean }> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data: existing } = await sb
      .from('receipts')
      .select('*')
      .eq('session_id', input.sessionId)
      .eq('idempotency_key', input.idempotencyKey)
      .maybeSingle();

    if (existing) {
      const [itemsRes, chargesRes] = await Promise.all([
        sb.from('items').select('*').eq('receipt_id', existing.id),
        sb.from('charges').select('*').eq('receipt_id', existing.id),
      ]);
      return {
        receipt: existing as Receipt,
        items: (itemsRes.data ?? []) as Item[],
        charges: (chargesRes.data ?? []) as Charge[],
        deduplicated: true,
      };
    }

    const receiptId = crypto.randomUUID();
    let imagePath: string | null = null;
    if (input.imageBytesBase64) {
      const filePath = `${input.sessionId}/${receiptId}.jpg`;
      const buffer = Buffer.from(input.imageBytesBase64, 'base64');
      const { error: upErr } = await sb.storage
        .from('receipts')
        .upload(filePath, buffer, { contentType: 'image/jpeg', upsert: true });
      if (!upErr) imagePath = filePath;
    }

    const receiptRow: Omit<Receipt, 'image_data_url'> = {
      id: receiptId,
      session_id: input.sessionId,
      idempotency_key: input.idempotencyKey,
      merchant: input.merchant,
      image_path: imagePath,
      printed_subtotal_paise: input.printedSubtotalPaise,
      printed_total_paise: input.printedTotalPaise,
      extraction_json: input.extractionJson,
      audit_status: input.auditStatus,
      created_at: new Date().toISOString(),
    };

    const { data: insertedReceipt, error: rErr } = await sb
      .from('receipts')
      .insert(receiptRow)
      .select('*')
      .single();
    if (rErr) throw new Error(rErr.message);

    const itemsToInsert: Item[] = input.items.map((it) => ({
      ...it,
      id: crypto.randomUUID(),
      session_id: input.sessionId,
      receipt_id: receiptId,
    }));
    const chargesToInsert: Charge[] = input.charges.map((ch) => ({
      ...ch,
      id: crypto.randomUUID(),
      session_id: input.sessionId,
      receipt_id: receiptId,
    }));

    if (itemsToInsert.length > 0) {
      const { error } = await sb.from('items').insert(itemsToInsert);
      if (error) throw new Error(error.message);
    }
    if (chargesToInsert.length > 0) {
      const { error } = await sb.from('charges').insert(chargesToInsert);
      if (error) throw new Error(error.message);
    }

    return {
      receipt: insertedReceipt as Receipt,
      items: itemsToInsert,
      charges: chargesToInsert,
      deduplicated: false,
    };
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    const existing = db.receipts.find(
      (r) =>
        r.session_id === input.sessionId &&
        r.idempotency_key === input.idempotencyKey
    );
    if (existing) {
      return {
        receipt: existing,
        items: db.items.filter((i) => i.receipt_id === existing.id),
        charges: db.charges.filter((c) => c.receipt_id === existing.id),
        deduplicated: true,
      };
    }

    const receiptId = crypto.randomUUID();
    const receipt: Receipt = {
      id: receiptId,
      session_id: input.sessionId,
      idempotency_key: input.idempotencyKey,
      merchant: input.merchant,
      image_path: null,
      image_data_url: input.imageDataUrl ?? null,
      printed_subtotal_paise: input.printedSubtotalPaise,
      printed_total_paise: input.printedTotalPaise,
      extraction_json: input.extractionJson,
      audit_status: input.auditStatus,
      created_at: new Date().toISOString(),
    };

    const items: Item[] = input.items.map((it) => ({
      ...it,
      id: crypto.randomUUID(),
      session_id: input.sessionId,
      receipt_id: receiptId,
    }));
    const charges: Charge[] = input.charges.map((ch) => ({
      ...ch,
      id: crypto.randomUUID(),
      session_id: input.sessionId,
      receipt_id: receiptId,
    }));

    db.receipts.push(receipt);
    db.items.push(...items);
    db.charges.push(...charges);
    await writeLocalDb(db);
    return { receipt, items, charges, deduplicated: false };
  });
}

export async function updateReceiptAuditStatus(
  sessionId: string,
  receiptId: string,
  auditStatus: AuditStatus
): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb
      .from('receipts')
      .update({ audit_status: auditStatus })
      .eq('id', receiptId)
      .eq('session_id', sessionId);
    return;
  }

  return withFileLock(async () => {
    const db = await readLocalDb();
    const r = db.receipts.find((x) => x.id === receiptId && x.session_id === sessionId);
    if (r) r.audit_status = auditStatus;
    await writeLocalDb(db);
  });
}

export async function addItem(
  sessionId: string,
  input: Omit<Item, 'id' | 'session_id'>
): Promise<Item> {
  const item: Item = { ...input, id: crypto.randomUUID(), session_id: sessionId };
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb.from('items').insert(item).select('*').single();
    if (error) throw new Error(error.message);
    return data as Item;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.items.push(item);
    await writeLocalDb(db);
    return item;
  });
}

export async function updateItem(
  sessionId: string,
  itemId: string,
  patch: Partial<Omit<Item, 'id' | 'session_id'>>
): Promise<Item> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('items')
      .update(patch)
      .eq('id', itemId)
      .eq('session_id', sessionId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Item;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.items.findIndex((i) => i.id === itemId && i.session_id === sessionId);
    if (idx === -1) throw new Error('Item not found');
    db.items[idx] = { ...db.items[idx], ...patch };
    await writeLocalDb(db);
    return db.items[idx];
  });
}

export async function deleteItem(sessionId: string, itemId: string): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb.from('items').delete().eq('id', itemId).eq('session_id', sessionId);
    return;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.items = db.items.filter((i) => !(i.id === itemId && i.session_id === sessionId));
    db.claims = db.claims.filter((c) => c.item_id !== itemId);
    await writeLocalDb(db);
  });
}

export async function addCharge(
  sessionId: string,
  input: Omit<Charge, 'id' | 'session_id'>
): Promise<Charge> {
  const charge: Charge = { ...input, id: crypto.randomUUID(), session_id: sessionId };
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb.from('charges').insert(charge).select('*').single();
    if (error) throw new Error(error.message);
    return data as Charge;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.charges.push(charge);
    await writeLocalDb(db);
    return charge;
  });
}

export async function updateCharge(
  sessionId: string,
  chargeId: string,
  patch: Partial<Omit<Charge, 'id' | 'session_id'>>
): Promise<Charge> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('charges')
      .update(patch)
      .eq('id', chargeId)
      .eq('session_id', sessionId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Charge;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.charges.findIndex(
      (c) => c.id === chargeId && c.session_id === sessionId
    );
    if (idx === -1) throw new Error('Charge not found');
    db.charges[idx] = { ...db.charges[idx], ...patch };
    await writeLocalDb(db);
    return db.charges[idx];
  });
}

export async function deleteCharge(sessionId: string, chargeId: string): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb.from('charges').delete().eq('id', chargeId).eq('session_id', sessionId);
    return;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.charges = db.charges.filter(
      (c) => !(c.id === chargeId && c.session_id === sessionId)
    );
    await writeLocalDb(db);
  });
}

export async function upsertClaim(claim: Claim): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { error } = await sb
      .from('claims')
      .upsert(claim, { onConflict: 'item_id,participant_id' });
    if (error) throw new Error(error.message);
    return;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.claims.findIndex(
      (c) => c.item_id === claim.item_id && c.participant_id === claim.participant_id
    );
    if (idx === -1) db.claims.push(claim);
    else db.claims[idx] = claim;
    await writeLocalDb(db);
  });
}

export async function deleteClaim(itemId: string, participantId: string): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb
      .from('claims')
      .delete()
      .eq('item_id', itemId)
      .eq('participant_id', participantId);
    return;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.claims = db.claims.filter(
      (c) => !(c.item_id === itemId && c.participant_id === participantId)
    );
    await writeLocalDb(db);
  });
}

export async function addRule(
  sessionId: string,
  input: Omit<Rule, 'id' | 'session_id' | 'created_at'>
): Promise<Rule> {
  const rule = {
    ...input,
    id: crypto.randomUUID(),
    session_id: sessionId,
    created_at: new Date().toISOString(),
  } as Rule;

  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('rules')
      .insert(rule as Record<string, unknown>)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Rule;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.rules.push(rule);
    await writeLocalDb(db);
    return rule;
  });
}

export async function updateRule(
  sessionId: string,
  ruleId: string,
  patch: Partial<{ active: boolean; source_text: string | null }>
): Promise<Rule> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('rules')
      .update(patch)
      .eq('id', ruleId)
      .eq('session_id', sessionId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Rule;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.rules.findIndex((r) => r.id === ruleId && r.session_id === sessionId);
    if (idx === -1) throw new Error('Rule not found');
    db.rules[idx] = { ...db.rules[idx], ...patch } as Rule;
    await writeLocalDb(db);
    return db.rules[idx];
  });
}

export async function deleteRule(sessionId: string, ruleId: string): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb.from('rules').delete().eq('id', ruleId).eq('session_id', sessionId);
    return;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.rules = db.rules.filter((r) => !(r.id === ruleId && r.session_id === sessionId));
    await writeLocalDb(db);
  });
}

export async function addPreorder(
  sessionId: string,
  input: Omit<Preorder, 'id' | 'session_id'>
): Promise<Preorder> {
  const po: Preorder = {
    ...input,
    id: crypto.randomUUID(),
    session_id: sessionId,
  };
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb.from('preorders').insert(po).select('*').single();
    if (error) throw new Error(error.message);
    return data as Preorder;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.preorders.push(po);
    await writeLocalDb(db);
    return po;
  });
}

export async function updatePreorder(
  sessionId: string,
  preorderId: string,
  patch: Partial<Omit<Preorder, 'id' | 'session_id'>>
): Promise<Preorder> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('preorders')
      .update(patch)
      .eq('id', preorderId)
      .eq('session_id', sessionId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as Preorder;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const idx = db.preorders.findIndex(
      (p) => p.id === preorderId && p.session_id === sessionId
    );
    if (idx === -1) throw new Error('Preorder not found');
    db.preorders[idx] = { ...db.preorders[idx], ...patch };
    await writeLocalDb(db);
    return db.preorders[idx];
  });
}

export async function deletePreorder(
  sessionId: string,
  preorderId: string
): Promise<void> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    await sb
      .from('preorders')
      .delete()
      .eq('id', preorderId)
      .eq('session_id', sessionId);
    return;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    db.preorders = db.preorders.filter(
      (p) => !(p.id === preorderId && p.session_id === sessionId)
    );
    await writeLocalDb(db);
  });
}

export async function appendOpsLog(
  sessionId: string,
  entry: { op: unknown; inverse: unknown | null; source: OpsLogEntry['source'] }
): Promise<OpsLogEntry> {
  const now = new Date().toISOString();
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('ops_log')
      .insert({
        session_id: sessionId,
        op: entry.op,
        inverse: entry.inverse,
        source: entry.source,
        created_at: now,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as OpsLogEntry;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const row: OpsLogEntry = {
      id: db.nextOpId++,
      session_id: sessionId,
      op: entry.op,
      inverse: entry.inverse,
      source: entry.source,
      created_at: now,
    };
    db.ops_log.push(row);
    await writeLocalDb(db);
    return row;
  });
}

export async function popLastOpLog(sessionId: string): Promise<OpsLogEntry | null> {
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data } = await sb
      .from('ops_log')
      .select('*')
      .eq('session_id', sessionId)
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!data) return null;
    await sb.from('ops_log').delete().eq('id', data.id);
    return data as OpsLogEntry;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const matching = db.ops_log.filter((o) => o.session_id === sessionId);
    const last = matching[matching.length - 1];
    if (!last) return null;
    db.ops_log = db.ops_log.filter((o) => o.id !== last.id);
    await writeLocalDb(db);
    return last;
  });
}

export async function appendSettleEvent(
  sessionId: string,
  event: {
    participant_id: string | null;
    kind: SettleEvent['kind'];
    amount_paise: number | null;
  }
): Promise<SettleEvent> {
  const at = new Date().toISOString();
  if (isSupabaseServerConfigured()) {
    const sb = getSupabaseServerClient()!;
    const { data, error } = await sb
      .from('settle_events')
      .insert({ session_id: sessionId, ...event, at })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as SettleEvent;
  }
  return withFileLock(async () => {
    const db = await readLocalDb();
    const row: SettleEvent = {
      id: db.nextEventId++,
      session_id: sessionId,
      participant_id: event.participant_id,
      kind: event.kind,
      amount_paise: event.amount_paise,
      at,
    };
    db.settle_events.push(row);
    await writeLocalDb(db);
    return row;
  });
}
