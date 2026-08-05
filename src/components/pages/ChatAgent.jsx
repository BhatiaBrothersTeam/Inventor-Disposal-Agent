import React, { useState, useRef, useEffect } from 'react';
import { Send, Bot, User, Sparkles, Trash2, Copy, Check, AlertTriangle, TrendingDown, Target, Zap, BarChart2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import * as XLSX from 'xlsx';
import { fetchAgentUploadDetail, fetchAgentUploads, processAgentUpload } from '../../services/api';
import './ChatAgent.css';

const API_URL = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000/api').replace(/\/$/, '');
const CHAT_TIMEOUT_MS = 30000;
const TOKEN_KEY = 'inventory.auth.token';

function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

const SUGGESTIONS = [
  'Show inventory details for TPC FZE',
  'What is the total inventory value for BHATIA BROTHERS FZE?',
  'Classify item SKU-1234 for disposal',
  'What should I do with slow-moving stock in Warehouse B?',
  'List all low-stock items (on hand less than 5)',
  'Show me the top 10 most valuable inventory items',
];

const HISTORY_ACTIONS = [
  { key: 'classification', label: 'Classification History', prompt: 'Classification Agent: Show my history' },
  { key: 'strategy', label: 'Strategy History', prompt: 'Strategy Agent: Show my history' },
  { key: 'execution', label: 'Execution History', prompt: 'Execution Agent: Show my history' },
];

const HISTORY_CONTEXTS = [
  { key: 'auto', label: 'Auto' },
  { key: 'classification', label: 'Classification' },
  { key: 'strategy', label: 'Strategy' },
  { key: 'execution', label: 'Execution' },
];

// ── Disposal result cards ────────────────────────────────────────────────────

const CLASSIFICATION_COLORS = {
  DEAD: { bg: '#fef2f2', border: '#fecaca', text: '#991b1b', badge: '#ef4444' },
  SLOW: { bg: '#fffbeb', border: '#fde68a', text: '#92400e', badge: '#f59e0b' },
  FAST: { bg: '#f0fdf4', border: '#bbf7d0', text: '#14532d', badge: '#22c55e' },
  CORE: { bg: '#eff6ff', border: '#bfdbfe', text: '#1e3a5f', badge: '#3b82f6' },
};

const STRATEGY_ICONS = { BULK: '📦', BUNDLE: '🎁', EXPORT: '✈️', DIRECT: '🛒', SCRAP: '🗑️' };
const URGENCY_COLORS = { HIGH: '#ef4444', MEDIUM: '#f59e0b', LOW: '#22c55e' };

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function parseResponseBody(response) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  try {
    const text = await response.text();
    return text ? { detail: text } : null;
  } catch {
    return null;
  }
}

async function postJson(path, payload, signal) {
  const token = getStoredToken();
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
    signal,
  });

  const body = await parseResponseBody(response);
  if (!response.ok) {
    const message = isRecord(body)
      ? body.detail || body.error || `Request failed with status ${response.status}`
      : `Request failed with status ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  if (!isRecord(body)) {
    throw new Error('The server returned an invalid response.');
  }

  return body;
}

function normalizeAssistantMessage(data) {
  const reply = typeof data.reply === 'string' && data.reply.trim()
    ? data.reply
    : 'The assistant returned no message.';
  const isDisposal = data.type === 'disposal' && isRecord(data.classification);

  return {
    role: 'assistant',
    content: reply,
    disposal: isDisposal ? {
      classification: isRecord(data.classification) ? data.classification : null,
      strategy: isRecord(data.strategy) ? data.strategy : null,
      execution: isRecord(data.execution) ? data.execution : null,
      insights: isRecord(data.insights) ? data.insights : null,
    } : null,
  };
}

function getChatErrorContent(error) {
  if (error?.name === 'AbortError') {
    return '**Error:** The request timed out. Please try again.';
  }
  if (error?.status === 503) {
    return '**Error:** The backend is running, but the database is unavailable right now. Check the PostgreSQL service and database credentials in `server/.env`.';
  }
  return `**Error:** ${error?.message || 'Unable to get a response.'}\n\nPlease ensure the backend is running and your API credentials in \`server/.env\` are valid.`;
}

