import React, { useState, useEffect, useCallback } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend, Sector,
} from 'recharts';
import { Filter, X, TrendingUp, Package2, Layers } from 'lucide-react';
import { fetchFilterOptions, fetchBreakdown } from '../../services/api';
import './InventoryBreakdown.css';

const PALETTE = [
  '#14b8a6','#0ea5e9','#8b5cf6','#f59e0b','#ef4444',
  '#06b6d4','#10b981','#3b82f6','#a855f7','#f97316',
  '#ec4899','#84cc16','#6366f1','#0891b2','#d97706',
];

const formatAED = (v) =>
  new Intl.NumberFormat('en-AE', { style: 'currency', currency: 'AED', maximumFractionDigits: 0 }).format(v);

const formatK = (v) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v);

// ─── Multi-select dropdown ───────────────────────────────────────────────────
const MultiSelect = ({ label, options, selected, onChange }) => {
  const [open, setOpen] = useState(false);

  const toggle = (val) => {
    onChange(selected.includes(val) ? selected.filter(v => v !== val) : [...selected, val]);
  };
  const clear = (e) => { e.stopPropagation(); onChange([]); };

  return (
    <div className="ms-wrapper" tabIndex={0} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <div className="ms-control" onClick={() => setOpen(o => !o)}>
        <span className="ms-label">
          {selected.length === 0
            ? <span className="ms-placeholder">{label}</span>
            : <><span className="ms-badge">{selected.length}</span> {selected.length === 1 ? selected[0] : `${label}s selected`}</>
          }
        </span>
        <span className="ms-icons">
          {selected.length > 0 && <X size={13} className="ms-clear" onClick={clear} />}
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: '0.2s' }}><path d="M2 4l4 4 4-4" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </span>
      </div>
      {open && (
        <div className="ms-dropdown">
          {options.map(opt => (
            <label key={opt} className={`ms-option ${selected.includes(opt) ? 'selected' : ''}`}>
              <input type="checkbox" checked={selected.includes(opt)} onChange={() => toggle(opt)} />
              <span>{opt}</span>
            </label>
          ))}
          {options.length === 0 && <p className="ms-empty">No options available</p>}
        </div>
      )}
    </div>
  );
};

// ─── Pie active shape ────────────────────────────────────────────────────────
const renderActiveShape = (props) => {
  const { cx, cy, innerRadius, outerRadius, startAngle, endAngle, fill, payload, percent, value } = props;
  return (
    <g>
      <text x={cx} y={cy - 14} textAnchor="middle" fill="#1e293b" style={{ fontSize: 13, fontWeight: 600 }}>
        {payload.label.length > 16 ? payload.label.slice(0, 15) + '…' : payload.label}
      </text>
      <text x={cx} y={cy + 8} textAnchor="middle" fill="#14b8a6" style={{ fontSize: 14, fontWeight: 700 }}>
        {formatAED(value)}
      </text>
      <text x={cx} y={cy + 26} textAnchor="middle" fill="#64748b" style={{ fontSize: 11 }}>
        {(percent * 100).toFixed(1)}%
      </text>
      <Sector cx={cx} cy={cy} innerRadius={innerRadius} outerRadius={outerRadius + 8} startAngle={startAngle} endAngle={endAngle} fill={fill} />
      <Sector cx={cx} cy={cy} innerRadius={innerRadius - 4} outerRadius={innerRadius - 1} startAngle={startAngle} endAngle={endAngle} fill={fill} />
    </g>
  );
};

// ─── Bar tooltip ─────────────────────────────────────────────────────────────
const BarTooltip = ({ active, payload }) => {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bd-tooltip">
      <p className="bd-tooltip-title">{d.label}</p>
      <p className="bd-tooltip-val">{formatAED(d.total_value)}</p>
      <p className="bd-tooltip-sub">{d.total_units.toLocaleString()} units</p>
    </div>
  );
};

// ─── KPI mini card ────────────────────────────────────────────────────────────
const KPI = ({ label, value, sub, icon, color }) => {
  const Icon = icon;
  return (
  <div className="bd-kpi" style={{ borderTop: `3px solid ${color}` }}>
    <div className="bd-kpi-icon" style={{ background: color + '18', color }}>
      {Icon ? <Icon size={20} /> : null}
    </div>
    <div>
      <p className="bd-kpi-label">{label}</p>
      <p className="bd-kpi-value">{value}</p>
      {sub && <p className="bd-kpi-sub">{sub}</p>}
    </div>
  </div>
  );
};

