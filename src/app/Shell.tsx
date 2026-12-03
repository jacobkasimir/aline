import './bottomnav.css';
import { SyncIndicator } from '../sync/useSync';
import { NotesTree } from '../features/notes/NotesTree';
import { createContext, Suspense, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Keyboard, PanelLeftClose, PanelLeftOpen, Plus, Search, type LucideIcon } from 'lucide-react';
import { db } from '../db/db';
import { useApp } from './context';
import { NAV, NAV_ORDER, MoreIcon, RemindersIcon, isActivePath } from './nav';
import { Loading, Logo } from '../ui/Basics';
import { t } from '../i18n/de';
import { CommandPalette } from '../features/palette/CommandPalette';
import { QuickAdd, type QuickKind } from '../features/capture/QuickAdd';
import { useBackgroundJobs } from './background';
import { UpdateBanner } from './UpdateBanner';
import { StorageWarning } from './StorageWarning';
import { dueAt } from '../domain/reminders';
import { useNow } from './context';
import { GO_TARGETS, modKeyLabel, useGlobalShortcuts } from './shortcuts';
import { ShortcutsDialog } from './ShortcutsDialog';

export interface ShellApi {
  openPalette: () => void;
  openQuickAdd: (kind?: QuickKind) => void;
}

const ShellCtx = createContext<ShellApi>({ openPalette: () => {}, openQuickAdd: () => {} });
export const useShell = () => useContext(ShellCtx);

/** Layout breakpoints, decided by available width (never by user agent). Keep in sync with app.css. */
const MQ_PHONE = '(max-width: 767px)';
const MQ_DESKTOP = '(min-width: 1024px)';

function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

function readCompact(): boolean {
  try {
    return localStorage.getItem('aline.sidebarCompact') === '1';
  } catch {
    return false;
  }
}

/** Routes where the floating capture button would cover content or make no sense. */
const NO_FAB = /^\/(notes\/[^/]+|settings|more)(\/|$)/;

/** Shortcut hint for a nav destination, e.g. "G H". */
const goHint = (path: string) => {
  const g = GO_TARGETS.find((x) => x.path === path);
  return g ? `G ${g.key.toUpperCase()}` : undefined;
};

