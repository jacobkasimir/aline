/**
 * Account actions (Supabase Auth) and the link between an account and this device's sync state.
 *
 * E-mail flows work with a link *and* with a 6-digit code: an installed iPhone web app does not
 * share storage with Safari, so a link opened from the Mail app would sign in Safari, not the
 * app. Typing the code from the same e-mail always signs in the app that asked for it.
 */
import type { AuthError, User } from '@supabase/supabase-js';
import { getClient } from './client';
import { getConfig, patchConfig, suggestDeviceName } from '../sync/state';
import { disconnectLocally } from '../sync/initial';
import { runSync } from '../sync/engine';
import { updateSettings } from '../db/services/settings';
import { db } from '../db/db';
import { uuid } from '../domain/ids';

export interface AccountUser {
  id: string;
  email: string;
}

export const toAccountUser = (u: User): AccountUser => ({ id: u.id, email: u.email ?? '' });

const redirect = (path: string) => `${location.origin}${path}`;

/** User-facing German text for auth errors. Never echoes server details. */
export function authErrorText(e: unknown): string {
  const err = e as Partial<AuthError> & { message?: string };
  const code = err?.code ?? '';
  const msg = err?.message ?? '';
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'Keine Verbindung. Prüfe die Internetverbindung und versuche es erneut.';
  switch (code) {
    case 'invalid_credentials': return 'E-Mail-Adresse oder Passwort stimmen nicht.';
    case 'email_not_confirmed': return 'Bitte bestätige zuerst deine E-Mail-Adresse (Link oder Code aus der Bestätigungs-E-Mail).';
    case 'user_already_exists':
    case 'email_exists': return 'Für diese E-Mail-Adresse gibt es bereits ein Konto. Melde dich an oder setze das Passwort zurück.';
    case 'weak_password': return 'Das Passwort ist zu schwach: mindestens 8 Zeichen mit Buchstaben und Ziffern.';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit': return 'Zu viele Versuche. Bitte warte einen Moment und versuche es erneut.';
    case 'otp_expired': return 'Der Code ist abgelaufen oder wurde schon verwendet. Fordere einen neuen an.';
    case 'same_password': return 'Das neue Passwort muss sich vom bisherigen unterscheiden.';
    case 'signup_disabled': return 'Neue Registrierungen sind derzeit deaktiviert.';
    case 'email_address_invalid': return 'Diese E-Mail-Adresse ist ungültig.';
    default: return 'Das hat nicht geklappt. Bitte versuche es erneut.';
  }
}

async function auth() {
  return (await getClient()).auth;
}

export async function signUp(email: string, password: string): Promise<'confirm-email' | 'signed-in'> {
  const { data, error } = await (await auth()).signUp({ email, password, options: { emailRedirectTo: redirect('/settings/account') } });
  if (error) throw error;
  return data.session ? 'signed-in' : 'confirm-email';
}

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await (await auth()).signInWithPassword({ email, password });
  if (error) throw error;
}

/** Passwordless sign-in (and sign-up): e-mail with a link and a one-time code. */
export async function sendLoginCode(email: string): Promise<void> {
  const { error } = await (await auth()).signInWithOtp({ email, options: { emailRedirectTo: redirect('/settings/account'), shouldCreateUser: true } });
  if (error) throw error;
}

export async function verifyCode(email: string, token: string, type: 'email' | 'recovery' | 'signup'): Promise<void> {
  const { error } = await (await auth()).verifyOtp({ email, token: token.replace(/\s+/g, ''), type });
  if (error) throw error;
}

export async function requestPasswordReset(email: string): Promise<void> {
  const { error } = await (await auth()).resetPasswordForEmail(email, { redirectTo: redirect('/settings/account?reset=1') });
  if (error) throw error;
}

export async function updatePassword(password: string): Promise<void> {
  const { error } = await (await auth()).updateUser({ password });
  if (error) throw error;
}

