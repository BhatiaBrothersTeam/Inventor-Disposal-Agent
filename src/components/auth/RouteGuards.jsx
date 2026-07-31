import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export const RequireAuth = () => {
  const { isAuthenticated, isLoading } = useAuth();

  
  const location = useLocation();

  if (isLoading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#64748b' }}>
        Validating session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
};

export const RequireFeature = ({ feature, children }) => {
  const { hasFeature } = useAuth();

  if (!hasFeature(feature)) {
    return <Navigate to="/access-denied" replace />;
  }

  return children;
};