export function Shell() {
  const { settings, today } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [palette, setPalette] = useState(false);
  const [quick, setQuick] = useState<QuickKind | null>(null);
  const [help, setHelp] = useState(false);
  const [compact, setCompact] = useState(readCompact);
  const isPhone = useMediaQuery(MQ_PHONE);
  const isDesktop = useMediaQuery(MQ_DESKTOP);
  const railOnly = !isDesktop; // tablets get an icon rail; phones hide the sidebar entirely
  const now = useNow(30_000);
  useBackgroundJobs(today, settings);

  const api = useMemo<ShellApi>(() => ({ openPalette: () => setPalette(true), openQuickAdd: (k = 'task') => setQuick(k) }), []);

  const dueReminders = useLiveQuery(() => db.reminders.where('status').equals('active').toArray(), []) ?? [];
  const dueCount = dueReminders.filter((r) => dueAt(r) <= now).length;

  const toggleCompact = () => {
    setCompact((c) => {
      try {
        localStorage.setItem('aline.sidebarCompact', c ? '0' : '1');
      } catch { /* per-viewer convenience only */ }
      return !c;
    });
  };

  useGlobalShortcuts((c) => {
    switch (c.type) {
      case 'go': navigate(c.path); break;
      case 'capture': setQuick('task'); break;
      case 'search': setPalette((p) => (c.toggle ? !p : true)); break;
      case 'help': setHelp(true); break;
      case 'toggleSidebar': if (isDesktop) toggleCompact(); break;
    }
  });

  useEffect(() => {
    // Move focus to main heading region on route change for screen reader users.
    document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);

  // Phone top bar: hairline once content scrolls under it; the page title moves in once the large h1 is gone.
  const [scrolled, setScrolled] = useState(false);
  const [barTitle, setBarTitle] = useState<string | null>(null);
  useEffect(() => {
    if (!isPhone) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      setScrolled(window.scrollY > 4);
      const h1 = document.querySelector<HTMLElement>('#main h1');
      const barBottom = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
      setBarTitle(h1 && h1.getBoundingClientRect().bottom < barBottom ? h1.textContent?.trim() || null : null);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
    };
  }, [isPhone, location.pathname]);

  const mobileItems = settings.mobileNav.filter((s) => NAV[s]).slice(0, 4);
  const moreActive = !mobileItems.some((s) => isActivePath(location.pathname, NAV[s].path));
  const mod = modKeyLabel();

  return (
    <ShellCtx.Provider value={api}>
    <div className="shell" data-compact={compact || railOnly}>
      <a href="#main" className="skip-link">Zum Inhalt springen</a>
      {!isPhone && (
        <nav className="sidebar" aria-label="Hauptnavigation">
          <div className="brand"><Logo /><span className="brand-name">{t.app.name}</span></div>
          <button type="button" className="nav-item nav-search" onClick={() => setPalette(true)} title={`Suchen (${mod} K oder /)`}>
            <Search size={17} /><span className="nav-label">{t.common.search}</span><span className="nav-kbd"><kbd>{mod}</kbd> <kbd>K</kbd></span>
          </button>
          <button type="button" className="nav-item nav-capture" onClick={() => setQuick('task')} title="Schnell erfassen (N)">
            <Plus size={18} /><span className="nav-label">Schnell erfassen</span>
          </button>
          <div className="nav-section-label">Bereiche</div>
          {NAV_ORDER.map((s) => <NavLink key={s} to={NAV[s].path} icon={NAV[s].icon} label={NAV[s].label} />)}
          <NavLink to="/reminders" icon={RemindersIcon} label={t.nav.reminders} dot={dueCount > 0} badge={dueCount > 0 ? <span className="badge badge-accent" aria-label={`${dueCount} fällig`}>{dueCount}</span> : undefined} />
          {!(compact || railOnly) && <NotesTree />}
          <div className="sidebar-footer">
            <SyncIndicator compact={compact || railOnly} />
            <NavLink to="/settings" icon={NAV.settings.icon} label={t.nav.settings} />
            {isDesktop && (
              <div className="sidebar-tools">
                <button type="button" className="nav-item sidebar-toggle" onClick={toggleCompact} aria-label={compact ? 'Seitenleiste erweitern' : 'Seitenleiste verkleinern'} title={`${compact ? 'Seitenleiste erweitern' : 'Seitenleiste verkleinern'} ([)`}>
                  {compact ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}<span className="nav-label">Einklappen</span>
                </button>
                <button type="button" className="nav-item sidebar-help" onClick={() => setHelp(true)} aria-label="Tastenkürzel" title="Tastenkürzel (?)">
                  <Keyboard size={18} />
                </button>
              </div>
            )}
          </div>
        </nav>
      )}

      <div className="main">
        {isPhone && (
          <header className="topbar" data-scrolled={scrolled} data-title={!!barTitle}>
            <Link to="/" className="brand" style={{ textDecoration: 'none', color: 'inherit' }} aria-label={`${t.app.name} – ${t.nav.today}`}><Logo size={24} /><span className="brand-name">{t.app.name}</span></Link>
            <span className="topbar-title" aria-hidden>{barTitle}</span>
            <span className="spacer" />
            <SyncIndicator compact />
            <Link to="/reminders" className="icon-btn" aria-label={`${t.nav.reminders}${dueCount ? ` (${dueCount} fällig)` : ''}`} style={{ position: 'relative' }}>
              <RemindersIcon size={20} />
              {dueCount > 0 && <span className="badge badge-accent topbar-badge">{dueCount}</span>}
            </Link>
            <button type="button" className="icon-btn" aria-label={t.common.search} onClick={() => setPalette(true)}><Search size={20} /></button>
          </header>
        )}
        <main id="main" tabIndex={-1}>
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      {isPhone && !NO_FAB.test(location.pathname) && (
        <button type="button" className="fab" aria-label="Schnell erfassen" onClick={() => setQuick('task')}><Plus size={26} strokeWidth={2.25} /></button>
      )}

      {isPhone && (
        <nav className="bottom-nav" aria-label="Hauptnavigation (mobil)">
          {mobileItems.map((s) => {
            const I = NAV[s].icon;
            const active = isActivePath(location.pathname, NAV[s].path);
            return <Link key={s} to={NAV[s].path} aria-current={active ? 'page' : undefined}><span className="tab-icon"><I size={21} strokeWidth={active ? 2.25 : 1.9} /></span><span className={`tab-label${NAV[s].label.length > 10 ? ' tab-label-long' : ''}`}>{NAV[s].label}</span></Link>;
          })}
          <Link to="/more" aria-current={moreActive ? 'page' : undefined}><span className="tab-icon"><MoreIcon size={21} strokeWidth={moreActive ? 2.25 : 1.9} /></span><span className="tab-label">{t.nav.more}</span></Link>
        </nav>
      )}

      <CommandPalette open={palette} onClose={() => setPalette(false)} onQuickAdd={(k) => { setPalette(false); setQuick(k); }} navigate={navigate} />
      <QuickAdd kind={quick} onClose={() => setQuick(null)} onKindChange={setQuick} />
      <ShortcutsDialog open={help} onClose={() => setHelp(false)} />
      <UpdateBanner />
      <StorageWarning />
    </div>
    </ShellCtx.Provider>
  );
}

function NavLink({ to, icon: I, label, badge, dot }: { to: string; icon: LucideIcon; label: string; badge?: ReactNode; dot?: boolean }) {
  const { pathname } = useLocation();
  const active = isActivePath(pathname, to);
  const hint = goHint(to);
  return (
    <Link to={to} className="nav-item" aria-current={active ? 'page' : undefined} title={hint ? `${label} (${hint})` : label} data-badge={dot || undefined}>
      <I size={18} />
      <span className="nav-label">{label}</span>
      {badge}
    </Link>
  );
}
