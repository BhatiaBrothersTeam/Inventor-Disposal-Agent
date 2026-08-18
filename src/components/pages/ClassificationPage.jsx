import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  classifyBrand,
  classifyItem,
  classifySubsidiary,
  classifyUploadInventory,
  fetchClassificationUploadDetail,
  fetchClassificationUploads,
  fetchFilterOptions,
} from '../../services/api';
import { downloadAgentTemplateCsv, validateAgentUploadRecords } from '../../utils/agentUploadTemplates';
import { downloadExcelFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import './AgentPages.css';

const TIER_COLOR = {
  'Fast-Moving':   'green',
  'High-Margin':   'blue',
  'Core Products': 'purple',
  'Dead Stock':    'red',
  'Slow-Moving':   'orange',
};

const MODE = {
  SKU: 'sku',
  BRAND: 'brand',
  SUBSIDIARY: 'subsidiary',
  UPLOAD: 'upload',
};

const AGE_BUCKET_OPTIONS = [
  '3 Months',
  '6 Months',
  '1 Year',
  '2 Years',
  '3 Years',
  '4 Years',
  '5+ Years',
];

const asNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const getTier = (row) => row?.classification_tier || row?.classification || 'Not Available';
const getAgeBucket = (row) => row?.age_bucket || 'Not Available';
const getPriority = (row) => asNumber(row?.priority_score);
const getStockValue = (row) => {
  const metricsValue = row?.metrics?.value_at_risk;
  if (metricsValue !== undefined && metricsValue !== null) return asNumber(metricsValue);
  if (row?.value_at_risk !== undefined && row?.value_at_risk !== null) return asNumber(row.value_at_risk);
  return asNumber(row?.total_cost);
};

const formatCurrency = (value) => `AED ${asNumber(value).toLocaleString()}`;
const fmt = (value) => (value === null || value === undefined || value === '' ? 'Not Available' : value);

const normalizeRows = (data) => {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.skus)) return data.skus;
  if (Array.isArray(data.results)) return data.results;
  if (Array.isArray(data.classifications)) return data.classifications;
  if (Array.isArray(data.items)) return data.items;
  return [];
};

const calcTierCounts = (rows) => {
  const counts = {
    'Fast-Moving': 0,
    'Slow-Moving': 0,
    'Dead Stock': 0,
    'High-Margin': 0,
    'Core Products': 0,
  };
  rows.forEach((row) => {
    const tier = getTier(row);
    if (counts[tier] !== undefined) counts[tier] += 1;
  });
  return counts;
};