function ClassificationCard({ data }) {
  const c = CLASSIFICATION_COLORS[data.classification] || CLASSIFICATION_COLORS.SLOW;
  return (
    <div className="disposal-card" style={{ borderColor: c.border, background: c.bg }}>
      <div className="disposal-card-header">
        <span className="disposal-card-icon"><AlertTriangle size={16} /></span>
        <span className="disposal-card-title">Classification</span>
        <span className="disposal-badge" style={{ background: c.badge }}>{data.classification}</span>
      </div>
      <div className="disposal-grid">
        <div className="disposal-kv"><span>Priority</span><strong>{data.priority_score}/10</strong></div>
        <div className="disposal-kv"><span>On Hand</span><strong>{data.on_hand_qty}</strong></div>
        <div className="disposal-kv"><span>Age Bucket</span><strong>{data.age_bucket}</strong></div>
        <div className="disposal-kv"><span>Last Sale</span><strong>{data.last_sale_date}</strong></div>
      </div>
      {data.reasoning && <p className="disposal-note" style={{ color: c.text }}>{data.reasoning}</p>}
    </div>
  );
}

function StrategyCard({ data }) {
  const dr = data.discount_range || {};
  const urgColor = URGENCY_COLORS[data.urgency] || '#6b7280';
  return (
    <div className="disposal-card">
      <div className="disposal-card-header">
        <span className="disposal-card-icon"><Target size={16} /></span>
        <span className="disposal-card-title">Strategy</span>
        <span className="disposal-badge" style={{ background: '#7c3aed' }}>
          {STRATEGY_ICONS[data.strategy]} {data.strategy}
        </span>
      </div>
      <div className="disposal-grid">
        <div className="disposal-kv"><span>Discount</span><strong>{dr.min_percent}% – {dr.max_percent}%</strong></div>
        <div className="disposal-kv"><span>Recovery</span><strong>{data.expected_recovery_percent}%</strong></div>
        <div className="disposal-kv"><span>Urgency</span><strong style={{ color: urgColor }}>{data.urgency}</strong></div>
      </div>
      {data.reasoning && <p className="disposal-note">{data.reasoning}</p>}
      {data.action_steps?.length > 0 && (
        <ol className="disposal-steps">
          {data.action_steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      )}
    </div>
  );
}

function ExecutionCard({ data }) {
  const market = data.marketplace_recommendation || {};
  const listing = data.listing_content || {};
  const outreach = data.outreach_message || {};
  return (
    <div className="disposal-card">
      <div className="disposal-card-header">
        <span className="disposal-card-icon"><Zap size={16} /></span>
        <span className="disposal-card-title">Execution Plan</span>
        <span className="disposal-badge" style={{ background: '#0891b2' }}>{market.platform || 'Platform'}</span>
      </div>
      <div className="disposal-grid">
        <div className="disposal-kv"><span>Timeline</span><strong>{data.timeline || '—'}</strong></div>
        <div className="disposal-kv"><span>Units to Clear</span><strong>{data.estimated_units_to_clear ?? '—'}</strong></div>
        <div className="disposal-kv"><span>Contact Type</span><strong>{outreach.target_contact_type || '—'}</strong></div>
      </div>
      {listing.title && (
        <div className="disposal-listing">
          <p className="disposal-listing-title">{listing.title}</p>
          <p className="disposal-listing-price">{listing.suggested_price}</p>
          {listing.highlights?.length > 0 && (
            <ul className="disposal-highlights">{listing.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>
          )}
        </div>
      )}
      {outreach.subject && (
        <div className="disposal-outreach">
          <p className="disposal-outreach-label">📧 Outreach: {outreach.subject}</p>
        </div>
      )}
    </div>
  );
}

function InsightsCard({ data }) {
  if (!data || (!data.total_logged && !data.aggregated?.length)) return null;
  return (
    <div className="disposal-card">
      <div className="disposal-card-header">
        <span className="disposal-card-icon"><BarChart2 size={16} /></span>
        <span className="disposal-card-title">Learning Insights</span>
        <span className="disposal-badge" style={{ background: '#6b7280' }}>{data.total_logged} logged</span>
      </div>
      {data.aggregated?.length > 0 ? (
        <div className="disposal-insights-table">
          {data.aggregated.slice(0, 3).map((row, i) => (
            <div key={i} className="disposal-insight-row">
              <span>{row.strategy} / {row.marketplace}</span>
              <span>✅ {row.successes} &nbsp; ❌ {row.failures}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="disposal-note">No past decisions recorded yet for this item.</p>
      )}
    </div>
  );
}

function DisposalCards({ classification, strategy, execution, insights }) {
  return (
    <div className="disposal-cards-wrap">
      <div className="disposal-cards-label"><TrendingDown size={14} /> Disposal Analysis</div>
      <div className="disposal-cards-grid">
        {classification && <ClassificationCard data={classification} />}
        {strategy && <StrategyCard data={strategy} />}
        {execution && <ExecutionCard data={execution} />}
        {insights && <InsightsCard data={insights} />}
      </div>
    </div>
  );
}

const ChatAgent = () => {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState(null);
  const [skuHistoryQuery, setSkuHistoryQuery] = useState('');
  const [historyContext, setHistoryContext] = useState('auto');
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadSummary, setUploadSummary] = useState(null);
  const [uploadRows, setUploadRows] = useState([]);
  const [uploadHistory, setUploadHistory] = useState([]);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  useEffect(() => () => abortRef.current?.abort(), []);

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

  const autoResize = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
  };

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

  const sendMessage = async (text) => {
    const query = (text || input).trim();
    if (!query || loading) return;

    const userMsg = { role: 'user', content: query };
    // Only pass role+content to the API (no UI-only fields)
    const apiMessages = [...messages.map(m => ({ role: m.role, content: m.content })), userMsg];
    setMessages(prev => [...prev, userMsg]);
    setInput('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setLoading(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);

    try {
      const data = await postJson('/chat', { messages: apiMessages }, controller.signal);
      setMessages(prev => [...prev, normalizeAssistantMessage(data)]);
    } catch (err) {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: getChatErrorContent(err),
        isError: true,
      }]);
    } finally {
      window.clearTimeout(timeoutId);
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleCopy = async (text, idx) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(idx);
      setTimeout(() => setCopiedIndex(null), 2000);
    } catch (error) {
      console.error('Error copying response:', error);
    }
  };

  const clearChat = () => setMessages([]);

  const onProcessUpload = async () => {
    if (!uploadFile || loading) return;
    setLoading(true);
    try {
      const records = await parseUploadFile(uploadFile);
      if (!records.length) {
        setMessages((prev) => [...prev, { role: 'assistant', content: '**Error:** No rows found in uploaded file.', isError: true }]);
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
    } catch (error) {
      setMessages((prev) => [...prev, { role: 'assistant', content: getChatErrorContent(error), isError: true }]);
    } finally {
      setLoading(false);
    }
  };

  const onOpenUploadBatch = async (batchId) => {
    if (loading) return;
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
    } catch (error) {
      setMessages((prev) => [...prev, { role: 'assistant', content: getChatErrorContent(error), isError: true }]);
    } finally {
      setLoading(false);
    }
  };

  const triggerHistoryAction = (prompt) => {
    if (loading) return;
    sendMessage(prompt);
  };

  const triggerSkuHistorySearch = () => {
    const sku = skuHistoryQuery.trim();
    if (!sku || loading) return;

    const prompt = historyContext === 'auto'
      ? `SKU History: ${sku}. Show my history and route to the relevant agent based on context.`
      : `${HISTORY_CONTEXTS.find((c) => c.key === historyContext)?.label || 'Auto'} Agent: Show my history for SKU ${sku}`;

    sendMessage(prompt);
    setSkuHistoryQuery('');
  };

  return (
    <div className="chat-page">
      {/* Header */}
      <div className="chat-header">
        <div className="chat-header-left">
          <div className="chat-avatar-header">
            <Bot size={22} />
          </div>
          <div>
            <h1 className="chat-title">AI Inventory Assistant</h1>
            <p className="chat-subtitle">Powered by Claude/OpenAI · Ask anything or run a Disposal Analysis on any item</p>
          </div>
        </div>
        {messages.length > 0 && (
          <button className="chat-clear-btn" onClick={clearChat}>
            <Trash2 size={15} />
            Clear chat
          </button>
        )}
      </div>

      <div className="chat-quick-actions-bar">
        <div className="chat-quick-actions-row">
          {HISTORY_ACTIONS.map((action) => (
            <button
              key={action.key}
              className="chat-history-btn"
              onClick={() => triggerHistoryAction(action.prompt)}
              disabled={loading}
            >
              {action.label}
            </button>
          ))}
        </div>

        <div className="chat-sku-history-wrap">
          <span className="chat-sku-history-label">SKU History</span>
          <select
            className="chat-history-context"
            value={historyContext}
            onChange={(e) => setHistoryContext(e.target.value)}
            disabled={loading}
          >
            {HISTORY_CONTEXTS.map((c) => (
              <option key={c.key} value={c.key}>{c.label}</option>
            ))}
          </select>
          <input
            className="chat-sku-history-input"
            type="text"
            placeholder="Enter SKU or item code"
            value={skuHistoryQuery}
            onChange={(e) => setSkuHistoryQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && triggerSkuHistorySearch()}
            disabled={loading}
          />
          <button
            className="chat-history-search-btn"
            onClick={triggerSkuHistorySearch}
            disabled={loading || !skuHistoryQuery.trim()}
          >
            Search History
          </button>
        </div>

        <div className="chat-sku-history-wrap" style={{ marginTop: 8, flexWrap: 'wrap' }}>
          <span className="chat-sku-history-label">Upload for AI Assistant</span>
          <input
            className="chat-sku-history-input"
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
            disabled={loading}
          />
          <button
            className="chat-history-search-btn"
            onClick={onProcessUpload}
            disabled={loading || !uploadFile}
          >
            {loading ? 'Processing...' : 'Upload & Process'}
          </button>
        </div>

        {uploadSummary && (
          <div style={{ marginTop: 10, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px', fontSize: '0.82rem', color: '#1e293b' }}>
            <strong>Batch {selectedBatchId ?? '-'}</strong> | Total: {uploadSummary.total_records ?? 0} | Processed: {uploadSummary.processed_records ?? 0} | Failed: {uploadSummary.failed_records ?? 0} | Status: {uploadSummary.status || 'unknown'}
          </div>
        )}

        {uploadHistory.length > 0 && (
          <div style={{ marginTop: 10, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>
              <thead>
                <tr>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Batch</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>File</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Status</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Processed</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Failed</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {uploadHistory.map((row) => (
                  <tr key={row.id}>
                    <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.id}</td>
                    <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.file_name || 'Not Available'}</td>
                    <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.status || 'Not Available'}</td>
                    <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.processed_records ?? 0}</td>
                    <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.failed_records ?? 0}</td>
                    <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>
                      <button className="chat-history-btn" onClick={() => onOpenUploadBatch(row.id)} disabled={loading}>Open</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {uploadRows.length > 0 && (
          <div style={{ marginTop: 10, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>
              <thead>
                <tr>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Row</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>SKU</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Type</th>
                  <th style={{ padding: 8, textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>Recommendation</th>
                </tr>
              </thead>
              <tbody>
                {uploadRows.map((row) => {
                  const assistant = row?.output?.assistant || {};
                  return (
                    <tr key={`${row.row_number}-${row.sku || 'sku'}`}>
                      <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.row_number}</td>
                      <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{row.sku || 'Not Available'}</td>
                      <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{assistant.type || 'Not Available'}</td>
                      <td style={{ padding: 8, borderBottom: '1px solid #f1f5f9' }}>{assistant.reply || 'Not Available'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Messages area */}
      <div className="chat-body">
        {messages.length === 0 ? (
          <div className="chat-welcome">
            <div className="chat-welcome-icon">
              <Sparkles size={36} />
            </div>
            <h2>How can I help you today?</h2>
            <p>Ask about inventory, customers, suppliers or sales data — or request a full <strong>disposal analysis</strong> for any slow-moving item.</p>
            <div className="chat-suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="suggestion-chip" onClick={() => sendMessage(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="chat-messages">
            {messages.map((msg, idx) => (
              <div key={idx} className={`chat-message ${msg.role === 'user' ? 'user' : 'assistant'}`}>
                <div className="message-avatar">
                  {msg.role === 'user' ? <User size={16} /> : <Bot size={16} />}
                </div>
                <div className="message-thread">
                  <div className={`message-bubble ${msg.isError ? 'error' : ''}`}>
                    {msg.role === 'assistant' ? (
                      <ReactMarkdown
                        components={{
                          table: ({ ...props }) => (
                            <div className="md-table-wrap"><table {...props} /></div>
                          ),
                        }}
                      >
                        {msg.content}
                      </ReactMarkdown>
                    ) : (
                      <p>{msg.content}</p>
                    )}
                    {msg.role === 'assistant' && !msg.isError && (
                      <button
                        className="copy-btn"
                        onClick={() => handleCopy(msg.content, idx)}
                        title="Copy response"
                      >
                        {copiedIndex === idx ? <Check size={13} /> : <Copy size={13} />}
                      </button>
                    )}
                  </div>
                  {/* Structured disposal cards below the reply bubble */}
                  {msg.disposal && (
                    <DisposalCards
                      classification={msg.disposal.classification}
                      strategy={msg.disposal.strategy}
                      execution={msg.disposal.execution}
                      insights={msg.disposal.insights}
                    />
                  )}
                </div>
              </div>
            ))}

            {loading && (
              <div className="chat-message assistant">
                <div className="message-avatar"><Bot size={16} /></div>
                <div className="message-bubble typing-bubble">
                  <span className="dot" /><span className="dot" /><span className="dot" />
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Input area */}
      <div className="chat-footer">
        <div className="chat-input-wrap">
          <textarea
            ref={textareaRef}
            className="chat-input"
            placeholder="Ask about inventory, or: 'Classify item ABC-123 for disposal' (Enter to send)"
            value={input}
            onChange={(e) => { setInput(e.target.value); autoResize(); }}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={loading}
          />
          <button
            className="chat-send-btn"
            onClick={() => sendMessage()}
            disabled={!input.trim() || loading}
          >
            <Send size={18} />
          </button>
        </div>
        <p className="chat-disclaimer">AI may make mistakes. Always verify critical data directly in the database.</p>
      </div>
    </div>
  );
};

export default ChatAgent;
