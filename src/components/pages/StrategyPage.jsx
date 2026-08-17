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
import { downloadExcelFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import './AgentPages.css';

const ESCALATION_COLOR = { CEO: 'red', 'Sales Manager': 'orange', None: 'green' };

const StrategyPage = () => {
  const { hasFeature } = useAuth();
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
  const escColor = ESCALATION_COLOR[escalation] || 'gray';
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

  const onExportExcel = () => {
    const rows = buildStrategyExportRows();
    if (!rows.length) return;
    downloadExcelFromRows('strategy-agent-report.xlsx', rows, [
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
    ]);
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
    ]);
  };

  return (
    <div className="agent-page">
      <div className="agent-header">
        <h1>Strategy Agent <span className="agent-version">v4.0 — Weekly Strategy Engine</span></h1>
        <p>Re-assigns disposal strategies for aged SKUs based on Target Control + Learning DB.</p>
      </div>

      <div className="agent-input-card">
        <label className="agent-label">SKU / Item Code</label>
        <div className="agent-input-row">
          <input
            className="agent-input"
            type="text"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onGenerate()}
            placeholder="Enter SKU or item code"
          />
          <button className="agent-button" onClick={onGenerate} disabled={loading || !sku.trim()}>
            {loading ? 'Generating…' : 'Generate Strategy'}
          </button>
        </div>
        {error && <div className="agent-error">{error}</div>}
      </div>

      <div className="agent-input-card" style={{ marginTop: 12 }}>
        <label className="agent-label">Upload Inventory File (CSV / XLSX)</label>
        <div className="agent-input-row">
          <input
            className="agent-input"
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
          />
          <button className="agent-button" onClick={onProcessUpload} disabled={loading || !uploadFile}>
            {loading ? 'Processing…' : 'Upload & Generate Strategy'}
          </button>
          <button
            className="agent-button agent-button--secondary"
            onClick={() => downloadAgentTemplateCsv('strategy')}
            disabled={loading}
          >
            Download Template
          </button>
        </div>
        <div className="agent-output-card" style={{ marginTop: 12, background: '#f8fafc' }}>
          <h3>Upload Format</h3>
          <ul className="agent-list">
            <li>Mandatory: sku_code</li>
            <li>Mandatory: display_name</li>
            <li>Mandatory: subsidiary</li>
            <li>Mandatory: agency_brand</li>
            <li>Mandatory: sum_on_hand</li>
            <li>Mandatory: avg_cost</li>
            <li>Use the Download Template button to get the exact required structure.</li>
          </ul>
        </div>
        {uploadHistory.length > 0 && (
          <div className="agent-table-wrap" style={{ marginTop: 12 }}>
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
                    <td>{row.file_name || 'Not Available'}</td>
                    <td>{row.status || 'Not Available'}</td>
                    <td>{row.processed_records ?? 0}</td>
                    <td>{row.failed_records ?? 0}</td>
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
        )}
      </div>

      {uploadSummary && (
        <div className="agent-summary-grid">
          <div className="agent-output-card"><h3>Upload Batch</h3><div className="agent-summary-value">{selectedBatchId ?? 'Not Available'}</div></div>
          <div className="agent-output-card"><h3>Total Records</h3><div className="agent-summary-value">{uploadSummary.total_records ?? 0}</div></div>
          <div className="agent-output-card"><h3>Processed</h3><div className="agent-summary-value">{uploadSummary.processed_records ?? 0}</div></div>
          <div className="agent-output-card"><h3>Failed</h3><div className="agent-summary-value">{uploadSummary.failed_records ?? 0}</div></div>
          <div className="agent-output-card"><h3>Status</h3><div className="agent-summary-value">{uploadSummary.status || 'unknown'}</div></div>
        </div>
      )}

      {(uploadRows.length > 0 || classification || strategy) && (
        <div className="agent-table-toolbar" style={{ marginTop: 12 }}>
          <div className="agent-export-actions">
            <button className="agent-button agent-button--secondary" onClick={onExportExcel}>Export Excel</button>
            <button className="agent-button agent-button--secondary" onClick={onExportPdf}>Export PDF</button>
          </div>
        </div>
      )}

      {uploadRows.length > 0 && (
        <div className="agent-output-card agent-output-card--full" style={{ marginTop: 14 }}>
          <h3>Uploaded Strategy Output</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>SKU</th>
                  <th>Tier</th>
                  <th>Strategy</th>
                      <th>List Price</th>
                      <th>Floor Price</th>
                      <th>Review</th>
                  <th>Segment</th>
                  <th>Next Action</th>
                </tr>
              </thead>
              <tbody>
                {uploadRows.map((row) => {
                  const payload = row.output || {};
                  const cls = payload.classification || {};
                  const stg = payload.strategy || {};
                  return (
                    <tr key={`${row.row_number}-${row.sku || 'sku'}`}>
                      <td>{row.row_number}</td>
                      <td>{row.sku || cls.sku || 'Not Available'}</td>
                      <td>{cls.classification_tier || 'Not Available'}</td>
                      <td>{stg.new_assigned_strategy || stg.strategy || 'Not Available'}</td>
                      <td>{stg.suggested_list_price ?? stg?.pricing_recommendation?.recommended_list_price ?? 'Not Available'}</td>
                      <td>{stg.floor_price ?? stg?.pricing_recommendation?.floor_price ?? 'Not Available'}</td>
                      <td>{stg?.pricing_recommendation?.review_status || 'PENDING_REVIEW'}</td>
                      <td>{stg.new_target_segment || 'Not Available'}</td>
                      <td>{stg.next_action || 'Not Available'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {uploadFailures.length > 0 && (
        <div className="agent-output-card agent-output-card--full" style={{ marginTop: 14 }}>
          <h3>Failed Rows</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>SKU</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {uploadFailures.map((row) => (
                  <tr key={`failed-${row.row_number}-${row.sku}`}>
                    <td>{row.row_number}</td>
                    <td>{row.sku}</td>
                    <td>{row.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(classification || strategy) ? (
        <div className="agent-output">
          {/* ── Classification snapshot ── */}
          {classification && (
            <div className="agent-output-card">
              <h3>Classification Snapshot</h3>
              <div className="agent-kv"><span>SKU</span><strong>{classification.sku || '—'}</strong></div>
              <div className="agent-kv"><span>Tier</span><strong>{classification.classification_tier || '—'}</strong></div>
              <div className="agent-kv"><span>Age Bucket</span><strong>{classification.age_bucket || '—'}</strong></div>
              <div className="agent-kv"><span>Priority Score</span><strong>{classification.priority_score ?? '—'} / 100</strong></div>
              {classification.metrics && (
                <>
                  <div className="agent-kv"><span>On Hand</span><strong>{classification.metrics.on_hand ?? '—'}</strong></div>
                  <div className="agent-kv"><span>Age Days</span><strong>{classification.metrics.age_days != null ? `${classification.metrics.age_days}d` : 'Unknown'}</strong></div>
                  <div className="agent-kv">
                    <span>Zero Velocity</span>
                    <span className={`agent-badge ${classification.metrics.zero_velocity ? 'agent-badge--red' : 'agent-badge--green'}`}>
                      {classification.metrics.zero_velocity ? 'Yes' : 'No'}
                    </span>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── Strategy assignment ── */}
          {strategy && (
            <div className="agent-output-card">
              <h3>Strategy Assignment</h3>
              <div className="agent-kv"><span>Strategy</span><strong>{strategy.new_assigned_strategy || '—'}</strong></div>
              <div className="agent-kv"><span>Target Segment</span><strong>{strategy.new_target_segment || '—'}</strong></div>
              <div className="agent-kv"><span>Discount Band</span><strong>{strategy.discount_band || '—'}</strong></div>
              <div className="agent-kv"><span>Suggested List Price</span><strong>{strategy.suggested_list_price != null ? `AED ${strategy.suggested_list_price}` : '—'}</strong></div>
              <div className="agent-kv"><span>Floor Price</span><strong>{strategy.floor_price != null ? `AED ${strategy.floor_price}` : '—'}</strong></div>
              <div className="agent-kv"><span>Price Review</span><strong>{strategy?.pricing_recommendation?.review_status || 'PENDING_REVIEW'}</strong></div>
              <div className="agent-kv">
                <span>Escalation</span>
                <span className={`agent-badge agent-badge--${escColor}`}>{escalation}</span>
              </div>
              <div className="agent-kv"><span>Next Action</span><strong>{strategy.next_action || '—'}</strong></div>
            </div>
          )}

          {strategy?.pricing_recommendation && (
            <div className="agent-output-card agent-output-card--full">
              <h3>Pricing Recommendation</h3>
              <div className="agent-kv"><span>Selected Strategy</span><strong>{strategy.pricing_recommendation.selected_strategy || 'discount_tiering'}</strong></div>
              <div className="agent-kv"><span>Historical Reference</span><strong>{strategy.pricing_recommendation.historical_reference_price != null ? `AED ${strategy.pricing_recommendation.historical_reference_price}` : '—'}</strong></div>
              <div className="agent-kv"><span>Comparable Reference</span><strong>{strategy.pricing_recommendation.comparable_reference_price != null ? `AED ${strategy.pricing_recommendation.comparable_reference_price}` : '—'}</strong></div>
              <div className="agent-kv"><span>Cost Reference</span><strong>{strategy.pricing_recommendation.cost_reference_price != null ? `AED ${strategy.pricing_recommendation.cost_reference_price}` : '—'}</strong></div>
              <div className="agent-table-wrap" style={{ marginTop: 10 }}>
                <table className="agent-table">
                  <thead>
                    <tr>
                      <th>Pricing Strategy</th>
                      <th>List Price (AED)</th>
                      <th>Floor Price (AED)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(strategy.pricing_recommendation.strategies || {}).map(([key, value]) => (
                      <tr key={key}>
                        <td>{value?.name || key}</td>
                        <td>{value?.recommended_list_price ?? 'Not Available'}</td>
                        <td>{value?.floor_price ?? 'Not Available'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canApprovePricing ? (
                <div style={{ marginTop: 12 }}>
                  <div className="agent-input-row" style={{ marginBottom: 8 }}>
                    <select
                      className="agent-input"
                      value={pricingReview.selectedStrategy}
                      onChange={(e) => {
                        const nextStrategy = e.target.value;
                        const nextBlock = strategy.pricing_recommendation.strategies?.[nextStrategy] || {};
                        setPricingReview((prev) => ({
                          ...prev,
                          selectedStrategy: nextStrategy,
                          recommendedListPrice: String(nextBlock.recommended_list_price ?? prev.recommendedListPrice ?? ''),
                          floorPrice: String(nextBlock.floor_price ?? prev.floorPrice ?? ''),
                        }));
                      }}
                    >
                      {Object.keys(strategy.pricing_recommendation.strategies || {}).map((key) => (
                        <option key={key} value={key}>{strategy.pricing_recommendation.strategies?.[key]?.name || key}</option>
                      ))}
                    </select>
                    <input
                      className="agent-input"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Recommended list price"
                      value={pricingReview.recommendedListPrice}
                      onChange={(e) => setPricingReview((prev) => ({ ...prev, recommendedListPrice: e.target.value }))}
                    />
                    <input
                      className="agent-input"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Floor price"
                      value={pricingReview.floorPrice}
                      onChange={(e) => setPricingReview((prev) => ({ ...prev, floorPrice: e.target.value }))}
                    />
                  </div>
                  <textarea
                    className="agent-input"
                    rows={3}
                    placeholder="Review notes (optional)"
                    value={pricingReview.notes}
                    onChange={(e) => setPricingReview((prev) => ({ ...prev, notes: e.target.value }))}
                  />
                  <div style={{ marginTop: 8 }}>
                    <button
                      className="agent-button"
                      onClick={onSavePricingReview}
                      disabled={reviewSaving || loading}
                    >
                      {reviewSaving ? 'Saving Review…' : 'Approve & Save Pricing'}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="agent-reasoning" style={{ marginTop: 10 }}>
                  Pricing can be edited and approved only by users with strategy approval permissions.
                </p>
              )}
            </div>
          )}

          {/* ── Marketplaces ── */}
          {strategy?.new_marketplaces?.length > 0 && (
            <div className="agent-output-card">
              <h3>Assigned Marketplaces</h3>
              <div className="agent-tag-list">
                {strategy.new_marketplaces.map((mp) => (
                  <span key={mp} className="agent-tag">{mp}</span>
                ))}
              </div>
            </div>
          )}

          {/* ── Reasoning ── */}
          {strategy?.reasoning && (
            <div className="agent-output-card agent-output-card--full">
              <h3>Reasoning</h3>
              <p className="agent-reasoning">{strategy.reasoning}</p>
            </div>
          )}
        </div>
      ) : (
        <div className="agent-empty">Enter an SKU and click Generate Strategy to view output.</div>
      )}
    </div>
  );
};

export default StrategyPage;
