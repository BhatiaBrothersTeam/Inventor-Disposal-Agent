/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AUTH_EXPIRED_EVENT, fetchCurrentUser, loginUser, logoutUser } from '../services/api';
import { hasFeatureAccess } from '../auth/permissions';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  const clearAuth = useCallback(() => {
    localStorage.removeItem('inventory.auth.token');
    localStorage.removeItem('inventory.auth.user');
    setUser(null);
  }, []);

  useEffect(() => {
    const bootstrap = async () => {
      try {
        localStorage.removeItem('inventory.auth.token');
        localStorage.removeItem('inventory.auth.user');
        const me = await fetchCurrentUser();
        if (!me?.user) {
          clearAuth();
        } else {
          setUser(me.user);
        }
      } catch {
        clearAuth();
      } finally {
        setIsLoading(false);
      }
    };

    bootstrap();
  }, [clearAuth]);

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
    if (!response?.user) {
      throw new Error(response?.detail || response?.error || 'Authentication failed');
    }
    setUser(response.user);
    return response.user;
  }, []);

  const logout = useCallback(() => {
    clearAuth();
    void logoutUser().catch(() => {});
  }, [clearAuth]);

  const setSessionUser = useCallback((nextUser) => {
    if (nextUser) setUser(nextUser);
  }, []);

  const hasFeature = useCallback((feature) => hasFeatureAccess(user, feature), [user]);

  const value = useMemo(() => ({
    user,
    isLoading,
    isAuthenticated: Boolean(user),
    login,
    logout,
    setSessionUser,
    hasFeature,
  }), [user, isLoading, login, logout, setSessionUser, hasFeature]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return context;
};
