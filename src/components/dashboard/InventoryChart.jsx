import React from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

const data = [
  { category: 'Electronics', value: 967500 },
  { category: 'Furniture', value: 245000 },
  { category: 'Apparel', value: 120500 },
  { category: 'Accessories', value: 87000 },
  { category: 'Software', value: 45000 },
];

const InventoryChart = () => {
  return (
    <div className="widget-box" style={{height: '100%'}}>
      <h3 className="widget-header">Inventory Value by Category</h3>
      <div className="chart-container">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 10, right: 10, left: 20, bottom: 0 }}
          >
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="category" axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 12}} />
            <YAxis 
              axisLine={false} 
              tickLine={false} 
              tick={{fill: '#64748b', fontSize: 12}}
              tickFormatter={(value) => `AED ${value / 1000}k`}
            />
            <Tooltip 
              cursor={{fill: 'rgba(20, 184, 166, 0.05)'}}
              contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}
              formatter={(value) => [`AED ${value.toLocaleString()}`, 'Total Value']}
            />
            <Bar dataKey="value" fill="#14b8a6" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default InventoryChart;
