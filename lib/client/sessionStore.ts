export interface StoredHostSession {
  id: string;
  hostToken: string;
  shareSlug: string;
  title: string;
  createdAt: string;
}

const HOST_SESSIONS_KEY = 'settleup_host_sessions_v1';
const GUEST_IDENTITY_PREFIX = 'settleup_guest_';

export function saveHostSessionMeta(meta: StoredHostSession): void {
  if (typeof window === 'undefined') return;
  const existing = listHostSessionsMeta().filter((s) => s.id !== meta.id);
  const updated = [meta, ...existing].slice(0, 20);
  window.localStorage.setItem(HOST_SESSIONS_KEY, JSON.stringify(updated));
}

export function getHostTokenForSession(sessionId: string): string | null {
  if (typeof window === 'undefined') return null;
  const found = listHostSessionsMeta().find((s) => s.id === sessionId);
  return found?.hostToken ?? null;
}

export function listHostSessionsMeta(): StoredHostSession[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HOST_SESSIONS_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as StoredHostSession[];
  } catch {
    return [];
  }
}

export function removeHostSessionMeta(sessionId: string): void {
  if (typeof window === 'undefined') return;
  const updated = listHostSessionsMeta().filter((s) => s.id !== sessionId);
  window.localStorage.setItem(HOST_SESSIONS_KEY, JSON.stringify(updated));
}

export function saveGuestParticipantId(slug: string, participantId: string): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(`${GUEST_IDENTITY_PREFIX}${slug}`, participantId);
}

export function getGuestParticipantId(slug: string): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(`${GUEST_IDENTITY_PREFIX}${slug}`);
}

export function generateClientToken(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
