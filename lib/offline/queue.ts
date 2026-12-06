import { openDB, type IDBPDatabase } from 'idb';
import type { SessionSnapshot } from '@/lib/types';

export type CaptureStatus =
  | 'captured'
  | 'queued'
  | 'uploading'
  | 'extracting'
  | 'ready'
  | 'failed';

export interface QueuedCapture {
  id: string;
  sessionId: string;
  hostToken: string;
  blob: Blob;
  idempotencyKey: string;
  createdAt: number;
  attempts: number;
  status: CaptureStatus;
  error?: string;
}

export interface LocalSessionCache {
  sessionId: string;
  hostToken: string;
  snapshot: SessionSnapshot;
  updatedAt: number;
  pendingSync: boolean;
}

const DB_NAME = 'settleup-offline';
const DB_VERSION = 1;
const MAX_QUEUE_IMAGES = 10;

async function getDb(): Promise<IDBPDatabase> {
  return openDB(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('captures')) {
        const store = db.createObjectStore('captures', { keyPath: 'id' });
        store.createIndex('by-session', 'sessionId');
      }
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'sessionId' });
      }
    },
  });
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}

export async function computeClientIdempotencyKey(
  sessionId: string,
  blob: Blob
): Promise<string> {
  const buf = await blob.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const sessionBytes = new TextEncoder().encode(`${sessionId}:`);
    const combined = new Uint8Array(sessionBytes.length + buf.byteLength);
    combined.set(sessionBytes, 0);
    combined.set(new Uint8Array(buf), sessionBytes.length);
    const digest = await crypto.subtle.digest('SHA-256', combined);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${sessionId}_${blob.size}_${Date.now()}`;
}

export async function enqueueCapture(input: {
  sessionId: string;
  hostToken: string;
  blob: Blob;
  status?: CaptureStatus;
}): Promise<QueuedCapture> {
  await requestPersistentStorage();
  const db = await getDb();
  const all = (await db.getAll('captures')) as QueuedCapture[];
  const pending = all.filter((c) => c.status !== 'ready');
  if (pending.length >= MAX_QUEUE_IMAGES) {
    throw new Error(
      `Offline capture queue is full (max ${MAX_QUEUE_IMAGES} photos). Sync online first.`
    );
  }

  const idempotencyKey = await computeClientIdempotencyKey(
    input.sessionId,
    input.blob
  );
  const existing = all.find(
    (c) => c.sessionId === input.sessionId && c.idempotencyKey === idempotencyKey
  );
  if (existing) return existing;

  const entry: QueuedCapture = {
    id: crypto.randomUUID(),
    sessionId: input.sessionId,
    hostToken: input.hostToken,
    blob: input.blob,
    idempotencyKey,
    createdAt: Date.now(),
    attempts: 0,
    status: input.status ?? 'queued',
  };
  await db.put('captures', entry);
  return entry;
}

export async function listCapturesForSession(
  sessionId: string
): Promise<QueuedCapture[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await getDb();
  const rows = (await db.getAllFromIndex(
    'captures',
    'by-session',
    sessionId
  )) as QueuedCapture[];
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function updateCaptureStatus(
  id: string,
  patch: Partial<QueuedCapture>
): Promise<void> {
  const db = await getDb();
  const current = (await db.get('captures', id)) as QueuedCapture | undefined;
  if (!current) return;
  await db.put('captures', { ...current, ...patch });
}

export async function removeCapture(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('captures', id);
}

export async function saveLocalSessionCache(
  cache: LocalSessionCache
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await getDb();
  await db.put('sessions', cache);
}

export async function getLocalSessionCache(
  sessionId: string
): Promise<LocalSessionCache | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  const db = await getDb();
  return (await db.get('sessions', sessionId)) as LocalSessionCache | undefined;
}

export async function listLocalSessionCaches(): Promise<LocalSessionCache[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await getDb();
  const all = (await db.getAll('sessions')) as LocalSessionCache[];
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}
