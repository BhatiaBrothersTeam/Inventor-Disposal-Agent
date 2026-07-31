import React, { useState, useEffect } from 'react';
import './Dashboard.css';
import StatCard from './StatCard';
import InventoryBreakdown from './InventoryBreakdown';
import ListWidget from './ListWidget';
import { PackageOpen, MapPin, Coins, BellDot, TrendingUp, Target } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { fetchDashboardStats } from '../../services/api';

const Dashboard = () => {
  const navigate = useNavigate();
  const [stats, setStats] = useState(null);

  useEffect(() => {
    const loadStats = async () => {
      const data = await fetchDashboardStats();
      if (data) {
        setStats(data);
      }
    };
    loadStats();
  }, []);

  const formatCurrency = (val) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'AED' }).format(val);
  const formatNumber = (val) => new Intl.NumberFormat('en-US').format(val);

  const topQuantities = stats?.topQuantities?.map(item => ({
    name: item.display_name || 'Unknown', desc: `${item.primary_units_type ?? ''} • ${item.agency_brand ?? ''}`, value: `${formatNumber(parseFloat(item.qty) || 0)} units`, path: '/inventory', avatar: (item.display_name || '??').substring(0,2).toUpperCase()
  })) || [];

  const totalValueStr = stats ? formatCurrency(parseFloat(stats.totalValue) || 0) : 'Loading...';
  const totalUnitsStr = stats ? formatNumber(parseFloat(stats.totalUnits) || 0) : 'Loading...';
  const activeLocationsStr = stats ? String(stats.activeLocations ?? 0) : 'Loading...';
  const lowStockAlertsStr = stats ? `${stats.lowStockAlerts ?? 0} items` : 'Loading...';
  const lowStockCount = stats ? Number(stats.lowStockAlerts ?? 0) : 0;
  const totalUnits = stats ? Number(stats.totalUnits ?? 0) : 0;
  const riskRate = totalUnits > 0 ? ((lowStockCount / totalUnits) * 100).toFixed(2) : '0.00';

  return (
    <div className="dashboard-container">
      <section className="dashboard-header">
        <div>
          <span className="dashboard-chip">Disposal Command Center</span>
          <h1 className="dashboard-title">Dead Stock Recovery Dashboard</h1>
          <p className="dashboard-subtitle">
            Monitor risk exposure, disposal opportunities, and recovery execution from a single operational surface.
          </p>
        </div>
        <div className="dashboard-header-actions">
          <button className="dashboard-action-btn" onClick={() => navigate('/agent/classification')}>
            Analyze Dead Stock
          </button>
          <button className="dashboard-action-btn secondary" onClick={() => navigate('/agent/execution')}>
            Open Execution
          </button>
        </div>
      </section>

      <div className="stats-grid">
        <StatCard 
          title="At-Risk Stock Value" 
          value={totalValueStr} 
          icon={Coins} 
          colorClass="secondary"
          onClick={() => navigate('/inventory')}
        />
        <StatCard 
          title="Units in Disposal Scope" 
          value={totalUnitsStr} 
          icon={PackageOpen} 
          colorClass="primary"
          onClick={() => navigate('/inventory')}
        />
        <StatCard 
          title="Subsidiaries with Exposure" 
          value={activeLocationsStr} 
          icon={MapPin} 
          colorClass="secondary"
          onClick={() => navigate('/inventory')}
        />
        <StatCard 
          title="Priority Disposal Alerts" 
          value={lowStockAlertsStr} 
          icon={BellDot} 
          colorClass="danger"
          onClick={() => navigate('/notifications')}
        />
      </div>

      <section className="disposal-insights-grid">
        <article className="widget-box disposal-insight-card">
          <div className="disposal-insight-head">
            <div className="insight-icon"><TrendingUp size={18} /></div>
            <h3 className="widget-header">Recovery Performance Signal</h3>
          </div>
          <p>
            Recovery optimization remains strongest when high-priority items are executed in the same cycle as classification.
          </p>
          <strong>Target recovery rate: 54%+</strong>
        </article>

        <article className="widget-box disposal-insight-card">
          <div className="disposal-insight-head">
            <div className="insight-icon secondary"><Target size={18} /></div>
            <h3 className="widget-header">Current Risk Ratio</h3>
          </div>
          <p>
            Ratio of alert inventory against current units under management.
          </p>
          <strong>{riskRate}% of units flagged for disposal review</strong>
        </article>
      </section>

      <div className="bottom-widget-row" style={{ marginBottom: '24px' }}>
        <InventoryBreakdown />
      </div>

      <div className="bottom-widget-row">
        <ListWidget title="Highest Quantity Disposal Candidates" items={topQuantities} />
      </div>
    </div>
  );
};

export default Dashboard;
