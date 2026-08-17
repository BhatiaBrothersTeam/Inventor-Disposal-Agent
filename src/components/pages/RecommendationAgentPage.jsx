import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { classifyItem, fetchAgentUploadDetail, fetchAgentUploads, generateMarketplaceRecommendation, generatePricingRecommendation, processAgentUpload } from '../../services/api';
import { downloadAgentTemplateCsv, validateAgentUploadRecords } from '../../utils/agentUploadTemplates';
import ClassificationControls from './ClassificationControls';
import './AgentPages.css';

const RecommendationAgentPage = ({ agentType, title, description }) => {
  const isPricing = agentType === 'pricing';
  const [sku, setSku] = useState('');
  const [result, setResult] = useState(null);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadRows, setUploadRows] = useState([]);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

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

  const onGenerate = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku || loading) return;
    setLoading(true);
    setError('');
    setResult(null);
    setUploadSummary(null);
    setUploadRows([]);
    setSelectedBatchId(null);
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
      setUploadRows(Array.isArray(data?.results) ? data.results : []);
      const refreshed = await fetchAgentUploads(agentType, 20);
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
    try {
      const data = await fetchAgentUploadDetail(agentType, batchId);
      setSelectedBatchId(batchId);
      setUploadRows((data?.items || []).map((item) => ({
        row_number: item.row_number,
        sku: item.sku,
        status: item.status,
        output: item.output_payload,
        error: item.error_message,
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

  const pricing = result?.pricing_recommendation || result?.strategy?.pricing_recommendation || {};
  const marketplace = result?.marketplace_recommendation || {};
  const ranks = marketplace?.marketplace_recommendation_agent?.top_3 || marketplace?.marketplace_recommendation_agent?.ranks || [];

  return (
    <div className="agent-page strategy-page agent-page--recommendation">
      <div className="strategy-page__header">
        <div><div className="strategy-page__eyebrow">Inventory Recommendation Workspace</div><h1>{title}</h1><p>{description}</p></div>
        <span className="strategy-status"><span /> AI Agent Active</span>
      </div>

      <ClassificationControls agentName={isPricing ? 'Pricing' : 'Marketplace'} processingLabel={isPricing ? 'Analyzing cost, demand and price bands' : 'Matching channels and buyer segments'} />

      <div className="agent-input-card strategy-upload-card">
        <label className="agent-label">SKU / Item Code</label>
        <div className="agent-input-row">
          <input className="agent-input" type="text" value={sku} onChange={(event) => setSku(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && onGenerate()} placeholder="Enter SKU or item code" />
          <button className="agent-button" onClick={onGenerate} disabled={loading || !sku.trim()}>
            {loading ? 'Generating...' : isPricing ? 'Recommend Pricing' : 'Recommend Marketplace'}
          </button>
        </div>
      </div>

      <div className="agent-input-card strategy-upload-card">
        <label className="agent-label">Upload Inventory File (CSV / XLSX)</label>
        <div className="strategy-upload-zone">
          <input id={`${agentType}-upload`} type="file" accept=".csv,.xlsx,.xls" onChange={(event) => setUploadFile(event.target.files?.[0] || null)} />
          <label htmlFor={`${agentType}-upload`}><strong>{uploadFile?.name || 'Drop your inventory file here'}</strong><span>or click to browse CSV, XLSX or XLS</span></label>
        </div>
        <div className="agent-input-row strategy-upload-actions">
          <button className="agent-button" onClick={onProcessUpload} disabled={loading || !uploadFile}>
            {loading ? 'Processing...' : 'Upload & Process'}
          </button>
          <button className="agent-button agent-button--secondary" onClick={() => downloadAgentTemplateCsv(agentType)} disabled={loading}>
            Download Template
          </button>
        </div>
        {uploadHistory.length > 0 && (
          <div className="agent-table-wrap" style={{ marginTop: 12 }}>
            <table className="agent-table">
              <thead><tr><th>Batch</th><th>File</th><th>Status</th><th>Processed</th><th>Failed</th><th>Action</th></tr></thead>
              <tbody>{uploadHistory.map((row) => (
                <tr key={row.id}>
                  <td>{row.id}</td><td>{row.file_name || 'Not Available'}</td><td>{row.status || 'Not Available'}</td>
                  <td>{row.processed_records ?? 0}</td><td>{row.failed_records ?? 0}</td>
                  <td><button className="agent-button agent-button--secondary" onClick={() => onOpenBatch(row.id)}>Open</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {error && <div className="agent-error">{error}</div>}
      </div>

      {uploadSummary && (
        <div className="agent-summary-grid">
          {[
            ['Upload Batch', selectedBatchId ?? 'Not Available'],
            ['Total Records', uploadSummary.total_records ?? 0],
            ['Processed', uploadSummary.processed_records ?? 0],
            ['Failed', uploadSummary.failed_records ?? 0],
            ['Status', uploadSummary.status || 'unknown'],
          ].map(([label, value]) => <div className="agent-output-card" key={label}><h3>{label}</h3><div className="agent-summary-value">{value}</div></div>)}
        </div>
      )}

      {result && (
        <div className="agent-output">
          <div className="agent-output-card">
            <h3>{isPricing ? 'Pricing Recommendation' : 'Marketplace Recommendation'}</h3>
            <div className="agent-kv"><span>SKU</span><strong>{result.sku || 'Not Available'}</strong></div>
            {isPricing ? (
              <>
                <div className="agent-kv"><span>Selected Strategy</span><strong>{pricing.selected_strategy || 'Not Available'}</strong></div>
                <div className="agent-kv"><span>Recommended Price</span><strong>AED {pricing.recommended_list_price ?? 'Not Available'}</strong></div>
                <div className="agent-kv"><span>Floor Price</span><strong>AED {pricing.floor_price ?? 'Not Available'}</strong></div>
                <div className="agent-kv"><span>Review Status</span><strong>{pricing.review_status || 'PENDING_REVIEW'}</strong></div>
              </>
            ) : (
              <>
                <div className="agent-kv"><span>Channels</span><strong>{(marketplace.recommended_channels || []).join(', ') || 'Not Available'}</strong></div>
                <div className="agent-kv"><span>Top Buyers</span><strong>{ranks.length || 0}</strong></div>
              </>
            )}
          </div>
          {!isPricing && ranks.length > 0 && (
            <div className="agent-output-card agent-output-card--full">
              <h3>Ranked Buyer Segments</h3>
              <div className="agent-table-wrap"><table className="agent-table"><thead><tr><th>Segment</th><th>Buyer Score</th><th>Reason</th></tr></thead><tbody>{ranks.map((row, index) => <tr key={`${row.segment || row.name || 'segment'}-${index}`}><td>{row.segment || row.name || 'Not Available'}</td><td>{row.buyer_score ?? row.score ?? 'Not Available'}</td><td>{row.reasoning || row.reason || 'Matched to inventory and channel fit.'}</td></tr>)}</tbody></table></div>
            </div>
          )}
          {isPricing && pricing.strategies && (
            <div className="agent-output-card agent-output-card--full"><h3>Available Pricing Strategies</h3><div className="agent-table-wrap"><table className="agent-table"><thead><tr><th>Strategy</th><th>List Price</th><th>Floor Price</th></tr></thead><tbody>{Object.entries(pricing.strategies).map(([key, value]) => <tr key={key}><td>{value.name || key}</td><td>AED {value.recommended_list_price ?? 'Not Available'}</td><td>AED {value.floor_price ?? 'Not Available'}</td></tr>)}</tbody></table></div></div>
          )}
        </div>
      )}

      {uploadRows.length > 0 && (
        <div className="agent-output-card agent-output-card--full"><h3>Processed Recommendations</h3><div className="agent-table-wrap"><table className="agent-table"><thead><tr><th>Row</th><th>SKU</th><th>Status</th><th>Recommendation</th></tr></thead><tbody>{uploadRows.map((row) => <tr key={`${row.row_number}-${row.sku}`}><td>{row.row_number}</td><td>{row.sku || 'Not Available'}</td><td>{row.status}</td><td>{row.error || (isPricing ? row.output?.pricing_recommendation?.selected_strategy : row.output?.marketplace_recommendation?.recommended_channels?.join(', ')) || 'Processed'}</td></tr>)}</tbody></table></div></div>
      )}

      {!result && !uploadSummary && <div className="agent-empty">Enter an SKU or upload an inventory file to generate recommendations.</div>}
    </div>
  );
};

export default RecommendationAgentPage;
