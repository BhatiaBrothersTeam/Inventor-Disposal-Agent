import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  AreaChart, Area, PieChart, Pie, Cell, Legend,
} from 'recharts';
import { ArrowUp, ArrowDown, Search, ChevronLeft, ChevronRight, BarChart2, Table, Download } from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  fetchSalesKPIs, fetchSalesTrend, fetchSalesByDivision,
  fetchSalesByRep, fetchSalesByBrand, fetchSalesTopItems,
  fetchSalesFilterOptions,
} from '../../services/api';
import { registerGeneratedReport } from '../../utils/reportRegistry';
import './ExtraPages.css';

const PALETTE = ['#0ea5e9','#14b8a6','#8b5cf6','#f59e0b','#ef4444','#10b981','#f97316','#3b82f6','#ec4899','#6366f1'];
const fmt    = (n) => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const fmtAED = (n) => `AED ${fmt(n)}`;
const fmtQty = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n);
const pct    = (v, total) => total > 0 ? ((v / total) * 100).toFixed(1) + '%' : '-';

const normalizeCell = (value) => (value === null || value === undefined || value === '' ? '-' : String(value));

const getFilterableColumns = (columns) =>
  columns.filter((col) => col.filterable !== false && !col.key.startsWith('_'));

const applyColumnFilters = (rows, columns, columnFilters = {}) => {
  const filterableCols = getFilterableColumns(columns);
  return rows.filter((row) =>
    filterableCols.every((col) => {
      const selected = columnFilters[col.key] || [];
      if (!selected.length) return true;
      return selected.includes(normalizeCell(row[col.key]));
    }),
  );
};

const CustomTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 14px', fontSize: '0.85rem', boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}>
      <p style={{ fontWeight: 700, marginBottom: 4, color: '#1e293b' }}>{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ color: p.color, margin: '2px 0' }}>
          {p.name}: {typeof p.value === 'number' ? fmtAED(p.value) : p.value}
        </p>
      ))}
    </div>
  );
};

const ViewToggle = ({ view, setView }) => (
  <div style={{ display: 'flex', gap: 4, marginLeft: 'auto' }}>
    {[['chart', BarChart2], ['table', Table]].map(([v, Icon]) => (
      <button
        key={v}
        onClick={() => setView(v)}
        style={{
          display: 'flex', alignItems: 'center', gap: 4,
          padding: '4px 10px', borderRadius: 6, border: '1px solid',
          fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
          borderColor: view === v ? '#2563eb' : '#e5e7eb',
          background: view === v ? '#eff6ff' : '#fff',
          color: view === v ? '#2563eb' : '#6b7280',
        }}
      >
        <Icon size={13} /> {v.charAt(0).toUpperCase() + v.slice(1)}
      </button>
    ))}
  </div>
);

