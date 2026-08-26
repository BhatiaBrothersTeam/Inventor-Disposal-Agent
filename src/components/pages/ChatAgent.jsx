import React, { useState, useRef, useEffect } from 'react';
import { Send, Bot, User, Sparkles, Trash2, Copy, Check, AlertTriangle, TrendingDown, Target, Zap, BarChart2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { downloadExcelFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import { AUTH_EXPIRED_EVENT } from '../../services/api';
import ClassificationControls from './ClassificationControls';
import './ChatAgent.css';

const API_URL = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000/api').replace(/\/$/, '');
const CHAT_TIMEOUT_MS = 30000;
const TOKEN_KEY = 'inventory.auth.token';
const USER_KEY = 'inventory.auth.user';

function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function handleAuthExpired() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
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
    if (response.status === 401) {
      handleAuthExpired();
    }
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const autoResize = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
  };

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

  const buildChatExportRows = () => {
    return messages.map((msg, index) => ({
      row_number: index + 1,
      role: msg.role,
      message: msg.content || '',
      response_type: msg.disposal ? 'disposal' : 'general',
    }));
  };

  const onExportExcel = () => {
    const rows = buildChatExportRows();
    if (!rows.length) return;
    downloadExcelFromRows('ai-inventory-assistant-chat.xlsx', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'Role', key: 'role' },
      { header: 'Type', key: 'response_type' },
      { header: 'Message', key: 'message' },
    ], { agent: 'AI Assistant', agentKey: 'assistant', reportType: 'Assistant Chat Export' });
  };

  const onExportPdf = () => {
    const rows = buildChatExportRows();
    if (!rows.length) return;
    downloadPdfFromRows('ai-inventory-assistant-chat.pdf', 'AI Inventory Assistant Chat Report', rows, [
      { header: 'Row', key: 'row_number' },
      { header: 'Role', key: 'role' },
      { header: 'Type', key: 'response_type' },
      { header: 'Message', key: 'message' },
    ], { agent: 'AI Assistant', agentKey: 'assistant', reportType: 'Assistant Chat Export' });
  };

  return (
    <div className="chat-page">
      {/* Header */}
      <div className="chat-header strategy-agent-header">
        <div className="chat-header-left">
          <div className="chat-avatar-header">
            <Bot size={22} />
          </div>
          <div>
            <div className="strategy-page__eyebrow">AI Disposal Workspace</div>
            <h1 className="chat-title">AI Inventory Assistant</h1>
            <p className="chat-subtitle">Powered by Claude/OpenAI · Ask anything or run a Disposal Analysis on any item</p>
          </div>
        </div>
        <div className="strategy-agent-header__actions">
          <span className="strategy-status"><span /> AI Agent Active</span>
          {messages.length > 0 && (
            <button className="chat-clear-btn" onClick={clearChat}>
              <Trash2 size={15} />
              Clear chat
            </button>
          )}
        </div>
      </div>

      <ClassificationControls agentName="Assistant" processingLabel="Analyzing inventory context" />

      <div className="chat-quick-actions-bar">
        <div className="chat-quick-actions-row">
          <button className="chat-history-btn chat-history-btn--primary" onClick={() => setHistoryOpen(true)} disabled={loading}>History</button>
          {messages.length > 0 && (
            <>
              <button className="chat-history-btn" onClick={onExportExcel} disabled={loading}>Export Excel</button>
              <button className="chat-history-btn" onClick={onExportPdf} disabled={loading}>Export PDF</button>
            </>
          )}
        </div>
        <div className="chat-sku-history-wrap">
          <span className="chat-sku-history-label">Search history</span>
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
      </div>

      {historyOpen && (
        <>
          <button className="history-drawer-backdrop" aria-label="Close history" onClick={() => setHistoryOpen(false)} />
          <aside className="history-drawer" aria-label="Agent history">
            <div className="history-drawer__header">
              <div><span className="strategy-page__eyebrow">Activity</span><h2>History</h2><p>Open a saved view or search by SKU.</p></div>
              <button className="history-drawer__close" onClick={() => setHistoryOpen(false)}>Close</button>
            </div>
            <div className="history-drawer__actions">
              {HISTORY_ACTIONS.map((action) => <button key={action.key} onClick={() => { triggerHistoryAction(action.prompt); setHistoryOpen(false); }} disabled={loading}>{action.label}</button>)}
            </div>
            <div className="history-drawer__search">
              <label htmlFor="drawer-history-context">Agent context</label>
              <select id="drawer-history-context" className="chat-history-context" value={historyContext} onChange={(e) => setHistoryContext(e.target.value)} disabled={loading}>
                {HISTORY_CONTEXTS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <input className="chat-sku-history-input" type="text" placeholder="SKU or item code" value={skuHistoryQuery} onChange={(e) => setSkuHistoryQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && triggerSkuHistorySearch()} disabled={loading} />
              <button className="chat-history-search-btn" onClick={() => { triggerSkuHistorySearch(); setHistoryOpen(false); }} disabled={loading || !skuHistoryQuery.trim()}>Search History</button>
            </div>
          </aside>
        </>
      )}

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
              {SUGGESTIONS.slice(0, 4).map((s, index) => (
                <button key={s} className="suggestion-card" onClick={() => sendMessage(s)}>
                  <span className="suggestion-card__index">0{index + 1}</span>
                  <span>{s}</span>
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