export async function resendConfirmation(email: string): Promise<void> {
  const { error } = await (await auth()).resend({ type: 'signup', email, options: { emailRedirectTo: redirect('/settings/account') } });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

export interface DeviceRow {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  last_sync_at: string | null;
  oauthClientId: string | null;
}

export async function listDevices(): Promise<DeviceRow[]> {
  const c = await getClient();
  const { data, error } = await c.from('devices').select('id, name, created_at, last_seen_at, last_sync_at, oauth_client_id').order('created_at');
  if (error) throw error;
  return (data as (Omit<DeviceRow, 'oauthClientId'> & { oauth_client_id: string | null })[]).map(({ oauth_client_id, ...d }) => ({ ...d, oauthClientId: oauth_client_id }));
}

export async function renameDevice(id: string, name: string): Promise<void> {
  const c = await getClient();
  const { error } = await c.from('devices').update({ name: name.trim().slice(0, 80) || 'Gerät' }).eq('id', id);
  if (error) throw error;
  const cfg = await getConfig();
  if (cfg.deviceId === id) await patchConfig({ deviceName: name.trim() });
}

/** Revokes a device's sync access (its local data stays on it — no remote wipe). */
export async function removeDevice(id: string): Promise<void> {
  const c = await getClient();
  const { error } = await c.from('devices').delete().eq('id', id);
  if (error) throw error;
}

async function registerDevice(name: string): Promise<string> {
  const c = await getClient();
  const id = uuid();
  const { error } = await c.from('devices').insert({ id, name: name.trim().slice(0, 80) || suggestDeviceName() });
  if (error) throw error;
  return id;
}

/**
 * Connects this device's sync state with the signed-in account. Idempotent.
 * - same account as before → nothing to do (resumes after an expired session, queue intact)
 * - another account before → the old link is dropped (local data stays) and the first
 *   synchronisation asks how to combine it with this account's data
 */
export async function linkDeviceToAccount(user: AccountUser): Promise<void> {
  const cfg = await getConfig();
  if (cfg.enabled && cfg.serverId === user.id && cfg.deviceId) {
    if (cfg.status === 'auth-required') {
      await patchConfig({ status: 'connecting', lastError: null, serverName: user.email });
      void runSync(true);
    }
    return;
  }
  if (cfg.enabled) await disconnectLocally();
  const deviceName = cfg.deviceName || suggestDeviceName();
  const deviceId = await registerDevice(deviceName);
  const settings = await db.settings.get('app');
  // A device that signs in during the first-run flow gets its content from the account.
  if (settings && !settings.onboardingDone) await updateSettings({ onboardingDone: true });
  await patchConfig({ enabled: true, initialDone: false, deviceId, deviceName, serverId: user.id, serverName: user.email, origin: location.origin, cursor: 0, status: 'connecting', lastError: null, pairedAt: Date.now(), transferTotal: 0 });
}

/** "Revoked" device or a fresh start: register again and run the first synchronisation. Local data stays. */
export async function relinkDevice(user: AccountUser): Promise<void> {
  await disconnectLocally();
  await linkDeviceToAccount(user);
}

let explicitSignOut = false;
export const isExplicitSignOut = () => explicitSignOut;

/**
 * Signs out on this device. Pending changes are pushed first when possible. Local data stays
 * unless `wipeLocal` (e.g. on a shared computer); push notifications for this device stop.
 */
export async function signOut(opts: { wipeLocal?: boolean } = {}): Promise<void> {
  explicitSignOut = true;
  try {
    const cfg = await getConfig();
    if (cfg.enabled && cfg.initialDone && navigator.onLine) await Promise.race([runSync(true), new Promise((r) => setTimeout(r, 8000))]);
    const { disablePushOnThisDevice } = await import('../app/push');
    await disablePushOnThisDevice().catch(() => undefined);
    await (await auth()).signOut({ scope: 'local' });
    await disconnectLocally();
    if (opts.wipeLocal) {
      const { resetAllData } = await import('../db/services/backup');
      await resetAllData();
    }
  } finally {
    explicitSignOut = false;
  }
}

/** Deletes the account and all cloud data (Edge Function). Local data on this device stays. */
export async function deleteAccount(): Promise<void> {
  const c = await getClient();
  const { error } = await c.functions.invoke('delete-account', { body: { confirm: 'KONTO LÖSCHEN' } });
  if (error) throw error;
  explicitSignOut = true;
  try {
    const { disablePushOnThisDevice } = await import('../app/push');
    await disablePushOnThisDevice({ serverAlreadyGone: true }).catch(() => undefined);
    await (await auth()).signOut({ scope: 'local' }).catch(() => undefined);
    await disconnectLocally();
  } finally {
    explicitSignOut = false;
  }
}
