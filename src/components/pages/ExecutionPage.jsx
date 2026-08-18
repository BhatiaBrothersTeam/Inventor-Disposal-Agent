import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  classifyItem,
  executeStrategy,
  fetchAgentUploadDetail,
  fetchAgentUploads,
  generateStrategy,
  processAgentUpload,
} from '../../services/api';
import { downloadAgentTemplateCsv, validateAgentUploadRecords } from '../../utils/agentUploadTemplates';
import { downloadExcelFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import ClassificationControls from './ClassificationControls';
import './AgentPages.css';

const ExecutionPage = () => {
  const [sku, setSku] = useState('');
  const [classification, setClassification] = useState(null);
  const [strategy, setStrategy] = useState(null);
  const [execution, setExecution] = useState(null);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadRows, setUploadRows] = useState([]);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchAgentUploads('execution', 20)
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

  const onExecute = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku) return;
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);
    setExecution(null);
    setUploadSummary(null);
    setUploadRows([]);
    setSelectedBatchId(null);

    const c = await classifyItem(cleanSku);
    if (c?.error) { setError(c.error); setLoading(false); return; }

    const s = await generateStrategy(c);
    if (s?.error) { setError(s.error); setLoading(false); return; }

    const e = await executeStrategy(c, s);
    if (e?.error) { setError(e.error); setLoading(false); return; }

    setClassification(c);
    setStrategy(s);
    setExecution(e);
    setLoading(false);
  };

  const onProcessUpload = async () => {
    if (!uploadFile) return;
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);
    setExecution(null);

    try {
      const records = await parseUploadFile(uploadFile);
      const validation = validateAgentUploadRecords(records, 'execution');
      if (!validation.ok) {
        setError(validation.message || 'Invalid upload template structure.');
        setLoading(false);
        return;
      }

      const data = await processAgentUpload('execution', uploadFile.name, records, {
        size: uploadFile.size,
        type: uploadFile.type,
        last_modified: uploadFile.lastModified,
      });
      setUploadSummary(data?.summary || null);
      setSelectedBatchId(data?.batch_id || null);
      setUploadRows(Array.isArray(data?.results) ? data.results : []);

      const refreshed = await fetchAgentUploads('execution', 20);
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
    setExecution(null);
    try {
      const data = await fetchAgentUploadDetail('execution', batchId);
      const rows = (data?.items || [])
        .filter((item) => item.status === 'processed')
        .map((item) => ({
          row_number: item.row_number,
          sku: item.sku,
          output: item.output_payload,
        }));
      setUploadRows(rows);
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

  const platforms = execution?.marketplace_engine?.selected_platforms
    || (execution?.marketplace_recommendation?.platform ? [execution.marketplace_recommendation.platform] : []);

  const warmLeads = execution?.lead_generation?.warm_leads || [];

  const buildExecutionExportRows = () => {
    if (uploadRows.length > 0) {
      return uploadRows.map((row) => {
        const payload = row.output || {};
        const cls = payload.classification || {};
        const stg = payload.strategy || {};
        const exe = payload.execution || {};
        return {
          row_number: row.row_number,
          sku: row.sku || cls.sku || 'Not Available',
          tier: cls.classification_tier || 'Not Available',
          strategy: stg.new_assigned_strategy || stg.strategy || 'Not Available',
          platforms: (exe?.marketplace_engine?.selected_platforms || []).join(', ') || 'Not Available',
          next_action: exe?.master_list_updates?.next_action || exe?.timeline || 'Not Available',
          timeline: exe?.timeline || 'Not Available',
          escalation: exe?.escalation_trigger || 'Not Available',
        };
      });
    }

    if (classification || strategy || execution) {
      return [{
        row_number: 1,
        sku: classification?.sku || 'Not Available',
        tier: classification?.classification_tier || 'Not Available',
        strategy: strategy?.new_assigned_strategy || strategy?.strategy || 'Not Available',
        platforms: platforms.join(', ') || 'Not Available',
        next_action: execution?.master_list_updates?.next_action || execution?.timeline || 'Not Available',
        timeline: execution?.timeline || 'Not Available',
        escalation: execution?.escalation_trigger || 'Not Available',
      }];
    }

    return [];
  };

  const onExportExcel = () => {
    const rows = buildExecutionExportRows();
    if (!rows.length) return;
    downloadExcelFromRows('execution-agent-report.xlsx', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'SKU', key: 'sku' },
      { header: 'Tier', key: 'tier' },
      { header: 'Strategy', key: 'strategy' },
      { header: 'Platforms', key: 'platforms' },
      { header: 'Next Action', key: 'next_action' },
      { header: 'Timeline', key: 'timeline' },
      { header: 'Escalation', key: 'escalation' },
    ], { agent: 'Execution Agent', agentKey: 'execution', reportType: 'Execution Plan Export' });
  };

  const onExportPdf = () => {
    const rows = buildExecutionExportRows();
    if (!rows.length) return;
    downloadPdfFromRows('execution-agent-report.pdf', 'Execution Agent Report', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'SKU', key: 'sku' },
      { header: 'Tier', key: 'tier' },
      { header: 'Strategy', key: 'strategy' },
      { header: 'Platforms', key: 'platforms' },
      { header: 'Next Action', key: 'next_action' },
      { header: 'Timeline', key: 'timeline' },
      { header: 'Escalation', key: 'escalation' },
    ]);
  };

  return (
    <div className="agent-page strategy-page agent-page--execution">
      <div className="strategy-page__header">
        <div><div className="strategy-page__eyebrow">Disposal Control Orchestrator</div><h1>Execution Agent</h1><p>Turns strategy decisions into live listings, outreach, and Master List updates.</p></div>
        <span className="strategy-status"><span /> AI Agent Active</span>
      </div>

      <ClassificationControls agentName="Execute" processingLabel="Building execution plan" />

      <div className="agent-input-card">
        <label className="agent-label">SKU / Item Code</label>
        <div className="agent-input-row">
          <input
            className="agent-input"
            type="text"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onExecute()}
            placeholder="Enter SKU or item code"
          />
          <button className="agent-button" onClick={onExecute} disabled={loading || !sku.trim()}>
            {loading ? 'Running…' : 'Generate Execution'}
          </button>
        </div>
        {error && <div className="agent-error">{error}</div>}
      </div>

      <div className="agent-input-card strategy-upload-card" style={{ marginTop: 12 }}>
        <label className="agent-label">Upload Inventory File (CSV / XLSX)</label>
        <div className="strategy-upload-zone">
          <input id="execution-upload" type="file" accept=".csv,.xlsx,.xls" onChange={(e) => setUploadFile(e.target.files?.[0] || null)} />
          <label htmlFor="execution-upload"><strong>{uploadFile?.name || 'Drop your inventory file here'}</strong><span>or click to browse CSV, XLSX or XLS</span></label>
        </div>
        <div className="agent-input-row strategy-upload-actions">
          <button className="agent-button" onClick={onProcessUpload} disabled={loading || !uploadFile}>
            {loading ? 'Processing…' : 'Upload & Generate Execution'}
          </button>
          <button
            className="agent-button agent-button--secondary"
            onClick={() => downloadAgentTemplateCsv('execution')}
            disabled={loading}
          >
            Download Template
          </button>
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

      {(uploadRows.length > 0 || classification || strategy || execution) && (
        <div className="agent-table-toolbar" style={{ marginTop: 12 }}>
          <div className="agent-export-actions">
            <button className="agent-button agent-button--secondary" onClick={onExportExcel}>Export Excel</button>
            <button className="agent-button agent-button--secondary" onClick={onExportPdf}>Export PDF</button>
          </div>
        </div>
      )}

      {uploadRows.length > 0 && (
        <div className="agent-output-card agent-output-card--full" style={{ marginTop: 14 }}>
          <h3>Uploaded Execution Output</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>SKU</th>
                  <th>Tier</th>
                  <th>Strategy</th>
                  <th>Platforms</th>
                  <th>Next Action</th>
                </tr>
              </thead>
              <tbody>
                {uploadRows.map((row) => {
                  const payload = row.output || {};
                  const cls = payload.classification || {};
                  const stg = payload.strategy || {};
                  const exe = payload.execution || {};
                  const platforms = exe?.marketplace_engine?.selected_platforms || [];
                  const nextAction = exe?.master_list_updates?.next_action || exe?.timeline || 'Not Available';
                  return (
                    <tr key={`${row.row_number}-${row.sku || 'sku'}`}>
                      <td>{row.row_number}</td>
                      <td>{row.sku || cls.sku || 'Not Available'}</td>
                      <td>{cls.classification_tier || 'Not Available'}</td>
                      <td>{stg.new_assigned_strategy || stg.strategy || 'Not Available'}</td>
                      <td>{platforms.length ? platforms.join(', ') : 'Not Available'}</td>
                      <td>{nextAction}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(classification || strategy || execution) ? (
        <div className="agent-output">
          {/* ── Classification snapshot ── */}
          {classification && (
            <div className="agent-output-card">
              <h3>Classification</h3>
              <div className="agent-kv"><span>SKU</span><strong>{classification.sku || '—'}</strong></div>
              <div className="agent-kv"><span>Tier</span><strong>{classification.classification_tier || '—'}</strong></div>
              <div className="agent-kv"><span>Priority Score</span><strong>{classification.priority_score ?? '—'} / 100</strong></div>
              <div className="agent-kv"><span>Age Bucket</span><strong>{classification.age_bucket || '—'}</strong></div>
              {classification.metrics && (
                <>
                  <div className="agent-kv"><span>On Hand</span><strong>{classification.metrics.on_hand ?? '—'}</strong></div>
                  <div className="agent-kv"><span>Value at Risk</span><strong>{classification.metrics.value_at_risk != null ? `AED ${classification.metrics.value_at_risk.toLocaleString()}` : '—'}</strong></div>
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

          {/* ── Strategy snapshot ── */}
          {strategy && (
            <div className="agent-output-card">
              <h3>Strategy</h3>
              <div className="agent-kv"><span>Assigned</span><strong>{strategy.new_assigned_strategy || '—'}</strong></div>
              <div className="agent-kv"><span>Discount Band</span><strong>{strategy.discount_band || '—'}</strong></div>
              <div className="agent-kv"><span>Target Segment</span><strong>{strategy.new_target_segment || '—'}</strong></div>
              <div className="agent-kv"><span>Escalation</span><strong>{strategy.escalation || '—'}</strong></div>
            </div>
          )}

          {/* ── Marketplace Engine ── */}
          {execution && (
            <div className="agent-output-card">
              <h3>Marketplace Engine</h3>
              {platforms.length > 0 ? (
                <div className="agent-tag-list" style={{ marginBottom: 8 }}>
                  {platforms.map((p) => <span key={p} className="agent-tag">{p}</span>)}
                </div>
              ) : <div className="agent-kv"><span>Platforms</span><strong>—</strong></div>}
              <div className="agent-kv"><span>Reasoning</span><strong>{execution.marketplace_engine?.reasoning || '—'}</strong></div>
            </div>
          )}

          {/* ── Customer Segmentation ── */}
          {execution?.customer_segmentation && (
            <div className="agent-output-card">
              <h3>Customer Segmentation</h3>
              <div className="agent-kv"><span>Segment</span><strong>{execution.customer_segmentation.confirmed_segment || '—'}</strong></div>
              {execution.customer_segmentation.override_reason && (
                <div className="agent-kv"><span>Override</span><strong>{execution.customer_segmentation.override_reason}</strong></div>
              )}
            </div>
          )}

          {/* ── Lead Generation ── */}
          {execution?.lead_generation && (
            <div className="agent-output-card">
              <h3>Lead Generation</h3>
              <div className="agent-kv"><span>Lead Target</span><strong>{execution.lead_generation.validated_lead_target ?? '—'} validated</strong></div>
              <div className="agent-kv"><span>Cold Profile</span><strong>{execution.lead_generation.cold_lead_criteria || '—'}</strong></div>
              {warmLeads.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <div className="agent-label" style={{ fontSize: '0.8rem', marginBottom: 4 }}>Warm Leads</div>
                  <div className="agent-tag-list">
                    {warmLeads.map((l, i) => <span key={i} className="agent-tag">{l}</span>)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Listing Content ── */}
          {execution?.listing_content && (
            <div className="agent-output-card">
              <h3>Listing Content</h3>
              <div className="agent-kv"><span>Title</span><strong>{execution.listing_content.title || '—'}</strong></div>
              <div className="agent-kv"><span>Price</span><strong>{execution.listing_content.suggested_price || '—'}</strong></div>
              {execution.listing_content.highlights?.length > 0 && (
                <ul className="agent-list">
                  {execution.listing_content.highlights.map((h, i) => <li key={i}>{h}</li>)}
                </ul>
              )}
            </div>
          )}

          {/* ── Outreach ── */}
          {execution?.outreach_message && (
            <div className="agent-output-card">
              <h3>Outreach Message</h3>
              <div className="agent-kv"><span>Subject</span><strong>{execution.outreach_message.subject || '—'}</strong></div>
              <div className="agent-kv"><span>Target</span><strong>{execution.outreach_message.target_contact_type || '—'}</strong></div>
              <p className="agent-reasoning" style={{ marginTop: 8 }}>{execution.outreach_message.body || '—'}</p>
            </div>
          )}

          {/* ── Master List Updates ── */}
          {execution?.master_list_updates && (
            <div className="agent-output-card">
              <h3>Master List Updates</h3>
              <div className="agent-kv"><span>Status</span>
                <span className={`agent-badge ${execution.master_list_updates.listing_status === 'Live' ? 'agent-badge--green' : 'agent-badge--orange'}`}>
                  {execution.master_list_updates.listing_status || '—'}
                </span>
              </div>
              <div className="agent-kv"><span>Days Listed</span><strong>{execution.master_list_updates.days_listed ?? '—'}</strong></div>
              <div className="agent-kv"><span>Leads Count</span><strong>{execution.master_list_updates.leads_count ?? '—'}</strong></div>
              <div className="agent-kv"><span>Next Action</span><strong>{execution.master_list_updates.next_action || '—'}</strong></div>
            </div>
          )}

          {/* ── Execution summary ── */}
          {execution && (
            <div className="agent-output-card">
              <h3>Execution Summary</h3>
              <div className="agent-kv"><span>Timeline</span><strong>{execution.timeline || '—'}</strong></div>
              <div className="agent-kv"><span>Units to Clear</span><strong>{execution.estimated_units_to_clear ?? '—'}</strong></div>
              <div className="agent-kv">
                <span>Escalation</span>
                <span className={`agent-badge ${execution.escalation_trigger === 'None' ? 'agent-badge--green' : 'agent-badge--orange'}`}>
                  {execution.escalation_trigger || '—'}
                </span>
              </div>
              {execution.learning_db_event && (
                <div className="agent-kv"><span>Event Logged</span><strong>{execution.learning_db_event.event_type} → {execution.learning_db_event.marketplace}</strong></div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="agent-empty">Enter an SKU and click Generate Execution to see the full plan.</div>
      )}
    </div>
  );
};

export default ExecutionPage;
