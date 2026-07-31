import React, { useState, useEffect, useCallback } from 'react';
import GenericListView from './GenericListView';
import { fetchSuppliers, fetchCustomers, fetchSales, fetchSalesKPIs, fetchSalesFilterOptions } from '../../services/api';
import './ExtraPages.css';

const CUSTOMER_COLS = [
  { key: 'customer_name', label: 'Company Name', render: (val) => <span className="font-medium">{val}</span> },
  { key: 'outlet_classification', label: 'Classification', render: (val) => <span className="badge">{val || 'Standard'}</span> },
  { key: 'email', label: 'Contact Email' },
  { key: 'phone', label: 'Phone' },
  { key: 'primary_contact', label: 'Primary Contact' },
  { key: 'actions', label: 'Actions' }
];

export const Customers = () => {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  
  useEffect(() => {
    setLoading(true);
    fetchCustomers()
      .then(res => {
        setData(res || []);
        setError(null);
      })
      .catch(err => {
        setError(err.message || 'Failed to load customers');
        setData([]);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="inventory-container">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
          <p style={{ color: 'var(--text-muted)' }}>Loading customer data...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="inventory-container">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
          <p style={{ color: '#ef4444' }}>⚠️ {error}</p>
        </div>
      </div>
    );
  }

  return (
    <GenericListView 
      title="Customer Directory" 
      subtitle={`Manage your ${data.length.toLocaleString()} customers`}
      initialData={data}
      columns={CUSTOMER_COLS}
      moduleName="customers"
      addPath="/add/customers"
    />
  );
};
export const Sales = () => {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const limit = 25;

  const [filterOptions, setFilterOptions] = useState({ years: [], months: [], divisions: [], salespersons: [], brands: [] });
  const [filters, setFilters] = useState({ year: '', month: '', division: '', salesperson: '', brand: '', search: '' });
  const [kpis, setKpis] = useState({ totalAmount: 0, totalQty: 0, totalTransactions: 0, uniqueDocs: 0 });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchSalesFilterOptions(filters).then((opts) => {
      setFilterOptions(opts);
      setFilters((prev) => {
        const next = {
          ...prev,
          month: prev.month && !opts.months.includes(prev.month) ? '' : prev.month,
          salesperson: prev.salesperson && !opts.salespersons.includes(prev.salesperson) ? '' : prev.salesperson,
          brand: prev.brand && !opts.brands.includes(prev.brand) ? '' : prev.brand,
        };
        if (next.month === prev.month && next.salesperson === prev.salesperson && next.brand === prev.brand) {
          return prev;
        }
        return next;
      });
    });
  }, [filters]);

  const loadData = useCallback(() => {
    setLoading(true);
    Promise.all([
      fetchSales(page, limit, filters),
      fetchSalesKPIs(filters),
    ]).then(([salesRes, kpiRes]) => {
      setRows(salesRes.rows || []);
      setTotal(salesRes.total || 0);
      setKpis(kpiRes);
      setLoading(false);
    });
  }, [page, filters]);

  useEffect(() => { loadData(); }, [loadData]);

  const handleFilter = (key, value) => {
    setFilters(f => ({ ...f, [key]: value }));
    setPage(1);
  };

  const totalPages = Math.ceil(total / limit);
  const fmt = (n) => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

  const kpiCards = [
    { label: 'Total Sales (AED)', value: `AED ${fmt(kpis.totalAmount)}`, color: '#0ea5e9' },
    { label: 'Total Qty Sold', value: fmt(kpis.totalQty), color: '#14b8a6' },
    { label: 'Transactions', value: kpis.totalTransactions.toLocaleString(), color: '#8b5cf6' },
    { label: 'Unique Documents', value: kpis.uniqueDocs.toLocaleString(), color: '#f59e0b' },
  ];

  return (
    <div className="dashboard-container">
      <div className="dashboard-header">
        <h1 className="dashboard-title">Sales Records</h1>
        <p className="dashboard-subtitle">Real sales data from database — filter by year, month, division, rep, or brand</p>
      </div>

      {/* KPI Cards */}
      <div className="stats-grid" style={{ marginBottom: '24px' }}>
        {kpiCards.map((k, i) => (
          <div key={i} className="widget-box" style={{ padding: '20px' }}>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '8px' }}>{k.label}</p>
            <p style={{ fontSize: '1.5rem', fontWeight: '700', color: k.color }}>{k.value}</p>
          </div>
        ))}
      </div>

      {/* Filter Bar */}
      <div className="widget-box" style={{ marginBottom: '24px', padding: '16px 20px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
          <input
            className="search-input"
            style={{ flex: '1', minWidth: '180px' }}
            placeholder="Search doc, item, rep…"
            value={filters.search}
            onChange={e => handleFilter('search', e.target.value)}
          />
          {[
            { key: 'year', label: 'Year', options: filterOptions.years },
            { key: 'month', label: 'Month', options: filterOptions.months },
            { key: 'division', label: 'Division', options: filterOptions.divisions },
            { key: 'salesperson', label: 'Sales Rep', options: filterOptions.salespersons },
            { key: 'brand', label: 'Brand', options: filterOptions.brands },
          ].map(({ key, label, options }) => (
            <select
              key={key}
              className="filter-select"
              value={filters[key]}
              onChange={e => handleFilter(key, e.target.value)}
            >
              <option value="">All {label}s</option>
              {options.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          ))}
          {Object.values(filters).some(Boolean) && (
            <button
              className="btn-secondary"
              style={{ padding: '8px 16px', whiteSpace: 'nowrap' }}
              onClick={() => { setFilters({ year: '', month: '', division: '', salesperson: '', brand: '', search: '' }); setPage(1); }}
            >
              Clear Filters
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="widget-box" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table" style={{ minWidth: '900px' }}>
            <thead>
              <tr>
                <th>Date</th>
                <th>Document No.</th>
                <th>Type</th>
                <th>Item</th>
                <th>Description</th>
                <th style={{ textAlign: 'right' }}>Qty</th>
                <th style={{ textAlign: 'right' }}>Amount (AED)</th>
                <th>Sales Rep</th>
                <th>Division</th>
                <th>Brand</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>Loading…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>No records found</td></tr>
              ) : rows.map((row, i) => (
                <tr key={i}>
                  <td>{row.sales_date}</td>
                  <td><span className="badge">{row.document_no}</span></td>
                  <td style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{row.transaction_type}</td>
                  <td><span className="font-medium">{row.item || '—'}</span></td>
                  <td style={{ maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.item_memo}>{row.item_memo || '—'}</td>
                  <td style={{ textAlign: 'right' }}>{row.qty || '—'}</td>
                  <td style={{ textAlign: 'right', fontWeight: 600, color: 'var(--primary)' }}>
                    {row.amount ? fmt(parseFloat(row.amount)) : '—'}
                  </td>
                  <td style={{ fontSize: '0.85rem' }}>{row.salesperson}</td>
                  <td><span className="badge">{row.division}</span></td>
                  <td style={{ fontSize: '0.85rem' }}>{row.brand || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 20px', borderTop: '1px solid var(--border)' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
              Showing {(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total.toLocaleString()} records
            </span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button className="btn-secondary" style={{ padding: '6px 14px' }} disabled={page === 1} onClick={() => setPage(p => p - 1)}>Prev</button>
              <span style={{ padding: '6px 12px', color: 'var(--text-main)', fontSize: '0.875rem' }}>Page {page} / {totalPages}</span>
              <button className="btn-secondary" style={{ padding: '6px 14px' }} disabled={page === totalPages} onClick={() => setPage(p => p + 1)}>Next</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const Suppliers = () => {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  
  useEffect(() => {
    setLoading(true);
    fetchSuppliers()
      .then(res => {
        setData(res || []);
        setError(null);
      })
      .catch(err => {
        setError(err.message || 'Failed to load suppliers');
        setData([]);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="inventory-container">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
          <p style={{ color: 'var(--text-muted)' }}>Loading supplier data...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="inventory-container">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
          <p style={{ color: '#ef4444' }}>⚠️ {error}</p>
        </div>
      </div>
    );
  }

  return (
    <GenericListView 
      title="Suppliers" 
      subtitle={`Manage your ${data.length.toLocaleString()} supply chain partners`}
      initialData={data}
      moduleName="suppliers"
      addPath="/add/suppliers"
      columns={[
        { key: 'supplier_name', label: 'Supplier Name', render: (v) => <span className="font-medium">{v}</span> },
        { key: 'supplier_email', label: 'Email' },
        { key: 'supplier_phone', label: 'Phone' },
        { key: 'old_erp_code', label: 'ERP Code', render: (v) => <span className="badge">{v || '—'}</span> },
        { key: 'actions', label: 'Actions' }
      ]}
    />
  );
};

export const Leads = () => {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  
  useEffect(() => {
    setLoading(true);
    fetchSuppliers()
      .then(suppliers => {
        setData((suppliers || []).slice(0, 20).map((s, i) => ({
          id: i,
          order: `#PO-${1000 + i}`,
          supplier: s.supplier_name,
          amount: `$${(Math.random() * 50000).toFixed(2)}`,
          status: ['Pending', 'Processing', 'In Transit', 'Delivered'][Math.floor(Math.random() * 4)]
        })));
        setError(null);
      })
      .catch(err => {
        setError(err.message || 'Failed to load leads');
        setData([]);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="inventory-container">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
          <p style={{ color: 'var(--text-muted)' }}>Loading leads...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="inventory-container">
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
          <p style={{ color: '#ef4444' }}>⚠️ {error}</p>
        </div>
      </div>
    );
  }

  return (
    <GenericListView 
      title="Leads" 
      subtitle={`Tracking ${data.length} potential opportunities`}
      addPath="/add/leads"
      moduleName="leads"
      initialData={data}
      columns={[
        { key: 'order', label: 'Lead ID', render: (v) => <span className="badge">{v}</span> },
        { key: 'supplier', label: 'Supplier', render: (v) => <span className="font-medium">{v}</span> },
        { key: 'amount', label: 'Amount' },
        { key: 'status', label: 'Status' },
        { key: 'actions', label: 'Actions' }
      ]}
    />
  );
};

export const Reports = () => (
  <GenericListView 
    title="System Reports" 
    subtitle="Generated reports and exports"
    moduleName="reports"
    initialData={[
      { id: 1, report: 'Q1 Sales Summary', date: '2026-04-01', size: '2.4 MB' },
      { id: 2, report: 'Inventory Audit', date: '2026-03-15', size: '1.1 MB' }
    ]}
    columns={[
      { key: 'report', label: 'Report Name', render: (v) => <span className="font-medium">{v}</span> },
      { key: 'date', label: 'Generation Date' },
      { key: 'size', label: 'File Size', render: (v) => <span className="badge">{v}</span> },
      { key: 'actions', label: 'Actions' }
    ]}
  />
);
