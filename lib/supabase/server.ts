import dns from 'node:dns';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Prefer IPv4 on Windows/mobile-hotspot networks where IPv6 stalls undici TLS sockets
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore if unsupported
}

let cachedServerClient: SupabaseClient | null = null;

export function isSupabaseServerConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  );
}

async function resilientFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const maxAttempts = 2;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    // Forward caller abort signal if present
    const callerSignal = init?.signal;
    const onCallerAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const res = await fetch(input, {
        ...init,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      callerSignal?.removeEventListener('abort', onCallerAbort);
      return res;
    } catch (err) {
      clearTimeout(timeoutId);
      callerSignal?.removeEventListener('abort', onCallerAbort);
      lastError = err;
      if (callerSignal?.aborted) throw err;
    }
  }

  throw lastError;
}

export function getSupabaseServerClient(): SupabaseClient | null {
  if (!isSupabaseServerConfigured()) return null;
  if (!cachedServerClient) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    cachedServerClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: resilientFetch },
    });
  }
  return cachedServerClient;
}
