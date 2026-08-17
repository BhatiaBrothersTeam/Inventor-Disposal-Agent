import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import GenericListView from './GenericListView';
import { fetchSuppliers, fetchCustomers, fetchLeads, uploadLeads, fetchSales, fetchSalesKPIs, fetchSalesFilterOptions } from '../../services/api';
import './ExtraPages.css';
import { getGeneratedReports, removeGeneratedReport, reportsUpdatedEvent } from '../../utils/reportRegistry';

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
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState({
    company_name: '',
    city: '',
    country: '',
    sector_industry: '',
    product_category: '',
    business_type: '',
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [total, setTotal] = useState(0);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadError, setUploadError] = useState('');
  const fileInputRef = useRef(null);

  const LEAD_COLS = [
    { key: 'lead_id', label: 'Lead ID', render: (v) => <span className="badge">#{v}</span> },
    { key: 'company_name', label: 'Company Name', render: (v) => <span className="font-medium">{v || '—'}</span> },
    { key: 'contact_person', label: 'Contact Person' },
    { key: 'email', label: 'Email' },
    { key: 'email_alternate', label: 'Alt Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'phone_alternate', label: 'Alt Phone' },
    { key: 'whatsapp', label: 'WhatsApp' },
    { key: 'website', label: 'Website' },
    { key: 'linkedin_url', label: 'LinkedIn' },
    { key: 'city', label: 'City' },
    { key: 'country', label: 'Country' },
    { key: 'sector_industry', label: 'Industry' },
    { key: 'product_category', label: 'Product Category' },
    { key: 'product_fit_use_case', label: 'Use Case' },
    { key: 'business_type', label: 'Business Type' },
  ];

  const pageCount = useMemo(() => Math.max(1, Math.ceil(total / pageSize)), [total, pageSize]);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetchLeads(page, pageSize, search, filters);
      const nextRows = (response?.data || []).map((row) => ({
        ...row,
        id: row.id ?? row.lead_id,
      }));
      setData(nextRows);
      setTotal(response?.total || 0);
    } catch (err) {
      setError(err.message || 'Failed to load leads');
      setData([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [filters, page, pageSize, search]);
  
  useEffect(() => {
    loadLeads();
  }, [loadLeads]);

  useEffect(() => {
    setPage(1);
  }, [search, filters, pageSize]);

  const handleFilterChange = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const resetFilters = () => {
    setSearch('');
    setFilters({
      company_name: '',
      city: '',
      country: '',
      sector_industry: '',
      product_category: '',
      business_type: '',
    });
  };

  const normalizeHeader = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

  const mapImportedRows = (rows) => rows.map((row) => {
    const normalized = Object.fromEntries(
      Object.entries(row).map(([key, value]) => [normalizeHeader(key), value]),
    );
    return {
      lead_id: normalized.lead_id,
      company_name: normalized.company_name,
      contact_person: normalized.contact_person,
      email: normalized.email,
      email_alternate: normalized.email_alternate,
      phone: normalized.phone,
      phone_alternate: normalized.phone_alternate,
      whatsapp: normalized.whatsapp,
      website: normalized.website,
      linkedin_url: normalized.linkedin_url,
      city: normalized.city,
      country: normalized.country,
      sector_industry: normalized.sector_industry,
      product_category: normalized.product_category,
      product_fit_use_case: normalized.product_fit_use_case,
      business_type: normalized.business_type,
    };
  });

  const parseUploadFile = async (file) => {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.SheetNames[0];
    if (!firstSheet) return [];
    const worksheet = workbook.Sheets[firstSheet];
    const rows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
    return mapImportedRows(rows);
  };

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setUploadBusy(true);
    setUploadError('');
    setUploadSummary(null);

    try {
      const importedRows = await parseUploadFile(file);
      if (!importedRows.length) {
        throw new Error('The uploaded file did not contain any rows.');
      }
      const response = await uploadLeads(importedRows);
      if (response?.error) {
        throw new Error(response.error);
      }
      setUploadSummary(response?.summary || null);
      await loadLeads();
    } catch (err) {
      setUploadError(err.message || 'Upload failed');
    } finally {
      setUploadBusy(false);
    }
  };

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
    <div className="dashboard-container">
      <div className="dashboard-header">
        <div>
          <h1 className="dashboard-title">Leads Management</h1>
          <p className="dashboard-subtitle">Live leads from tpc_leads with search, filters, pagination, and bulk upload</p>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button className="btn-secondary" onClick={resetFilters} disabled={loading}>
            Reset Filters
          </button>
          <button className="primary-btn" onClick={handleUploadClick} disabled={uploadBusy}>
            {uploadBusy ? 'Uploading…' : 'Upload Leads'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={handleFileSelected}
            style={{ display: 'none' }}
          />
        </div>
      </div>

      <div className="widget-box" style={{ marginBottom: 20, padding: '16px 20px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          <input className="search-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search leads..." />
          <input className="search-input" value={filters.company_name} onChange={(e) => handleFilterChange('company_name', e.target.value)} placeholder="Company name" />
          <input className="search-input" value={filters.city} onChange={(e) => handleFilterChange('city', e.target.value)} placeholder="City" />
          <input className="search-input" value={filters.country} onChange={(e) => handleFilterChange('country', e.target.value)} placeholder="Country" />
          <input className="search-input" value={filters.sector_industry} onChange={(e) => handleFilterChange('sector_industry', e.target.value)} placeholder="Industry" />
          <input className="search-input" value={filters.product_category} onChange={(e) => handleFilterChange('product_category', e.target.value)} placeholder="Product category" />
          <input className="search-input" value={filters.business_type} onChange={(e) => handleFilterChange('business_type', e.target.value)} placeholder="Business type" />
          <select className="filter-select" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
            <option value={10}>10 rows</option>
            <option value={25}>25 rows</option>
            <option value={50}>50 rows</option>
            <option value={100}>100 rows</option>
          </select>
        </div>
      </div>

      {uploadSummary && (
        <div className="widget-box" style={{ marginBottom: 20, padding: '16px 20px', borderLeft: '4px solid #16a34a' }}>
          <h3 className="widget-header" style={{ marginTop: 0 }}>Upload Summary</h3>
          <div className="stats-grid" style={{ marginTop: 12 }}>
            <div><strong>{uploadSummary.total_records ?? 0}</strong><div>Total Records</div></div>
            <div><strong>{uploadSummary.new_leads_added ?? 0}</strong><div>New Leads Added</div></div>
            <div><strong>{uploadSummary.duplicates_skipped ?? 0}</strong><div>Duplicates Skipped</div></div>
            <div><strong>{uploadSummary.failed_records ?? 0}</strong><div>Failed Records</div></div>
          </div>
        </div>
      )}

      {uploadError && (
        <div className="widget-box" style={{ marginBottom: 20, padding: '12px 16px', borderLeft: '4px solid #ef4444', color: '#991b1b' }}>
          {uploadError}
        </div>
      )}

      <div className="widget-box" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table" style={{ minWidth: '1400px' }}>
            <thead>
              <tr>
                {LEAD_COLS.map((column) => (
                  <th key={column.key}>{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.length === 0 ? (
                <tr>
                  <td colSpan={LEAD_COLS.length} style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                    No leads found.
                  </td>
                </tr>
              ) : data.map((row, index) => (
                <tr key={row.id ?? row.lead_id ?? index}>
                  {LEAD_COLS.map((column) => (
                    <td key={column.key}>
                      {column.render ? column.render(row[column.key], row) : (row[column.key] || '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 20px', borderTop: '1px solid var(--border)' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
            Showing {total === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total.toLocaleString()} leads
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-secondary" style={{ padding: '6px 14px' }} disabled={page <= 1} onClick={() => setPage((prev) => prev - 1)}>Prev</button>
            <span style={{ padding: '6px 12px', color: 'var(--text-main)', fontSize: '0.875rem' }}>Page {pageCount ? page : 1} / {pageCount}</span>
            <button className="btn-secondary" style={{ padding: '6px 14px' }} disabled={page >= pageCount} onClick={() => setPage((prev) => prev + 1)}>Next</button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const Reports = () => {
  const [reports, setReports] = useState(getGeneratedReports);
  const [searchTerm, setSearchTerm] = useState('');
  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    const refresh = () => setReports(getGeneratedReports());
    window.addEventListener(reportsUpdatedEvent, refresh);
    return () => window.removeEventListener(reportsUpdatedEvent, refresh);
  }, []);

  const filteredReports = useMemo(() => reports.filter((report) =>
    [report.name, report.source, report.format, report.size].join(' ').toLowerCase().includes(searchTerm.toLowerCase())
  ), [reports, searchTerm]);
  const totalPages = Math.ceil(filteredReports.length / pageSize);
  const visibleReports = filteredReports.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => setCurrentPage(1), [searchTerm, pageSize]);

  return (
    <div className="inventory-container">
      <div className="inventory-header">
        <div><h1 className="inventory-title">System Reports</h1><p className="inventory-subtitle">Generated reports and exports from every AI agent</p></div>
      </div>
      <div className="inventory-card">
        <div className="inventory-actions" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-muted)', fontSize: '0.9rem' }}><span>Show</span><select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select><span>entries</span></div>
          <div className="search-bar" style={{ margin: 0 }}><input placeholder="Search system reports..." value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} /></div>
        </div>
        <div className="table-responsive"><table className="inventory-table"><thead><tr><th>Report Name</th><th>Source</th><th>Generation Date</th><th>Format</th><th>File Size</th><th>Actions</th></tr></thead><tbody>{visibleReports.length > 0 ? visibleReports.map((report) => <tr key={report.id}><td><span className="font-medium">{report.name}</span></td><td>{report.source}</td><td>{new Date(report.generatedAt).toLocaleString()}</td><td><span className="badge">{report.format}</span></td><td>{report.size}</td><td><button className="report-remove-btn" onClick={() => removeGeneratedReport(report.id)} title="Remove report from this index">Remove</button></td></tr>) : <tr><td colSpan="6" className="text-center py-8">No generated reports found. Export a report from an AI agent to see it here.</td></tr>}</tbody></table></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderTop: '1px solid var(--border-color)' }}><span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>Showing {filteredReports.length ? (currentPage - 1) * pageSize + 1 : 0} to {Math.min(currentPage * pageSize, filteredReports.length)} of {filteredReports.length} entries</span><div style={{ display: 'flex', gap: 8 }}><button className="secondary-btn" disabled={currentPage <= 1} onClick={() => setCurrentPage((page) => page - 1)}>Previous</button><span style={{ padding: '8px 12px' }}>Page {currentPage} of {totalPages || 1}</span><button className="secondary-btn" disabled={currentPage >= totalPages} onClick={() => setCurrentPage((page) => page + 1)}>Next</button></div></div>
      </div>
    </div>
  );
};
