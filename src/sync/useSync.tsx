import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { AlertTriangle, CloudOff, RefreshCw, Cloud, CloudAlert, Check } from 'lucide-react';
import { db } from '../db/db';
import { DEFAULT_CONFIG } from './state';
import type { SyncConfigRow, SyncStatusCode } from './outbox';

export interface SyncInfo {
  config: SyncConfigRow;
  pending: number;
  conflicts: number;
  rejected: number;
}

export function useSyncInfo(): SyncInfo | undefined {
  return useLiveQuery(async () => {
    const config = { ...DEFAULT_CONFIG, ...((await db.syncState.get('config')) ?? {}) };
    const all = await db.syncOutbox.toArray();
    return {
      config,
      pending: all.filter((r) => !r.rejected).length,
      rejected: all.filter((r) => r.rejected).length,
      conflicts: await db.syncConflicts.count(),
    };
  }, []);
}

/** What the user sees. "Aktuell" only after a real successful round trip with nothing pending. */
export function effectiveStatus(i: SyncInfo): SyncStatusCode {
  const c = i.config;
  if (!c.enabled) return 'local-only';
  if (!c.initialDone) return 'not-set-up';
  if (c.status === 'syncing') return 'syncing';
  if (['offline', 'unreachable', 'revoked', 'auth-required', 'incompatible', 'error'].includes(c.status)) return c.status;
  if (i.conflicts > 0) return 'conflicts';
  if (i.pending > 0) return 'pending';
  return c.lastSuccessAt ? 'up-to-date' : 'connecting';
}

export const STATUS_LABEL: Record<SyncStatusCode, string> = {
  'local-only': 'Nur lokal',
  'not-set-up': 'Noch nicht eingerichtet',
  connecting: 'Verbindung wird hergestellt',
  syncing: 'Synchronisierung läuft',
  'up-to-date': 'Aktuell',
  offline: 'Offline',
  pending: 'Änderungen warten auf Synchronisierung',
  conflicts: 'Konflikte vorhanden',
  'auth-required': 'Anmeldung erforderlich',
  revoked: 'Gerät wurde widerrufen',
  unreachable: 'Server nicht erreichbar',
  incompatible: 'Inkompatible Version',
  error: 'Fehler bei der Synchronisierung',
};

export function StatusIcon({ status, size = 16 }: { status: SyncStatusCode; size?: number }) {
  switch (status) {
    case 'up-to-date':
      return <Check size={size} aria-hidden />;
    case 'syncing':
    case 'connecting':
      return <RefreshCw size={size} aria-hidden className="spin-slow" />;
    case 'offline':
    case 'unreachable':
      return <CloudOff size={size} aria-hidden />;
    case 'conflicts':
    case 'revoked':
    case 'auth-required':
    case 'incompatible':
    case 'error':
      return <AlertTriangle size={size} aria-hidden />;
    case 'pending':
      return <CloudAlert size={size} aria-hidden />;
    default:
      return <Cloud size={size} aria-hidden />;
  }
}

/** Unobtrusive global indicator; hidden while sync is not configured. */
export function SyncIndicator({ compact }: { compact?: boolean }) {
  const info = useSyncInfo();
  if (!info || !info.config.enabled) return null;
  const st = effectiveStatus(info);
  const attention = ['conflicts', 'revoked', 'auth-required', 'incompatible', 'error'].includes(st);
  const label = st === 'pending' ? `${info.pending} ${info.pending === 1 ? 'Änderung wartet' : 'Änderungen warten'}` : STATUS_LABEL[st];
  return (
    <Link to="/settings/account" className={`sync-indicator${attention ? ' attention' : ''}`} title={`Synchronisierung: ${label}`} aria-label={`Synchronisierung: ${label}`}>
      <StatusIcon status={st} size={compact ? 18 : 15} />
      {!compact && <span className="nav-label">{label}</span>}
    </Link>
  );
}
