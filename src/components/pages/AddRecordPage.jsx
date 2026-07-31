import React, { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Save } from 'lucide-react';
import { addInventoryItem, addSupplier, addCustomer } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import './Inventory.css';

const MODULE_CONFIG = {
  inventory: {
    addPermission: 'inventory.add',
    title: 'Add Inventory Item',
    subtitle: 'Fill in the details to add a new item to your inventory',
    backPath: '/inventory',
    apiFn: addInventoryItem,
    fields: [
      { name: 'inventory_number', label: 'Inventory Number', type: 'text', required: true },
      { name: 'item', label: 'Item Code', type: 'text', required: true },
      { name: 'display_name', label: 'Display Name', type: 'text', required: true },
      { name: 'location', label: 'Location', type: 'text', required: true },
      { name: 'agency_brand', label: 'Agency / Brand', type: 'text' },
      { name: 'product_category', label: 'Product Category', type: 'text' },
      { name: 'product_segment', label: 'Product Segment', type: 'text' },
      { name: 'status', label: 'Status', type: 'select', required: true, options: ['Active', 'Inactive', 'Discontinued'] },
      { name: 'sum_on_hand', label: 'Sum On Hand', type: 'number' },
      { name: 'avg_cost', label: 'Average Cost (AED)', type: 'number' },
      { name: 'total_cost', label: 'Total Cost (AED)', type: 'number' },
      { name: 'primary_units_type', label: 'Primary Units Type', type: 'text' },
      { name: 'primary_stock_unit', label: 'Primary Stock Unit', type: 'text' },
      { name: 'subsidiary', label: 'Subsidiary', type: 'text' },
      { name: 'business_division', label: 'Business Division', type: 'text' },
      { name: 'business_division_no_hierarchy', label: 'Business Division (No Hierarchy)', type: 'text' },
    ],
  },
  suppliers: {
    addPermission: 'suppliers.add',
    title: 'Add New Supplier',
    subtitle: 'Register a new supply chain partner',
    backPath: '/suppliers',
    apiFn: addSupplier,
    fields: [
      { name: 'supplier_name', label: 'Supplier Name', type: 'text', required: true },
      { name: 'supplier_email', label: 'Email Address', type: 'email', required: true },
      { name: 'supplier_phone', label: 'Phone Number', type: 'text' },
      { name: 'old_erp_code', label: 'ERP Code', type: 'text' },
    ],
  },
  customers: {
    addPermission: 'customers.add',
    title: 'Add New Customer',
    subtitle: 'Register a new customer to the directory',
    backPath: '/customers',
    apiFn: addCustomer,
    fields: [
      { name: 'name', label: 'Company Name', type: 'text', required: true },
      { name: 'outlet_classification', label: 'Outlet Classification', type: 'text' },
      { name: 'email', label: 'Contact Email', type: 'email', required: true },
      { name: 'phone', label: 'Phone Number', type: 'text' },
      { name: 'primary_contact', label: 'Primary Contact Person', type: 'text' },
    ],
  },
  leads: {
    addPermission: 'leads.add',
    title: 'Add Lead',
    subtitle: 'Create a new sales lead opportunity',
    backPath: '/leads',
    apiFn: null,
    fields: [
      { name: 'order', label: 'Lead ID', type: 'text', required: true, placeholder: '#LEAD-001' },
      { name: 'supplier', label: 'Source', type: 'text', required: true },
      { name: 'amount', label: 'Opportunity Value', type: 'text', required: true, placeholder: '$0.00' },
      { name: 'status', label: 'Status', type: 'select', required: true, options: ['New', 'Qualified', 'Negotiation', 'Closed Won', 'Closed Lost'] },
    ],
  },
  sales: {
    addPermission: 'sales.add',
    title: 'Add Sales Record',
    subtitle: 'Record a new sale or invoice',
    backPath: '/sales',
    apiFn: null,
    fields: [
      { name: 'invoice', label: 'Invoice No.', type: 'text', required: true, placeholder: '#INV-001' },
      { name: 'date', label: 'Date', type: 'date', required: true },
      { name: 'customer', label: 'Customer', type: 'text', required: true },
      { name: 'total', label: 'Total Amount', type: 'text', required: true, placeholder: '$0.00' },
      { name: 'status', label: 'Status', type: 'select', required: true, options: ['Paid', 'Pending', 'Overdue', 'Cancelled'] },
    ],
  },
};

const AddRecordPage = () => {
  const { module } = useParams();
  const navigate = useNavigate();
  const { hasFeature } = useAuth();
  const config = MODULE_CONFIG[module];

  const [formData, setFormData] = useState(() => {
    const init = {};
    config?.fields.forEach(f => { init[f.name] = f.type === 'number' ? 0 : ''; });
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!config) {
    return (
      <div className="inventory-container">
        <p style={{ color: 'var(--text-muted)' }}>Unknown module: {module}</p>
      </div>
    );
  }

  if (!hasFeature(config.addPermission)) {
    return (
      <div className="inventory-container">
        <p style={{ color: 'var(--text-muted)' }}>You do not have permission to add records in this module.</p>
      </div>
    );
  }

  const handleChange = (e) => {
    const { name, value, type } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'number' ? Number(value) : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (config.apiFn) {
        await config.apiFn(formData);
      }
      navigate(config.backPath);
    } catch {
      setError('Failed to save record. Please try again.');
      setSaving(false);
    }
  };

  return (
    <div className="inventory-container">
      <div className="add-page-header">
        <button className="back-btn" type="button" onClick={() => navigate(config.backPath)}>
          <ArrowLeft size={16} />
          Back to {config.title.split(' ').slice(2).join(' ') || 'List'}
        </button>
        <h1 className="inventory-title">{config.title}</h1>
        <p className="inventory-subtitle">{config.subtitle}</p>
      </div>

      <div className="inventory-card" style={{ padding: '32px' }}>
        <form onSubmit={handleSubmit}>
          <div className="add-form-grid">
            {config.fields.map(field => (
              <div className="add-form-group" key={field.name}>
                <label className="add-form-label">
                  {field.label}
                  {field.required && <span className="required-star"> *</span>}
                </label>
                {field.type === 'select' ? (
                  <select
                    name={field.name}
                    value={formData[field.name]}
                    onChange={handleChange}
                    required={field.required}
                    className="add-form-input"
                  >
                    <option value="">Select {field.label}</option>
                    {field.options.map(opt => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={field.type}
                    name={field.name}
                    value={formData[field.name]}
                    onChange={handleChange}
                    required={field.required}
                    placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
                    className="add-form-input"
                  />
                )}
              </div>
            ))}
          </div>

          {error && (
            <p style={{ color: '#ef4444', marginBottom: '16px', fontSize: '0.9rem' }}>{error}</p>
          )}

          <div className="add-form-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => navigate(config.backPath)}
            >
              Cancel
            </button>
            <button type="submit" className="primary-btn" disabled={saving}>
              <Save size={16} />
              {saving ? 'Saving...' : 'Save Record'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddRecordPage;
