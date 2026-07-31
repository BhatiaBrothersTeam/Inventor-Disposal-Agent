import React, { useState } from 'react';
import { Search, Plus, Edit, Trash2, FileDown } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import './Inventory.css';

const GenericListView = ({ title, subtitle, initialData, columns, addPath, moduleName }) => {
  const navigate = useNavigate();
  const { hasFeature } = useAuth();
  const [items, setItems] = useState(initialData);

  React.useEffect(() => {
    setItems(initialData);
  }, [initialData]);
  const [searchTerm, setSearchTerm] = useState('');

  const filteredItems = items.filter(item => 
    Object.values(item).some(val => 
      String(val).toLowerCase().includes(searchTerm.toLowerCase())
    )
  );

  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);

  const canAdd = moduleName ? hasFeature(`${moduleName}.add`) : true;
  const canEdit = moduleName ? hasFeature(`${moduleName}.edit`) : true;
  const canDelete = moduleName ? hasFeature(`${moduleName}.delete`) : true;
  const canExport = moduleName ? hasFeature(`${moduleName}.export`) : true;

  // Reset to page 1 on search
  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm]);

  const totalPages = Math.ceil(filteredItems.length / pageSize);
  const paginatedItems = filteredItems.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const handleDelete = (id) => {
    setItems(items.filter(item => item.id !== id));
  };

  const handleExport = () => {
    if (items.length === 0) return;
    const dataColumns = columns.filter(c => c.key !== 'actions');
    const csv = [
      dataColumns.map(c => c.label).join(','),
      ...filteredItems.map(row =>
        dataColumns.map(c => `"${String(row[c.key] ?? '').replace(/"/g, '""')}"`).join(',')
      )
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.toLowerCase().replace(/\s+/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="inventory-container">
      <div className="inventory-header">
        <div>
          <h1 className="inventory-title">{title}</h1>
          <p className="inventory-subtitle">{subtitle}</p>
        </div>
        {canAdd && (
          <button className="primary-btn" onClick={() => addPath && navigate(addPath)}>
            <Plus size={18} />
            <span>Add New</span>
          </button>
        )}
      </div>

      <div className="inventory-card">
        <div className="inventory-actions" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px'}}>
          <div style={{display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap'}}>
            <div style={{display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)', fontSize: '0.9rem'}}>
              <span>Show</span>
              <select 
                style={{padding: '6px 12px', borderRadius: '6px', border: '1px solid var(--border-color)', outline: 'none', background: '#fff', color: '#4f46e5', fontWeight: '500'}}
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <span>entries</span>
            </div>
          </div>
          
          <div style={{display: 'flex', alignItems: 'center', gap: '12px'}}>
            <div className="search-bar" style={{margin: 0}}>
              <Search size={18} className="search-icon" />
              <input 
                type="text" 
                placeholder={`Search ${title.toLowerCase()}...`}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <button
              className="primary-btn"
              onClick={handleExport}
              disabled={items.length === 0 || !canExport}
              style={{backgroundColor: '#6366f1', display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 16px', borderRadius: '6px', border: 'none', color: '#fff', cursor: 'pointer', fontWeight: '500', opacity: items.length === 0 ? 0.5 : 1}}
            >
              <FileDown size={16} />
              Export
            </button>
          </div>
        </div>

        <div className="table-responsive">
          <table className="inventory-table">
            <thead>
              <tr>
                {columns.map(col => (
                  <th key={col.key}>{col.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paginatedItems.length > 0 ? (
                paginatedItems.map((item, index) => (
                  <tr key={item.id ?? `${currentPage}-${index}`}>
                    {columns.map(col => {
                      if (col.key === 'actions') {
                        return (
                          <td key={col.key}>
                            <div className="action-btns">
                              {canEdit && <button className="action-btn edit"><Edit size={16} /></button>}
                              {canDelete && <button className="action-btn delete" onClick={() => handleDelete(item.id)}><Trash2 size={16} /></button>}
                            </div>
                          </td>
                        );
                      }
                      return (
                        <td key={col.key}>
                          {col.render ? col.render(item[col.key], item) : item[col.key]}
                        </td>
                      );
                    })}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={columns.length} className="text-center py-8">No records found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderTop: '1px solid var(--border-color)' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Showing {filteredItems.length > 0 ? (currentPage - 1) * pageSize + 1 : 0} to {Math.min(currentPage * pageSize, filteredItems.length)} of {filteredItems.length} entries
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              className="secondary-btn"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage(currentPage - 1)}
            >
              Previous
            </button>
            <span style={{ padding: '8px 12px', fontWeight: '500' }}>Page {currentPage} of {totalPages || 1}</span>
            <button
              className="secondary-btn"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage(currentPage + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </div>

    </div>
  );
};

export default GenericListView;
