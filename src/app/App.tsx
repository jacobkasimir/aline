import { lazy, Component, type ReactNode } from 'react';
import { BrowserRouter, Route, Routes, Navigate } from 'react-router-dom';
import { AppProvider, useSettings } from './context';
import { Shell } from './Shell';
import { ToastProvider } from '../ui/Toast';
import { ConfirmProvider } from '../ui/Dialog';
import { Onboarding } from '../features/onboarding/Onboarding';
import { Suspense, useEffect } from 'react';
import { startSyncEngine } from '../sync/engine';
import { Loading } from '../ui/Basics';
import { useStorageErrorToasts } from './saveErrors';

const TodayPage = lazy(() => import('../features/today/TodayPage'));
const TasksPage = lazy(() => import('../features/tasks/TasksPage'));
const RemindersPage = lazy(() => import('../features/reminders/RemindersPage'));
const HabitsPage = lazy(() => import('../features/habits/HabitsPage'));
const HabitDetailPage = lazy(() => import('../features/habits/HabitDetailPage'));
const NotesPage = lazy(() => import('../features/notes/NotesPage'));
const NoteEditorPage = lazy(() => import('../features/notes/NoteEditorPage'));
const FinancePage = lazy(() => import('../features/finance/FinancePage'));
const InsightsPage = lazy(() => import('../features/insights/InsightsPage'));
const SettingsPage = lazy(() => import('../features/settings/SettingsPage'));
const MorePage = lazy(() => import('../features/settings/MorePage'));
const SyncSettings = lazy(() => import('../features/settings/SyncSettings'));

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
  // A pairing link (QR code) on a fresh device goes straight to pairing; the data then comes from the server.
  if (!settings.onboardingDone && /(?:^#|&)pair=/.test(location.hash)) {
    return <div className="page page-narrow" style={{ paddingTop: 24 }}><Suspense fallback={<Loading />}><SyncSettings /></Suspense></div>;
  }
  if (!settings.onboardingDone) return <Onboarding />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<TodayPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="reminders" element={<RemindersPage />} />
        <Route path="habits" element={<HabitsPage />} />
        <Route path="habits/:id" element={<HabitDetailPage />} />
        <Route path="notes" element={<NotesPage />} />
        <Route path="notes/:id" element={<NoteEditorPage />} />
        <Route path="finance/*" element={<FinancePage />} />
        <Route path="insights" element={<InsightsPage />} />
        <Route path="settings/*" element={<SettingsPage />} />
        <Route path="more" element={<MorePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AppProvider>
          <ToastProvider>
            <ConfirmProvider>
              <Gate />
            </ConfirmProvider>
          </ToastProvider>
        </AppProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
