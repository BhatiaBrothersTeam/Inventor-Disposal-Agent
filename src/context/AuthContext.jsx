/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AUTH_EXPIRED_EVENT, fetchCurrentUser, loginUser } from '../services/api';
import { hasFeatureAccess } from '../auth/permissions';

const AuthContext = createContext(null);

const TOKEN_KEY = 'inventory.auth.token';
const USER_KEY = 'inventory.auth.user';

const loadStoredAuth = () => {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const rawUser = localStorage.getItem(USER_KEY);
    const user = rawUser ? JSON.parse(rawUser) : null;
    if (!token || !user) {
      return { token: null, user: null };
    }
    return { token, user };
  } catch {
    return { token: null, user: null };
  }
};

export const AuthProvider = ({ children }) => {
  // Captured once at mount, not recomputed on every render — loadStoredAuth() reads
  // localStorage, and login()/logout() also write to localStorage, so recomputing
  // `stored` on every render made the bootstrap effect below (keyed on stored.token)
  // re-fire right after every login, re-validating the brand-new token against
  // /api/me a second time and silently logging the user back out if that duplicate
  // call ever failed or returned an unexpected shape.
  const [stored] = useState(() => loadStoredAuth());
  const [user, setUser] = useState(stored.user);
  const [token, setToken] = useState(stored.token);
  const [isLoading, setIsLoading] = useState(true);

  const clearAuth = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    setUser(null);
    setToken(null);
  }, []);

  const persistAuth = useCallback((nextToken, nextUser) => {
    localStorage.setItem(TOKEN_KEY, nextToken);
    localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
  }, []);

  useEffect(() => {
    const bootstrap = async () => {
      if (!stored.token) {
        setIsLoading(false);
        return;
      }

      try {
        const me = await fetchCurrentUser(stored.token);
        if (!me?.user) {
          clearAuth();
        } else {
          persistAuth(stored.token, me.user);
        }
      } catch {
        clearAuth();
      } finally {
        setIsLoading(false);
      }
    };

    bootstrap();
  }, [clearAuth, persistAuth, stored.token]);

  useEffect(() => {
    // Any API call that gets a 401 (expired/invalid token) dispatches this event so the
    // whole app drops back to a logged-out state and redirects to /login, instead of each
    // page silently failing or showing stale/empty data.
    const handleExpired = () => clearAuth();
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired);
  }, [clearAuth]);

  const login = useCallback(async (email, password) => {
    const response = await loginUser(email, password);
    if (!response?.access_token || !response?.user) {
      throw new Error(response?.detail || response?.error || 'Authentication failed');
    }
    persistAuth(response.access_token, response.user);
    return response.user;
  }, [persistAuth]);

  const logout = useCallback(() => {
    clearAuth();
  }, [clearAuth]);

  const setSessionUser = useCallback((nextUser) => {
    if (!token || !nextUser) return;
    persistAuth(token, nextUser);
  }, [persistAuth, token]);

  const hasFeature = useCallback((feature) => hasFeatureAccess(user, feature), [user]);

  const value = useMemo(() => ({
    user,
    token,
    isLoading,
    isAuthenticated: Boolean(user && token),
    login,
    logout,
    setSessionUser,
    hasFeature,
  }), [user, token, isLoading, login, logout, setSessionUser, hasFeature]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return context;
};
