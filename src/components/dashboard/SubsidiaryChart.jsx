import React, { useState, useEffect } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell, LabelList,
} from 'recharts';
import { fetchSubsidiaryOnHand } from '../../services/api';

const COLORS = [
  '#14b8a6', '#0ea5e9', '#8b5cf6', '#f59e0b', '#ef4444',
  '#06b6d4', '#10b981', '#3b82f6', '#a855f7', '#f97316',
  '#ec4899', '#84cc16', '#6366f1', '#0891b2', '#d97706',
];

// Shorten long subsidiary names for the axis
const shorten = (name) => {
  if (!name) return '';
  const map = {
    'SUPER GENERAL TRADING CO. LLC': 'SGT Co.',
    'BHATIA BROTHERS & PARTNERS LLC': 'BB & Partners',
    'TECHNICAL PARTS EST (Abu Dhabi)': 'TP Est (AD)',
    'TECHNICAL PARTS EST (Al Ain)': 'TP Est (AA)',
    'TECHNICAL PARTS CO (QATAR)': 'TP Co (QAT)',
    'BHATIA BROTHERS (SHARJAH)': 'BB Sharjah',
    'BHATIA BROTHERS (RAK)': 'BB RAK',
    'BHATIA BROTHERS FZE': 'BB FZE',
    'OILFIELD SUPPLY CENTER': 'Oilfield',
    'V V AND SONS LLC': 'VV & Sons',
    'JET FOOD COLD STORES': 'Jet Food',
    'GULF DETECTION LLC': 'Gulf Det.',
    'OSCARS GRAND CELLAR': 'Oscars',
    'PETROGULF WLL': 'Petrogulf',
    'TPC FZE': 'TPC FZE',
  };
  return map[name] || (name.length > 14 ? name.slice(0, 13) + '…' : name);
};

const CustomTooltip = ({ active, payload }) => {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div style={{
      background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10,
      padding: '10px 16px', boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
    }}>
      <p style={{ fontWeight: 600, color: '#1e293b', marginBottom: 4, fontSize: '0.88rem' }}>{d.subsidiary}</p>
      <p style={{ color: '#14b8a6', fontWeight: 700, fontSize: '1rem' }}>
        {d.total_on_hand.toLocaleString()} units
      </p>
    </div>
  );
};

const SubsidiaryChart = () => {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchSubsidiaryOnHand().then((rows) => {
      setData(rows.map(r => ({ ...r, shortName: shorten(r.subsidiary) })));
      setLoading(false);
    });
  }, []);

  return (
    <div className="widget-box" style={{ height: '100%', minHeight: 320 }}>
      <h3 className="widget-header">Inventory by Subsidiary — On Hand (Sum)</h3>
      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 260, color: '#94a3b8', fontSize: '0.9rem' }}>
          Loading…
        </div>
      ) : data.length === 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 260, color: '#94a3b8', fontSize: '0.9rem' }}>
          No data available
        </div>
      ) : (
        <div className="chart-container" style={{ height: 300 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 16, right: 16, left: 16, bottom: 60 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
              <XAxis
                dataKey="shortName"
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#64748b', fontSize: 11 }}
                angle={-35}
                textAnchor="end"
                interval={0}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#64748b', fontSize: 11 }}
                tickFormatter={(v) => v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}
              />
              <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(20,184,166,0.06)' }} />
              <Bar dataKey="total_on_hand" radius={[5, 5, 0, 0]} maxBarSize={48}>
                {data.map((_, i) => (
                  <Cell key={i} fill={COLORS[i % COLORS.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
};

export default SubsidiaryChart;
