import React, { useState, useEffect } from 'react';
import { Bell, Check, Trash2, AlertTriangle, Info, CheckCircle, AlertOctagon, RefreshCw, Zap, Tag } from 'lucide-react';
import { fetchNotifications } from '../../services/api';
import './ExtraPages.css';

const TYPE_META = {
  critical: { icon: AlertOctagon, color: '#b91c1c', bg: '#fee2e2', label: 'Critical' },
  warning:  { icon: AlertTriangle, color: '#c2410c', bg: '#ffedd5', label: 'Warning' },
  success:  { icon: CheckCircle,  color: '#15803d', bg: '#dcfce7', label: 'Success' },
  info:     { icon: Info,          color: '#1d4ed8', bg: '#dbeafe', label: 'Info' },
};

const CATEGORY_ICON = {
  'MIRF Alert':     AlertOctagon,
  'Dead Stock':     Trash2,
  'High Priority':  Zap,
  'Zero Stock':     AlertTriangle,
  'Low Stock':      Bell,
  'Classification': Tag,
};

const FILTERS = ['All', 'Critical', 'Warning', 'Info', 'Success', 'Unread'];

export const Notifications = () => {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeFilter, setActiveFilter] = useState('All');

  const load = async () => {
    setLoading(true);
    setError('');
    const data = await fetchNotifications();
    if (!Array.isArray(data)) {
      setError('Could not load notifications. Is the backend running?');
      setNotifications([]);
    } else {
      setNotifications(data);
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const markAsRead = (id) =>
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));

  const dismiss = (id) =>
    setNotifications(prev => prev.filter(n => n.id !== id));

  const markAllAsRead = () =>
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));

  const clearRead = () =>
    setNotifications(prev => prev.filter(n => !n.read));

  const filtered = notifications.filter(n => {
    if (activeFilter === 'All')    return true;
    if (activeFilter === 'Unread') return !n.read;
    return n.type === activeFilter.toLowerCase();
  });

  const unreadCount = notifications.filter(n => !n.read).length;

  const counts = {
    All:      notifications.length,
    Critical: notifications.filter(n => n.type === 'critical').length,
    Warning:  notifications.filter(n => n.type === 'warning').length,
    Info:     notifications.filter(n => n.type === 'info').length,
    Success:  notifications.filter(n => n.type === 'success').length,
    Unread:   unreadCount,
  };

  return (
    <div className="dashboard-container">
      <div className="header-flex">
        <div>
          <h1 className="dashboard-title">Notifications</h1>
          <p className="dashboard-subtitle">
            {loading ? 'Loading…' : `${unreadCount} unread · ${notifications.length} total`}
          </p>
        </div>
        <div className="action-btns">
          <button className="secondary-btn" onClick={load} disabled={loading}>
            <RefreshCw size={15} style={{ marginRight: 4 }} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button className="secondary-btn" onClick={markAllAsRead} disabled={unreadCount === 0}>
            <Check size={15} style={{ marginRight: 4 }} /> Mark all read
          </button>
          <button className="danger-btn" onClick={clearRead}>
            <Trash2 size={15} style={{ marginRight: 4 }} /> Clear read
          </button>
        </div>
      </div>

      {/* Filter tabs */}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '16px 0' }}>
        {FILTERS.map(f => (
          <button
            key={f}
            onClick={() => setActiveFilter(f)}
            style={{
              padding: '6px 14px',
              borderRadius: '9999px',
              border: '1px solid',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
              borderColor: activeFilter === f ? '#2563eb' : '#e5e7eb',
              background: activeFilter === f ? '#2563eb' : '#fff',
              color: activeFilter === f ? '#fff' : '#374151',
            }}
          >
            {f} {counts[f] > 0 && <span style={{ opacity: 0.8 }}>({counts[f]})</span>}
          </button>
        ))}
      </div>

      {error && (
        <div style={{ background: '#fee2e2', color: '#b91c1c', borderRadius: 10, padding: '12px 16px', marginBottom: 16, fontWeight: 500 }}>
          {error}
        </div>
      )}

      <div className="notifications-list widget-box" style={{ padding: 0 }}>
        {loading ? (
          <div className="empty-state">Loading notifications…</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">No notifications in this category.</div>
        ) : (
          filtered.map(n => {
            const meta = TYPE_META[n.type] || TYPE_META.info;
            const IconComp = CATEGORY_ICON[n.category] || meta.icon;
            return (
              <div
                key={n.id}
                className={`notification-item ${n.read ? 'read' : 'unread'}`}
                style={{ borderLeft: `4px solid ${meta.color}` }}
              >
                <div
                  className="notif-icon-container"
                  style={{ background: meta.bg, borderRadius: 8, padding: 8, flexShrink: 0 }}
                >
                  <IconComp size={18} color={meta.color} />
                </div>

                <div className="notif-content" style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h4 style={{ margin: 0, fontSize: '0.92rem' }}>{n.title}</h4>
                    <span style={{
                      fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px',
                      borderRadius: 9999, background: meta.bg, color: meta.color,
                    }}>
                      {n.category}
                    </span>
                    {n.priority_score != null && (
                      <span style={{
                        fontSize: '0.72rem', fontWeight: 600, padding: '2px 8px',
                        borderRadius: 9999, background: '#f3f4f6', color: '#374151',
                      }}>
                        Score {n.priority_score}/100
                      </span>
                    )}
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: '#4b5563' }}>{n.message}</p>
                  {n.date && (
                    <span className="notif-date">
                      {new Date(n.date).toLocaleString('en-AE', { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                  {!n.read && (
                    <button className="notif-action" onClick={() => markAsRead(n.id)}>
                      Mark read
                    </button>
                  )}
                  <button
                    onClick={() => dismiss(n.id)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: 4 }}
                    title="Dismiss"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
