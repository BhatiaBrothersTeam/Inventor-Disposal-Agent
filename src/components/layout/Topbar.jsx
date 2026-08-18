import React from 'react';
import { Bell, Home, Search, Settings, LogOut, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useDivision } from '../../context/DivisionContext';

const Topbar = ({ isSidebarOpen, onToggleSidebar }) => {
  const navigate = useNavigate();
  const { user, logout, hasFeature } = useAuth();
  const { divisions, division, restricted, selectDivision } = useDivision();

  const fullName = user?.full_name || user?.name || 'User';
  const designation = user?.designation || 'Authorized User';
  const avatarInitial = fullName.charAt(0).toUpperCase();

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn sidebar-toggle-btn"
          onClick={onToggleSidebar}
          title={isSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
          aria-label={isSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
        >
          {isSidebarOpen ? <PanelLeftClose size={20} /> : <PanelLeftOpen size={20} />}
        </button>
      </div>
      <div className="topbar-right">
        <label className="division-picker" title="Division / Business applied to all AI agents">
          <span>Division</span>
          <select value={division} onChange={(event) => selectDivision(event.target.value)}>
            {!restricted && <option value="">All Divisions</option>}
            {divisions.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <div className="topbar-actions">
          <Link to="/home" className="icon-btn" title="Home" aria-label="Home">
            <Home size={20} />
          </Link>
          {hasFeature('search.view') && (
            <Link to="/search" className="icon-btn">
              <Search size={20} />
            </Link>
          )}
          {hasFeature('notifications.view') && (
            <Link to="/notifications" className="icon-btn">
              <Bell size={20} />
              <span className="notification-dot"></span>
            </Link>
          )}
          {hasFeature('settings.view') && (
            <Link to="/settings" className="icon-btn">
              <Settings size={20} />
            </Link>
          )}
          <button type="button" className="icon-btn" onClick={handleLogout} title="Sign out">
            <LogOut size={20} />
          </button>
        </div>
        <Link to="/profile" className="profile-section" style={{textDecoration: 'none'}}>
          <div className="profile-info">
            <span className="profile-name">{fullName}</span>
            <span className="profile-role">{designation}</span>
          </div>
          <div className="profile-avatar">{avatarInitial}</div>
        </Link>
      </div>
    </header>
  );
};

export default Topbar;
