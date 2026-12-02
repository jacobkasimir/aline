import './bottomnav.css';
import { SyncIndicator } from '../sync/useSync';
import { NotesTree } from '../features/notes/NotesTree';
import { createContext, Suspense, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { PanelLeftClose, PanelLeftOpen, Plus, Search, type LucideIcon } from 'lucide-react';
import { db } from '../db/db';
import { useApp } from './context';
import { NAV, NAV_ORDER, MoreIcon, RemindersIcon, isActivePath } from './nav';
import { Loading, Logo } from '../ui/Basics';
import { t } from '../i18n/de';
import { CommandPalette } from '../features/palette/CommandPalette';
import { QuickAdd, type QuickKind } from '../features/capture/QuickAdd';
import { useBackgroundJobs } from './background';
import { UpdateBanner } from './UpdateBanner';
import { dueAt } from '../domain/reminders';
import { useNow } from './context';

export interface ShellApi {
  openPalette: () => void;
  openQuickAdd: (kind?: QuickKind) => void;
}

const ShellCtx = createContext<ShellApi>({ openPalette: () => {}, openQuickAdd: () => {} });
export const useShell = () => useContext(ShellCtx);

function readCompact(): boolean {
  try {
    return localStorage.getItem('aline.sidebarCompact') === '1';
  } catch {
    return false;
  }
}

export function Shell() {
  const { settings, today } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [palette, setPalette] = useState(false);
  const [quick, setQuick] = useState<QuickKind | null>(null);
  const [compact, setCompact] = useState(readCompact);
  const now = useNow(30_000);
  useBackgroundJobs(today, settings);

  const api = useMemo<ShellApi>(() => ({ openPalette: () => setPalette(true), openQuickAdd: (k = 'task') => setQuick(k) }), []);

  const dueReminders = useLiveQuery(() => db.reminders.where('status').equals('active').toArray(), []) ?? [];
  const dueCount = dueReminders.filter((r) => dueAt(r) <= now).length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    // Move focus to main heading region on route change for screen reader users.
    document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const toggleCompact = () => {
    setCompact((c) => {
      try {
        localStorage.setItem('aline.sidebarCompact', c ? '0' : '1');
      } catch { /* per-viewer convenience only */ }
      return !c;
    });
  };

  const mobileItems = settings.mobileNav.filter((s) => NAV[s]).slice(0, 4);
  const moreActive = !mobileItems.some((s) => isActivePath(location.pathname, NAV[s].path));

  return (
    <ShellCtx.Provider value={api}>
    <div className="shell" data-compact={compact}>
      <a href="#main" className="skip-link">Zum Inhalt springen</a>
      <nav className="sidebar" aria-label="Hauptnavigation">
        <div className="brand"><Logo /><span className="brand-name">{t.app.name}</span></div>
        <button type="button" className="nav-item" style={{ border: 0, background: 'transparent', cursor: 'pointer', width: '100%' }} onClick={() => setPalette(true)} title="Suchen (⌘K / Strg+K)">
          <Search size={18} /><span className="nav-label">{t.common.search}</span><kbd className="nav-label" style={{ marginLeft: 'auto' }}>⌘K</kbd>
        </button>
        <button type="button" className="nav-item" style={{ border: 0, background: 'transparent', cursor: 'pointer', width: '100%' }} onClick={() => setQuick('task')} title="Schnell erfassen">
          <Plus size={18} /><span className="nav-label">Schnell erfassen</span>
        </button>
        <div className="nav-section-label">Bereiche</div>
        {NAV_ORDER.map((s) => <NavLink key={s} to={NAV[s].path} icon={NAV[s].icon} label={NAV[s].label} />)}
        <NavLink to="/reminders" icon={RemindersIcon} label={t.nav.reminders} badge={dueCount > 0 ? <span className="badge badge-accent" aria-label={`${dueCount} fällig`}>{dueCount}</span> : undefined} />
        {!compact && <NotesTree />}
        <div className="sidebar-footer">
          <SyncIndicator compact={compact} />
          <NavLink to="/settings" icon={NAV.settings.icon} label={t.nav.settings} />
          <button type="button" className="nav-item" style={{ border: 0, background: 'transparent', cursor: 'pointer', width: '100%' }} onClick={toggleCompact} aria-label={compact ? 'Seitenleiste erweitern' : 'Seitenleiste verkleinern'}>
            {compact ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}<span className="nav-label">Kompakt</span>
          </button>
        </div>
      </nav>

      <div className="main">
        <header className="topbar">
          <Link to="/" className="brand" style={{ textDecoration: 'none', color: 'inherit' }}><Logo size={24} /><span>{t.app.name}</span></Link>
          <span className="spacer" />
          <SyncIndicator compact />
          <Link to="/reminders" className="icon-btn" aria-label={`${t.nav.reminders}${dueCount ? ` (${dueCount} fällig)` : ''}`} style={{ position: 'relative' }}>
            <RemindersIcon size={20} />
            {dueCount > 0 && <span className="badge badge-accent" style={{ position: 'absolute', top: 2, right: 0, padding: '0 5px', fontSize: 10 }}>{dueCount}</span>}
          </Link>
          <button type="button" className="icon-btn" aria-label={t.common.search} onClick={() => setPalette(true)}><Search size={20} /></button>
        </header>
        <main id="main" tabIndex={-1} style={{ outline: 'none' }}>
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      <button type="button" className="fab" aria-label="Schnell erfassen" onClick={() => setQuick('task')}><Plus size={24} /></button>

      <nav className="bottom-nav" aria-label="Hauptnavigation (mobil)">
        {mobileItems.map((s) => {
          const I = NAV[s].icon;
          const active = isActivePath(location.pathname, NAV[s].path);
          return <Link key={s} to={NAV[s].path} aria-current={active ? 'page' : undefined}><I size={20} />{NAV[s].label}</Link>;
        })}
        <Link to="/more" aria-current={moreActive ? 'page' : undefined}><MoreIcon size={20} />{t.nav.more}</Link>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} onQuickAdd={(k) => { setPalette(false); setQuick(k); }} navigate={navigate} />
      <QuickAdd kind={quick} onClose={() => setQuick(null)} onKindChange={setQuick} />
      <UpdateBanner />
    </div>
    </ShellCtx.Provider>
  );
}

function NavLink({ to, icon: I, label, badge }: { to: string; icon: LucideIcon; label: string; badge?: ReactNode }) {
  const { pathname } = useLocation();
  const active = isActivePath(pathname, to);
  return (
    <Link to={to} className="nav-item" aria-current={active ? 'page' : undefined} title={label}>
      <I size={18} />
      <span className="nav-label">{label}</span>
      {badge}
    </Link>
  );
}