// ─── Main component ───────────────────────────────────────────────────────────
const InventoryBreakdown = () => {
  const [options, setOptions] = useState({ categories: [], brands: [], subsidiaries: [] });
  const [filters, setFilters] = useState({ categories: [], brands: [], subsidiaries: [] });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeChart, setActiveChart] = useState('category'); // category | brand | subsidiary
  const [activePieIdx, setActivePieIdx] = useState(0);

  useEffect(() => {
    fetchFilterOptions().then(setOptions);
  }, []);

  const loadBreakdown = useCallback(async (f) => {
    setLoading(true);
    const result = await fetchBreakdown(f);
    setData(result);
    setActivePieIdx(0);
    setLoading(false);
  }, []);

  useEffect(() => { loadBreakdown(filters); }, [filters, loadBreakdown]);

  const setFilter = (key) => (val) => setFilters(prev => ({ ...prev, [key]: val }));

  const hasFilters = filters.categories.length || filters.brands.length || filters.subsidiaries.length;
  const clearAll = () => setFilters({ categories: [], brands: [], subsidiaries: [] });

  // Current chart data
  const chartDataMap = {
    category: (data?.byCategory || []).map((d, i) => ({ ...d, color: PALETTE[i % PALETTE.length] })),
    brand:     (data?.byBrand || []).map((d, i) => ({ ...d, color: PALETTE[i % PALETTE.length] })),
    subsidiary:(data?.bySubsidiary || []).map((d, i) => ({ ...d, color: PALETTE[i % PALETTE.length] })),
  };
  const chartData = chartDataMap[activeChart];

  // Shorten bar labels
  const shortLabel = (s) => s?.length > 14 ? s.slice(0, 13) + '…' : s;

  return (
    <div className="bd-container">
      {/* ── Filter bar ── */}
      <div className="bd-filter-bar">
        <div className="bd-filter-left">
          <Filter size={15} color="var(--primary)" />
          <span className="bd-filter-title">Filter by</span>
          <MultiSelect label="Category"   options={options.categories}   selected={filters.categories}   onChange={setFilter('categories')} />
          <MultiSelect label="Brand"      options={options.brands}       selected={filters.brands}       onChange={setFilter('brands')} />
          <MultiSelect label="Subsidiary" options={options.subsidiaries} selected={filters.subsidiaries} onChange={setFilter('subsidiaries')} />
        </div>
        {hasFilters && (
          <button className="bd-clear-btn" onClick={clearAll}>
            <X size={13} /> Clear all
          </button>
        )}
      </div>

      {/* ── KPI row ── */}
      <div className="bd-kpi-row">
        <KPI label="Filtered Inventory Value" value={data ? formatAED(data.totalValue) : '—'}
          sub={data ? `${data.totalItems.toLocaleString()} items` : null}
          icon={TrendingUp} color="#14b8a6" />
        <KPI label="Total Units On Hand" value={data ? data.totalUnits.toLocaleString() : '—'}
          icon={Package2} color="#0ea5e9" />
        <KPI label="Segments" value={data ? (data.byCategory?.length ?? 0) : '—'}
          sub="distinct categories" icon={Layers} color="#0891b2" />
      </div>

      {/* ── Charts ── */}
      <div className="bd-charts-grid">
        {/* Left: Pie */}
        <div className="widget-box bd-pie-box">
          <div className="bd-chart-header">
            <h3 className="widget-header bd-chart-title">
              Value Distribution — {activeChart.charAt(0).toUpperCase() + activeChart.slice(1)}
            </h3>
            <div className="bd-tab-group">
              {['category', 'brand', 'subsidiary'].map(t => (
                <button key={t} className={`bd-tab ${activeChart === t ? 'active' : ''}`} onClick={() => { setActiveChart(t); setActivePieIdx(0); }}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="bd-loading">Loading…</div>
          ) : chartData.length === 0 ? (
            <div className="bd-loading">No data</div>
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  activeIndex={activePieIdx}
                  activeShape={renderActiveShape}
                  data={chartData}
                  dataKey="total_value"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius={70}
                  outerRadius={110}
                  onMouseEnter={(_, idx) => setActivePieIdx(idx)}
                >
                  {chartData.map((d, i) => <Cell key={i} fill={d.color} />)}
                </Pie>
                <Legend
                  formatter={(val) => <span style={{ fontSize: 11, color: '#64748b' }}>{val?.length > 18 ? val.slice(0,17)+'…' : val}</span>}
                  iconSize={10}
                  iconType="circle"
                />
              </PieChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Right: Bar */}
        <div className="widget-box bd-bar-box">
          <h3 className="widget-header">
            Inventory Value by {activeChart.charAt(0).toUpperCase() + activeChart.slice(1)}
          </h3>
          {loading ? (
            <div className="bd-loading">Loading…</div>
          ) : chartData.length === 0 ? (
            <div className="bd-loading">No data</div>
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={chartData} margin={{ top: 8, right: 10, left: 10, bottom: 60 }} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                <XAxis
                  type="number"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  tickFormatter={formatK}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  width={110}
                  tickFormatter={shortLabel}
                />
                <Tooltip content={<BarTooltip />} cursor={{ fill: 'rgba(20,184,166,0.06)' }} />
                <Bar dataKey="total_value" radius={[0, 4, 4, 0]} maxBarSize={22}>
                  {chartData.map((d, i) => <Cell key={i} fill={d.color} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  );
};

export default InventoryBreakdown;
