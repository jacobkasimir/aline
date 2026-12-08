import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { auth, oauth } = vi.hoisted(() => ({
  auth: { available: true, ready: true, user: { id: 'u', email: 'a@b.de' } as { id: string; email: string } | null, ensureLoaded: () => {} },
  oauth: { getConsent: vi.fn(), approveConsent: vi.fn(), denyConsent: vi.fn() },
}));
vi.mock('../../cloud/auth', () => ({ useAuth: () => auth }));
vi.mock('../settings/AccountSettings', () => ({ default: () => <div>ANMELDEFORMULAR</div> }));
vi.mock('../../cloud/oauth', () => oauth);

import ConsentPage from './ConsentPage';

const assign = vi.fn();
function setLocation(search: string) {
  vi.stubGlobal('location', { search, pathname: '/oauth/consent', origin: 'http://localhost', assign });
}

beforeEach(() => {
  auth.user = { id: 'u', email: 'a@b.de' };
  Object.values(oauth).forEach((f) => f.mockReset());
  assign.mockReset();
  setLocation('?authorization_id=abc');
  oauth.getConsent.mockResolvedValue({ kind: 'consent', clientName: 'Claude', clientUri: 'https://claude.ai', clientId: 'c1', redirectHost: 'claude.ai' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ConsentPage', () => {
  it('asks to sign in when signed out', async () => {
    auth.user = null;
    render(<ConsentPage />);
    expect(await screen.findByText('ANMELDEFORMULAR')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Erlauben' })).toBeNull();
  });
  it('shows client and permissions', async () => {
    render(<ConsentPage />);
    expect(await screen.findByText(/Claude/)).toBeTruthy();
    expect(screen.getByText('Notizen, Aufgaben, Projekte und Habits lesen, anlegen, ändern und löschen. Buchungen nur anlegen, nicht lesen.')).toBeTruthy();
    expect(oauth.getConsent).toHaveBeenCalledWith('abc');
  });
  it('shows where the browser will be sent', async () => {
    oauth.getConsent.mockResolvedValue({ kind: 'consent', clientName: 'Claude', clientUri: 'https://claude.ai', clientId: 'c1', redirectHost: 'evil.example' });
    render(<ConsentPage />);
    expect(await screen.findByText(/Weiterleitung an:/)).toBeTruthy();
    expect(screen.getByText('evil.example')).toBeTruthy();
  });
  it('approve redirects', async () => {
    oauth.approveConsent.mockResolvedValue('https://claude.ai/cb?code=1');
    render(<ConsentPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?code=1'));
    expect(oauth.approveConsent).toHaveBeenCalledWith('abc');
  });
  it('deny redirects', async () => {
    oauth.denyConsent.mockResolvedValue('https://claude.ai/cb?error=access_denied');
    render(<ConsentPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?error=access_denied'));
    expect(oauth.denyConsent).toHaveBeenCalledWith('abc');
  });
  it('already consented redirects immediately', async () => {
    oauth.getConsent.mockResolvedValue({ kind: 'redirect', url: 'https://claude.ai/cb?code=2' });
    render(<ConsentPage />);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?code=2'));
    expect(screen.queryByRole('button', { name: 'Erlauben' })).toBeNull();
  });
  it('missing authorization_id shows error', async () => {
    setLocation('');
    render(<ConsentPage />);
    expect(await screen.findByText(/Ungültiger Link/)).toBeTruthy();
    expect(oauth.getConsent).not.toHaveBeenCalled();
  });
  it('shows an error when approving fails', async () => {
    oauth.approveConsent.mockRejectedValue(new Error('x'));
    render(<ConsentPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Erlauben' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });
});
