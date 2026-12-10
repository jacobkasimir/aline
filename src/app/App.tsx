import { lazy, Component, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { BrowserRouter, matchPath, Navigate, Route, Routes, useLocation, useNavigate, type Location } from 'react-router-dom';
import { AppProvider, useSettings } from './context';
import { Shell } from './Shell';
import { ToastProvider } from '../ui/Toast';
import { ConfirmProvider } from '../ui/Dialog';
import { Onboarding } from '../features/onboarding/Onboarding';
import { startSyncEngine } from '../sync/engine';
import { AuthProvider } from '../cloud/auth';
import { urlHasAuthCallback } from '../cloud/client';
import { Loading } from '../ui/Basics';
import { useStorageErrorToasts } from './saveErrors';

const TodayPage = lazy(() => import('../features/today/TodayPage'));
const TasksPage = lazy(() => import('../features/tasks/TasksPage'));
const RemindersPage = lazy(() => import('../features/reminders/RemindersPage'));
const HabitsPage = lazy(() => import('../features/habits/HabitsPage'));
const HabitDetailPage = lazy(() => import('../features/habits/HabitDetailPage'));
const NotesPage = lazy(() => import('../features/notes/NotesPage'));
const NoteDialog = lazy(() => import('../features/notes/NoteDialog'));
const FinancePage = lazy(() => import('../features/finance/FinancePage'));
const InsightsPage = lazy(() => import('../features/insights/InsightsPage'));
const SettingsPage = lazy(() => import('../features/settings/SettingsPage'));
const MorePage = lazy(() => import('../features/settings/MorePage'));
const AccountSettings = lazy(() => import('../features/settings/AccountSettings'));
const ConsentPage = lazy(() => import('../features/oauth/ConsentPage'));

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="fatal card" role="alert">
          <div className="stack">
            <h1 style={{ fontSize: 22 }}>Hier ist etwas schiefgelaufen</h1>
            <p>Diese Ansicht konnte nicht angezeigt werden. Deine gespeicherten Daten sind davon nicht betroffen — Änderungen werden erst nach erfolgreichem Speichern als gespeichert angezeigt.</p>
            <details><summary className="small muted">Technische Details</summary><pre className="small" style={{ whiteSpace: 'pre-wrap' }}>{String(this.state.error.message)}</pre></details>
            <div className="row"><button className="btn btn-primary" onClick={() => window.location.assign('/')}>Zur Startseite</button><button className="btn" onClick={() => window.location.reload()}>Neu laden</button></div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function Gate() {
  const settings = useSettings();
  useEffect(() => {
    try {
      localStorage.setItem('aline.themeHint', settings.theme);
    } catch { /* theme hint is only a paint optimisation */ }
  }, [settings.theme]);
  useEffect(() => startSyncEngine(), []);
  useStorageErrorToasts();
  // A fresh device that signs in (or opens an e-mail link) gets its content from the account,
  // so the first-run flow is skipped in favour of the account page.
  // OAuth consent (e.g. MCP connector) works independently of first-run onboarding.
  if (location.pathname === '/oauth/consent') return <Suspense fallback={<Loading />}><ConsentPage /></Suspense>;
  if (!settings.onboardingDone && (location.pathname.startsWith('/settings/account') || urlHasAuthCallback())) {
    return (
      <div className="page page-narrow onboarding-account">
        <Suspense fallback={<Loading />}><AccountSettings /></Suspense>
        <a className="btn btn-ghost" href="/" style={{ alignSelf: 'flex-start', marginTop: 16 }}>Zurück zur Einrichtung ohne Konto</a>
      </div>
    );
  }
  if (!settings.onboardingDone) return <Onboarding />;
  return <Pages />;
}

/** Position in the session history, as counted by React Router. */
const historyIndex = (): number => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/**
 * All pages. `/notes/:id` is not a page of its own: the note opens as a dialog over the page it was
 * opened from (or over the notes list when the address is opened directly), so every link to a
 * note, the search and the browser's back button work without knowing about the dialog.
 */
function Pages() {
  const location = useLocation();
  const navigate = useNavigate();
  const noteId = matchPath('/notes/:id', location.pathname)?.params.id;
  const page = useRef<{ location: Location; index: number } | null>(null);
  if (!noteId) page.current = { location, index: historyIndex() };

  const closeNote = () => {
    const steps = page.current ? historyIndex() - page.current.index : 0;
    // Step back over the note(s), so "back" does not reopen what was just closed.
    if (steps > 0) navigate(-steps);
    else navigate(page.current?.location ?? '/notes', { replace: true });
  };

  return (
    <>
    <Routes location={page.current?.location ?? '/notes'}>
      <Route element={<Shell />}>
        <Route index element={<TodayPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="reminders" element={<RemindersPage />} />
        <Route path="habits" element={<HabitsPage />} />
        <Route path="habits/:id" element={<HabitDetailPage />} />
        <Route path="notes" element={<NotesPage />} />
        <Route path="finance/*" element={<FinancePage />} />
        <Route path="insights" element={<InsightsPage />} />
        <Route path="settings/*" element={<SettingsPage />} />
        <Route path="more" element={<MorePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    {noteId && <Suspense fallback={null}><NoteDialog key={noteId} id={noteId} onClose={closeNote} /></Suspense>}
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AppProvider>
          <AuthProvider>
            <ToastProvider>
              <ConfirmProvider>
                <Gate />
              </ConfirmProvider>
            </ToastProvider>
          </AuthProvider>
        </AppProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
