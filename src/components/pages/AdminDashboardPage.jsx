import React, { useEffect, useMemo, useState } from 'react';
import { Activity, PlusCircle, RefreshCcw, Save, Settings, ShieldCheck, Trash2, Users } from 'lucide-react';
import {
  createUser,
  deleteUser,
  fetchAdminActivityLogs,
  fetchAdminOverview,
  fetchAdminSettings,
  fetchUsers,
  updateAdminSetting,
  updateUser,
} from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import './AdminDashboardPage.css';

const ROLE_OPTIONS = ['admin', 'manager', 'operator', 'viewer'];

const MODULES = [
  { key: 'admin_dashboard', label: 'Admin Dashboard' },
  { key: 'activity_logs', label: 'Activity Logs' },
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'inventory', label: 'Inventory' },
  { key: 'suppliers', label: 'Suppliers' },
  { key: 'customers', label: 'Customers' },
  { key: 'leads', label: 'Leads' },
  { key: 'sales', label: 'Sales' },
  { key: 'reports', label: 'Reports' },
  { key: 'data_insights', label: 'Data Insights' },
  { key: 'ai_assistant', label: 'AI Assistant' },
  { key: 'classification_agent', label: 'Classification Agent' },
  { key: 'strategy_agent', label: 'Strategy Agent' },
  { key: 'execution_agent', label: 'Execution Agent' },
  { key: 'pricing_agent', label: 'Pricing Recommendation Agent' },
  { key: 'marketplace_agent', label: 'Marketplace Recommendation Agent' },
  { key: 'notifications', label: 'Notifications' },
  { key: 'settings', label: 'Settings' },
  { key: 'system_settings', label: 'System Settings' },
  { key: 'user_management', label: 'User Management' },
  { key: 'search', label: 'Search' },
  { key: 'profile', label: 'Profile' },
];

const ACTIONS = [
  { key: 'can_view', label: 'View' },
  { key: 'can_add', label: 'Add' },
  { key: 'can_edit', label: 'Edit' },
  { key: 'can_delete', label: 'Delete' },
  { key: 'can_export', label: 'Export' },
  { key: 'can_approve', label: 'Approve' },
];

const defaultSettings = {
  maintenance_mode: false,
  allow_self_registration: false,
  session_timeout_minutes: 120,
  default_user_role: 'operator',
};

const blankPermissions = () =>
  MODULES.map((module) => ({
    module_name: module.key,
    can_view: false,
    can_add: false,
    can_edit: false,
    can_delete: false,
    can_export: false,
    can_approve: false,
  }));

const emptyForm = {
  id: null,
  name: '',
  phone: '',
  email: '',
  designation: '',
  role: 'operator',
  is_active: true,
  password: '',
  confirmPassword: '',
  permissions: blankPermissions(),
};

const formatDetails = (value) => {
  if (!value) return '-';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return '-';
  }
};

