import React, { useState, useEffect } from 'react';
import { Search, Edit, Trash2, RefreshCw, FileDown, Plus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { fetchInventory, deleteInventoryItem, fetchInventoryExportBySubsidiary, fetchSubsidiaries } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import './Inventory.css';


const formatCurrency = (val) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'AED' }).format(parseFloat(val) || 0);

const Inventory = () => {
  const navigate = useNavigate();
  const { hasFeature } = useAuth();
  const [items, setItems] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalRecords, setTotalRecords] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [subsidiaries, setSubsidiaries] = useState([]);
  const [selectedSubsidiary, setSelectedSubsidiary] = useState('');
  const [exportingSubsidiary, setExportingSubsidiary] = useState(false);
  const [error, setError] = useState('');

  const canAdd = hasFeature('inventory.add');
  const canEdit = hasFeature('inventory.edit');
  const canDelete = hasFeature('inventory.delete');
  const canExport = hasFeature('inventory.export');

  const loadData = React.useCallback(async (currentPage = 1, searchQuery = '', limit = pageSize, subsidiary = '') => {
    setLoading(true);
    setError('');
    try {
      const response = await fetchInventory(currentPage, limit, searchQuery, subsidiary);
      setItems(response.data);
      setTotalPages(response.totalPages);
      setTotalRecords(response.total);
    } catch (e) {
      setError(e.message || 'Failed to load inventory');
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [pageSize]);

  useEffect(() => {
    const delayDebounceFn = setTimeout(() => {
      loadData(page, searchTerm, pageSize, selectedSubsidiary);
    }, 300);

    return () => clearTimeout(delayDebounceFn);
  }, [page, searchTerm, pageSize, selectedSubsidiary, loadData]);

  useEffect(() => {
    fetchSubsidiaries().then(setSubsidiaries).catch(() => setSubsidiaries([]));
  }, []);

  const handleExport = () => {
    if (items.length === 0) return;
    const headers = ['Inventory #','Item','Display Name','Location','Agency/Brand','Category','Segment','Status','On Hand','Avg Cost','Total Cost','Units Type','Stock Unit','Subsidiary','Bus. Div.','Bus. Div. (No Hier)'];
    const keys = ['inventory_number','item','display_name','location','agency_brand','product_category','product_segment','status','sum_on_hand','avg_cost','total_cost','primary_units_type','primary_stock_unit','subsidiary','business_division','business_division_no_hierarchy'];
    const csv = [
      headers.join(','),
      ...items.map(row => keys.map(k => `"${String(row[k] ?? '').replace(/"/g, '""')}"`).join(','))
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inventory_page${page}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportBySubsidiary = async () => {
    if (!selectedSubsidiary) return;
    setExportingSubsidiary(true);
    const result = await fetchInventoryExportBySubsidiary(selectedSubsidiary);
    const rows = result.data || [];
    if (rows.length === 0) {
      alert(`No records found for subsidiary: ${selectedSubsidiary}`);
      setExportingSubsidiary(false);
      return;
    }
    const headers = ['Inventory #','Item','Display Name','Location','Agency/Brand','Category','Segment','Status','On Hand','Avg Cost','Total Cost','Units Type','Stock Unit','Subsidiary','Bus. Div.','Bus. Div. (No Hier)'];
    const keys = ['inventory_number','item','display_name','location','agency_brand','product_category','product_segment','status','sum_on_hand','avg_cost','total_cost','primary_units_type','primary_stock_unit','subsidiary','business_division','business_division_no_hierarchy'];
    const csv = [
      headers.join(','),
      ...rows.map(row => keys.map(k => `"${String(row[k] ?? '').replace(/"/g, '""')}"`).join(','))
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inventory_${selectedSubsidiary.replace(/[^a-z0-9]/gi, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setExportingSubsidiary(false);
  };

  const filteredItems = items;

  const handleDelete = async (itemNo) => {
    setError('');
    try {
      await deleteInventoryItem(itemNo);
      setItems(items.filter(item => item.item !== itemNo));
    } catch (e) {
      setError(e.message || 'Failed to delete item');
    }
  };

  return (
    <div className="inventory-container">
      <div className="inventory-header">
        <div>
          <h1 className="inventory-title">Live Inventory Dashboard</h1>
          <p className="inventory-subtitle">Comprehensive view of all 16 data columns across your supply chain</p>
        </div>
        {canAdd && (
          <button className="primary-btn" onClick={() => navigate('/add/inventory')}>
            <Plus size={18} />
            <span>Add Record</span>
          </button>
        )}
        <button className="secondary-btn" onClick={() => loadData(page, searchTerm, pageSize, selectedSubsidiary)} style={{ marginLeft: '12px' }}>
          <RefreshCw size={18} className={loading ? 'spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {error && <p style={{ color: '#dc2626', marginBottom: 12 }}>{error}</p>}

      <div className="inventory-card">
        <div className="inventory-actions" style={{display:'flex', justifyContent:'space-between', alignItems:'center', flexWrap:'wrap', gap:'16px'}}>
          <div style={{display:'flex', alignItems:'center', gap:'8px', color:'var(--text-muted)', fontSize:'0.9rem'}}>
            <span>Show</span>
            <select
              style={{padding:'6px 12px', borderRadius:'6px', border:'1px solid var(--border-color)', outline:'none', background:'#fff', color:'#4f46e5', fontWeight:'500'}}
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
            <span>entries</span>
          </div>

          <div style={{display:'flex', alignItems:'center', gap:'12px'}}>
            <div className="search-bar" style={{margin:0}}>
              <Search size={18} className="search-icon" />
              <input
                type="text"
                placeholder="Search inventory..."
                value={searchTerm}
                onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
              />
            </div>
            <button
              className="primary-btn"
              onClick={handleExport}
              disabled={items.length === 0 || !canExport}
              style={{backgroundColor:'#6366f1', display:'flex', alignItems:'center', gap:'8px', padding:'8px 16px', borderRadius:'6px', border:'none', color:'#fff', cursor:'pointer', fontWeight:'500', opacity: items.length === 0 ? 0.5 : 1}}
            >
              <FileDown size={16} />
              Export Page
            </button>
            <select
              value={selectedSubsidiary}
              onChange={e => { setSelectedSubsidiary(e.target.value); setPage(1); }}
              style={{padding:'8px 12px', borderRadius:'6px', border:'1px solid var(--border-color)', outline:'none', background:'#fff', color:'#374151', fontWeight:'500', cursor:'pointer'}}
            >
              <option value="">Select Subsidiary...</option>
              {subsidiaries.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <button
              className="primary-btn"
              onClick={handleExportBySubsidiary}
              disabled={!selectedSubsidiary || exportingSubsidiary || !canExport}
              style={{backgroundColor:'#059669', display:'flex', alignItems:'center', gap:'8px', padding:'8px 16px', borderRadius:'6px', border:'none', color:'#fff', cursor:'pointer', fontWeight:'500', opacity: (!selectedSubsidiary || exportingSubsidiary) ? 0.5 : 1}}
            >
              <FileDown size={16} />
              {exportingSubsidiary ? 'Exporting...' : 'Export Subsidiary'}
            </button>
          </div>
        </div>

        <div className="table-responsive">
          <table className="inventory-table">
            <thead>
              <tr>
                <th>Inventory #</th>
                <th>Item</th>
                <th>Display Name</th>
                <th>Location</th>
                <th>Agency / Brand</th>
                <th>Category</th>
                <th>Segment</th>
                <th>Status</th>
                <th>On Hand (Sum)</th>
                <th>Avg Cost</th>
                <th>Total Cost</th>
                <th>Units Type</th>
                <th>Stock Unit</th>
                <th>Subsidiary</th>
                <th>Bus. Div.</th>
                <th>Bus. Div. (No Hier)</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="17" className="text-center py-8">Loading real-time data from Postgres...</td>
                </tr>
              ) : filteredItems.length > 0 ? (
                filteredItems.map(item => (
                  <tr key={item.item || item.id}>
                    <td><span className="badge">{item.inventory_number}</span></td>
                    <td className="font-medium">{item.item}</td>
                    <td>{item.display_name}</td>
                    <td>{item.location}</td>
                    <td>{item.agency_brand}</td>
                    <td>{item.product_category}</td>
                    <td>{item.product_segment}</td>
                    <td>
                      <span className={`badge status-${(item.status || 'unknown').toLowerCase()}`}>
                        {item.status || '—'}
                      </span>
                    </td>
                    <td>
                      <span className={`qty ${(parseFloat(item.sum_on_hand) || 0) < 100 ? 'low' : ''}`}>
                        {(parseFloat(item.sum_on_hand) || 0).toLocaleString()}
                      </span>
                    </td>
                    <td>{formatCurrency(item.avg_cost)}</td>
                    <td className="font-medium">{formatCurrency(item.total_cost)}</td>
                    <td>{item.primary_units_type}</td>
                    <td>{item.primary_stock_unit}</td>
                    <td>{item.subsidiary}</td>
                    <td>{item.business_division}</td>
                    <td>{item.business_division_no_hierarchy}</td>
                    <td>
                      <div className="action-btns">
                        {canEdit && <button className="action-btn edit" onClick={() => alert('Editing ' + item.display_name)}><Edit size={16} /></button>}
                        {canDelete && <button className="action-btn delete" onClick={() => handleDelete(item.item)}><Trash2 size={16} /></button>}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="17" className="text-center py-8">No inventory records match your search.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderTop: '1px solid var(--border-color)' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Showing {totalRecords > 0 ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, totalRecords)} of {totalRecords} entries
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              className="secondary-btn"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span style={{ padding: '8px 12px', fontWeight: '500' }}>Page {page} of {totalPages}</span>
            <button
              className="secondary-btn"
              disabled={page >= totalPages}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        </div>

      </div>

    </div>
  );
};

export default Inventory;
