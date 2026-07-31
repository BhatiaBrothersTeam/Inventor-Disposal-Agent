import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LogIn, ShieldCheck, Boxes, BarChart3, Bot, Lock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import './LoginPage.css';

const LoginPage = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, isAuthenticated } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const destination = location.state?.from || '/home';

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/home', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setIsSubmitting(true);

    try {
      await login(email.trim().toLowerCase(), password);
      navigate(destination, { replace: true });
    } catch (err) {
      setError(err.message || 'Unable to sign in. Check your credentials.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-page auth-login-page">
      <div className="auth-shell">
        <section className="auth-brand-panel">
          <div className="auth-brand-overlay" />
          <div className="auth-brand-content">
            <div className="auth-brand-logo">
              <div className="brand-mark">IS</div>
              <div>
                <h1>IntelliStock</h1>
                <p>Inventory Intelligence Platform</p>
              </div>
            </div>

            <div className="auth-brand-copy">
              <h2>Smarter Inventory. Stronger Business.</h2>
              <p>
                Manage inventory, suppliers, sales, and disposal operations with
                AI-powered intelligence and real-time insights.
              </p>
            </div>

            <div className="brand-feature-grid">
              <div className="brand-feature-item">
                <div className="brand-feature-icon"><Boxes size={20} /></div>
                <h3>Real-time Inventory</h3>
                <p>Track stock movement instantly.</p>
              </div>
              <div className="brand-feature-item">
                <div className="brand-feature-icon"><BarChart3 size={20} /></div>
                <h3>Smart Analytics</h3>
                <p>Actionable forecasting and KPIs.</p>
              </div>
              <div className="brand-feature-item">
                <div className="brand-feature-icon"><Bot size={20} /></div>
                <h3>AI Assistant</h3>
                <p>Automated recommendations and insights.</p>
              </div>
              <div className="brand-feature-item">
                <div className="brand-feature-icon"><Lock size={20} /></div>
                <h3>Secure Access</h3>
                <p>Enterprise-grade role based controls.</p>
              </div>
            </div>
          </div>
        </section>

        <section className="auth-form-panel">
          <div className="auth-card">
            <div className="login-header">
              <div className="login-badge">
                <ShieldCheck size={16} />
                Welcome Back
              </div>
              <h2>Sign in to IntelliStock</h2>
              <p>Enter your credentials to access your account.</p>
            </div>

            <form className="login-form" onSubmit={handleSubmit}>
              <label htmlFor="email">Email Address</label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your email"
                required
              />

              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                required
              />

              {error && <div className="login-error">{error}</div>}

              <button type="submit" disabled={isSubmitting}>
                <LogIn size={18} />
                {isSubmitting ? 'Signing in...' : 'Sign In'}
              </button>
            </form>

            <div className="auth-footer-text">
              <span>Privacy Policy</span>
              <span>Terms of Service</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default LoginPage;
