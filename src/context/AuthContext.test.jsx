import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useAuth } from './AuthContext';
import { AUTH_EXPIRED_EVENT } from '../services/api';

vi.mock('../services/api', async () => {
  const actual = await vi.importActual('../services/api');
  return {
    ...actual,
    loginUser: vi.fn(),
    fetchCurrentUser: vi.fn(),
    logoutUser: vi.fn(),
  };
});

import { loginUser, fetchCurrentUser, logoutUser } from '../services/api';

function Probe() {
  const { user, isAuthenticated, login, logout } = useAuth();
  return (
    <div>
      <div data-testid="status">{isAuthenticated ? 'in' : 'out'}</div>
      <div data-testid="email">{user?.email || ''}</div>
      <button onClick={() => login('a@example.com', 'pw').catch(() => {})}>login</button>
      <button onClick={logout}>logout</button>
    </div>
  );
}

describe('AuthProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    fetchCurrentUser.mockResolvedValue(null);
    logoutUser.mockResolvedValue({ success: true });
  });

  it('logs in without storing a token and logs out on demand', async () => {
    loginUser.mockResolvedValue({ user: { email: 'a@example.com' } });
    const user = userEvent.setup();

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    expect(screen.getByTestId('status')).toHaveTextContent('out');

    await user.click(screen.getByText('login'));
    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('in');
      expect(screen.getByTestId('email')).toHaveTextContent('a@example.com');
    });
    expect(localStorage.getItem('inventory.auth.token')).toBeNull();

    await user.click(screen.getByText('logout'));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('out'));
    expect(localStorage.getItem('inventory.auth.token')).toBeNull();
    expect(logoutUser).toHaveBeenCalledOnce();
  });

  it('restores a session from the cookie and clears legacy stored credentials', async () => {
    localStorage.setItem('inventory.auth.token', 'stored-token');
    localStorage.setItem('inventory.auth.user', JSON.stringify({ email: 'stored@example.com' }));
    fetchCurrentUser.mockResolvedValue({ user: { email: 'stored@example.com' } });

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('in'));
    expect(fetchCurrentUser).toHaveBeenCalledWith();
    expect(localStorage.getItem('inventory.auth.token')).toBeNull();
  });

  it('logs the user out when an AUTH_EXPIRED_EVENT fires (401 from any API call)', async () => {
    loginUser.mockResolvedValue({ user: { email: 'a@example.com' } });
    const user = userEvent.setup();

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await user.click(screen.getByText('login'));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('in'));

    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('out'));
  });
});
