/**
 * Account state for the UI. In guest mode (no stored session, no auth link in the URL) the
 * Supabase SDK is not even loaded; it loads when the user opens the account page.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { cloudAvailable, getClient, hasStoredSession, urlHasAuthCallback } from './client';
import { isExplicitSignOut, linkDeviceToAccount, toAccountUser, type AccountUser } from './account';
import { connectRealtime, requestSync } from '../sync/engine';
import { getConfig, setStatus } from '../sync/state';

export interface AuthState {
  /** This build has a cloud backend configured. */
  available: boolean;
  /** The SDK is loaded and the initial session is known. */
  ready: boolean;
  user: AccountUser | null;
  /** The user opened a password-reset link and must set a new password now. */
  recovery: boolean;
  /** Loads the SDK (account page opened). */
  ensureLoaded: () => void;
  clearRecovery: () => void;
  /** Linking the device to the account failed (e.g. offline right after sign-in). */
  linkError: string | null;
  retryLink: () => void;
}

const AuthContext = createContext<AuthState>({
  available: false,
  ready: true,
  user: null,
  recovery: false,
  ensureLoaded: () => {},
  clearRecovery: () => {},
  linkError: null,
  retryLink: () => {},
});

export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: ReactNode }) {
  const available = cloudAvailable();
  const [wanted, setWanted] = useState(() => available && (hasStoredSession() || urlHasAuthCallback()));
  // Without a stored session the answer is known immediately: signed out (guest mode).
  const [ready, setReady] = useState(() => !wanted);
  const [user, setUser] = useState<AccountUser | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const navigate = useNavigate();
  const navRef = useRef(navigate);
  navRef.current = navigate;

  const link = useCallback(async (u: AccountUser) => {
    try {
      await linkDeviceToAccount(u);
      setLinkError(null);
      const cfg = await getConfig();
      if (cfg.enabled) {
        await connectRealtime(u.id);
        requestSync(300);
      }
      // Browsers may rotate push subscriptions; keep the server's copy current.
      void import('../app/push').then((m) => m.refreshPushSubscription()).catch(() => undefined);
    } catch {
      setLinkError('Das Gerät konnte nicht mit dem Konto verbunden werden. Prüfe die Verbindung und versuche es erneut.');
    }
  }, []);

  useEffect(() => {
    if (!available || !wanted) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void getClient().then((client) => {
      if (cancelled) return;
      const { data } = client.auth.onAuthStateChange((event, session) => {
        const u = session?.user ? toAccountUser(session.user) : null;
        setUser(u);
        setReady(true);
        if (event === 'PASSWORD_RECOVERY') {
          setRecovery(true);
          navRef.current('/settings/account', { replace: true });
        }
        if (u && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'PASSWORD_RECOVERY')) {
          // Outside the auth callback: Supabase recommends not awaiting other SDK calls in it.
          setTimeout(() => void link(u), 0);
        }
        if (event === 'SIGNED_OUT') {
          void connectRealtime(null);
          // The session ended without the user signing out (refresh token expired or revoked):
          // keep the queue and the device link, ask to sign in again.
          if (!isExplicitSignOut()) void getConfig().then((c) => (c.enabled ? setStatus('auth-required', 'Die Anmeldung ist abgelaufen. Bitte melde dich erneut an — lokale Änderungen bleiben erhalten.') : undefined));
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();
      // Strip auth parameters from the address bar once the SDK has consumed them.
      if (urlHasAuthCallback()) {
        setTimeout(() => {
          const url = new URL(location.href);
          for (const k of ['code', 'error', 'error_code', 'error_description', 'type']) url.searchParams.delete(k);
          history.replaceState(history.state, '', url.pathname + (url.searchParams.size ? `?${url.searchParams}` : ''));
        }, 1500);
      }
    }).catch(() => setReady(true));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [available, wanted, link]);

  const value = useMemo<AuthState>(() => ({
    available,
    ready,
    user,
    recovery,
    ensureLoaded: () => setWanted(true),
    clearRecovery: () => setRecovery(false),
    linkError,
    retryLink: () => {
      if (user) void link(user);
    },
  }), [available, ready, user, recovery, linkError, link]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
