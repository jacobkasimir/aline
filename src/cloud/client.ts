/**
 * Optional cloud account (Supabase). The app works fully without it (guest mode).
 *
 * Only the public URL and the publishable/anon key are ever in the browser bundle. Row Level
 * Security on every table limits each signed-in user to their own records; privileged keys
 * exist only as Edge Function secrets. The SDK is loaded on demand so guest mode never
 * downloads it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export interface CloudEnv {
  url: string;
  key: string;
  vapidPublicKey: string | null;
}

export function cloudEnv(): CloudEnv | null {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const key = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined))?.trim();
  if (!url || !key || !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(url)) return null;
  return { url: url.replace(/\/+$/, ''), key, vapidPublicKey: (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() || null };
}

/** True when this build was configured with a Supabase project. */
export const cloudAvailable = () => cloudEnv() !== null;

let clientPromise: Promise<SupabaseClient> | null = null;

export function getClient(): Promise<SupabaseClient> {
  const env = cloudEnv();
  if (!env) return Promise.reject(new Error('cloud-not-configured'));
  clientPromise ??= import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(env.url, env.key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // PKCE: links in e-mails carry a one-time code that only this browser can redeem.
        flowType: 'pkce',
        detectSessionInUrl: true,
        storageKey: 'aline.auth',
      },
      realtime: { params: { eventsPerSecond: 5 } },
    }),
  );
  return clientPromise;
}

/** Whether a stored session exists without loading the SDK (guest mode stays SDK-free). */
export function hasStoredSession(): boolean {
  try {
    return !!localStorage.getItem('aline.auth');
  } catch {
    return false;
  }
}

/** True when the current URL carries an auth redirect (e-mail link) that the SDK must process. */
export function urlHasAuthCallback(): boolean {
  if (typeof location === 'undefined') return false;
  return /[?&](code|error_description)=/.test(location.search) || /(?:^#|&)(access_token|error_description)=/.test(location.hash);
}
