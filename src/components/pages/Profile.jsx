import React, { useEffect, useMemo, useState } from 'react';
import { User, Mail, Building, Phone, Save, Shield } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import './Profile.css';

export const Profile = () => {
  const { user } = useAuth();

  const initialFormData = useMemo(() => ({
    name: user?.full_name || user?.name || '',
    email: user?.email || '',
    company: 'TPC Inc.',
    phone: user?.phone || '',
  }), [user]);

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    company: 'TPC Inc.',
    phone: '',
  });

  useEffect(() => {
    setFormData(initialFormData);
  }, [initialFormData]);
  
  const [settings, setSettings] = useState({
    twoFactor: true,
    emailAlerts: false
  });

  const [saving, setSaving] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);

  const profileName = formData.name || 'User';
  const profileDesignation = user?.designation || 'Authorized User';
  const isActiveUser = Boolean(user?.is_active ?? true);

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const toggleSetting = (setting) => {
    setSettings({ ...settings, [setting]: !settings[setting] });
  };

  const handleSave = () => {
    setSaving(true);
    // Simulate API call
    setTimeout(() => {
      setSaving(false);
      setShowSuccess(true);
      setTimeout(() => setShowSuccess(false), 3000);
    }, 800);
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
            </div>

            <div className="form-group">
              <label className="form-label">Email Address</label>
              <div className="input-with-icon">
                <Mail size={18} className="input-icon" />
                <input type="email" name="email" value={formData.email} onChange={handleChange} />
              </div>
            </div>

            <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px'}}>
              <div className="form-group">
                <label className="form-label">Company Name</label>
                <div className="input-with-icon">
                  <Building size={18} className="input-icon" />
                  <input type="text" name="company" value={formData.company} onChange={handleChange} />
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Phone Number</label>
                <div className="input-with-icon">
                  <Phone size={18} className="input-icon" />
                  <input type="text" name="phone" value={formData.phone} onChange={handleChange} />
                </div>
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
                disabled={saving}
                style={{opacity: saving ? 0.7 : 1}}
              >
                <Save size={18} />
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
            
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
