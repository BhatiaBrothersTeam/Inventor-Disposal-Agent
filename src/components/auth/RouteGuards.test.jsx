import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RequireAuth, RequireFeature } from './RouteGuards';

const mockUseAuth = vi.fn();
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

function renderWithRouter(initialPath = '/protected') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/login" element={<div>Login Page</div>} />
        <Route path="/access-denied" element={<div>Access Denied</div>} />
        <Route element={<RequireAuth />}>
          <Route path="/protected" element={<div>Protected Content</div>} />
          <Route
            path="/gated"
            element={
              <RequireFeature feature="inventory.view">
                <div>Gated Content</div>
              </RequireFeature>
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('RequireAuth', () => {
  it('shows a loading state while the session is being validated', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, isLoading: true });
    renderWithRouter();
    expect(screen.getByText(/validating session/i)).toBeInTheDocument();
  });

  it('redirects to /login when not authenticated', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, isLoading: false });
    renderWithRouter();
    await waitFor(() => expect(screen.getByText('Login Page')).toBeInTheDocument());
  });

  it('renders the protected route when authenticated', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false, hasFeature: () => true });
    renderWithRouter();
    await waitFor(() => expect(screen.getByText('Protected Content')).toBeInTheDocument());
  });
});

describe('RequireFeature', () => {
  it('redirects to /access-denied when the user lacks the feature permission', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false, hasFeature: () => false });
    renderWithRouter('/gated');
    await waitFor(() => expect(screen.getByText('Access Denied')).toBeInTheDocument());
  });

  it('renders the gated content when the user has the feature permission', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false, hasFeature: () => true });
    renderWithRouter('/gated');
    await waitFor(() => expect(screen.getByText('Gated Content')).toBeInTheDocument());
  });
});