const ClassificationPage = () => {
  const [mode, setMode] = useState(MODE.SKU);
  const [sku, setSku] = useState('');
  const [brand, setBrand] = useState('');
  const [subsidiary, setSubsidiary] = useState('');
  const [filterOptions, setFilterOptions] = useState({ brands: [], subsidiaries: [] });

  const [result, setResult] = useState(null);
  const [rows, setRows] = useState([]);
  const [brandWiseRows, setBrandWiseRows] = useState([]);
  const [savedRecord, setSavedRecord] = useState(null);
  const [suggestions, setSuggestions] = useState([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);

  const [tierFilter, setTierFilter] = useState('All');
  const [ageBucketFilter, setAgeBucketFilter] = useState('All');
  const [priorityMinFilter, setPriorityMinFilter] = useState('');
  const [stockValueMinFilter, setStockValueMinFilter] = useState('');

  useEffect(() => {
    let active = true;
    fetchFilterOptions().then((data) => {
      if (!active) return;
      const nextBrands = data?.brands || [];
      const nextSubsidiaries = data?.subsidiaries || [];
      setFilterOptions({ brands: nextBrands, subsidiaries: nextSubsidiaries });
      setBrand((current) => current || nextBrands[0] || '');
      setSubsidiary((current) => current || nextSubsidiaries[0] || '');
    });

    fetchClassificationUploads(20)
      .then((data) => {
        if (!active) return;
        setUploadHistory(Array.isArray(data?.uploads) ? data.uploads : []);
      })
      .catch(() => {
        if (!active) return;
        setUploadHistory([]);
      });

    return () => {
      active = false;
    };
  }, []);

  const clearResults = () => {
    setResult(null);
    setRows([]);
    setBrandWiseRows([]);
    setSavedRecord(null);
    setSuggestions([]);
    setUploadSummary(null);
    setSelectedBatchId(null);
  };

  const resetAndSetMode = (nextMode) => {
    setMode(nextMode);
    setError('');
    clearResults();
  };

  const onClassifySku = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku) return;

    setLoading(true);
    setError('');
    clearResults();

    const data = await classifyItem(cleanSku);
    if (data?.error) {
      setError(data.error);
      setSuggestions(data?.suggestions || []);
    } else {
      setResult(data);
      setSavedRecord(data.saved_record || null);
    }
    setLoading(false);
  };

  const onClassifyBrand = async () => {
    if (!brand) return;

    setLoading(true);
    setError('');
    clearResults();

    const data = await classifyBrand(brand);
    if (data?.error) {
      setError(data.error);
    } else {
      const nextRows = normalizeRows(data);
      setResult(data);
      setRows(nextRows);
    }
    setLoading(false);
  };

  const onClassifyDivision = async () => {
    if (!subsidiary) return;

    setLoading(true);
    setError('');
    clearResults();

    const data = await classifySubsidiary(subsidiary);
    if (data?.error) {
      setError(data.error);
    } else {
      const nextRows = normalizeRows(data);
      setResult(data);
      setRows(nextRows);
      setBrandWiseRows(data?.brand_summary || data?.brand_wise || data?.brands || []);
    }
    setLoading(false);
  };

  const parseUploadFile = (file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const data = event?.target?.result;
          const workbook = XLSX.read(data, { type: 'array' });
          const firstSheet = workbook.SheetNames[0];
          if (!firstSheet) {
            reject(new Error('Uploaded file has no readable sheet'));
            return;
          }
          const worksheet = workbook.Sheets[firstSheet];
          const records = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
          resolve(records);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Unable to parse upload file'));
        }
      };
      reader.onerror = () => reject(new Error('Failed to read upload file'));
      reader.readAsArrayBuffer(file);
    });
  };

  const onClassifyUpload = async () => {
    if (!uploadFile) return;

    setLoading(true);
    setError('');
    clearResults();

    try {
      const records = await parseUploadFile(uploadFile);
      const validation = validateAgentUploadRecords(records, 'classification');
      if (!validation.ok) {
        setError(validation.message || 'Invalid upload template structure.');
        setLoading(false);
        return;
      }

      const data = await classifyUploadInventory(uploadFile.name, records, {
        size: uploadFile.size,
        type: uploadFile.type,
        last_modified: uploadFile.lastModified,
      });

      const uploadRows = normalizeRows(data);
      setResult(data);
      setRows(uploadRows);
      setUploadSummary(data?.summary || null);
      setSelectedBatchId(data?.batch_id || null);

      const historyData = await fetchClassificationUploads(20);
      setUploadHistory(Array.isArray(historyData?.uploads) ? historyData.uploads : []);
    } catch (err) {
      setError(err?.message || 'Upload classification failed');
    } finally {
      setLoading(false);
    }
  };

  const onOpenBatch = async (batchId) => {
    setLoading(true);
    setError('');
    clearResults();

    try {
      const detail = await fetchClassificationUploadDetail(batchId);
      const processedRows = (detail?.items || [])
        .filter((item) => item?.status === 'processed')
        .map((item) => ({
          ...item.classification,
          sku: item.classification?.sku || item.sku,
          display_name: item.classification?.display_name || item.item_name,
        }));

      setResult({
        batch_id: batchId,
        batch: detail?.batch || null,
        summary: {
          total_records: detail?.batch?.total_records || 0,
          processed_records: detail?.batch?.processed_records || 0,
          failed_records: detail?.batch?.failed_records || 0,
          status: detail?.batch?.status || 'unknown',
        },
      });
      setRows(processedRows);
      setUploadSummary({
        total_records: detail?.batch?.total_records || 0,
        processed_records: detail?.batch?.processed_records || 0,
        failed_records: detail?.batch?.failed_records || 0,
        status: detail?.batch?.status || 'unknown',
      });
      setSelectedBatchId(batchId);
    } catch (err) {
      setError(err?.message || 'Unable to load upload batch');
    } finally {
      setLoading(false);
    }
  };

  const filteredRows = useMemo(() => {
    return rows.filter((row) => {
      if (tierFilter !== 'All' && getTier(row) !== tierFilter) return false;
      if (ageBucketFilter !== 'All' && getAgeBucket(row) !== ageBucketFilter) return false;
      if (priorityMinFilter !== '' && getPriority(row) < asNumber(priorityMinFilter)) return false;
      if (stockValueMinFilter !== '' && getStockValue(row) < asNumber(stockValueMinFilter)) return false;
      return true;
    });
  }, [rows, tierFilter, ageBucketFilter, priorityMinFilter, stockValueMinFilter]);

  const tier = result?.classification_tier;
  const tierColor = TIER_COLOR[tier] || 'gray';

  const tierCounts = useMemo(() => calcTierCounts(rows), [rows]);

  const brandSummary = useMemo(() => {
    if (mode !== MODE.BRAND) return null;
    return {
      totalSkus: result?.summary?.total_skus ?? result?.total_skus ?? rows.length,
      fastMoving: result?.summary?.fast_moving_count ?? tierCounts['Fast-Moving'],
      slowMoving: result?.summary?.slow_moving_count ?? tierCounts['Slow-Moving'],
      deadStock: result?.summary?.dead_stock_count ?? tierCounts['Dead Stock'],
      highMargin: result?.summary?.high_margin_count ?? tierCounts['High-Margin'],
      coreProducts: result?.summary?.core_products_count ?? tierCounts['Core Products'],
      totalStockValue: result?.summary?.total_stock_value ?? rows.reduce((acc, row) => acc + getStockValue(row), 0),
      totalValueAtRisk: result?.summary?.total_value_at_risk ?? rows.reduce((acc, row) => acc + getStockValue(row), 0),
    };
  }, [mode, result, rows, tierCounts]);

  const divisionSummary = useMemo(() => {
    if (mode !== MODE.SUBSIDIARY) return null;
    const deadStockValue = rows
      .filter((row) => getTier(row) === 'Dead Stock')
      .reduce((acc, row) => acc + getStockValue(row), 0);
    const slowMovingValue = rows
      .filter((row) => getTier(row) === 'Slow-Moving')
      .reduce((acc, row) => acc + getStockValue(row), 0);
    const highPrioritySkus = rows.filter((row) => getPriority(row) >= 70).length;
    const brandSet = new Set(rows.map((row) => row?.brand || row?.agency_brand).filter(Boolean));

    return {
      totalSkus: result?.summary?.total_skus ?? result?.total_skus ?? rows.length,
      totalBrands: result?.summary?.total_brands ?? brandSet.size,
      totalStockValue: result?.summary?.total_stock_value ?? rows.reduce((acc, row) => acc + getStockValue(row), 0),
      deadStockValue: result?.summary?.dead_stock_value ?? deadStockValue,
      slowMovingValue: result?.summary?.slow_moving_value ?? slowMovingValue,
      highPrioritySkus: result?.summary?.high_priority_sku_count ?? highPrioritySkus,
    };
  }, [mode, result, rows]);

  const onExportExcel = () => {
    const rows = filteredRows.map((row) => ({
      sku: row?.sku || row?.item || '',
      brand: row?.brand || row?.agency_brand || '',
      division: row?.division || row?.subsidiary || '',
      classification_tier: getTier(row),
      age_bucket: getAgeBucket(row),
      priority_score: getPriority(row),
      stock_value: getStockValue(row),
    }));
    downloadExcelFromRows(`${mode}-classification-report.xlsx`, rows, [
      { header: 'SKU', key: 'sku' },
      { header: 'Brand', key: 'brand' },
      { header: 'Division', key: 'division' },
      { header: 'Classification Tier', key: 'classification_tier' },
      { header: 'Age Bucket', key: 'age_bucket' },
      { header: 'Priority Score', key: 'priority_score' },
      { header: 'Stock Value', key: 'stock_value' },
    ], { agent: 'Classification Agent', agentKey: 'classification', reportType: 'Classification Export' });
  };

  const onExportPdf = () => {
    const rows = filteredRows.map((row) => ({
      sku: row?.sku || row?.item || '',
      brand: row?.brand || row?.agency_brand || '',
      division: row?.division || row?.subsidiary || '',
      classification_tier: getTier(row),
      age_bucket: getAgeBucket(row),
      priority_score: getPriority(row),
      stock_value: formatCurrency(getStockValue(row)),
    }));
    downloadPdfFromRows(
      `${mode}-classification-report.pdf`,
      `Classification Report (${mode.toUpperCase()})`,
      rows,
      [
        { header: 'SKU', key: 'sku' },
        { header: 'Brand', key: 'brand' },
        { header: 'Division', key: 'division' },
        { header: 'Classification Tier', key: 'classification_tier' },
        { header: 'Age Bucket', key: 'age_bucket' },
        { header: 'Priority Score', key: 'priority_score' },
        { header: 'Stock Value', key: 'stock_value' },
      ],
      { agent: 'Classification Agent', agentKey: 'classification', reportType: 'Classification Export' },
    );
  };

  const hasListOutput = mode !== MODE.SKU && rows.length > 0;

  const renderSummaryCard = (label, value) => (
    <div className="agent-output-card" key={label}>
      <h3>{label}</h3>
      <div className="agent-summary-value">{value}</div>
    </div>
  );

  return (
    <div className="agent-page strategy-page agent-page--classification">
      <div className="strategy-page__header">
        <div><div className="strategy-page__eyebrow">Inventory Classification</div><h1>Classification Agent</h1><p>Classify inventory by SKU, brand, or subsidiary with auditable metrics and tier-based outcomes.</p></div>
        <span className="strategy-status"><span /> AI Agent Active</span>
      </div>

      <div className="strategy-mode-tabs classification-mode-tabs" role="tablist" aria-label="Classification mode">
        <button
          className={`agent-tab ${mode === MODE.SKU ? 'agent-tab--active is-active' : ''}`}
          onClick={() => resetAndSetMode(MODE.SKU)}
        >
          Classification by SKU
        </button>
        <button
          className={`agent-tab ${mode === MODE.BRAND ? 'agent-tab--active is-active' : ''}`}
          onClick={() => resetAndSetMode(MODE.BRAND)}
        >
          Classification by Brand
        </button>
        <button
          className={`agent-tab ${mode === MODE.SUBSIDIARY ? 'agent-tab--active is-active' : ''}`}
          onClick={() => resetAndSetMode(MODE.SUBSIDIARY)}
        >
          Classification by Subsidiary
        </button>
        <button
          className={`agent-tab ${mode === MODE.UPLOAD ? 'agent-tab--active is-active' : ''}`}
          onClick={() => resetAndSetMode(MODE.UPLOAD)}
        >
          Upload Inventory File
        </button>
      </div>

      <div className="strategy-input-panel classification-input-panel">
        {mode === MODE.SKU && (
          <>
            <label className="agent-label">SKU / Item Code</label>
            <div className="agent-input-row strategy-search-row">
              <input
                className="agent-input"
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && onClassifySku()}
                placeholder="Enter SKU or item code"
              />
              <button className="agent-button" onClick={onClassifySku} disabled={loading || !sku.trim()}>
                {loading ? 'Classifying…' : 'Classify'}
              </button>
            </div>
          </>
        )}

        {mode === MODE.BRAND && (
          <>
            <label className="agent-label">Brand</label>
            <div className="agent-input-row strategy-search-row">
              <select
                className="agent-input"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
              >
                <option value="">Select brand</option>
                {filterOptions.brands.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
              <button className="agent-button" onClick={onClassifyBrand} disabled={loading || !brand.trim()}>
                {loading ? 'Classifying…' : 'Classify Brand'}
              </button>
            </div>
          </>
        )}

        {mode === MODE.SUBSIDIARY && (
          <>
            <label className="agent-label">Subsidiary</label>
            <div className="agent-input-row strategy-search-row">
              <select
                className="agent-input"
                value={subsidiary}
                onChange={(e) => setSubsidiary(e.target.value)}
              >
                <option value="">Select subsidiary</option>
                {filterOptions.subsidiaries.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
              <button className="agent-button" onClick={onClassifyDivision} disabled={loading || !subsidiary.trim()}>
                {loading ? 'Classifying…' : 'Classify Subsidiary'}
              </button>
            </div>
          </>
        )}

        {mode === MODE.UPLOAD && (
          <>
            <label className="agent-label">Inventory File (CSV / XLSX)</label>
            <div className="strategy-upload-zone">
              <input id="classification-upload" type="file" accept=".csv,.xlsx,.xls" onChange={(e) => setUploadFile(e.target.files?.[0] || null)} />
              <label htmlFor="classification-upload"><strong>{uploadFile?.name || 'Drop your inventory file here'}</strong><span>or click to browse CSV, XLSX or XLS</span></label>
            </div>
            <div className="agent-input-row strategy-upload-actions">
              <button className="agent-button" onClick={onClassifyUpload} disabled={loading || !uploadFile}>
                {loading ? 'Processing…' : 'Upload & Classify'}
              </button>
              <button
                className="agent-button agent-button--secondary"
                onClick={() => downloadAgentTemplateCsv('classification')}
                disabled={loading}
              >
                Download Template
              </button>
            </div>
            {uploadHistory.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <label className="agent-label">Recent Upload Runs</label>
                <div className="agent-table-wrap">
                  <table className="agent-table">
                    <thead>
                      <tr>
                        <th>Batch</th>
                        <th>File</th>
                        <th>Status</th>
                        <th>Processed</th>
                        <th>Failed</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {uploadHistory.map((row) => (
                        <tr key={row.id}>
                          <td>{row.id}</td>
                          <td>{fmt(row.file_name)}</td>
                          <td>{fmt(row.status)}</td>
                          <td>{fmt(row.processed_records)}</td>
                          <td>{fmt(row.failed_records)}</td>
                          <td>
                            <button className="agent-button agent-button--secondary" onClick={() => onOpenBatch(row.id)}>
                              Open
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}

        {error && <div className="agent-error">{error}</div>}

        {mode === MODE.SKU && suggestions.length > 0 && (
          <div className="agent-tag-list" style={{ marginTop: 10 }}>
            {suggestions.map((item) => (
              <button
                key={item.item}
                className="agent-tag agent-tag-button"
                onClick={() => {
                  setSku(item.item || '');
                  if (item.item) {
                    classifyItem(item.item).then((data) => {
                      if (data?.error) {
                        setError(data.error);
                      } else {
                        setError('');
                        setSuggestions([]);
                        setResult(data);
                        setSavedRecord(data.saved_record || null);
                      }
                    });
                  }
                }}
              >
                {item.item || 'Unknown SKU'}
              </button>
            ))}
          </div>
        )}
      </div>

      {result ? (
        <>
          {mode === MODE.SKU && (
            <div className="agent-output">
              <div className="agent-output-card">
                <h3>Classification Result</h3>
                <div className="agent-kv"><span>SKU</span><strong>{result.sku || 'Not Available'}</strong></div>
                <div className="agent-kv"><span>Division</span><strong>{fmt(result.division)}</strong></div>
                <div className="agent-kv">
                  <span>Tier</span>
                  <span className={`agent-badge agent-badge--${tierColor}`}>{fmt(tier)}</span>
                </div>
                <div className="agent-kv"><span>Age Bucket</span><strong>{fmt(result.age_bucket)}</strong></div>
                <div className="agent-kv"><span>Priority Score</span><strong className="agent-score">{fmt(result.priority_score)} / 100</strong></div>
              </div>

              <div className="agent-output-card">
                <h3>Metrics</h3>
                <div className="agent-kv"><span>On Hand Qty</span><strong>{fmt(result?.metrics?.on_hand)}</strong></div>
                <div className="agent-kv"><span>Monthly Velocity</span><strong>{fmt(result?.metrics?.monthly_velocity)}</strong></div>
                <div className="agent-kv"><span>Stock Cover Days</span><strong>{fmt(result?.metrics?.stock_cover_days)}</strong></div>
                <div className="agent-kv"><span>Age Days</span><strong>{fmt(result?.metrics?.age_days)}</strong></div>
                <div className="agent-kv"><span>Value at Risk</span><strong>{formatCurrency(result?.metrics?.value_at_risk)}</strong></div>
              </div>

              {result.reasoning && (
                <div className="agent-output-card agent-output-card--full">
                  <h3>Reasoning</h3>
                  <p className="agent-reasoning">{result.reasoning}</p>
                </div>
              )}

              {savedRecord && (
                <div className="agent-output-card">
                  <h3>Saved DB Record</h3>
                  <div className="agent-kv"><span>Record ID</span><strong>{savedRecord.id ?? 'Not Available'}</strong></div>
                  <div className="agent-kv"><span>SKU</span><strong>{fmt(savedRecord.sku)}</strong></div>
                  <div className="agent-kv"><span>Tier</span><strong>{fmt(savedRecord.classification)}</strong></div>
                  <div className="agent-kv"><span>Saved At</span><strong>{fmt(savedRecord.classified_at)}</strong></div>
                </div>
              )}
            </div>
          )}

          {mode === MODE.BRAND && brandSummary && (
            <>
              <div className="agent-summary-grid">
                {renderSummaryCard('Total SKUs', brandSummary.totalSkus)}
                {renderSummaryCard('Fast-Moving', brandSummary.fastMoving)}
                {renderSummaryCard('Slow-Moving', brandSummary.slowMoving)}
                {renderSummaryCard('Dead Stock', brandSummary.deadStock)}
                {renderSummaryCard('High-Margin', brandSummary.highMargin)}
                {renderSummaryCard('Core Products', brandSummary.coreProducts)}
                {renderSummaryCard('Total Stock Value', formatCurrency(brandSummary.totalStockValue))}
                {renderSummaryCard('Total Value at Risk', formatCurrency(brandSummary.totalValueAtRisk))}
              </div>
            </>
          )}

          {mode === MODE.SUBSIDIARY && divisionSummary && (
            <>
              <div className="agent-summary-grid">
                {renderSummaryCard('Total SKUs', divisionSummary.totalSkus)}
                {renderSummaryCard('Total Brands', divisionSummary.totalBrands)}
                {renderSummaryCard('Total Stock Value', formatCurrency(divisionSummary.totalStockValue))}
                {renderSummaryCard('Dead Stock Value', formatCurrency(divisionSummary.deadStockValue))}
                {renderSummaryCard('Slow-Moving Value', formatCurrency(divisionSummary.slowMovingValue))}
                {renderSummaryCard('High Priority SKUs', divisionSummary.highPrioritySkus)}
              </div>

              {brandWiseRows.length > 0 && (
                <div className="agent-output-card agent-output-card--full">
                  <h3>Brand-wise Classification</h3>
                  <div className="agent-table-wrap">
                    <table className="agent-table">
                      <thead>
                        <tr>
                          <th>Brand</th>
                          <th>Total SKUs</th>
                          <th>Stock Value</th>
                          <th>Dead Stock</th>
                          <th>Slow-Moving</th>
                        </tr>
                      </thead>
                      <tbody>
                        {brandWiseRows.map((row, idx) => (
                          <tr key={`${row.brand || row.agency_brand || 'brand'}-${idx}`}>
                            <td>{fmt(row.brand || row.agency_brand)}</td>
                            <td>{fmt(row.total_skus)}</td>
                            <td>{formatCurrency(row.total_stock_value)}</td>
                            <td>{formatCurrency(row.dead_stock_value)}</td>
                            <td>{formatCurrency(row.slow_moving_value)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {mode === MODE.UPLOAD && uploadSummary && (
            <>
              <div className="agent-summary-grid">
                {renderSummaryCard('Upload Batch', selectedBatchId ?? 'Not Available')}
                {renderSummaryCard('Total Records', uploadSummary.total_records ?? 0)}
                {renderSummaryCard('Processed', uploadSummary.processed_records ?? 0)}
                {renderSummaryCard('Failed', uploadSummary.failed_records ?? 0)}
                {renderSummaryCard('Status', fmt(uploadSummary.status))}
              </div>
            </>
          )}

          {hasListOutput && (
            <div className="agent-output-card agent-output-card--full">
              <div className="agent-table-toolbar">
                <div className="agent-filters">
                  <select className="agent-input" value={tierFilter} onChange={(e) => setTierFilter(e.target.value)}>
                    <option value="All">All Tiers</option>
                    {Object.keys(TIER_COLOR).map((tierValue) => (
                      <option key={tierValue} value={tierValue}>{tierValue}</option>
                    ))}
                  </select>
                  <select className="agent-input" value={ageBucketFilter} onChange={(e) => setAgeBucketFilter(e.target.value)}>
                    <option value="All">All Age Buckets</option>
                    {AGE_BUCKET_OPTIONS.map((bucket) => (
                      <option key={bucket} value={bucket}>{bucket}</option>
                    ))}
                  </select>
                  <input
                    className="agent-input"
                    type="number"
                    value={priorityMinFilter}
                    onChange={(e) => setPriorityMinFilter(e.target.value)}
                    placeholder="Min Priority Score"
                  />
                  <input
                    className="agent-input"
                    type="number"
                    value={stockValueMinFilter}
                    onChange={(e) => setStockValueMinFilter(e.target.value)}
                    placeholder="Min Stock Value"
                  />
                </div>

                <div className="agent-export-actions">
                  <button className="agent-button agent-button--secondary" onClick={onExportExcel}>Export Excel</button>
                  <button className="agent-button agent-button--secondary" onClick={onExportPdf}>Export PDF</button>
                </div>
              </div>

              <h3>SKU-wise Classification</h3>
              <div className="agent-table-wrap">
                <table className="agent-table">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Brand</th>
                      <th>Division</th>
                      <th>Classification Tier</th>
                      <th>Age Bucket</th>
                      <th>Priority Score</th>
                      <th>Stock Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((row, idx) => {
                      const rowTier = getTier(row);
                      const rowColor = TIER_COLOR[rowTier] || 'gray';
                      return (
                        <tr key={`${row?.sku || row?.item || 'sku'}-${idx}`}>
                          <td>{fmt(row?.sku || row?.item)}</td>
                          <td>{fmt(row?.brand || row?.agency_brand)}</td>
                          <td>{fmt(row?.division || row?.subsidiary)}</td>
                          <td><span className={`agent-badge agent-badge--${rowColor}`}>{rowTier}</span></td>
                          <td>{getAgeBucket(row)}</td>
                          <td>{getPriority(row)}</td>
                          <td>{formatCurrency(getStockValue(row))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="agent-empty">
          {mode === MODE.SKU && 'Enter an SKU and click Classify to see results.'}
          {mode === MODE.BRAND && 'Select a brand and click Classify Brand to view summary and SKU-wise output.'}
          {mode === MODE.SUBSIDIARY && 'Select a subsidiary and click Classify Subsidiary to view brand-wise and SKU-wise output.'}
          {mode === MODE.UPLOAD && 'Upload an inventory file to classify all SKUs and persist run history.'}
        </div>
      )}
    </div>
  );
};

export default ClassificationPage;
