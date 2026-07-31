import React from 'react';
import { Link } from 'react-router-dom';
import Dashboard from '../dashboard/Dashboard';
import { NAVIGATION_GROUPS, ROLE_DASHBOARD_COPY } from '../../auth/permissions';
import { useAuth } from '../../context/AuthContext';
import './RoleDashboard.css';

const RoleDashboard = () => {
  const { user, hasFeature } = useAuth();
  const designation = user?.designation || 'User';

  const allowedCards = NAVIGATION_GROUPS
    .flatMap((group) => group.items)
    .filter((item) => item.path !== '/dashboard' && hasFeature(item.feature));

  const copy = ROLE_DASHBOARD_COPY.default;

  return (
    <div className="role-dashboard">
      <div className="role-dashboard-header">
        <span className="role-chip">{designation}</span>
        <h1>{copy.title}</h1>
        <p>{copy.subtitle}</p>
      </div>

      {hasFeature('dashboard.view') && (
        <div style={{ marginBottom: '18px' }}>
          <Dashboard />
        </div>
      )}

      <div className="role-grid">
        {allowedCards.map((card) => (
          <Link key={card.path} to={card.path} className="role-card">
            <h3>{card.label}</h3>
            <p>Open {card.label.toLowerCase()} workspace</p>
          </Link>
        ))}
      </div>
    </div>
  );
};

export default RoleDashboard;
