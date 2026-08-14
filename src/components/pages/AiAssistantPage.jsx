import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { askAssistant, fetchAgentUploadDetail, fetchAgentUploads, processAgentUpload } from '../../services/api';
import { downloadAgentTemplateCsv, validateAgentUploadRecords } from '../../utils/agentUploadTemplates';
import { downloadExcelFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import './AgentPages.css';

const AiAssistantPage = () => {
  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState([]);
  const [lastResponse, setLastResponse] = useState(null);
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadRows, setUploadRows] = useState([]);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchAgentUploads('assistant', 20)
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

  const onSend = async () => {
    const text = query.trim();
    if (!text || loading) return;

    const userMsg = { role: 'user', content: text };
    const nextMessages = [...messages, userMsg];

    setMessages(nextMessages);
    setQuery('');
    setError('');
    setLoading(true);
    setUploadSummary(null);
    setUploadRows([]);
    setSelectedBatchId(null);

    const data = await askAssistant(nextMessages.map((m) => ({ role: m.role, content: m.content })));
    if (data?.error) {
      setError(data.error);
      setLastResponse(null);
    } else {
      setLastResponse(data);
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: data.reply || 'No response returned.',
          payload: data,
        },
      ]);
    }

    setLoading(false);
  };

  const onProcessUpload = async () => {
    if (!uploadFile || loading) return;
    setError('');
    setLoading(true);
    setLastResponse(null);

    try {
      const records = await parseUploadFile(uploadFile);
      const validation = validateAgentUploadRecords(records, 'assistant');
      if (!validation.ok) {
        setError(validation.message || 'Invalid upload template structure.');
        setLoading(false);
        return;
      }
      const data = await processAgentUpload('assistant', uploadFile.name, records, {
        size: uploadFile.size,
        type: uploadFile.type,
        last_modified: uploadFile.lastModified,
      });
      setUploadSummary(data?.summary || null);
      setSelectedBatchId(data?.batch_id || null);
      setUploadRows(Array.isArray(data?.results) ? data.results : []);

      const refreshed = await fetchAgentUploads('assistant', 20);
      setUploadHistory(Array.isArray(refreshed?.uploads) ? refreshed.uploads : []);
    } catch (err) {
      setError(err?.message || 'Assistant upload processing failed');
    } finally {
      setLoading(false);
    }
  };

  const onOpenBatch = async (batchId) => {
    setError('');
    setLoading(true);
    try {
      const data = await fetchAgentUploadDetail('assistant', batchId);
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
      setError(err?.message || 'Failed to load assistant upload batch');
    } finally {
      setLoading(false);
    }
  };

  const buildAssistantExportRows = () => {
    if (uploadRows.length > 0) {
      return uploadRows.map((row) => {
        const assistant = row?.output?.assistant || {};
        return {
          row_number: row.row_number,
          sku: row.sku || 'Not Available',
          assistant_type: assistant.type || 'Not Available',
          recommendation: assistant.reply || 'Not Available',
        };
      });
    }

    if (messages.length > 0) {
      return messages.map((msg, index) => ({
        row_number: index + 1,
        sku: '',
        assistant_type: msg.role,
        recommendation: msg.content || '',
      }));
    }

    return [];
  };

  const onExportExcel = () => {
    const rows = buildAssistantExportRows();
    if (!rows.length) return;
    downloadExcelFromRows('assistant-agent-report.xlsx', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'SKU', key: 'sku' },
      { header: 'Type', key: 'assistant_type' },
      { header: 'Recommendation', key: 'recommendation' },
    ]);
  };

  const onExportPdf = () => {
    const rows = buildAssistantExportRows();
    if (!rows.length) return;
    downloadPdfFromRows('assistant-agent-report.pdf', 'AI Assistant Report', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'SKU', key: 'sku' },
      { header: 'Type', key: 'assistant_type' },
      { header: 'Recommendation', key: 'recommendation' },
    ]);
  };

  return (
    <div className="agent-page">
      <div className="agent-header">
        <h1>AI Assistant</h1>
        <p>Ask inventory questions and run assistant workflows.</p>
      </div>

      <div className="agent-input-card">
        <label className="agent-label">Query</label>
        <div className="agent-input-row">
          <textarea
            className="agent-textarea"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask about inventory, customers, suppliers, sales, or disposal analysis..."
          />
          <button className="agent-button" onClick={onSend} disabled={loading || !query.trim()}>
            {loading ? 'Sending...' : 'Send'}
          </button>
        </div>
        {error && <div className="agent-error">{error}</div>}
      </div>

      <div className="agent-input-card" style={{ marginTop: 12 }}>
        <label className="agent-label">Upload File for AI Assistant Processing (CSV / XLSX)</label>
        <div className="agent-input-row">
          <input
            className="agent-input"
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
          />
          <button className="agent-button" onClick={onProcessUpload} disabled={loading || !uploadFile}>
            {loading ? 'Processing…' : 'Upload & Process'}
          </button>
          <button
            className="agent-button agent-button--secondary"
            onClick={() => downloadAgentTemplateCsv('assistant')}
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

      {(uploadRows.length > 0 || messages.length > 0) && (
        <div className="agent-table-toolbar" style={{ marginTop: 12 }}>
          <div className="agent-export-actions">
            <button className="agent-button agent-button--secondary" onClick={onExportExcel}>Export Excel</button>
            <button className="agent-button agent-button--secondary" onClick={onExportPdf}>Export PDF</button>
          </div>
        </div>
      )}

      {uploadRows.length > 0 && (
        <div className="agent-output-card agent-output-card--full" style={{ marginTop: 14 }}>
          <h3>Uploaded Assistant Recommendations</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>SKU</th>
                  <th>Assistant Type</th>
                  <th>Recommendation</th>
                </tr>
              </thead>
              <tbody>
                {uploadRows.map((row) => {
                  const assistant = row?.output?.assistant || {};
                  return (
                    <tr key={`${row.row_number}-${row.sku || 'sku'}`}>
                      <td>{row.row_number}</td>
                      <td>{row.sku || 'Not Available'}</td>
                      <td>{assistant.type || 'Not Available'}</td>
                      <td>{assistant.reply || 'Not Available'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {lastResponse && (
        <div className="agent-output" style={{ marginTop: 16 }}>
          <div className="agent-output-card">
            <h3>Latest API Response</h3>
            <div className="agent-kv"><span>Type</span><strong>{lastResponse.type || '—'}</strong></div>
            <div className="agent-kv"><span>User Log ID</span><strong>{lastResponse.saved_logs?.user?.id ?? '—'}</strong></div>
            <div className="agent-kv"><span>Assistant Log ID</span><strong>{lastResponse.saved_logs?.assistant?.id ?? '—'}</strong></div>
            <div className="agent-kv"><span>Saved At</span><strong>{lastResponse.saved_logs?.assistant?.created_at || '—'}</strong></div>
          </div>
        </div>
      )}

      <div className="agent-messages">
        {messages.length === 0 && <div className="agent-empty">Start by sending a query.</div>}
        {messages.map((msg, idx) => (
          <div className="agent-message-card" key={`${msg.role}-${idx}`}>
            <div className="agent-message-role">{msg.role}</div>
            <div className="agent-message-content">{msg.content}</div>

            {msg.role === 'assistant' && msg.payload?.classification && (
              <div className="agent-output" style={{ marginTop: 12 }}>
                <div className="agent-output-card">
                  <h3>Classification</h3>
                  <div className="agent-kv"><span>Class</span><strong>{msg.payload.classification.classification || '—'}</strong></div>
                  <div className="agent-kv"><span>Priority</span><strong>{msg.payload.classification.priority_score ?? '—'}</strong></div>
                </div>
                {msg.payload.strategy && (
                  <div className="agent-output-card">
                    <h3>Strategy</h3>
                    <div className="agent-kv"><span>Type</span><strong>{msg.payload.strategy.strategy || '—'}</strong></div>
                    <div className="agent-kv"><span>Urgency</span><strong>{msg.payload.strategy.urgency || '—'}</strong></div>
                  </div>
                )}
                {msg.payload.execution && (
                  <div className="agent-output-card">
                    <h3>Execution</h3>
                    <div className="agent-kv"><span>Platform</span><strong>{msg.payload.execution.marketplace_recommendation?.platform || '—'}</strong></div>
                    <div className="agent-kv"><span>Timeline</span><strong>{msg.payload.execution.timeline || '—'}</strong></div>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default AiAssistantPage;
