import React, { useEffect, useState } from 'react';
import { classifyBrand, classifyItem, classifySubsidiary, fetchFilterOptions } from '../../services/api';
import './AgentPages.css';

const MODE = {
  SKU: 'sku',
  BRAND: 'brand',
  SUBSIDIARY: 'subsidiary',
};

const normalizeRows = (data) => {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.results)) return data.results;
  if (Array.isArray(data.classifications)) return data.classifications;
  if (Array.isArray(data.items)) return data.items;
  return [];
};

const ClassificationControls = ({ agentName = 'Classification', processingLabel = 'Classifying', onResults }) => {
  const [mode, setMode] = useState(MODE.SKU);
  const [sku, setSku] = useState('');
  const [brand, setBrand] = useState('');
  const [subsidiary, setSubsidiary] = useState('');
  const [filterOptions, setFilterOptions] = useState({ brands: [], subsidiaries: [] });
  const [result, setResult] = useState(null);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchFilterOptions().then((data) => {
      if (!active) return;
      const brands = data?.brands || [];
      const subsidiaries = data?.subsidiaries || [];
      setFilterOptions({ brands, subsidiaries });
      setBrand((current) => current || brands[0] || '');
      setSubsidiary((current) => current || subsidiaries[0] || '');
    }).catch(() => {
      if (active) setFilterOptions({ brands: [], subsidiaries: [] });
    });
    return () => {
      active = false;
    };
  }, []);

  const resetResults = (nextMode) => {
    setMode(nextMode);
    setResult(null);
    setRows([]);
    setError('');
  };

  const classify = async () => {
    const value = mode === MODE.SKU ? sku.trim() : mode === MODE.BRAND ? brand : subsidiary;
    if (!value || loading) return;

    setLoading(true);
    setError('');
    setResult(null);
    setRows([]);
    const data = mode === MODE.SKU
      ? await classifyItem(value)
      : mode === MODE.BRAND
        ? await classifyBrand(value)
        : await classifySubsidiary(value);
    if (data?.error) {
      setError(data.error);
    } else {
      setResult(data);
      const classifiedRows = normalizeRows(data);
      setRows(classifiedRows);
      onResults?.({ mode, value, rows: classifiedRows, result: data });
    }
    setLoading(false);
  };

  const selectedValue = mode === MODE.SKU ? sku : mode === MODE.BRAND ? brand : subsidiary;
  const resultLabel = mode === MODE.SKU ? result?.classification_tier : `${rows.length} SKU${rows.length === 1 ? '' : 's'} classified`;

  return (
    <div className="agent-input-card classification-controls">
      <div className="agent-tabs">
        <button className={`agent-tab ${mode === MODE.SKU ? 'agent-tab--active' : ''}`} onClick={() => resetResults(MODE.SKU)}>
          {agentName} by SKU
        </button>
        <button className={`agent-tab ${mode === MODE.BRAND ? 'agent-tab--active' : ''}`} onClick={() => resetResults(MODE.BRAND)}>
          {agentName} by Brand
        </button>
        <button className={`agent-tab ${mode === MODE.SUBSIDIARY ? 'agent-tab--active' : ''}`} onClick={() => resetResults(MODE.SUBSIDIARY)}>
          {agentName} by Subsidiary
        </button>
      </div>

      <label className="agent-label">
        {mode === MODE.SKU ? 'SKU / Item Code' : mode === MODE.BRAND ? 'Brand' : 'Subsidiary'}
      </label>
      <div className="classification-controls__context">
        <span>Selected level</span>
        <strong>{agentName} by {mode === MODE.SKU ? 'SKU' : mode === MODE.BRAND ? 'Brand' : 'Subsidiary'}</strong>
      </div>
      <div className="agent-input-row">
        {mode === MODE.SKU ? (
          <input
            className="agent-input"
            type="text"
            value={sku}
            onChange={(event) => setSku(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && classify()}
            placeholder="Enter SKU or item code"
          />
        ) : (
          <select className="agent-input" value={selectedValue} onChange={(event) => (mode === MODE.BRAND ? setBrand(event.target.value) : setSubsidiary(event.target.value))}>
            <option value="">Select {mode === MODE.BRAND ? 'brand' : 'subsidiary'}</option>
            {(mode === MODE.BRAND ? filterOptions.brands : filterOptions.subsidiaries).map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        )}
        <button className="agent-button" onClick={classify} disabled={loading || !selectedValue.trim()}>
          {loading ? `${processingLabel}…` : `${agentName} by ${mode === MODE.SKU ? 'SKU' : mode === MODE.BRAND ? 'Brand' : 'Subsidiary'}`}
        </button>
      </div>
      {error && <div className="agent-error">{error}</div>}
      {result && (
        <div className="classification-controls__result">
          <strong>{mode === MODE.SKU ? 'Classification Result' : 'Classification Summary'}</strong>
          <span>{resultLabel || 'Not Available'}</span>
        </div>
      )}
    </div>
  );
};

export default ClassificationControls;
