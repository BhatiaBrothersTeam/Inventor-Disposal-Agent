import React, { useState, useEffect, useRef } from 'react';
import { Search as SearchIcon, Package, Users, FileText } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import './ExtraPages.css';

const GLOBAL_DATA = [
  { id: 'i1', type: 'Inventory', label: 'MacBook Pro L9', sub: 'SKU1029', path: '/inventory', icon: Package },
  { id: 'i2', type: 'Inventory', label: 'Ergonomic Chair', sub: 'SKU9920', path: '/inventory', icon: Package },
  { id: 'c1', type: 'Customer', label: 'Acme Corp', sub: 'Enterprise', path: '/customers', icon: Users },
  { id: 'c2', type: 'Customer', label: 'Globex Inc', sub: 'Wholesale', path: '/customers', icon: Users },
  { id: 'o1', type: 'Order', label: '#INV-001', sub: 'Acme Corp ($1,299)', path: '/sales', icon: FileText },
  { id: 'o2', type: 'Lead', label: '#LEAD-882', sub: 'TechSource ($12,400)', path: '/leads', icon: FileText },
];

export const SearchPage = () => {
  const [query, setQuery] = useState('');
  const navigate = useNavigate();
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = GLOBAL_DATA.filter(item => 
    item.label.toLowerCase().includes(query.toLowerCase()) || 
    item.sub.toLowerCase().includes(query.toLowerCase()) ||
    item.type.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="dashboard-container">
      <div className="dashboard-header">
        <h1 className="dashboard-title">Global Search</h1>
        <p className="dashboard-subtitle">Search across all products, customers, and orders</p>
      </div>

      <div className="global-search-container">
        <div className="search-input-wrapper">
          <SearchIcon size={24} className="input-icon" />
          <input 
            ref={inputRef}
            type="text" 
            placeholder="Type anything to search..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="huge-search-input"
          />
        </div>

        <div className="search-results widget-box">
          {query === '' ? (
            <div className="empty-state">Start typing to see results...</div>
          ) : results.length === 0 ? (
            <div className="empty-state">No results found for "{query}"</div>
          ) : (
            <div className="result-list">
              {results.map(item => {
                const Icon = item.icon;
                return (
                  <div key={item.id} className="result-item" onClick={() => navigate(item.path)}>
                    <div className="result-icon-bg">
                      <Icon size={20} />
                    </div>
                    <div className="result-info">
                      <span className="result-type">{item.type}</span>
                      <h4 className="result-label">{item.label}</h4>
                      <p className="result-sub">{item.sub}</p>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
