import React, { useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { classifyItem, fetchAgentUploadDetail, fetchAgentUploads, generateMarketplaceRecommendation, generatePricingRecommendation, processAgentUpload } from '../../services/api';
import { downloadAgentTemplateCsv, validateAgentUploadRecords } from '../../utils/agentUploadTemplates';
import { downloadExcelFromRows, downloadPdfFromRows, registerAgentReport } from '../../utils/agentExport';
import ClassificationControls from './ClassificationControls';
import './AgentPages.css';

const PRICING_COLUMNS = [
  { header: 'Row', key: 'row_number' },
  { header: 'SKU', key: 'sku' },
  { header: 'Tier', key: 'tier' },
  { header: 'Pricing Strategy', key: 'selected_strategy' },
  { header: 'Recommended Price (AED)', key: 'recommended_list_price' },
  { header: 'Floor Price (AED)', key: 'floor_price' },
  { header: 'Discount Range (%)', key: 'discount_range' },
  { header: 'Review Status', key: 'review_status' },
  { header: 'Confidence Score', key: 'confidence_score' },
];

const MARKETPLACE_COLUMNS = [
  { header: 'Row', key: 'row_number' },
  { header: 'SKU', key: 'sku' },
  { header: 'Tier', key: 'tier' },
  { header: 'Recommended Channels', key: 'recommended_channels' },
  { header: 'Top Segment', key: 'top_segment' },
  { header: 'Buyer Score', key: 'buyer_score' },
  { header: 'Primary Segment', key: 'primary_segment' },
  { header: 'Reasoning', key: 'reasoning' },
];

const readPricing = (payload) => payload?.pricing_recommendation || payload?.strategy?.pricing_recommendation || {};

const readMarketplace = (payload) => payload?.marketplace_recommendation || {};

// Brand / subsidiary runs fan out one agent call per SKU.
const GROUP_RUN_LIMIT = 50;
const GROUP_RUN_CONCURRENCY = 4;

const readRanks = (payload) => {
  const agent = readMarketplace(payload)?.marketplace_recommendation_agent || {};
  return agent.top_3 || agent.ranks || [];
};

const RecommendationAgentPage = ({ agentType, title, description }) => {
  const isPricing = agentType === 'pricing';
  const agentLabel = isPricing ? 'Pricing Recommendation Agent' : 'Marketplace Recommendation Agent';
  const exportColumns = isPricing ? PRICING_COLUMNS : MARKETPLACE_COLUMNS;
  const fileSlug = isPricing ? 'pricing-recommendation-agent' : 'marketplace-recommendation-agent';

  const [pageMode, setPageMode] = useState('single');
  const [isDragging, setIsDragging] = useState(false);
  const [sku, setSku] = useState('');
  const [result, setResult] = useState(null);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadRows, setUploadRows] = useState([]);
  const [uploadFailures, setUploadFailures] = useState([]);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [savedReport, setSavedReport] = useState(null);
  const [groupRun, setGroupRun] = useState(null);
  const lastSavedKey = useRef('');

  useEffect(() => {
    let active = true;
    fetchAgentUploads(agentType, 20).then((data) => {
      if (active) setUploadHistory(Array.isArray(data?.uploads) ? data.uploads : []);
    }).catch(() => {
      if (active) setUploadHistory([]);
    });
    return () => {
      active = false;
    };
  }, [agentType]);

  const buildReportRow = (payload, rowNumber, fallbackSku) => {
    const classification = payload?.classification || {};
    const tier = classification.classification_tier || classification.classification || 'Not Available';
    const skuValue = payload?.sku || classification.sku || fallbackSku || 'Not Available';
    if (isPricing) {
      const pricing = readPricing(payload);
      const basis = pricing?.basis?.discount_range_percent || {};
      return {
        row_number: rowNumber,
        sku: skuValue,
        tier,
        selected_strategy: pricing.selected_strategy || 'Not Available',
        recommended_list_price: pricing.recommended_list_price ?? payload?.strategy?.suggested_list_price ?? 'Not Available',
        floor_price: pricing.floor_price ?? payload?.strategy?.floor_price ?? 'Not Available',
        discount_range: basis.min != null || basis.max != null ? `${basis.min ?? '—'}-${basis.max ?? '—'}` : 'Not Available',
        review_status: pricing.review_status || 'PENDING_REVIEW',
        confidence_score: payload?.strategy?.confidence_score ?? payload?.strategy?.confidence ?? 'Not Available',
      };
    }
    const marketplace = readMarketplace(payload);
    const ranks = readRanks(payload);
    const top = ranks[0] || {};
    return {
      row_number: rowNumber,
      sku: skuValue,
      tier,
      recommended_channels: (marketplace.recommended_channels || []).join(', ') || 'Not Available',
      top_segment: top.segment || top.name || 'Not Available',
      buyer_score: top.buyer_score ?? top.score ?? 'Not Available',
      primary_segment: payload?.buyer_segmentation?.primary_segment || 'Not Available',
      reasoning: marketplace.reasoning || top.reasoning || 'Matched to inventory and channel fit.',
    };
  };

  const buildExportRows = () => {
    if (uploadRows.length > 0) {
      return uploadRows.map((row) => buildReportRow(row.output || {}, row.row_number, row.sku));
    }
    if (result) return [buildReportRow(result, 1, sku)];
    return [];
  };

  const parseUploadFile = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const workbook = XLSX.read(event?.target?.result, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        if (!sheetName) {
          reject(new Error('Uploaded file has no readable sheet'));
          return;
        }
        resolve(XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' }));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Unable to parse upload file'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read upload file'));
    reader.readAsArrayBuffer(file);
  });

  const saveSystemReport = (rows, reportType, status) => {
    if (!rows.length) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    setSavedReport(registerAgentReport({
      name: `${fileSlug}-${stamp}.xlsx`,
      title: `${agentLabel} Report`,
      rows,
      columns: exportColumns,
      agent: agentLabel,
      agentKey: agentType,
      source: agentLabel,
      reportType,
      status,
    }));
  };

  const onGenerate = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku || loading) return;
    setLoading(true);
    setError('');
    setResult(null);
    setUploadSummary(null);
    setUploadRows([]);
    setUploadFailures([]);
    setSelectedBatchId(null);
    setSavedReport(null);
    setGroupRun(null);
    try {
      const classification = await classifyItem(cleanSku);
      if (classification?.error) {
        setError(classification.error);
        return;
      }
      const data = isPricing
        ? await generatePricingRecommendation(classification)
        : await generateMarketplaceRecommendation(cleanSku);
      if (data?.error) setError(data.error);
      else setResult(data);
    } catch (err) {
      setError(err?.message || 'Recommendation generation failed');
    } finally {
      setLoading(false);
    }
  };

  const onProcessUpload = async () => {
    if (!uploadFile || loading) return;
    setLoading(true);
    setError('');
    setResult(null);
    setUploadFailures([]);
    setSavedReport(null);
    try {
      const records = await parseUploadFile(uploadFile);
      const validation = validateAgentUploadRecords(records, agentType);
      if (!validation.ok) {
        setError(validation.message || 'Invalid upload template structure.');
        return;
      }
      const data = await processAgentUpload(agentType, uploadFile.name, records, {
        size: uploadFile.size,
        type: uploadFile.type,
        last_modified: uploadFile.lastModified,
      });
      setUploadSummary(data?.summary || null);
      setSelectedBatchId(data?.batch_id || null);
      const resultRows = Array.isArray(data?.results) ? data.results : [];
      setUploadRows(resultRows.filter((row) => row?.status !== 'failed'));
      setUploadFailures(resultRows.filter((row) => row?.status === 'failed').map((row) => ({
        row_number: row?.row_number,
        sku: row?.sku || 'Not Available',
        error: row?.error || 'Row processing failed',
      })));
      const refreshed = await fetchAgentUploads(agentType, 20);
      setUploadHistory(Array.isArray(refreshed?.uploads) ? refreshed.uploads : []);
    } catch (err) {
      setError(err?.message || 'Upload processing failed');
    } finally {
      setLoading(false);
    }
  };

  const onDropUpload = (event) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) setUploadFile(file);
  };

  // Brand / subsidiary classification returns many SKUs; run the agent on each of them.
  const onClassificationResults = async ({ mode, value, rows }) => {
    if (mode === 'sku' || !Array.isArray(rows) || rows.length === 0 || loading) return;
    const targets = rows.slice(0, GROUP_RUN_LIMIT);
    setLoading(true);
    setError('');
    setResult(null);
    setUploadSummary(null);
    setUploadRows([]);
    setUploadFailures([]);
    setSelectedBatchId(null);
    setSavedReport(null);
    setGroupRun({ mode, value, total: rows.length, analyzed: targets.length, completed: 0 });

    const processed = [];
    const failures = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < targets.length) {
        const index = cursor;
        cursor += 1;
        const classification = targets[index];
        const skuValue = classification?.sku || classification?.item || classification?.inventory_number || '';
        try {
          const data = isPricing
            ? await generatePricingRecommendation(classification)
            : await generateMarketplaceRecommendation(skuValue);
          if (data?.error) {
            failures.push({ row_number: index + 1, sku: skuValue || 'Not Available', error: data.error });
          } else {
            processed.push({ row_number: index + 1, sku: skuValue, status: 'processed', output: data });
          }
        } catch (err) {
          failures.push({ row_number: index + 1, sku: skuValue || 'Not Available', error: err?.message || 'Recommendation failed' });
        }
        setGroupRun((prev) => (prev ? { ...prev, completed: prev.completed + 1 } : prev));
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(GROUP_RUN_CONCURRENCY, targets.length) }, worker));
      processed.sort((a, b) => a.row_number - b.row_number);
      failures.sort((a, b) => a.row_number - b.row_number);
      setUploadRows(processed);
      setUploadFailures(failures);
      if (!processed.length) {
        setError(`No ${isPricing ? 'pricing' : 'marketplace'} recommendations could be generated for ${value}.`);
      }
    } finally {
      setLoading(false);
    }
  };

  const onOpenBatch = async (batchId) => {
    setLoading(true);
    setError('');
    setSavedReport(null);
    try {
      const data = await fetchAgentUploadDetail(agentType, batchId);
      setSelectedBatchId(batchId);
      const items = data?.items || [];
      setUploadRows(items.filter((item) => item.status !== 'failed').map((item) => ({
        row_number: item.row_number,
        sku: item.sku,
        status: item.status,
        output: item.output_payload,
      })));
      setUploadFailures(items.filter((item) => item.status === 'failed').map((item) => ({
        row_number: item.row_number,
        sku: item.sku || 'Not Available',
        error: item.error_message || 'Row processing failed',
      })));
      setUploadSummary({
        total_records: data?.batch?.total_records || 0,
        processed_records: data?.batch?.processed_records || 0,
        failed_records: data?.batch?.failed_records || 0,
        status: data?.batch?.status || 'unknown',
      });
      setResult(null);
    } catch (err) {
      setError(err?.message || 'Failed to load recommendation batch');
    } finally {
      setLoading(false);
    }
  };

  const hasOutput = Boolean(result) || uploadRows.length > 0;

  useEffect(() => {
    if (loading || !hasOutput) return;
    const rows = buildExportRows();
    if (!rows.length) return;
    const key = selectedBatchId ? `batch-${selectedBatchId}` : `sku-${rows[0].sku}-${rows.length}`;
    if (lastSavedKey.current === key) return;
    lastSavedKey.current = key;
    const scope = isPricing ? 'Pricing' : 'Marketplace';
    saveSystemReport(
      rows,
      selectedBatchId ? `${scope} Batch Recommendation` : `${scope} Recommendation`,
      uploadFailures.length > 0 ? 'Completed with errors' : 'Completed'
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, hasOutput, selectedBatchId, uploadRows, result]);

  const onExportExcel = () => {
    const rows = buildExportRows();
    if (!rows.length) return;
    downloadExcelFromRows(`${fileSlug}-report.xlsx`, rows, exportColumns, {
      agent: agentLabel,
      agentKey: agentType,
      source: agentLabel,
      reportType: `${isPricing ? 'Pricing' : 'Marketplace'} Recommendation Export`,
      title: `${agentLabel} Report`,
    });
  };

  const onExportPdf = () => {
    const rows = buildExportRows();
    if (!rows.length) return;
    downloadPdfFromRows(`${fileSlug}-report.pdf`, `${agentLabel} Report`, rows, exportColumns, {
      agent: agentLabel,
      agentKey: agentType,
      source: agentLabel,
      reportType: `${isPricing ? 'Pricing' : 'Marketplace'} Recommendation Export`,
    });
  };

  const pricing = readPricing(result);
  const marketplace = readMarketplace(result);
  const ranks = readRanks(result);
  const classification = result?.classification || {};
  const discountBasis = pricing?.basis?.discount_range_percent || {};
  const summaryCards = isPricing
    ? [
      ['Classification', classification.classification_tier || classification.classification || '—', 'teal'],
      ['Pricing Strategy', pricing.selected_strategy || '—', 'blue'],
      ['Recommended Price', pricing.recommended_list_price != null ? `AED ${pricing.recommended_list_price}` : '—', 'purple'],
      ['Floor Price', pricing.floor_price != null ? `AED ${pricing.floor_price}` : '—', 'red'],
      ['Review Status', pricing.review_status || 'PENDING_REVIEW', 'orange'],
    ]
    : [
      ['Classification', classification.classification_tier || classification.classification || '—', 'teal'],
      ['Channels Matched', (marketplace.recommended_channels || []).length || 0, 'blue'],
      ['Ranked Segments', ranks.length || 0, 'purple'],
      ['Top Buyer Score', ranks[0]?.buyer_score ?? '—', 'red'],
      ['Primary Segment', result?.buyer_segmentation?.primary_segment || '—', 'orange'],
    ];

  return (
    <div className="agent-page strategy-page agent-page--recommendation">
      <div className="strategy-page__header">
        <div>
          <div className="strategy-page__eyebrow">Inventory Recommendation Workspace</div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <div className="strategy-page__header-actions">
          <span className="strategy-status"><span /> AI Agent Active</span>
          {hasOutput && (
            <div className="agent-export-actions">
              <button className="agent-button agent-button--secondary" onClick={onExportExcel}>Export Excel</button>
              <button className="agent-button" onClick={onExportPdf}>Download PDF</button>
            </div>
          )}
        </div>
      </div>

      <div className="strategy-mode-tabs" role="tablist" aria-label="Recommendation analysis mode">
        {[['single', 'Single SKU'], ['brand', 'Brand / Category'], ['bulk', 'Bulk Inventory']].map(([key, label]) => (
          <button key={key} className={pageMode === key ? 'is-active' : ''} onClick={() => setPageMode(key)}>{label}</button>
        ))}
      </div>

      {pageMode !== 'bulk' ? (
        <section className="strategy-input-panel">
          <div className="strategy-panel-heading">
            <div>
              <span className="strategy-step">01</span>
              <div>
                <h2>{pageMode === 'single' ? 'Single SKU Analysis' : 'Brand / Category Analysis'}</h2>
                <p>{pageMode === 'single'
                  ? `Start with one inventory item and build a review-ready ${isPricing ? 'price band' : 'channel plan'}.`
                  : 'Use the classification controls to inspect a wider commercial segment.'}</p>
              </div>
            </div>
            <span className="strategy-panel-note">{isPricing ? 'Cost + demand signals' : 'Channel + buyer signals'}</span>
          </div>
          {pageMode === 'single' && (
            <div className="strategy-search-row">
              <input
                className="agent-input"
                value={sku}
                onChange={(event) => setSku(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && onGenerate()}
                placeholder="Search SKU / Item Code"
              />
              <button className="agent-button" onClick={onGenerate} disabled={loading || !sku.trim()}>
                {loading
                  ? (isPricing ? 'Analyzing cost, demand and price bands...' : 'Matching channels and buyer segments...')
                  : (isPricing ? 'Recommend Pricing' : 'Recommend Marketplace')}
              </button>
            </div>
          )}
          <ClassificationControls
            agentName={isPricing ? 'Pricing' : 'Marketplace'}
            processingLabel={isPricing ? 'Analyzing cost, demand and price bands' : 'Matching channels and buyer segments'}
            onResults={onClassificationResults}
          />
          {pageMode === 'brand' && (
            <p className="strategy-panel-hint">
              Selecting a brand or subsidiary classifies its SKUs and then generates a {isPricing ? 'price band' : 'channel plan'} for each one (up to {GROUP_RUN_LIMIT} SKUs per run).
            </p>
          )}
          {error && <div className="agent-error">{error}</div>}
        </section>
      ) : (
        <section className="strategy-input-panel">
          <div className="strategy-panel-heading">
            <div>
              <span className="strategy-step">01</span>
              <div>
                <h2>Bulk Inventory</h2>
                <p>Upload a validated inventory file to generate recommendations in one controlled batch.</p>
              </div>
            </div>
            <span className="strategy-panel-note">CSV / XLSX</span>
          </div>
          <div
            className={`strategy-dropzone ${isDragging ? 'is-dragging' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={onDropUpload}
          >
            <input id={`${agentType}-upload`} type="file" accept=".csv,.xlsx,.xls" onChange={(event) => setUploadFile(event.target.files?.[0] || null)} />
            <label htmlFor={`${agentType}-upload`}>
              <strong>{uploadFile?.name || 'Drop your inventory file here'}</strong>
              <span>or click to browse CSV, XLSX or XLS</span>
            </label>
          </div>
          <div className="strategy-upload-actions">
            <button className="agent-button agent-button--secondary" onClick={() => downloadAgentTemplateCsv(agentType)} disabled={loading}>Download Template</button>
            <button className="agent-button" onClick={onProcessUpload} disabled={loading || !uploadFile}>
              {loading ? 'Processing...' : `Upload & Generate ${isPricing ? 'Pricing' : 'Marketplace'}`}
            </button>
          </div>
          {error && <div className="agent-error">{error}</div>}
        </section>
      )}

      {uploadHistory.length > 0 && (pageMode === 'bulk' || uploadSummary) && (
        <section className="strategy-secondary-section">
          <div className="strategy-section-heading">
            <div>
              <span className="strategy-step">02</span>
              <div><h2>Batch history</h2><p>Review prior recommendation runs and reopen their results.</p></div>
            </div>
          </div>
          <div className="agent-table-wrap">
            <table className="agent-table strategy-history-table">
              <thead><tr><th>Batch</th><th>File</th><th>Status</th><th>Processed</th><th>Failed</th><th>Created</th><th>Action</th></tr></thead>
              <tbody>{uploadHistory.map((row) => (
                <tr key={row.id}>
                  <td>#{row.id}</td>
                  <td>{row.file_name || 'Not Available'}</td>
                  <td><span className={`strategy-status-badge strategy-status-badge--${String(row.status || '').toLowerCase().replaceAll('_', '-')}`}>{row.status || 'Unknown'}</span></td>
                  <td>{row.processed_records ?? 0}</td>
                  <td>{row.failed_records ?? 0}</td>
                  <td>{row.created_at ? new Date(row.created_at).toLocaleDateString() : '—'}</td>
                  <td><button className="agent-button agent-button--secondary" onClick={() => onOpenBatch(row.id)}>Open</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}

      {groupRun && (
        <div className="strategy-batch-summary">
          {groupRun.mode === 'brand' ? 'Brand' : 'Subsidiary'} <strong>{groupRun.value}</strong>
          <span>{groupRun.completed} of {groupRun.analyzed} SKUs processed</span>
          {groupRun.total > groupRun.analyzed && <span>{groupRun.total - groupRun.analyzed} SKUs beyond the {GROUP_RUN_LIMIT} SKU limit were skipped</span>}
        </div>
      )}

      {uploadSummary && (
        <div className="strategy-batch-summary">
          Batch #{selectedBatchId} <strong>{uploadSummary.processed_records ?? 0} processed</strong>
          <span>{uploadSummary.failed_records ?? 0} failed</span>
          <span>{uploadSummary.status || 'unknown'}</span>
        </div>
      )}

      {savedReport && (
        <div className="strategy-batch-summary strategy-batch-summary--report">
          Saved to System Reports <strong>{savedReport.name}</strong>
          <span>{savedReport.reportType}</span>
          <span>{new Date(savedReport.generatedAt).toLocaleString()}</span>
        </div>
      )}

      {uploadRows.length > 0 && (
        <section className="strategy-secondary-section">
          <div className="strategy-section-heading">
            <div>
              <span className="strategy-step">03</span>
              <div><h2>Processed recommendations</h2><p>{groupRun ? `${groupRun.mode === 'brand' ? 'Brand' : 'Subsidiary'} run output for ${groupRun.value}.` : 'Batch output is available for review and export.'}</p></div>
            </div>
          </div>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead><tr>{exportColumns.map((column) => <th key={column.key}>{column.header}</th>)}</tr></thead>
              <tbody>{uploadRows.map((row) => {
                const mapped = buildReportRow(row.output || {}, row.row_number, row.sku);
                return (
                  <tr key={`${row.row_number}-${row.sku || 'sku'}`}>
                    {exportColumns.map((column) => <td key={column.key}>{mapped[column.key]}</td>)}
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </section>
      )}

      {uploadFailures.length > 0 && (
        <div className="strategy-warning-panel">
          <strong>{uploadFailures.length} rows need attention</strong>
          {uploadFailures.slice(0, 3).map((row) => <span key={`${row.row_number}-${row.sku}`}>Row {row.row_number}: {row.error}</span>)}
        </div>
      )}

      {result ? (
        <div className="strategy-results">
          <div className="strategy-results__heading">
            <div>
              <span className="strategy-step">02</span>
              <div>
                <h2>{isPricing ? 'Pricing results' : 'Marketplace results'}</h2>
                <p>{result.sku || 'Selected inventory'} is ready for commercial action.</p>
              </div>
            </div>
            <span className="strategy-results__sku">{result.sku || 'SKU'}</span>
          </div>

          <div className="strategy-summary-grid">
            {summaryCards.map(([label, value, tone]) => (
              <div className={`strategy-summary-card strategy-summary-card--${tone}`} key={label}>
                <span>{label}</span><strong>{value}</strong>
              </div>
            ))}
          </div>

          <div className="strategy-results-grid">
            <section className="strategy-card strategy-card--hero">
              <div className="strategy-card-heading">
                <div>
                  <span className="strategy-card-kicker">{isPricing ? 'Recommended Price Band' : 'Recommended Channels'}</span>
                  <h3>{isPricing
                    ? (pricing.selected_strategy || 'Pending recommendation')
                    : ((marketplace.recommended_channels || []).join(' · ') || 'Pending recommendation')}</h3>
                </div>
                <span className={`strategy-approval ${isPricing && pricing.review_required ? 'is-required' : ''}`}>
                  {isPricing ? (pricing.review_status || 'PENDING_REVIEW') : 'Ready for outreach'}
                </span>
              </div>
              <p className="strategy-rationale">
                {isPricing
                  ? (result?.strategy?.reason || 'Price band derived from cost, age, demand and comparable sales signals.')
                  : (marketplace.reasoning || 'Channels ranked by buyer fit, response history and segment demand.')}
              </p>
              <div className="strategy-chip-row">
                {isPricing
                  ? Object.keys(pricing.strategies || {}).map((key) => <span key={key}>{pricing.strategies?.[key]?.name || key}</span>)
                  : (marketplace.recommended_channels || []).map((channel) => <span key={channel}>{channel}</span>)}
              </div>
            </section>

            <section className="strategy-card">
              <div className="strategy-card-heading">
                <div>
                  <span className="strategy-card-kicker">{isPricing ? 'Commercial Guardrails' : 'Buyer Segmentation'}</span>
                  <h3>{isPricing ? 'Price controls' : 'Where demand sits'}</h3>
                </div>
                {isPricing && <span className="strategy-price-review">{pricing.review_status || 'PENDING_REVIEW'}</span>}
              </div>
              {isPricing ? (
                <div className="strategy-price-grid">
                  <div><span>Current Cost</span><strong>AED {pricing.cost_reference_price ?? '—'}</strong></div>
                  <div><span>Recommended Price</span><strong>AED {pricing.recommended_list_price ?? '—'}</strong></div>
                  <div><span>Discount</span><strong>{discountBasis.min ?? '—'}-{discountBasis.max ?? '—'}%</strong></div>
                  <div><span>Minimum Price</span><strong>AED {pricing.floor_price ?? '—'}</strong></div>
                </div>
              ) : (
                <div className="strategy-price-grid">
                  <div><span>Primary Segment</span><strong>{result?.buyer_segmentation?.primary_segment || '—'}</strong></div>
                  <div><span>Ranked Segments</span><strong>{ranks.length || 0}</strong></div>
                  <div><span>Top Segment</span><strong>{ranks[0]?.segment || '—'}</strong></div>
                  <div><span>Top Buyer Score</span><strong>{ranks[0]?.buyer_score ?? '—'}</strong></div>
                </div>
              )}
            </section>
          </div>

          {isPricing && pricing.strategies && (
            <section className="strategy-card">
              <div className="strategy-card-heading">
                <div><span className="strategy-card-kicker">Available Pricing Strategies</span><h3>Compare price routes</h3></div>
                <span className="strategy-card-caption">Ordered by strategy fit</span>
              </div>
              <div className="agent-table-wrap">
                <table className="agent-table">
                  <thead><tr><th>Strategy</th><th>List Price (AED)</th><th>Floor Price (AED)</th></tr></thead>
                  <tbody>{Object.entries(pricing.strategies).map(([key, value]) => (
                    <tr key={key}>
                      <td>{value.name || key}</td>
                      <td>{value.recommended_list_price ?? 'Not Available'}</td>
                      <td>{value.floor_price ?? 'Not Available'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          )}

          {!isPricing && ranks.length > 0 && (
            <section className="strategy-card">
              <div className="strategy-card-heading">
                <div><span className="strategy-card-kicker">Ranked Buyer Segments</span><h3>Where to create the next enquiry</h3></div>
                <span className="strategy-card-caption">Prioritized by buyer score</span>
              </div>
              <div className="agent-table-wrap">
                <table className="agent-table">
                  <thead><tr><th>Rank</th><th>Segment</th><th>Buyer Score</th><th>Past Purchases</th><th>Response Rate</th><th>Payment Reliability</th></tr></thead>
                  <tbody>{ranks.map((row, index) => (
                    <tr key={`${row.segment || row.name || 'segment'}-${index}`}>
                      <td>{row.rank ?? index + 1}</td>
                      <td>{row.segment || row.name || 'Not Available'}</td>
                      <td>{row.buyer_score ?? row.score ?? 'Not Available'}</td>
                      <td>{row.past_purchases ?? '—'}</td>
                      <td>{row.response_rate ?? '—'}</td>
                      <td>{row.payment_reliability ?? '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      ) : (
        uploadRows.length === 0 && (
          <div className="agent-empty strategy-empty">
            Enter an SKU or upload an inventory file to generate {isPricing ? 'pricing' : 'marketplace'} recommendations.
          </div>
        )
      )}
    </div>
  );
};

export default RecommendationAgentPage;
