import React, { useEffect, useMemo, useState } from 'react';
import { Edit, KeyRound, PlusCircle, Save, UserCog } from 'lucide-react';
import { createUser, fetchDivisions, fetchUsers, updateUser } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import './Inventory.css';

const MODULES = [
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

const ROLE_OPTIONS = ['admin', 'manager', 'operator', 'viewer'];

const blankPermissionRows = () =>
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
  company_name: '',
  divisions: [],
  profile_preferences: {
    twoFactor: false,
    emailAlerts: false,
  },
  role: 'operator',
  password: '',
  confirmPassword: '',
  is_active: true,
  permissions: blankPermissionRows(),
};

const UserManagementPage = () => {
  const { hasFeature } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [resetPasswordUser, setResetPasswordUser] = useState(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [resetPasswordError, setResetPasswordError] = useState('');
  const [resetPasswordSaving, setResetPasswordSaving] = useState(false);
  const [divisionOptions, setDivisionOptions] = useState([]);

  const canAddUsers = hasFeature('user_management.add');
  const canEditUsers = hasFeature('user_management.edit');

  useEffect(() => {
    fetchDivisions()
      .then((data) => setDivisionOptions(Array.isArray(data?.divisions) ? data.divisions : []))
      .catch(() => setDivisionOptions([]));
  }, []);

  const loadUsers = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchUsers();
      setUsers(res.users || []);
    } catch (e) {
      setError(e.message || 'Failed to load users');
      setUsers([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const resetForm = () => {
    setForm(emptyForm);
    setFormError('');
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (user) => {
    const permissionByModule = new Map((user.permission_rows || []).map((p) => [p.module_name, p]));
    const prefs = user.profile_preferences && typeof user.profile_preferences === 'object'
      ? user.profile_preferences
      : {};
    setForm({
      id: user.id,
      name: user.name || '',
      phone: user.phone || '',
      email: user.email || '',
      designation: user.designation || '',
      company_name: user.company_name || '',
      divisions: Array.isArray(user.divisions) ? user.divisions : [],
      profile_preferences: {
        twoFactor: Boolean(prefs.twoFactor),
        emailAlerts: Boolean(prefs.emailAlerts),
      },
      role: user.role || 'operator',
      password: '',
      confirmPassword: '',
      is_active: Boolean(user.is_active),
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

  const setPermission = (moduleName, actionKey, value) => {
    setForm((prev) => ({
      ...prev,
      permissions: prev.permissions.map((permissionRow) =>
        permissionRow.module_name === moduleName
          ? { ...permissionRow, [actionKey]: value }
          : permissionRow,
      ),
    }));
  };

  const hasAnyPermission = useMemo(
    () => form.permissions.some((p) => ACTIONS.some((a) => p[a.key])),
    [form.permissions],
  );

  const handleSubmit = async (event) => {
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
      setFormError('Assign at least one module permission.');
      return;
    }

    const payload = {
      name: form.name.trim(),
      phone: form.phone.trim(),
      email: form.email.trim().toLowerCase(),
      designation: form.designation.trim(),
      company_name: form.company_name.trim(),
      divisions: Array.isArray(form.divisions) ? form.divisions : [],
      profile_preferences: {
        twoFactor: Boolean(form.profile_preferences?.twoFactor),
        emailAlerts: Boolean(form.profile_preferences?.emailAlerts),
      },
      role: form.role,
      is_active: Boolean(form.is_active),
      permissions: form.permissions,
    };

    if (form.password) {
      payload.password = form.password;
    }

    setSaving(true);
    try {
      if (form.id) {
        await updateUser(form.id, payload);
      } else {
        await createUser({ ...payload, password: form.password });
      }
      await loadUsers();
      setFormOpen(false);
      resetForm();
    } catch (e) {
      setFormError(e.message || 'Unable to save user');
    } finally {
      setSaving(false);
    }
  };

  const openResetPassword = (user) => {
    setResetPasswordUser(user);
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
    const user = resetPasswordUser;
    setResetPasswordSaving(true);
    setResetPasswordError('');
    try {
      await updateUser(user.id, {
        name: user.name || '',
        phone: user.phone || '',
        email: user.email || '',
        designation: user.designation || '',
        company_name: user.company_name || '',
        divisions: Array.isArray(user.divisions) ? user.divisions : [],
        profile_preferences:
          user.profile_preferences && typeof user.profile_preferences === 'object' ? user.profile_preferences : {},
        role: user.role || 'operator',
        is_active: Boolean(user.is_active),
        permissions: user.permission_rows || [],
        password: resetPasswordValue,
      });
      setResetPasswordUser(null);
      await loadUsers();
    } catch (e) {
      setResetPasswordError(e.message || 'Unable to reset password');
    } finally {
      setResetPasswordSaving(false);
    }
  };

  return (
    <div className="inventory-container">
      <div className="inventory-header" style={{ alignItems: 'flex-start' }}>
        <div>
          <h1 className="inventory-title">User Management</h1>
          <p className="inventory-subtitle">Create users and assign module-wise access permissions.</p>
        </div>
        {canAddUsers && (
          <button className="primary-btn" onClick={openCreate}>
            <PlusCircle size={18} />
            <span>Add User</span>
          </button>
        )}
      </div>

      {error && <p style={{ color: '#dc2626', marginBottom: 12 }}>{error}</p>}

      <div className="inventory-card">
        <div className="table-responsive">
          <table className="inventory-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Email</th>
                <th>Designation</th>
                <th>Company</th>
                <th>Status</th>
                <th>Permissions</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="8" className="text-center py-8">Loading users...</td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan="8" className="text-center py-8">No users found.</td>
                </tr>
              ) : (
                users.map((user) => (
                  <tr key={user.id}>
                    <td>{user.name}</td>
                    <td>{user.phone || '—'}</td>
                    <td>{user.email}</td>
                    <td>{user.designation}</td>
                    <td>{user.company_name || '—'}</td>
                    <td>
                      <span className={`badge status-${user.is_active ? 'active' : 'inactive'}`}>
                        {user.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td>{(user.permissions || []).length}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 8 }}>
                        {canEditUsers && (
                          <button className="action-btn edit" onClick={() => openEdit(user)} title="Edit user">
                            <Edit size={16} />
                          </button>
                        )}
                        {canEditUsers && (
                          <button
                            className="action-btn"
                            onClick={() => openResetPassword(user)}
                            title="Reset password"
                          >
                            <KeyRound size={16} />
                          </button>
                        )}
                        {!canEditUsers && <span style={{ color: 'var(--text-muted)' }}>—</span>}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {resetPasswordUser && (
        <div className="inventory-card" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Reset Password</h2>
          <p style={{ marginBottom: 12 }}>
            Set a new password for <strong>{resetPasswordUser.email}</strong>. They'll need to sign in with it next time.
          </p>
          <form onSubmit={handleResetPassword}>
            <div className="add-form-grid">
              <div className="add-form-group">
                <label className="add-form-label">New Password *</label>
                <input
                  type="password"
                  className="add-form-input"
                  value={resetPasswordValue}
                  onChange={(e) => setResetPasswordValue(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Confirm New Password *</label>
                <input
                  type="password"
                  className="add-form-input"
                  value={resetPasswordConfirm}
                  onChange={(e) => setResetPasswordConfirm(e.target.value)}
                />
              </div>
            </div>
            {resetPasswordError && <p style={{ color: '#dc2626', marginBottom: 12 }}>{resetPasswordError}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="submit" className="primary-btn" disabled={resetPasswordSaving}>
                <Save size={16} />
                {resetPasswordSaving ? 'Saving...' : 'Save New Password'}
              </button>
              <button type="button" className="secondary-btn" onClick={() => setResetPasswordUser(null)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {formOpen && (
        <div className="inventory-card" style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
            <UserCog size={20} />
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>{form.id ? 'Edit User' : 'Add User'}</h2>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="add-form-grid">
              <div className="add-form-group">
                <label className="add-form-label">Full Name *</label>
                <input className="add-form-input" value={form.name} onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))} />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Phone Number *</label>
                <input className="add-form-input" value={form.phone} onChange={(e) => setForm((prev) => ({ ...prev, phone: e.target.value }))} />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Email ID *</label>
                <input type="email" className="add-form-input" value={form.email} onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))} />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Designation *</label>
                <input className="add-form-input" value={form.designation} onChange={(e) => setForm((prev) => ({ ...prev, designation: e.target.value }))} />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Company Name</label>
                <input className="add-form-input" value={form.company_name} onChange={(e) => setForm((prev) => ({ ...prev, company_name: e.target.value }))} />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Authorized Divisions</label>
                <select
                  multiple
                  className="add-form-input"
                  style={{ minHeight: 110 }}
                  value={form.divisions}
                  onChange={(e) => setForm((prev) => ({
                    ...prev,
                    divisions: Array.from(e.target.selectedOptions).map((option) => option.value),
                  }))}
                >
                  {divisionOptions.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
                <small style={{ color: 'var(--text-muted)' }}>Leave empty to allow every division. Admins always see all divisions.</small>
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Role *</label>
                <select
                  className="add-form-input"
                  value={form.role}
                  onChange={(e) => setForm((prev) => ({ ...prev, role: e.target.value }))}
                >
                  {ROLE_OPTIONS.map((role) => (
                    <option key={role} value={role}>{role}</option>
                  ))}
                </select>
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Password {form.id ? '(optional)' : '*'}</label>
                <input type="password" className="add-form-input" value={form.password} onChange={(e) => setForm((prev) => ({ ...prev, password: e.target.value }))} />
              </div>
              <div className="add-form-group">
                <label className="add-form-label">Confirm Password {form.id ? '(optional)' : '*'}</label>
                <input type="password" className="add-form-input" value={form.confirmPassword} onChange={(e) => setForm((prev) => ({ ...prev, confirmPassword: e.target.value }))} />
              </div>
            </div>

            <div style={{ marginBottom: 16 }}>
              <h3 style={{ marginBottom: 8, fontSize: '1rem' }}>Profile Preferences</h3>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 20 }}>
                <input
                  type="checkbox"
                  checked={Boolean(form.profile_preferences?.twoFactor)}
                  onChange={(e) => setForm((prev) => ({
                    ...prev,
                    profile_preferences: {
                      ...(prev.profile_preferences || {}),
                      twoFactor: e.target.checked,
                    },
                  }))}
                />
                Two-Factor Authentication
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={Boolean(form.profile_preferences?.emailAlerts)}
                  onChange={(e) => setForm((prev) => ({
                    ...prev,
                    profile_preferences: {
                      ...(prev.profile_preferences || {}),
                      emailAlerts: e.target.checked,
                    },
                  }))}
                />
                Email Notifications
              </label>
            </div>

            {form.id && (
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => setForm((prev) => ({ ...prev, is_active: e.target.checked }))}
                  />
                  Active user
                </label>
              </div>
            )}

            <h3 style={{ marginBottom: 10 }}>Module Permissions</h3>
            <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 8, marginBottom: 16 }}>
              <table className="inventory-table" style={{ minWidth: 760 }}>
                <thead>
                  <tr>
                    <th>Module</th>
                    {ACTIONS.map((action) => (
                      <th key={action.key}>{action.label}</th>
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
                              onChange={(e) => setPermission(module.key, action.key, e.target.checked)}
                            />
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {formError && <p style={{ color: '#dc2626', marginBottom: 12 }}>{formError}</p>}

            <div className="add-form-actions">
              <button type="button" className="secondary-btn" onClick={() => setFormOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="primary-btn" disabled={saving}>
                <Save size={16} />
                {saving ? 'Saving...' : form.id ? 'Update User' : 'Create User'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default UserManagementPage;