const SortableTable = ({
  columns,
  data,
  pageSize = 10,
  searchKeys = [],
  columnFilters = {},
  onColumnFiltersChange,
}) => {
  const [sortKey, setSortKey]   = useState(columns.find(c => c.sortable !== false)?.key || columns[0].key);
  const [sortDir, setSortDir]   = useState('desc');
  const [search,  setSearch]    = useState('');
  const [page,    setPage]      = useState(1);

  const filterableCols = useMemo(() => getFilterableColumns(columns), [columns]);

  const filterOptionsByCol = useMemo(() => {
    const entries = filterableCols.map((col) => {
      const values = [...new Set(data.map((row) => normalizeCell(row[col.key])))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      return [col.key, values];
    });
    return Object.fromEntries(entries);
  }, [data, filterableCols]);

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    else { setSortKey(key); setSortDir('desc'); }
    setPage(1);
  };

  const columnFiltered = useMemo(
    () => applyColumnFilters(data, columns, columnFilters),
    [data, columns, columnFilters],
  );

  const filtered = search && searchKeys.length
    ? columnFiltered.filter((r) => searchKeys.some((k) => String(r[k] || '').toLowerCase().includes(search.toLowerCase())))
    : columnFiltered;

  const sorted = useMemo(() => [...filtered].sort((a, b) => {
    const av = a[sortKey], bv = b[sortKey];
    if (typeof av === 'number' && typeof bv === 'number')
      return sortDir === 'desc' ? bv - av : av - bv;
    return sortDir === 'desc'
      ? String(bv).localeCompare(String(av))
      : String(av).localeCompare(String(bv));
  }), [filtered, sortDir, sortKey]);

  useEffect(() => {
    setPage(1);
  }, [search, columnFilters, data]);

  const updateColumnFilter = (key, selectedValues) => {
    if (!onColumnFiltersChange) return;
    const next = { ...columnFilters, [key]: selectedValues };
    if (!selectedValues.length) {
      delete next[key];
    }
    onColumnFiltersChange(next);
  };

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const paged = sorted.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div>
      {searchKeys.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <Search size={14} color="#9ca3af" />
          <input
            className="search-input"
            style={{ flex: 1, maxWidth: 300, padding: '6px 10px', fontSize: '0.85rem' }}
            placeholder="Search..."
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
          />
          {search && (
            <button onClick={() => setSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: '1.1rem', lineHeight: 1 }}>x</button>
          )}
        </div>
      )}

      {filterableCols.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 14 }}>
          {filterableCols.map((col) => (
            <div key={col.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.2px', color: '#64748b' }}>
                {col.label}
              </label>
              <select
                className="filter-select"
                multiple
                size={Math.min(4, Math.max(2, filterOptionsByCol[col.key]?.length || 2))}
                value={columnFilters[col.key] || []}
                onChange={(e) => {
                  const selectedValues = Array.from(e.target.selectedOptions, (opt) => opt.value);
                  updateColumnFilter(col.key, selectedValues);
                }}
                style={{ minHeight: 72, padding: '6px 8px' }}
              >
                {(filterOptionsByCol[col.key] || []).map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </div>
          ))}
        </div>
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e5e7eb' }}>
              {columns.map(col => (
                <th
                  key={col.key}
                  onClick={() => col.sortable !== false && toggleSort(col.key)}
                  style={{
                    padding: '8px 12px', textAlign: col.align || 'left',
                    fontWeight: 600, color: '#374151', whiteSpace: 'nowrap',
                    cursor: col.sortable !== false ? 'pointer' : 'default',
                    userSelect: 'none',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {col.label}
                    {col.sortable !== false && sortKey === col.key
                      ? (sortDir === 'desc' ? <ArrowDown size={12} color="#2563eb" /> : <ArrowUp size={12} color="#2563eb" />)
                      : col.sortable !== false ? <ArrowDown size={12} color="#d1d5db" /> : null}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {paged.length === 0 ? (
              <tr><td colSpan={columns.length} style={{ textAlign: 'center', padding: '24px', color: '#9ca3af' }}>No data</td></tr>
            ) : paged.map((row, i) => (
              <tr key={i} style={{ borderBottom: '1px solid #f3f4f6', background: i % 2 === 0 ? '#fff' : '#f9fafb' }}>
                {columns.map(col => (
                  <td key={col.key} style={{ padding: '8px 12px', textAlign: col.align || 'left', color: '#1e293b' }}>
                    {col.render ? col.render(row[col.key], row, i) : (row[col.key] ?? '-')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, fontSize: '0.82rem', color: '#6b7280' }}>
          <span>Showing {Math.min((page - 1) * pageSize + 1, sorted.length)}-{Math.min(page * pageSize, sorted.length)} of {sorted.length}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
              style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 6, padding: '4px 8px', cursor: page === 1 ? 'not-allowed' : 'pointer', opacity: page === 1 ? 0.4 : 1 }}>
              <ChevronLeft size={14} />
            </button>
            <span style={{ padding: '4px 8px', fontWeight: 600 }}>{page} / {totalPages}</span>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}
              style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 6, padding: '4px 8px', cursor: page === totalPages ? 'not-allowed' : 'pointer', opacity: page === totalPages ? 0.4 : 1 }}>
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};


const RankBadge = ({ rank }) => (
  <span style={{
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    width: 22, height: 22, borderRadius: '50%', fontSize: '0.72rem', fontWeight: 700,
    background: rank === 1 ? '#fbbf24' : rank === 2 ? '#94a3b8' : rank === 3 ? '#c2763a' : '#f1f5f9',
    color: rank <= 3 ? '#fff' : '#475569',
  }}>{rank}</span>
);


const PctBar = ({ value, total, color = '#0ea5e9' }) => {
  const p = total > 0 ? Math.min((value / total) * 100, 100) : 0;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ flex: 1, height: 6, background: '#e5e7eb', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ width: `${p}%`, height: '100%', background: color, borderRadius: 3 }} />
      </div>
      <span style={{ fontSize: '0.78rem', color: '#6b7280', minWidth: 38 }}>{p.toFixed(1)}%</span>
    </div>
  );
};


export const DataInsights = () => {
  const [filterOptions, setFilterOptions] = useState({ years: [], months: [], divisions: [], salespersons: [], brands: [] });
  const [filters, setFilters]   = useState({ year: '', month: '', division: '', salesperson: '', brand: '' });
  const [kpis, setKpis]         = useState({ totalAmount: 0, totalQty: 0, totalTransactions: 0, uniqueDocs: 0 });
  const [trend, setTrend]       = useState([]);
  const [byDivision, setByDiv]  = useState([]);
  const [byRep, setByRep]       = useState([]);
  const [byBrand, setByBrand]   = useState([]);
  const [topItems, setTopItems] = useState([]);
  const [loading, setLoading]   = useState(true);

  // per-section view toggle
  const [divView,  setDivView]  = useState('chart');
  const [repView,  setRepView]  = useState('chart');
  const [brandView, setBrandView] = useState('chart');
  const [itemView, setItemView] = useState('chart');

  const [tableFilters, setTableFilters] = useState({
    division: {},
    brand: {},
    item: {},
    rep: {},
  });

  const [selectedReports, setSelectedReports] = useState({
    kpis: true,
    trend: true,
    division: true,
    brand: true,
    item: true,
    rep: true,
  });

  useEffect(() => {
    fetchSalesFilterOptions(filters).then(opts => {
      setFilterOptions(opts);
      setFilters(prev => {
        const next = {
          ...prev,
          month:      prev.month      && !opts.months.includes(prev.month)           ? '' : prev.month,
          salesperson: prev.salesperson && !opts.salespersons.includes(prev.salesperson) ? '' : prev.salesperson,
          brand:      prev.brand      && !opts.brands.includes(prev.brand)           ? '' : prev.brand,
        };
        return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
      });
    });
  }, [filters]);

  const loadCharts = useCallback(() => {
    setLoading(true);
    Promise.all([
      fetchSalesKPIs(filters),
      fetchSalesTrend(filters),
      fetchSalesByDivision(filters),
      fetchSalesByRep(filters),
      fetchSalesByBrand(filters),
      fetchSalesTopItems(filters),
    ]).then(([k, t, div, rep, brand, items]) => {
      setKpis(k);
      setTrend(t);
      setByDiv(div);
      setByRep(rep);
      setByBrand(brand);
      setTopItems(items);
      setLoading(false);
    });
  }, [filters]);

  useEffect(() => { loadCharts(); }, [loadCharts]);

  const handleFilter  = (key, val) => setFilters(f => ({ ...f, [key]: val }));
  const clearFilters  = () => setFilters({ year: '', month: '', division: '', salesperson: '', brand: '' });
  const hasFilters    = Object.values(filters).some(Boolean);

  const avgMonthlySales = trend.length > 0 ? kpis.totalAmount / trend.length : 0;
  const topDiv  = byDivision[0]?.division || '-';
  const topBrand = byBrand[0]?.brand || '-';

  const kpiCards = [
    { label: 'Total Revenue',       value: fmtAED(kpis.totalAmount),    sub: `${fmtQty(kpis.uniqueDocs)} invoices`, color: '#0ea5e9' },
    { label: 'Total Qty Sold',      value: fmtQty(kpis.totalQty),       sub: `${fmtQty(kpis.totalTransactions)} line items`, color: '#14b8a6' },
    { label: 'Avg Monthly Revenue', value: fmtAED(avgMonthlySales),     sub: `over ${trend.length} months`,       color: '#8b5cf6' },
    { label: 'Top Division',        value: topDiv,                       sub: fmtAED(byDivision[0]?.amount || 0), color: '#f59e0b' },
    { label: 'Top Brand',           value: topBrand,                     sub: fmtAED(byBrand[0]?.amount || 0),    color: '#ef4444' },
    { label: 'Top Sales Rep',       value: byRep[0]?.salesperson || '-', sub: fmtAED(byRep[0]?.amount || 0),     color: '#10b981' },
  ];

  /* â”€â”€ column definitions â”€â”€ */
  const divCols = [
    { key: '_rank', label: '#', sortable: false, render: (_, __, i) => <RankBadge rank={i + 1} /> },
    { key: 'division',     label: 'Division',      searchKeys: true },
    { key: 'amount',       label: 'Revenue (AED)', align: 'right', render: v => fmtAED(v) },
    { key: 'qty',          label: 'Qty',           align: 'right', render: v => fmtQty(v) },
    { key: 'transactions', label: 'Transactions',  align: 'right', render: v => fmtQty(v) },
    { key: '_pct', label: '% Share', sortable: false, render: (_, row) => <PctBar value={row.amount} total={kpis.totalAmount} color={PALETTE[0]} /> },
  ];

  const repCols = [
    { key: '_rank', label: '#', sortable: false, render: (_, __, i) => <RankBadge rank={i + 1} /> },
    { key: 'salesperson',  label: 'Sales Rep',     searchKeys: true },
    { key: 'amount',       label: 'Revenue (AED)', align: 'right', render: v => fmtAED(v) },
    { key: 'qty',          label: 'Qty Sold',      align: 'right', render: v => fmtQty(v) },
    { key: 'transactions', label: 'Transactions',  align: 'right', render: v => fmtQty(v) },
    { key: '_pct', label: '% Share', sortable: false, render: (_, row) => <PctBar value={row.amount} total={kpis.totalAmount} color={PALETTE[3]} /> },
  ];

  const brandCols = [
    { key: '_rank', label: '#', sortable: false, render: (_, __, i) => <RankBadge rank={i + 1} /> },
    { key: 'brand',        label: 'Brand',         searchKeys: true },
    { key: 'amount',       label: 'Revenue (AED)', align: 'right', render: v => fmtAED(v) },
    { key: 'qty',          label: 'Qty',           align: 'right', render: v => fmtQty(v) },
    { key: 'transactions', label: 'Transactions',  align: 'right', render: v => fmtQty(v) },
    { key: '_pct', label: '% Share', sortable: false, render: (_, row) => <PctBar value={row.amount} total={kpis.totalAmount} color={PALETTE[4]} /> },
  ];

  const itemCols = [
    { key: '_rank', label: '#', sortable: false, render: (_, __, i) => <RankBadge rank={i + 1} /> },
    { key: 'label',  label: 'Item',          searchKeys: true },
    { key: 'amount', label: 'Revenue (AED)', align: 'right', render: v => fmtAED(v) },
    { key: 'qty',    label: 'Qty Sold',      align: 'right', render: v => fmtQty(v) },
    { key: '_pct',   label: '% Share', sortable: false, render: (_, row) => <PctBar value={row.amount} total={kpis.totalAmount} color={PALETTE[1]} /> },
  ];

  /* â”€â”€ helpers â”€â”€ */
  const addRank = rows => rows.map((r, i) => ({ ...r, _rank: i + 1, _pct: null }));

  const getSelectedRowsForExport = useCallback((rows, columns, filterKey) => {
    const ranked = addRank(rows);
    return applyColumnFilters(ranked, columns, tableFilters[filterKey]);
  }, [tableFilters]);

  const handleExport = () => {
    const workbook = XLSX.utils.book_new();
    const anyReportSelected = Object.values(selectedReports).some(Boolean);
    if (!anyReportSelected) {
      return;
    }

    if (selectedReports.kpis) {
      const kpiSheetRows = kpiCards.map((kpi) => ({
        Metric: kpi.label,
        Value: kpi.value,
        Detail: kpi.sub,
      }));
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(kpiSheetRows), 'KPI Summary');
    }

    if (selectedReports.trend) {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(
        trend.map((row) => ({ Month: row.month, RevenueAED: row.amount })),
      ), 'Monthly Trend');
    }

    if (selectedReports.division) {
      const rows = getSelectedRowsForExport(byDivision, divCols, 'division');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(
        rows.map((row, idx) => ({
          Rank: idx + 1,
          Division: row.division,
          RevenueAED: row.amount,
          Qty: row.qty,
          Transactions: row.transactions,
          Share: pct(row.amount, kpis.totalAmount),
        })),
      ), 'Sales by Division');
    }

    if (selectedReports.brand) {
      const rows = getSelectedRowsForExport(byBrand, brandCols, 'brand');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(
        rows.map((row, idx) => ({
          Rank: idx + 1,
          Brand: row.brand,
          RevenueAED: row.amount,
          Qty: row.qty,
          Transactions: row.transactions,
          Share: pct(row.amount, kpis.totalAmount),
        })),
      ), 'Sales by Brand');
    }

    if (selectedReports.item) {
      const rows = getSelectedRowsForExport(topItems, itemCols, 'item');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(
        rows.map((row, idx) => ({
          Rank: idx + 1,
          Item: row.label,
          RevenueAED: row.amount,
          Qty: row.qty,
          Share: pct(row.amount, kpis.totalAmount),
        })),
      ), 'Top Items');
    }

    if (selectedReports.rep) {
      const rows = getSelectedRowsForExport(byRep, repCols, 'rep');
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(
        rows.map((row, idx) => ({
          Rank: idx + 1,
          SalesRep: row.salesperson,
          RevenueAED: row.amount,
          Qty: row.qty,
          Transactions: row.transactions,
          Share: pct(row.amount, kpis.totalAmount),
        })),
      ), 'Top Sales Reps');
    }

    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const fileName = `data_insights_${stamp}.xlsx`;
    XLSX.writeFile(workbook, fileName);
    registerGeneratedReport({ name: fileName, source: 'Data Insights', format: 'XLSX' });
  };

  const toggleReport = (key) => {
    setSelectedReports((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="dashboard-container">
      <div className="dashboard-header">
        <h1 className="dashboard-title">Data Insights</h1>
        <p className="dashboard-subtitle">Live sales analytics TPC Inventory</p>
      </div>

      {/* â”€â”€ Filter Bar â”€â”€ */}
      <div className="widget-box" style={{ marginBottom: 20, padding: '14px 20px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          {[
            { key: 'year',        label: 'Year',     options: filterOptions.years },
            { key: 'month',       label: 'Month',    options: filterOptions.months },
            { key: 'division',    label: 'Division', options: filterOptions.divisions },
            { key: 'salesperson', label: 'Rep',      options: filterOptions.salespersons },
            { key: 'brand',       label: 'Brand',    options: filterOptions.brands },
          ].map(({ key, label, options }) => (
            <select key={key} className="filter-select" value={filters[key]} onChange={e => handleFilter(key, e.target.value)}>
              <option value="">All {label}s</option>
              {options.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          ))}
          {hasFilters && (
            <button className="btn-secondary" onClick={clearFilters}>Clear Filters</button>
          )}
        </div>
      </div>

      <div className="widget-box" style={{ marginBottom: 20, padding: '14px 20px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {[
              ['kpis', 'KPI Summary'],
              ['trend', 'Monthly Trend'],
              ['division', 'Sales by Division'],
              ['brand', 'Sales by Brand'],
              ['item', 'Top Items'],
              ['rep', 'Top Reps'],
            ].map(([key, label]) => (
              <label key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.84rem', color: '#334155' }}>
                <input
                  type="checkbox"
                  checked={selectedReports[key]}
                  onChange={() => toggleReport(key)}
                />
                {label}
              </label>
            ))}
          </div>
          <button
            className="btn-secondary"
            onClick={handleExport}
            disabled={!Object.values(selectedReports).some(Boolean)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
          >
            <Download size={15} />
            Export Selected (.xlsx)
          </button>
        </div>
      </div>

     
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16, marginBottom: 24 }}>
        {kpiCards.map((k, i) => (
          <div key={i} className="widget-box" style={{ padding: 18 }}>
            <p style={{ color: '#6b7280', fontSize: '0.78rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 6 }}>{k.label}</p>
            <p style={{ fontSize: '1.2rem', fontWeight: 700, color: k.color, lineHeight: 1.2, wordBreak: 'break-word' }}>{k.value}</p>
            <p style={{ color: '#9ca3af', fontSize: '0.78rem', marginTop: 4 }}>{k.sub}</p>
          </div>
        ))}
      </div>

      {loading ? (
        <div style={{ textAlign: 'center', padding: 60, color: '#9ca3af' }}>Loading chartsâ€¦</div>
      ) : (
        <>
          <div className="widget-box" style={{ marginBottom: 24 }}>
            <h3 className="widget-header">Monthly Sales Trend</h3>
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trend} margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor="#0ea5e9" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fontSize: 11 }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 11 }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <Tooltip content={<CustomTooltip />} />
                  <Area type="monotone" dataKey="amount" name="Revenue" stroke="#0ea5e9" strokeWidth={2} fill="url(#trendGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, marginBottom: 24 }}>
            {/* Sales by Division */}
            <div className="widget-box">
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
                <h3 className="widget-header" style={{ margin: 0 }}>Sales by Division</h3>
                <ViewToggle view={divView} setView={setDivView} />
              </div>
              {divView === 'chart' ? (
                <div style={{ height: 320 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={byDivision} layout="vertical" margin={{ top: 4, right: 20, left: 4, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                      <XAxis type="number" axisLine={false} tickLine={false} tick={{ fontSize: 10 }} tickFormatter={v => `${(v/1000).toFixed(0)}k`} />
                      <YAxis type="category" dataKey="division" axisLine={false} tickLine={false} tick={{ fontSize: 10 }} width={110} />
                      <Tooltip formatter={v => fmtAED(v)} />
                      <Bar dataKey="amount" name="Revenue" radius={[0, 4, 4, 0]}>
                        {byDivision.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <SortableTable
                  columns={divCols}
                  data={addRank(byDivision)}
                  searchKeys={['division']}
                  pageSize={8}
                  columnFilters={tableFilters.division}
                  onColumnFiltersChange={(next) => setTableFilters((prev) => ({ ...prev, division: next }))}
                />
              )}
            </div>

            {/* Sales by Brand */}
            <div className="widget-box">
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
                <h3 className="widget-header" style={{ margin: 0 }}>Sales by Brand</h3>
                <ViewToggle view={brandView} setView={setBrandView} />
              </div>
              {brandView === 'chart' ? (
                <div style={{ height: 320 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={byBrand} dataKey="amount" nameKey="brand" cx="50%" cy="50%" outerRadius={100} innerRadius={48} paddingAngle={3}>
                        {byBrand.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                      </Pie>
                      <Tooltip formatter={v => fmtAED(v)} />
                      <Legend iconType="circle" iconSize={9} wrapperStyle={{ fontSize: '0.78rem' }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <SortableTable
                  columns={brandCols}
                  data={addRank(byBrand)}
                  searchKeys={['brand']}
                  pageSize={8}
                  columnFilters={tableFilters.brand}
                  onColumnFiltersChange={(next) => setTableFilters((prev) => ({ ...prev, brand: next }))}
                />
              )}
            </div>
          </div>

          {/*  Top Items + Top Reps (side by side) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
            {/* Top 10 Items */}
            <div className="widget-box">
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
                <h3 className="widget-header" style={{ margin: 0 }}>Top 10 Items by Revenue</h3>
                <ViewToggle view={itemView} setView={setItemView} />
              </div>
              {itemView === 'chart' ? (
                <div style={{ height: 340 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={topItems} layout="vertical" margin={{ top: 4, right: 20, left: 4, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                      <XAxis type="number" axisLine={false} tickLine={false} tick={{ fontSize: 10 }} tickFormatter={v => `${(v/1000).toFixed(0)}k`} />
                      <YAxis type="category" dataKey="label" axisLine={false} tickLine={false} tick={{ fontSize: 10 }} width={130} />
                      <Tooltip formatter={v => fmtAED(v)} />
                      <Bar dataKey="amount" name="Revenue" radius={[0, 4, 4, 0]}>
                        {topItems.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <SortableTable
                  columns={itemCols}
                  data={addRank(topItems)}
                  searchKeys={['label', 'item']}
                  pageSize={10}
                  columnFilters={tableFilters.item}
                  onColumnFiltersChange={(next) => setTableFilters((prev) => ({ ...prev, item: next }))}
                />
              )}
            </div>

            {/* Top 10 Sales Reps */}
            <div className="widget-box">
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
                <h3 className="widget-header" style={{ margin: 0 }}>Top 10 Sales Reps</h3>
                <ViewToggle view={repView} setView={setRepView} />
              </div>
              {repView === 'chart' ? (
                <div style={{ height: 340 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={byRep} layout="vertical" margin={{ top: 4, right: 20, left: 4, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                      <XAxis type="number" axisLine={false} tickLine={false} tick={{ fontSize: 10 }} tickFormatter={v => `${(v/1000).toFixed(0)}k`} />
                      <YAxis type="category" dataKey="salesperson" axisLine={false} tickLine={false} tick={{ fontSize: 10 }} width={130} />
                      <Tooltip formatter={v => fmtAED(v)} />
                      <Bar dataKey="amount" name="Revenue" radius={[0, 4, 4, 0]}>
                        {byRep.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <SortableTable
                  columns={repCols}
                  data={addRank(byRep)}
                  searchKeys={['salesperson']}
                  pageSize={10}
                  columnFilters={tableFilters.rep}
                  onColumnFiltersChange={(next) => setTableFilters((prev) => ({ ...prev, rep: next }))}
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

