import React from 'react';
import { Link } from 'react-router-dom';
import { ShieldX } from 'lucide-react';

const AccessDeniedPage = () => {
  return (
    <div style={{ minHeight: '70vh', display: 'grid', placeItems: 'center' }}>
      <div style={{ maxWidth: 560, textAlign: 'center', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 28 }}>
        <ShieldX size={36} color="#b91c1c" style={{ marginBottom: 10 }} />
        <h1 style={{ margin: '0 0 8px', color: '#0f172a' }}>Access Denied</h1>
        <p style={{ margin: '0 0 18px', color: '#475569' }}>
          Your designation does not include permission for this module.
        </p>
        <Link to="/dashboard" className="primary-btn" style={{ textDecoration: 'none' }}>
          Return to Dashboard
        </Link>
      </div>
    </div>
  );
};

export default AccessDeniedPage;
