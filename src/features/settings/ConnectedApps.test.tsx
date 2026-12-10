import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { oauth, confirm, toast } = vi.hoisted(() => ({
  oauth: { listConnectedApps: vi.fn(), disconnectApp: vi.fn() },
  confirm: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('../../cloud/oauth', () => oauth);
vi.mock('../../ui/Dialog', () => ({ useConfirm: () => confirm }));
vi.mock('../../ui/Toast', () => ({ useToast: () => toast }));
vi.mock('../../app/context', () => ({ useSettings: () => ({ locale: 'de-DE' }) }));

import ConnectedApps, { DeviceRemoveControl } from './ConnectedApps';

const app = { clientId: 'c1', name: 'Claude', grantedAt: '2026-12-01T10:00:00Z' };

beforeEach(() => {
  Object.values(oauth).forEach((f) => f.mockReset());
  confirm.mockReset();
  toast.mockReset();
  oauth.listConnectedApps.mockResolvedValue([app]);
});
afterEach(cleanup);

describe('ConnectedApps', () => {
  it('lists grants', async () => {
    render(<ConnectedApps onChanged={() => {}} />);
    expect(await screen.findByText('Claude')).toBeTruthy();
    expect(screen.getByText(/verbunden seit 01\.12\.2026/)).toBeTruthy();
  });
  it('disconnect asks and revokes', async () => {
    confirm.mockResolvedValue(true);
    oauth.disconnectApp.mockResolvedValue(undefined);
    const onChanged = vi.fn();
    render(<ConnectedApps onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: /Zugriff entziehen/ }));
    await waitFor(() => expect(oauth.disconnectApp).toHaveBeenCalledWith('c1'));
    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Claude')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
  });
  it('does nothing when the dialog is declined', async () => {
    confirm.mockResolvedValue(false);
    render(<ConnectedApps onChanged={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /Zugriff entziehen/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(oauth.disconnectApp).not.toHaveBeenCalled();
    expect(screen.getByText('Claude')).toBeTruthy();
  });
  it('keeps the entry and toasts when disconnecting fails', async () => {
    confirm.mockResolvedValue(true);
    oauth.disconnectApp.mockRejectedValue(new Error('boom'));
    const onChanged = vi.fn();
    render(<ConnectedApps onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: /Zugriff entziehen/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('nicht'), { kind: 'error' }));
    expect(screen.getByText('Claude')).toBeTruthy();
    expect(onChanged).toHaveBeenCalled(); // device list may be partially changed
  });
  it('empty state', async () => {
    oauth.listConnectedApps.mockResolvedValue([]);
    render(<ConnectedApps onChanged={() => {}} />);
    expect(await screen.findByText('Keine verbundenen Apps.')).toBeTruthy();
  });
});

describe('DeviceRemoveControl', () => {
  it('claude device with an active grant has no delete button', () => {
    render(<DeviceRemoveControl name="Claude" oauthClientId="c1" grantClientIds={new Set(['c1'])} onRemove={() => {}} />);
    expect(screen.getByText('Verwaltet unter Verbundene Apps')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('claude device keeps the hint while grants are unknown', () => {
    render(<DeviceRemoveControl name="Claude" oauthClientId="c1" grantClientIds={null} onRemove={() => {}} />);
    expect(screen.getByText('Verwaltet unter Verbundene Apps')).toBeTruthy();
  });
  it('claude device without a grant can be removed', () => {
    const onRemove = vi.fn();
    render(<DeviceRemoveControl name="Claude" oauthClientId="c1" grantClientIds={new Set(['other'])} onRemove={onRemove} />);
    expect(screen.queryByText('Verwaltet unter Verbundene Apps')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Claude entfernen' }));
    expect(onRemove).toHaveBeenCalled();
  });
  it('normal device has delete button', () => {
    const onRemove = vi.fn();
    render(<DeviceRemoveControl name="Laptop" oauthClientId={null} grantClientIds={null} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Laptop entfernen' }));
    expect(onRemove).toHaveBeenCalled();
  });
});

describe('ConnectedApps grant ids', () => {
  it('reports the client ids of the grants, and their removal after disconnecting', async () => {
    confirm.mockResolvedValue(true);
    oauth.disconnectApp.mockResolvedValue(undefined);
    const onGrants = vi.fn();
    render(<ConnectedApps onChanged={() => {}} onGrants={onGrants} />);
    await waitFor(() => expect(onGrants).toHaveBeenLastCalledWith(new Set(['c1'])));
    fireEvent.click(await screen.findByRole('button', { name: /Zugriff entziehen/ }));
    await waitFor(() => expect(onGrants).toHaveBeenLastCalledWith(new Set()));
  });
  it('reports null when the grants can not be loaded', async () => {
    oauth.listConnectedApps.mockRejectedValue(new Error('x'));
    const onGrants = vi.fn();
    render(<ConnectedApps onChanged={() => {}} onGrants={onGrants} />);
    expect(await screen.findByText('Verbundene Apps konnten nicht geladen werden.')).toBeTruthy();
    expect(onGrants).toHaveBeenLastCalledWith(null);
  });
});
