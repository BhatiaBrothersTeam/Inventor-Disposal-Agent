import React, { useEffect, useMemo, useState } from 'react';
import { User, Mail, Building, Phone, Save, Shield } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { updateMyProfile } from '../../services/api';
import './Profile.css';

export const Profile = () => {
  const { user, setSessionUser } = useAuth();

  const initialFormData = useMemo(() => ({
    name: user?.full_name || user?.name || '',
    email: user?.email || '',
    designation: user?.designation || '',
    company_name: user?.company_name || 'TPC Inc.',
    phone: user?.phone || '',
  }), [user]);

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    designation: '',
    company_name: 'TPC Inc.',
    phone: '',
  });

  useEffect(() => {
    setFormData(initialFormData);
  }, [initialFormData]);
  
  const [settings, setSettings] = useState({
    twoFactor: true,
    emailAlerts: false,
  });

  useEffect(() => {
    const prefs = user?.profile_preferences;
    if (prefs && typeof prefs === 'object') {
      setSettings({
        twoFactor: Boolean(prefs.twoFactor),
        emailAlerts: Boolean(prefs.emailAlerts),
      });
    }
  }, [user]);

  const [saving, setSaving] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [error, setError] = useState('');

  const profileName = formData.name || 'User';
  const profileDesignation = formData.designation || user?.designation || 'Authorized User';
  const isActiveUser = Boolean(user?.is_active ?? true);

  const validationErrors = useMemo(() => {
    const next = {};
    if (!formData.name.trim() || formData.name.trim().length < 2) {
      next.name = 'Name must be at least 2 characters.';
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(formData.email.trim().toLowerCase())) {
      next.email = 'Enter a valid email address.';
    }
    if (formData.phone.trim() && formData.phone.trim().length < 6) {
      next.phone = 'Phone number must be at least 6 characters.';
    }
    if (formData.designation.trim() && formData.designation.trim().length < 2) {
      next.designation = 'Designation must be at least 2 characters.';
    }
    if (formData.company_name.trim().length > 160) {
      next.company_name = 'Company name is too long.';
    }
    return next;
  }, [formData]);

  const hasValidationErrors = Object.keys(validationErrors).length > 0;
  const isDirty = useMemo(() => {
    const formChanged =
      formData.name !== initialFormData.name
      || formData.email !== initialFormData.email
      || formData.phone !== initialFormData.phone
      || formData.designation !== initialFormData.designation
      || formData.company_name !== initialFormData.company_name;
    const currentPrefs = user?.profile_preferences && typeof user.profile_preferences === 'object'
      ? {
        twoFactor: Boolean(user.profile_preferences.twoFactor),
        emailAlerts: Boolean(user.profile_preferences.emailAlerts),
      }
      : { twoFactor: false, emailAlerts: false };
    const prefChanged =
      currentPrefs.twoFactor !== settings.twoFactor
      || currentPrefs.emailAlerts !== settings.emailAlerts;
    return formChanged || prefChanged;
  }, [formData, initialFormData, settings, user]);

  const handleChange = (e) => {
    setError('');
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const toggleSetting = (setting) => {
    setError('');
    setSettings({ ...settings, [setting]: !settings[setting] });
  };

  const handleSave = async () => {
    if (hasValidationErrors) return;
    setError('');
    setSaving(true);
    try {
      const payload = {
        name: formData.name.trim(),
        email: formData.email.trim().toLowerCase(),
        phone: formData.phone.trim(),
        designation: formData.designation.trim(),
        company_name: formData.company_name.trim(),
        profile_preferences: {
          twoFactor: Boolean(settings.twoFactor),
          emailAlerts: Boolean(settings.emailAlerts),
        },
      };

      const response = await updateMyProfile(payload);
      if (response?.user) {
        setSessionUser(response.user);
      }

      setSaving(false);
      setShowSuccess(true);
      setTimeout(() => setShowSuccess(false), 3000);
    } catch (saveError) {
      setSaving(false);
      setError(saveError?.message || 'Failed to update profile');
    }
  };

  return (
    <div className="dashboard-container profile-container">
      <div className="dashboard-header">
        <h1 className="dashboard-title">Profile Settings</h1>
        <p className="dashboard-subtitle">Manage your account information and preferences</p>
      </div>

      <div className="profile-grid">
        {/* Left Column: Avatar & Overview */}
        <div className="widget-box profile-card">
          <div className="large-avatar">
            {profileName.charAt(0).toUpperCase()}
          </div>
          <h2 className="profile-name-lg">{profileName}</h2>
          <span className="profile-role-badge">{profileDesignation}</span>
          
          <div style={{marginTop: '32px', textAlign: 'left', width: '100%'}}>
            <h3 style={{fontSize: '0.9rem', color: 'var(--text-muted)', marginBottom: '12px'}}>ACCOUNT STATUS</h3>
            <div style={{display: 'flex', alignItems: 'center', gap: '8px', color: isActiveUser ? '#10b981' : '#f59e0b', fontWeight: '500'}}>
              <Shield size={18} /> {isActiveUser ? 'Fully Verified & Active' : 'Pending Verification'}
            </div>
          </div>
        </div>

        {/* Right Column: Editable Form */}
        <div className="widget-box">
          <h3 className="widget-header">Personal Information</h3>
          
          <div className="profile-form">
            <div className="form-group">
              <label className="form-label">Full Name</label>
              <div className="input-with-icon">
                <User size={18} className="input-icon" />
                <input type="text" name="name" value={formData.name} onChange={handleChange} />
              </div>
              {validationErrors.name && <div className="profile-error-message">{validationErrors.name}</div>}
            </div>

            <div className="form-group">
              <label className="form-label">Email Address</label>
              <div className="input-with-icon">
                <Mail size={18} className="input-icon" />
                <input type="email" name="email" value={formData.email} onChange={handleChange} />
              </div>
              {validationErrors.email && <div className="profile-error-message">{validationErrors.email}</div>}
            </div>

            <div className="form-group">
              <label className="form-label">Designation</label>
              <div className="input-with-icon">
                <User size={18} className="input-icon" />
                <input type="text" name="designation" value={formData.designation} onChange={handleChange} />
              </div>
              {validationErrors.designation && <div className="profile-error-message">{validationErrors.designation}</div>}
            </div>

            <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px'}}>
              <div className="form-group">
                <label className="form-label">Company Name</label>
                <div className="input-with-icon">
                  <Building size={18} className="input-icon" />
                  <input type="text" name="company_name" value={formData.company_name} onChange={handleChange} />
                </div>
                {validationErrors.company_name && <div className="profile-error-message">{validationErrors.company_name}</div>}
              </div>

              <div className="form-group">
                <label className="form-label">Phone Number</label>
                <div className="input-with-icon">
                  <Phone size={18} className="input-icon" />
                  <input type="text" name="phone" value={formData.phone} onChange={handleChange} />
                </div>
                {validationErrors.phone && <div className="profile-error-message">{validationErrors.phone}</div>}
              </div>
            </div>

            <div className="settings-group">
              <h3 className="widget-header" style={{marginBottom: '20px'}}>Security & Preferences</h3>
              
              <div className="toggle-row">
                <div className="toggle-info">
                  <h4>Two-Factor Authentication</h4>
                  <p>Add an extra layer of security to your account.</p>
                </div>
                <label className="switch">
                  <input type="checkbox" checked={settings.twoFactor} onChange={() => toggleSetting('twoFactor')} />
                  <span className="slider"></span>
                </label>
              </div>

              <div className="toggle-row">
                <div className="toggle-info">
                  <h4>Email Notifications</h4>
                  <p>Receive daily summaries of your inventory status.</p>
                </div>
                <label className="switch">
                  <input type="checkbox" checked={settings.emailAlerts} onChange={() => toggleSetting('emailAlerts')} />
                  <span className="slider"></span>
                </label>
              </div>
            </div>

            <div className="btn-container">
              <button 
                className="primary-btn" 
                onClick={handleSave} 
                disabled={saving || hasValidationErrors || !isDirty}
                style={{opacity: saving ? 0.7 : 1}}
              >
                <Save size={18} />
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>

            {error && (
              <div className="profile-error-message" style={{ marginTop: 12 }}>
                {error}
              </div>
            )}
            
            {showSuccess && (
              <div className="success-message">
                Profile updated successfully!
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
