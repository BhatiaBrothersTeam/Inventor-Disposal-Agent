import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  classifyItem,
  fetchAgentUploadDetail,
  fetchAgentUploads,
  generateStrategy,
  processAgentUpload,
  reviewStrategyPricing,
} from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { downloadAgentTemplateCsv, validateAgentUploadRecords } from '../../utils/agentUploadTemplates';
import { downloadCsvFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import ClassificationControls from './ClassificationControls';
import './AgentPages.css';

const StrategyPage = () => {
  const { hasFeature } = useAuth();
  const [pageMode, setPageMode] = useState('single');
  const [outreachTab, setOutreachTab] = useState('WhatsApp');
  const [copiedOutreach, setCopiedOutreach] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [sku, setSku] = useState('');
  const [classification, setClassification] = useState(null);
  const [strategy, setStrategy] = useState(null);
  const [pricingReview, setPricingReview] = useState({
    selectedStrategy: 'discount_tiering',
    recommendedListPrice: '',
    floorPrice: '',
    notes: '',
  });
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadRows, setUploadRows] = useState([]);
  const [uploadFailures, setUploadFailures] = useState([]);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetchAgentUploads('strategy', 20)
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

  useEffect(() => {
    if (!strategy?.pricing_recommendation) {
      setPricingReview({
        selectedStrategy: 'discount_tiering',
        recommendedListPrice: '',
        floorPrice: '',
        notes: '',
      });
      return;
    }
    const selected = strategy.pricing_recommendation.selected_strategy || 'discount_tiering';
    const block = strategy.pricing_recommendation.strategies?.[selected] || {};
    setPricingReview({
      selectedStrategy: selected,
      recommendedListPrice: String(
        block.recommended_list_price
          ?? strategy.pricing_recommendation.recommended_list_price
          ?? strategy.suggested_list_price
          ?? ''
      ),
      floorPrice: String(
        block.floor_price
          ?? strategy.pricing_recommendation.floor_price
          ?? strategy.floor_price
          ?? ''
      ),
      notes: strategy.pricing_recommendation.review_notes || '',
    });
  }, [strategy]);

  const parseUploadFile = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const wb = XLSX.read(event?.target?.result, { type: 'array' });
        const sheetName = wb.SheetNames[0];
        if (!sheetName) {
          reject(new Error('Uploaded file has no readable sheet'));
          return;
        }
        const ws = wb.Sheets[sheetName];
        resolve(XLSX.utils.sheet_to_json(ws, { defval: '' }));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Unable to parse upload file'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read upload file'));
    reader.readAsArrayBuffer(file);
  });

  const onGenerate = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku) return;
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);
    setUploadSummary(null);
    setUploadRows([]);
    setUploadFailures([]);
    setSelectedBatchId(null);

    const c = await classifyItem(cleanSku);
    if (c?.error) { setError(c.error); setLoading(false); return; }

    const s = await generateStrategy(c);
    if (s?.error) { setError(s.error); setLoading(false); return; }

    setClassification(c);
    setStrategy(s);
    setLoading(false);
  };

  const onProcessUpload = async () => {
    if (!uploadFile) return;
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);
    setUploadFailures([]);

    try {
      const records = await parseUploadFile(uploadFile);
      const validation = validateAgentUploadRecords(records, 'strategy');
      if (!validation.ok) {
        setError(validation.message || 'Invalid upload template structure.');
        setLoading(false);
        return;
      }

      const data = await processAgentUpload('strategy', uploadFile.name, records, {
        size: uploadFile.size,
        type: uploadFile.type,
        last_modified: uploadFile.lastModified,
      });
      setUploadSummary(data?.summary || null);
      setSelectedBatchId(data?.batch_id || null);
      const resultRows = Array.isArray(data?.results) ? data.results : [];
      setUploadRows(resultRows.filter((row) => row?.status === 'processed'));
      setUploadFailures(
        resultRows
          .filter((row) => row?.status === 'failed')
          .map((row) => ({
            row_number: row?.row_number,
            sku: row?.sku || 'Not Available',
            error: row?.error || 'Row processing failed',
          }))
      );

      const refreshed = await fetchAgentUploads('strategy', 20);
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

  const onOpenBatch = async (batchId) => {
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);
    try {
      const data = await fetchAgentUploadDetail('strategy', batchId);
      const rows = (data?.items || [])
        .filter((item) => item.status === 'processed')
        .map((item) => ({
          row_number: item.row_number,
          sku: item.sku,
          output: item.output_payload,
        }));
      const failed = (data?.items || [])
        .filter((item) => item.status === 'failed')
        .map((item) => ({
          row_number: item.row_number,
          sku: item.sku || 'Not Available',
          error: item.error_message || 'Row processing failed',
        }));
      setUploadRows(rows);
      setUploadFailures(failed);
      setSelectedBatchId(batchId);
      setUploadSummary({
        total_records: data?.batch?.total_records || 0,
        processed_records: data?.batch?.processed_records || 0,
        failed_records: data?.batch?.failed_records || 0,
        status: data?.batch?.status || 'unknown',
      });
    } catch (err) {
      setError(err?.message || 'Failed to load batch details');
    } finally {
      setLoading(false);
    }
  };

  const escalation = strategy?.escalation || 'None';
  const canApprovePricing = hasFeature('strategy_agent.approve') || hasFeature('strategy_agent.edit');

  const onSavePricingReview = async () => {
    if (!classification || !strategy || !strategy?.pricing_recommendation) return;
    const listPrice = Number(pricingReview.recommendedListPrice);
    const floorPrice = Number(pricingReview.floorPrice);
    if (Number.isNaN(listPrice) || Number.isNaN(floorPrice)) {
      setError('Recommended list price and floor price must be valid numbers.');
      return;
    }
    setReviewSaving(true);
    setError('');
    try {
      const response = await reviewStrategyPricing(classification, strategy, {
        selected_strategy: pricingReview.selectedStrategy,
        recommended_list_price: listPrice,
        floor_price: floorPrice,
        notes: pricingReview.notes,
      });
      if (response?.error) {
        setError(response.error);
      } else {
        setStrategy(response?.strategy || strategy);
      }
    } finally {
      setReviewSaving(false);
    }
  };

  const buildStrategyExportRows = () => {
    if (uploadRows.length > 0) {
      return uploadRows.map((row) => {
        const payload = row.output || {};
        const cls = payload.classification || {};
        const stg = payload.strategy || {};
        return {
          row_number: row.row_number,
          sku: row.sku || cls.sku || 'Not Available',
          tier: cls.classification_tier || 'Not Available',
          primary_strategy: stg.new_assigned_strategy || stg.strategy || 'Not Available',
          pricing_strategy: stg?.pricing_recommendation?.selected_strategy || 'Not Available',
          list_price: stg?.suggested_list_price ?? stg?.pricing_recommendation?.recommended_list_price ?? 'Not Available',
          floor_price: stg?.floor_price ?? stg?.pricing_recommendation?.floor_price ?? 'Not Available',
          review_status: stg?.pricing_recommendation?.review_status || 'PENDING_REVIEW',
          target_segment: stg.new_target_segment || 'Not Available',
          next_action: stg.next_action || 'Not Available',
          risk_level: stg.risk_level || stg.risk || 'Not Available',
          confidence_score: stg.confidence_score ?? stg.confidence ?? 'Not Available',
        };
      });
    }

    if (classification || strategy) {
      return [{
        row_number: 1,
        sku: classification?.sku || 'Not Available',
        tier: classification?.classification_tier || 'Not Available',
        primary_strategy: strategy?.new_assigned_strategy || strategy?.strategy || 'Not Available',
        pricing_strategy: strategy?.pricing_recommendation?.selected_strategy || 'Not Available',
        list_price: strategy?.suggested_list_price ?? strategy?.pricing_recommendation?.recommended_list_price ?? 'Not Available',
        floor_price: strategy?.floor_price ?? strategy?.pricing_recommendation?.floor_price ?? 'Not Available',
        review_status: strategy?.pricing_recommendation?.review_status || 'PENDING_REVIEW',
        target_segment: strategy?.new_target_segment || 'Not Available',
        next_action: strategy?.next_action || 'Not Available',
        risk_level: strategy?.risk_level || strategy?.risk || 'Not Available',
        confidence_score: strategy?.confidence_score ?? strategy?.confidence ?? 'Not Available',
      }];
    }

    return [];
  };

  const onExportCsv = () => {
    const rows = buildStrategyExportRows();
    if (!rows.length) return;
    downloadCsvFromRows('strategy-agent-report.csv', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'SKU', key: 'sku' },
      { header: 'Tier', key: 'tier' },
      { header: 'Primary Strategy', key: 'primary_strategy' },
      { header: 'Pricing Strategy', key: 'pricing_strategy' },
      { header: 'List Price (AED)', key: 'list_price' },
      { header: 'Floor Price (AED)', key: 'floor_price' },
      { header: 'Review Status', key: 'review_status' },
      { header: 'Target Segment', key: 'target_segment' },
      { header: 'Next Action', key: 'next_action' },
      { header: 'Risk Level', key: 'risk_level' },
      { header: 'Confidence Score', key: 'confidence_score' },
    ], { agent: 'Strategy Agent', agentKey: 'strategy', reportType: 'Strategy Export' });
  };

  const onExportPdf = () => {
    const rows = buildStrategyExportRows();
    if (!rows.length) return;
    downloadPdfFromRows('strategy-agent-report.pdf', 'Strategy Agent Report', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'SKU', key: 'sku' },
      { header: 'Tier', key: 'tier' },
      { header: 'Primary Strategy', key: 'primary_strategy' },
      { header: 'Pricing Strategy', key: 'pricing_strategy' },
      { header: 'List Price (AED)', key: 'list_price' },
      { header: 'Floor Price (AED)', key: 'floor_price' },
      { header: 'Review Status', key: 'review_status' },
      { header: 'Target Segment', key: 'target_segment' },
      { header: 'Next Action', key: 'next_action' },
      { header: 'Risk Level', key: 'risk_level' },
      { header: 'Confidence Score', key: 'confidence_score' },
    ], { agent: 'Strategy Agent', agentKey: 'strategy', reportType: 'Strategy Export' });
  };

  const pricing = strategy?.pricing_recommendation || {};
  const discountRange = strategy?.discount_range || {};
  const confidence = strategy?.confidence_score ?? strategy?.confidence;
  const riskLevel = strategy?.risk_level || strategy?.risk || 'MEDIUM';
  const classificationTier = classification?.classification_tier || classification?.classification || 'Not Available';
  const channels = [
    ...(strategy?.new_marketplaces || []).map((channel) => ({ name: channel, priority: 'High' })),
    { name: 'WhatsApp', priority: 'High' },
    { name: 'Email Campaign', priority: 'Medium' },
    { name: 'LinkedIn', priority: 'Medium' },
    { name: 'Direct Calls', priority: 'Medium' },
    { name: 'Existing Customers', priority: 'High' },
    { name: 'Dormant Customers', priority: 'Low' },
    { name: 'Traders / Distributors', priority: 'Medium' },
  ].filter((channel, index, list) => list.findIndex((item) => item.name === channel.name) === index);
  const outreachContent = {
    WhatsApp: `Hello, we have ${classification?.sku || 'this inventory item'} available for ${strategy?.new_target_segment || 'qualified buyers'}. Please let us know if you would like the current stock and pricing details.`,
    Email: `Subject: Availability: ${classification?.sku || 'Aged inventory'}\n\nWe are reaching out with an available inventory opportunity. The recommended route is ${strategy?.new_assigned_strategy || 'a targeted disposal strategy'} with pricing subject to approval.`,
    LinkedIn: `Inventory opportunity: ${classification?.sku || 'aged inventory'} available for ${strategy?.new_target_segment || 'industrial buyers'}. Message us for quantity, condition and commercial terms.`,
    'Marketplace Listing': `${classification?.sku || 'Inventory item'} | ${strategy?.new_target_segment || 'Industrial stock'} | ${strategy?.suggested_list_price ? `AED ${strategy.suggested_list_price}` : 'Price on request'}`,
    'Call Script': `Open with the ${classification?.sku || 'inventory item'} availability, confirm buyer fit, then discuss ${strategy?.new_assigned_strategy || 'the recommended disposal route'} and next steps.`,
  };
  const copyOutreach = async () => {
    try {
      await navigator.clipboard.writeText(outreachContent[outreachTab]);
      setCopiedOutreach(true);
      window.setTimeout(() => setCopiedOutreach(false), 1600);
    } catch {
      setCopiedOutreach(false);
    }
  };

  return (
    <div className="agent-page strategy-page">
      <div className="strategy-page__header">
        <div>
          <div className="strategy-page__eyebrow">Inventory Disposal Strategy</div>
          <h1>Strategy Agent</h1>
          <p>AI-powered multi-channel disposal strategy for aged inventory</p>
        </div>
        <div className="strategy-page__header-actions">
          <span className="strategy-status"><span /> AI Agent Active</span>
          {(uploadRows.length > 0 || classification || strategy) && (
            <div className="agent-export-actions">
              <button className="agent-button agent-button--secondary" onClick={onExportCsv}>Export CSV</button>
              <button className="agent-button" onClick={onExportPdf}>Download PDF</button>
            </div>
          )}
        </div>
      </div>

      <div className="strategy-mode-tabs" role="tablist" aria-label="Strategy analysis mode">
        {[['single', 'Single SKU'], ['brand', 'Brand / Category'], ['bulk', 'Bulk Inventory']].map(([key, label]) => (
          <button key={key} className={pageMode === key ? 'is-active' : ''} onClick={() => setPageMode(key)}>{label}</button>
        ))}
      </div>

      {pageMode !== 'bulk' ? (
        <section className="strategy-input-panel">
          <div className="strategy-panel-heading"><div><span className="strategy-step">01</span><div><h2>{pageMode === 'single' ? 'Single SKU Analysis' : 'Brand / Category Analysis'}</h2><p>{pageMode === 'single' ? 'Start with one inventory item and build a guided disposal route.' : 'Use the classification controls to inspect a wider commercial segment.'}</p></div></div><span className="strategy-panel-note">Inventory + buyer signals</span></div>
          {pageMode === 'single' && <div className="strategy-search-row"><input className="agent-input" value={sku} onChange={(e) => setSku(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onGenerate()} placeholder="Search SKU / Item Code" /><button className="agent-button" onClick={onGenerate} disabled={loading || !sku.trim()}>{loading ? 'Analyzing inventory, buyer history, pricing and channels...' : 'Generate Strategy'}</button></div>}
          <ClassificationControls agentName="Strategy" processingLabel="Analyzing inventory, buyer history, pricing and channels" />
          {error && <div className="agent-error">{error}</div>}
        </section>
      ) : (
        <section className="strategy-input-panel">
          <div className="strategy-panel-heading"><div><span className="strategy-step">01</span><div><h2>Bulk Inventory</h2><p>Upload a validated inventory file to generate strategies in one controlled batch.</p></div></div><span className="strategy-panel-note">CSV / XLSX</span></div>
          <div className={`strategy-dropzone ${isDragging ? 'is-dragging' : ''}`} onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={onDropUpload}>
            <input id="strategy-upload" type="file" accept=".csv,.xlsx,.xls" onChange={(e) => setUploadFile(e.target.files?.[0] || null)} />
            <label htmlFor="strategy-upload"><strong>{uploadFile?.name || 'Drop your inventory file here'}</strong><span>or click to browse CSV, XLSX or XLS</span></label>
          </div>
          <div className="strategy-upload-actions"><button className="agent-button agent-button--secondary" onClick={() => downloadAgentTemplateCsv('strategy')} disabled={loading}>Download Template</button><button className="agent-button" onClick={onProcessUpload} disabled={loading || !uploadFile}>{loading ? 'Processing...' : 'Upload & Generate Strategies'}</button></div>
          {error && <div className="agent-error">{error}</div>}
        </section>
      )}

      {uploadHistory.length > 0 && (pageMode === 'bulk' || uploadSummary) && <section className="strategy-secondary-section"><div className="strategy-section-heading"><div><span className="strategy-step">02</span><div><h2>Batch history</h2><p>Review prior strategy runs and reopen their results.</p></div></div></div><div className="agent-table-wrap"><table className="agent-table strategy-history-table"><thead><tr><th>Batch</th><th>File</th><th>Status</th><th>Processed</th><th>Failed</th><th>Created</th><th>Action</th></tr></thead><tbody>{uploadHistory.map((row) => <tr key={row.id}><td>#{row.id}</td><td>{row.file_name || 'Not Available'}</td><td><span className={`strategy-status-badge strategy-status-badge--${String(row.status || '').toLowerCase().replaceAll('_', '-')}`}>{row.status || 'Unknown'}</span></td><td>{row.processed_records ?? 0}</td><td>{row.failed_records ?? 0}</td><td>{row.created_at ? new Date(row.created_at).toLocaleDateString() : '—'}</td><td><button className="agent-button agent-button--secondary" onClick={() => onOpenBatch(row.id)}>Open</button></td></tr>)}</tbody></table></div></section>}

      {uploadSummary && <div className="strategy-batch-summary">Batch #{selectedBatchId} <strong>{uploadSummary.processed_records ?? 0} processed</strong><span>{uploadSummary.failed_records ?? 0} failed</span><span>{uploadSummary.status || 'unknown'}</span></div>}
      {uploadRows.length > 0 && <section className="strategy-secondary-section"><div className="strategy-section-heading"><div><span className="strategy-step">03</span><div><h2>Processed strategies</h2><p>Batch output is available for review and export.</p></div></div></div><div className="agent-table-wrap"><table className="agent-table"><thead><tr><th>Row</th><th>SKU</th><th>Tier</th><th>Strategy</th><th>List Price</th><th>Floor Price</th><th>Review</th><th>Next Action</th></tr></thead><tbody>{uploadRows.map((row) => { const payload = row.output || {}; const cls = payload.classification || {}; const stg = payload.strategy || {}; return <tr key={`${row.row_number}-${row.sku || 'sku'}`}><td>{row.row_number}</td><td>{row.sku || cls.sku || 'Not Available'}</td><td>{cls.classification_tier || 'Not Available'}</td><td>{stg.new_assigned_strategy || stg.strategy || 'Not Available'}</td><td>{stg.suggested_list_price ?? stg?.pricing_recommendation?.recommended_list_price ?? 'Not Available'}</td><td>{stg.floor_price ?? stg?.pricing_recommendation?.floor_price ?? 'Not Available'}</td><td>{stg?.pricing_recommendation?.review_status || 'PENDING_REVIEW'}</td><td>{stg.next_action || 'Not Available'}</td></tr>; })}</tbody></table></div></section>}
      {uploadFailures.length > 0 && <div className="strategy-warning-panel"><strong>{uploadFailures.length} rows need attention</strong>{uploadFailures.slice(0, 3).map((row) => <span key={`${row.row_number}-${row.sku}`}>Row {row.row_number}: {row.error}</span>)}</div>}

      {(classification || strategy) ? <div className="strategy-results">
        <div className="strategy-results__heading"><div><span className="strategy-step">02</span><div><h2>Strategy results</h2><p>{classification?.sku || 'Selected inventory'} is ready for commercial action.</p></div></div><span className="strategy-results__sku">{classification?.sku || 'SKU'}</span></div>
        <div className="strategy-summary-grid">{[['Classification', classificationTier, 'teal'], ['Priority Score', `${classification?.priority_score ?? '—'} / 100`, 'blue'], ['Risk Level', riskLevel, 'red'], ['Confidence Score', confidence != null ? `${confidence}${Number(confidence) <= 1 ? '' : ' / 100'}` : '—', 'purple'], ['Urgency', strategy?.urgency || '—', 'orange']].map(([label, value, tone]) => <div className={`strategy-summary-card strategy-summary-card--${tone}`} key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>

        <div className="strategy-results-grid"><section className="strategy-card strategy-card--hero"><div className="strategy-card-heading"><div><span className="strategy-card-kicker">Recommended Disposal Strategy</span><h3>{strategy?.primary_strategy || strategy?.new_assigned_strategy || strategy?.strategy || 'Pending recommendation'}</h3></div><span className={`strategy-approval ${strategy?.approval_required ? 'is-required' : ''}`}>{strategy?.approval_required ? 'Approval Required' : 'Ready for review'}</span></div><p className="strategy-rationale">{strategy?.reason || strategy?.reasoning || 'The recommendation is being assembled from inventory, buyer and pricing signals.'}</p><div className="strategy-chip-row">{(strategy?.secondary_strategies || []).length > 0 ? strategy.secondary_strategies.map((item) => <span key={item}>{item}</span>) : <span>{strategy?.new_target_segment || 'Target segment pending'}</span>}<span>{strategy?.escalation_target || escalation}</span></div></section>
          <section className="strategy-card"><div className="strategy-card-heading"><div><span className="strategy-card-kicker">Pricing Recommendation</span><h3>Commercial guardrails</h3></div><span className="strategy-price-review">{pricing.review_status || 'PENDING_REVIEW'}</span></div><div className="strategy-price-grid"><div><span>Current Cost</span><strong>AED {pricing.cost_reference_price ?? '—'}</strong></div><div><span>Suggested Selling Price</span><strong>AED {pricing.recommended_list_price ?? strategy?.suggested_list_price ?? '—'}</strong></div><div><span>Discount</span><strong>{discountRange.min_percent ?? pricing.basis?.discount_range_percent?.min ?? '—'}-{discountRange.max_percent ?? pricing.basis?.discount_range_percent?.max ?? '—'}%</strong></div><div><span>Minimum Price</span><strong>AED {pricing.floor_price ?? strategy?.floor_price ?? '—'}</strong></div></div>{canApprovePricing && <div className="strategy-review-controls"><select className="agent-input" value={pricingReview.selectedStrategy} onChange={(e) => { const nextStrategy = e.target.value; const nextBlock = pricing.strategies?.[nextStrategy] || {}; setPricingReview((prev) => ({ ...prev, selectedStrategy: nextStrategy, recommendedListPrice: String(nextBlock.recommended_list_price ?? prev.recommendedListPrice ?? ''), floorPrice: String(nextBlock.floor_price ?? prev.floorPrice ?? '') })); }}>{Object.keys(pricing.strategies || {}).map((key) => <option key={key} value={key}>{pricing.strategies?.[key]?.name || key}</option>)}</select><input className="agent-input" type="number" value={pricingReview.recommendedListPrice} onChange={(e) => setPricingReview((prev) => ({ ...prev, recommendedListPrice: e.target.value }))} placeholder="Suggested price" /><input className="agent-input" type="number" value={pricingReview.floorPrice} onChange={(e) => setPricingReview((prev) => ({ ...prev, floorPrice: e.target.value }))} placeholder="Minimum price" /><button className="agent-button" onClick={onSavePricingReview} disabled={reviewSaving || loading}>{reviewSaving ? 'Saving...' : 'Approve & Save'}</button></div>}</section>
        </div>

        <section className="strategy-card"><div className="strategy-card-heading"><div><span className="strategy-card-kicker">Recommended Channels</span><h3>Where to create the next enquiry</h3></div><span className="strategy-card-caption">Prioritized by fit</span></div><div className="strategy-channel-grid">{channels.map((channel) => <button key={channel.name} className="strategy-channel-card"><span className="strategy-channel-icon">{channel.name.slice(0, 1)}</span><span><strong>{channel.name}</strong><small>{channel.priority} priority</small></span><span className="strategy-channel-arrow">→</span></button>)}</div></section>

        <section className="strategy-card"><div className="strategy-card-heading"><div><span className="strategy-card-kicker">Outreach Content</span><h3>Ready-to-edit buyer messaging</h3></div><span className="strategy-card-caption">AI-generated draft</span></div><div className="strategy-outreach-tabs">{Object.keys(outreachContent).map((tab) => <button key={tab} className={outreachTab === tab ? 'is-active' : ''} onClick={() => setOutreachTab(tab)}>{tab}</button>)}</div><textarea className="strategy-outreach-editor" value={outreachContent[outreachTab]} readOnly aria-label={`${outreachTab} draft`} /><div className="strategy-outreach-actions"><button className="agent-button agent-button--secondary" onClick={copyOutreach}>{copiedOutreach ? 'Copied' : 'Copy'}</button><button className="agent-button agent-button--secondary">Regenerate</button><button className="agent-button">Approve</button></div></section>

        <div className="strategy-lower-grid"><section className="strategy-card"><div className="strategy-card-heading"><div><span className="strategy-card-kicker">Action Plan</span><h3>Move this item forward</h3></div></div><div className="strategy-timeline">{[['Today', strategy?.next_action || 'Confirm strategy and buyer fit'], ['Within 24 Hours', 'Approve pricing and select primary channel'], ['Within 3 Days', 'Launch outreach and log enquiries'], ['Within 7 Days', 'Review response and escalate if needed']].map(([time, task], index) => <div className="strategy-timeline-item" key={time}><span className="strategy-timeline-dot">{index + 1}</span><div><strong>{time}</strong><p>{task}</p><small>Owner: Strategy Agent · <button>Open action</button></small></div></div>)}</div></section><section className="strategy-card"><div className="strategy-card-heading"><div><span className="strategy-card-kicker">Commercial Guardrails</span><h3>Approval and release controls</h3></div></div><ul className="strategy-guardrails"><li>Payment confirmation required before goods release</li><li>Default term: EXW Dubai / Jebel Ali</li><li>Aged or clearance goods may be sold as-is</li><li>Below-cost pricing requires Division Head + Finance approval</li><li>Export sales require advance payment or confirmed LC unless approved</li></ul></section></div>
      </div> : <div className="agent-empty strategy-empty">Enter an SKU and click Generate Strategy to view the decision dashboard.</div>}
    </div>
  );
};

export default StrategyPage;
