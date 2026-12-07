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
  it('claude device has no delete button', () => {
    render(<DeviceRemoveControl name="Claude" oauthClientId="c1" onRemove={() => {}} />);
    expect(screen.getByText('Verwaltet unter Verbundene Apps')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('normal device has delete button', () => {
    const onRemove = vi.fn();
    render(<DeviceRemoveControl name="Laptop" oauthClientId={null} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Laptop entfernen' }));
    expect(onRemove).toHaveBeenCalled();
  });
});