const AdminDashboardPage = () => {
  const { user: currentUser } = useAuth();

  const [activeTab, setActiveTab] = useState('users');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [overview, setOverview] = useState({});
  const [users, setUsers] = useState([]);
  const [logs, setLogs] = useState([]);
  const [settings, setSettings] = useState(defaultSettings);

  const [formOpen, setFormOpen] = useState(false);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [form, setForm] = useState(emptyForm);

  const [settingsSaving, setSettingsSaving] = useState(false);
  const [resetPasswordUser, setResetPasswordUser] = useState(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [resetPasswordError, setResetPasswordError] = useState('');
  const [busyUserId, setBusyUserId] = useState(null);

  const hasAnyPermission = useMemo(
    () => form.permissions.some((p) => ACTIONS.some((a) => p[a.key])),
    [form.permissions],
  );

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [overviewRes, usersRes, settingsRes, logsRes] = await Promise.all([
        fetchAdminOverview(),
        fetchUsers(),
        fetchAdminSettings(),
        fetchAdminActivityLogs(100),
      ]);
      setOverview(overviewRes || {});
      setUsers(usersRes?.users || []);
      setSettings({ ...defaultSettings, ...(settingsRes?.settings || {}) });
      setLogs(logsRes?.logs || []);
    } catch (e) {
      setError(e.message || 'Failed to load admin dashboard');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const openCreate = () => {
    setForm(emptyForm);
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (account) => {
    const permissionByModule = new Map((account.permission_rows || []).map((p) => [p.module_name, p]));
    setForm({
      id: account.id,
      name: account.name || '',
      phone: account.phone || '',
      email: account.email || '',
      designation: account.designation || '',
      role: account.role || 'operator',
      is_active: Boolean(account.is_active),
      password: '',
      confirmPassword: '',
      permissions: MODULES.map((module) => {
        const existing = permissionByModule.get(module.key) || {};
        return {
          module_name: module.key,
          can_view: Boolean(existing.can_view),
          can_add: Boolean(existing.can_add),
          can_edit: Boolean(existing.can_edit),
          can_delete: Boolean(existing.can_delete),
          can_export: Boolean(existing.can_export),
          can_approve: Boolean(existing.can_approve),
        };
      }),
    });
    setFormError('');
    setFormOpen(true);
  };

  const updatePermission = (moduleName, actionKey, value) => {
    setForm((prev) => ({
      ...prev,
      permissions: prev.permissions.map((row) =>
        row.module_name === moduleName ? { ...row, [actionKey]: value } : row,
      ),
    }));
  };

  const setAllPermissions = (value) => {
    setForm((prev) => ({
      ...prev,
      permissions: prev.permissions.map((row) => {
        const updatedRow = { ...row };
        ACTIONS.forEach((action) => {
          updatedRow[action.key] = value;
        });
        return updatedRow;
      }),
    }));
  };

  const setPermissionColumn = (actionKey, value) => {
    setForm((prev) => ({
      ...prev,
      permissions: prev.permissions.map((row) => ({
        ...row,
        [actionKey]: value,
      })),
    }));
  };

  const isAllPermissionsSelected =
    form.permissions.length > 0 && form.permissions.every((row) => ACTIONS.every((action) => Boolean(row[action.key])));

  const isPermissionColumnSelected = (actionKey) =>
    form.permissions.length > 0 && form.permissions.every((row) => Boolean(row[actionKey]));

  const handleSaveUser = async (event) => {
    event.preventDefault();
    setFormError('');

    if (!form.name.trim() || !form.phone.trim() || !form.email.trim() || !form.designation.trim()) {
      setFormError('Please fill all required fields.');
      return;
    }
    if (!form.id && form.password.length < 8) {
      setFormError('Password must be at least 8 characters.');
      return;
    }
    if ((form.password || form.confirmPassword) && form.password !== form.confirmPassword) {
      setFormError('Password and confirm password do not match.');
      return;
    }
    if (!hasAnyPermission) {
      setFormError('Assign at least one permission.');
      return;
    }

    setFormSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim().toLowerCase(),
        designation: form.designation.trim(),
        role: form.role,
        is_active: Boolean(form.is_active),
        permissions: form.permissions,
      };
      if (form.password) payload.password = form.password;

      if (form.id) {
        await updateUser(form.id, payload);
      } else {
        await createUser({ ...payload, password: form.password });
      }

      setFormOpen(false);
      setForm(emptyForm);
      await loadAll();
    } catch (e) {
      setFormError(e.message || 'Unable to save user');
    } finally {
      setFormSaving(false);
    }
  };

  const handleToggleActive = async (account) => {
    setBusyUserId(account.id);
    try {
      await updateUser(account.id, {
        name: account.name,
        phone: account.phone,
        email: account.email,
        designation: account.designation,
        role: account.role || 'operator',
        is_active: !account.is_active,
        permissions: account.permission_rows || [],
      });
      await loadAll();
    } catch (e) {
      setError(e.message || 'Unable to update user status');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (account) => {
    const confirmed = window.confirm(`Delete user ${account.email}? This cannot be undone.`);
    if (!confirmed) return;
    setBusyUserId(account.id);
    try {
      await deleteUser(account.id);
      await loadAll();
    } catch (e) {
      setError(e.message || 'Unable to delete user');
    } finally {
      setBusyUserId(null);
    }
  };

  const openResetPassword = (account) => {
    setResetPasswordUser(account);
    setResetPasswordValue('');
    setResetPasswordConfirm('');
    setResetPasswordError('');
  };

  const handleResetPassword = async (event) => {
    event.preventDefault();
    if (resetPasswordValue.length < 8) {
      setResetPasswordError('Password must be at least 8 characters.');
      return;
    }
    if (resetPasswordValue !== resetPasswordConfirm) {
      setResetPasswordError('Passwords do not match.');
      return;
    }
    const account = resetPasswordUser;
    setBusyUserId(account.id);
    setResetPasswordError('');
    try {
      await updateUser(account.id, {
        name: account.name || '',
        phone: account.phone || '',
        email: account.email || '',
        designation: account.designation || '',
        company_name: account.company_name || '',
        divisions: Array.isArray(account.divisions) ? account.divisions : [],
        profile_preferences:
          account.profile_preferences && typeof account.profile_preferences === 'object'
            ? account.profile_preferences
            : {},
        role: account.role || 'operator',
        is_active: Boolean(account.is_active),
        permissions: account.permission_rows || [],
        password: resetPasswordValue,
      });
      setResetPasswordUser(null);
      await loadAll();
    } catch (e) {
      setResetPasswordError(e.message || 'Unable to reset password');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSaveSettings = async () => {
    setSettingsSaving(true);
    setError('');
    try {
      await Promise.all([
        updateAdminSetting('maintenance_mode', Boolean(settings.maintenance_mode)),
        updateAdminSetting('allow_self_registration', Boolean(settings.allow_self_registration)),
        updateAdminSetting('session_timeout_minutes', Number(settings.session_timeout_minutes) || 120),
        updateAdminSetting('default_user_role', settings.default_user_role || 'operator'),
      ]);
      await loadAll();
    } catch (e) {
      setError(e.message || 'Unable to save settings');
    } finally {
      setSettingsSaving(false);
    }
  };

  if (loading) {
    return <div className="admin-dashboard-page">Loading admin dashboard...</div>;
  }

  return (
    <div className="admin-dashboard-page">
      <div className="admin-dashboard-header">
        <div>
          <h1>Admin Dashboard</h1>
          <p>Centralized administration for users, permissions, system settings, and audit trails.</p>
        </div>
        <button className="secondary-btn" onClick={loadAll}>
          <RefreshCcw size={16} />
          Refresh
        </button>
      </div>

      {error && <div className="admin-alert error">{error}</div>}

      <div className="admin-overview-grid">
        <div className="admin-card stat">
          <Users size={18} />
          <h3>Total Users</h3>
          <strong>{overview.total_users ?? 0}</strong>
        </div>
        <div className="admin-card stat">
          <ShieldCheck size={18} />
          <h3>Admin Users</h3>
          <strong>{overview.admin_users ?? 0}</strong>
        </div>
        <div className="admin-card stat">
          <Settings size={18} />
          <h3>Settings Entries</h3>
          <strong>{overview.settings_count ?? 0}</strong>
        </div>
        <div className="admin-card stat">
          <Activity size={18} />
          <h3>Logs (24h)</h3>
          <strong>{overview.logs_last_24h ?? 0}</strong>
        </div>
      </div>

      <div className="admin-tabs">
        <button className={activeTab === 'users' ? 'active' : ''} onClick={() => setActiveTab('users')}>User Management</button>
        <button className={activeTab === 'settings' ? 'active' : ''} onClick={() => setActiveTab('settings')}>System Settings</button>
        <button className={activeTab === 'logs' ? 'active' : ''} onClick={() => setActiveTab('logs')}>Activity Logs</button>
      </div>

      {activeTab === 'users' && (
        <div className="admin-card">
          <div className="admin-section-header">
            <h2>Users</h2>
            <button className="primary-btn" onClick={openCreate}>
              <PlusCircle size={16} />
              Create User
            </button>
          </div>

          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Permissions</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((account) => (
                  <tr key={account.id}>
                    <td>{account.name}</td>
                    <td>{account.email}</td>
                    <td>{account.role || 'operator'}</td>
                    <td>{account.is_active ? 'Active' : 'Inactive'}</td>
                    <td>{(account.permissions || []).length}</td>
                    <td>
                      <div className="admin-actions-row">
                        <button className="secondary-btn small" onClick={() => openEdit(account)}>Edit</button>
                        <button
                          className="secondary-btn small"
                          onClick={() => handleToggleActive(account)}
                          disabled={busyUserId === account.id}
                        >
                          {account.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          className="secondary-btn small"
                          onClick={() => openResetPassword(account)}
                          disabled={busyUserId === account.id}
                        >
                          Reset Password
                        </button>
                        {currentUser?.id !== account.id && (
                          <button
                            className="danger-btn small"
                            onClick={() => handleDeleteUser(account)}
                            disabled={busyUserId === account.id}
                          >
                            <Trash2 size={14} />
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {resetPasswordUser && (
            <form className="admin-password-preview" onSubmit={handleResetPassword}>
              <h3>Reset Password</h3>
              <p><strong>User:</strong> {resetPasswordUser.email}</p>
              <div className="admin-form-grid">
                <div>
                  <label>New Password *</label>
                  <input
                    type="password"
                    value={resetPasswordValue}
                    onChange={(e) => setResetPasswordValue(e.target.value)}
                    autoFocus
                  />
                </div>
                <div>
                  <label>Confirm New Password *</label>
                  <input
                    type="password"
                    value={resetPasswordConfirm}
                    onChange={(e) => setResetPasswordConfirm(e.target.value)}
                  />
                </div>
              </div>
              {resetPasswordError && <p style={{ color: '#dc2626' }}>{resetPasswordError}</p>}
              <div className="admin-inline-actions">
                <button type="submit" className="secondary-btn" disabled={busyUserId === resetPasswordUser.id}>
                  {busyUserId === resetPasswordUser.id ? 'Saving...' : 'Save New Password'}
                </button>
                <button type="button" className="secondary-btn" onClick={() => setResetPasswordUser(null)}>Cancel</button>
              </div>
            </form>
          )}

          {formOpen && (
            <form className="admin-user-form" onSubmit={handleSaveUser}>
              <h3>{form.id ? 'Edit User' : 'Create User'}</h3>
              <div className="admin-form-grid">
                <label>
                  Full Name
                  <input value={form.name} onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))} />
                </label>
                <label>
                  Phone
                  <input value={form.phone} onChange={(e) => setForm((prev) => ({ ...prev, phone: e.target.value }))} />
                </label>
                <label>
                  Email
                  <input type="email" value={form.email} onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))} />
                </label>
                <label>
                  Designation
                  <input value={form.designation} onChange={(e) => setForm((prev) => ({ ...prev, designation: e.target.value }))} />
                </label>
                <label>
                  Role
                  <select value={form.role} onChange={(e) => setForm((prev) => ({ ...prev, role: e.target.value }))}>
                    {ROLE_OPTIONS.map((role) => (
                      <option key={role} value={role}>{role}</option>
                    ))}
                  </select>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => setForm((prev) => ({ ...prev, is_active: e.target.checked }))}
                  />
                  Active User
                </label>
                <label>
                  Password {form.id ? '(optional)' : ''}
                  <input type="password" value={form.password} onChange={(e) => setForm((prev) => ({ ...prev, password: e.target.value }))} />
                </label>
                <label>
                  Confirm Password {form.id ? '(optional)' : ''}
                  <input type="password" value={form.confirmPassword} onChange={(e) => setForm((prev) => ({ ...prev, confirmPassword: e.target.value }))} />
                </label>
              </div>

              <div className="admin-table-wrap permission-wrap">
                <table className="admin-table permission-table">
                  <thead>
                    <tr>
                      <th>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={isAllPermissionsSelected}
                            onChange={(e) => setAllPermissions(e.target.checked)}
                          />
                          Module
                        </label>
                      </th>
                      {ACTIONS.map((action) => (
                        <th key={action.key}>
                          <label className="checkbox-row">
                            <input
                              type="checkbox"
                              checked={isPermissionColumnSelected(action.key)}
                              onChange={(e) => setPermissionColumn(action.key, e.target.checked)}
                            />
                            {action.label}
                          </label>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {MODULES.map((module) => {
                      const row = form.permissions.find((p) => p.module_name === module.key) || {};
                      return (
                        <tr key={module.key}>
                          <td>{module.label}</td>
                          {ACTIONS.map((action) => (
                            <td key={action.key}>
                              <input
                                type="checkbox"
                                checked={Boolean(row[action.key])}
                                onChange={(e) => updatePermission(module.key, action.key, e.target.checked)}
                              />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {formError && <div className="admin-alert error">{formError}</div>}

              <div className="admin-inline-actions">
                <button type="button" className="secondary-btn" onClick={() => setFormOpen(false)}>Cancel</button>
                <button type="submit" className="primary-btn" disabled={formSaving}>
                  <Save size={16} />
                  {formSaving ? 'Saving...' : 'Save User'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {activeTab === 'settings' && (
        <div className="admin-card">
          <div className="admin-section-header">
            <h2>System Settings</h2>
          </div>

          <div className="admin-form-grid settings-grid">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(settings.maintenance_mode)}
                onChange={(e) => setSettings((prev) => ({ ...prev, maintenance_mode: e.target.checked }))}
              />
              Maintenance Mode
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(settings.allow_self_registration)}
                onChange={(e) => setSettings((prev) => ({ ...prev, allow_self_registration: e.target.checked }))}
              />
              Allow Self Registration
            </label>

            <label>
              Session Timeout (minutes)
              <input
                type="number"
                min="15"
                value={settings.session_timeout_minutes}
                onChange={(e) => setSettings((prev) => ({ ...prev, session_timeout_minutes: Number(e.target.value) || 120 }))}
              />
            </label>

            <label>
              Default User Role
              <select
                value={settings.default_user_role}
                onChange={(e) => setSettings((prev) => ({ ...prev, default_user_role: e.target.value }))}
              >
                {ROLE_OPTIONS.map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="admin-inline-actions">
            <button className="primary-btn" onClick={handleSaveSettings} disabled={settingsSaving}>
              <Save size={16} />
              {settingsSaving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>
      )}

      {activeTab === 'logs' && (
        <div className="admin-card">
          <div className="admin-section-header">
            <h2>Activity Logs</h2>
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Target</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan="5">No activity logs available.</td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id}>
                      <td>{log.created_at ? new Date(log.created_at).toLocaleString() : '-'}</td>
                      <td>{log.action}</td>
                      <td>{log.actor_email || log.actor_name || '-'}</td>
                      <td>{`${log.target_type || '-'}${log.target_id ? `:${log.target_id}` : ''}`}</td>
                      <td className="details-cell">{formatDetails(log.details)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminDashboardPage;
