import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BrainCircuit, ScanSearch, LineChart, ShieldCheck, ArrowRight, Sparkles } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import './HomePage.css';

const HomePage = () => {
  const { user, hasFeature } = useAuth();
  const navigate = useNavigate();
  const canAccessAdmin = hasFeature('user_management.view');
  const canAccessDashboard = hasFeature('dashboard.view');

  const workspaces = [
    {
      title: 'Dead Stock Discovery',
      description: 'Find aging inventory and prioritize high-impact disposal opportunities.',
      path: '/inventory',
      feature: 'inventory.view'
    },
    {
      title: 'Classification Agent',
      description: 'Classify disposal candidates with AI-driven confidence scoring.',
      path: '/agent/classification',
      feature: 'classification_agent.view'
    },
    {
      title: 'Strategy Workspace',
      description: 'Plan liquidation, bundling, and markdown strategies by segment.',
      path: '/agent/strategy',
      feature: 'strategy_agent.view'
    },
    {
      title: 'Execution Console',
      description: 'Convert plans into execution batches and track expected recovery.',
      path: '/agent/execution',
      feature: 'execution_agent.view'
    },
    {
      title: 'Recovery Analytics',
      description: 'Monitor disposal ROI, velocity trends, and conversion outcomes.',
      path: '/reports',
      feature: 'reports.view'
    }
  ];

  const quickActions = [
    {
      label: 'Disposal Dashboard',
      path: '/dashboard',
      color: 'primary'
    },
    {
      label: 'Open Inventory',
      path: '/inventory',
      color: 'secondary'
    },
    {
      label: 'AI Assistant',
      path: '/ai-assistant',
      color: 'tertiary'
    }
  ];

  const pillars = [
    {
      title: 'Dead Stock Identification',
      description: 'Flag stagnant SKUs across locations using velocity and aging signals.',
      Icon: ScanSearch,
    },
    {
      title: 'Disposal Analytics',
      description: 'Quantify risk exposure, potential recovery, and time-to-liquidation.',
      Icon: LineChart,
    },
    {
      title: 'AI-Powered Recommendations',
      description: 'Generate action paths for markdown, transfer, bundle, or disposal.',
      Icon: BrainCircuit,
    },
    {
      title: 'Governance and Control',
      description: 'Apply role-based approvals and compliant execution tracking.',
      Icon: ShieldCheck,
    },
  ];

  return (
    <div className="home-page">
      <div className="home-top-nav">
        <div className="home-top-nav-left">
          <h2>IntelliStock Command Home</h2>
          <p>Disposal intelligence and recovery operations in one structured workspace</p>
        </div>
        <div className="home-top-nav-actions">
          <button
            type="button"
            className="home-btn home-btn-primary"
            disabled={!canAccessDashboard}
            onClick={() => navigate('/dashboard')}
          >
            Dashboard
          </button>
          <button
            type="button"
            className={`home-btn ${canAccessAdmin ? 'home-btn-secondary' : 'home-btn-disabled'}`}
            onClick={() => navigate('/user-management')}
            disabled={!canAccessAdmin}
            title={canAccessAdmin ? 'Open Admin panel' : 'Admin access required'}
          >
            Admin
          </button>
        </div>
      </div>

      <section className="home-hero">
        <div className="home-hero-left">
          <div className="hero-chip">
            <Sparkles size={14} />
            Inventory Disposal Intelligence
          </div>
          <h1>Smart Inventory Disposal. Stronger Recovery Outcomes.</h1>
          <p>
            Welcome back, {user?.name || 'User'}. Use AI-guided workflows to detect dead stock,
            rank disposal opportunities, and execute high-confidence recovery actions.
          </p>
          <div className="hero-buttons">
            <button className="home-btn home-btn-primary" onClick={() => navigate('/dashboard')}>
              Open Dashboard
            </button>
            <button className="home-btn home-btn-secondary" onClick={() => navigate('/agent/classification')}>
              Run Classification
            </button>
          </div>
        </div>
        <div className="home-hero-right">
          <div className="hero-preview-card">
            <h3>Disposal Dashboard Overview</h3>
            <div className="hero-preview-metrics">
              <div>
                <span>Dead Stock Value</span>
                <strong>AED 1.25M</strong>
              </div>
              <div>
                <span>Recovery Potential</span>
                <strong>AED 680K</strong>
              </div>
              <div>
                <span>Priority SKUs</span>
                <strong>326</strong>
              </div>
              <div>
                <span>Active Campaigns</span>
                <strong>18</strong>
              </div>
            </div>
            <div className="hero-preview-trend">
              <span>6-Month Disposal Yield</span>
              <div className="trend-bars">
                <i style={{ height: '35%' }} />
                <i style={{ height: '50%' }} />
                <i style={{ height: '45%' }} />
                <i style={{ height: '58%' }} />
                <i style={{ height: '72%' }} />
                <i style={{ height: '84%' }} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="home-quick-actions">
        <h3>Primary Actions</h3>
        <div className="action-buttons">
          {quickActions.map((action) => (
            <Link 
              key={action.path} 
              to={action.path} 
              className={`action-btn action-${action.color}`}
            >
              {action.label}
            </Link>
          ))}
        </div>
      </section>

      <section className="home-pillars">
        <h2>Core Disposal Capabilities</h2>
        <p>Purpose-built modules for dead stock reduction and optimized recovery decisions.</p>
        <div className="pillars-grid">
          {pillars.map(({ title, description, Icon }) => (
            <article key={title} className="pillar-card">
              <div className="pillar-icon"><Icon size={20} /></div>
              <h3>{title}</h3>
              <p>{description}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="features-section">
        <h2>Operational Workspaces</h2>
        <div className="features-grid">
          {workspaces.map((feature) => 
            hasFeature(feature.feature) ? (
              <Link 
                key={feature.path} 
                to={feature.path}
                className="feature-card"
              >
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
                <span className="feature-link">Open Workspace <ArrowRight size={14} /></span>
              </Link>
            ) : null
          )}
        </div>
      </section>

      <section className="home-ops-strip">
        <div className="ops-card">
          <h3>Recovery Prioritization</h3>
          <p>Focus execution on SKUs with highest margin recapture potential.</p>
        </div>
        <div className="ops-card">
          <h3>Cross-Location Visibility</h3>
          <p>Compare dead stock concentration and disposal readiness per subsidiary.</p>
        </div>
        <div className="ops-card">
          <h3>Execution Governance</h3>
          <p>Track approvals, accountable owners, and completion status in one flow.</p>
        </div>
      </section>

      <section className="cta-section">
        <h2>Start Your Next Disposal Cycle</h2>
        <p>Move from dead stock detection to approved execution with measurable recovery KPIs.</p>
        <Link to="/dashboard" className="cta-button">
          Go to Disposal Dashboard
        </Link>
      </section>
    </div>
  );
};

export default HomePage;
