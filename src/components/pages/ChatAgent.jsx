import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Trash2 } from 'lucide-react';
import { useDivision } from '../../context/DivisionContext';
import { AUTH_EXPIRED_EVENT, fetchDisposalDashboard } from '../../services/api';
import { downloadExcelFromRows, downloadPdfFromRows } from '../../utils/agentExport';
import {
  Composer, CopyStatus, EmptyState, ErrorCard, GuardrailBar, KpiStrip, LoadingCards,
  QuickActions, RailToggle, ResultCard, RightRail, ScopeBar, guardrailContext,
} from './assistant/DisposalAssistantComponents';
import './ChatAgent.css';

const API_URL = (import.meta.env.VITE_API_URL || `http://${window.location.hostname || '127.0.0.1'}:8001/api`).replace(/\/$/, '');
const CHAT_TIMEOUT_MS = 30000;
const HISTORY_KEY = 'intellistock-disposal-analysis-history';

const EMPTY_DASHBOARD = {
  freshness: { stock: 'live', sales: 'No sales date' },
  kpis: {}, channels: [], top_items: [], top_brands: [], top_categories: [],
};

const formatAed = (value) => `AED ${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

function buildSuggestions(dashboard, divisionLabel) {
  const items = dashboard.top_items || [];
  const topItem = items[0];
  const nextItem = items[1] || topItem;
  const topBrand = dashboard.top_brands?.[0]?.label || 'top aged-stock brand';
  const topCategory = dashboard.top_categories?.[0]?.label || 'aged inventory';
  const itemLabel = topItem?.display_name || topItem?.item || 'highest-value aged SKU';
  const nextItemLabel = nextItem?.display_name || nextItem?.item || itemLabel;
  return [
    { title: 'Top aged SKUs by value', description: `${dashboard.kpis?.aged_item_count || 0} aged items in ${divisionLabel}`, prompt: `Show the top 20 aged SKUs by value for ${divisionLabel} and what to push this week.`, icon: 'ranking' },
    { title: 'Buyer shortlist', description: `Best-fit buyers for ${topCategory}`, prompt: `Build a buyer shortlist for aged ${topCategory} stock in ${divisionLabel}.`, icon: 'buyers' },
    { title: 'Channel plan', description: itemLabel, prompt: `Build a 7-day channel plan to generate enquiries for ${itemLabel} in ${divisionLabel}.`, icon: 'plan' },
    { title: 'Outreach scripts', description: `${topBrand} clearance stock`, prompt: `Write WhatsApp, email, LinkedIn and call scripts for ${topBrand} aged stock in ${divisionLabel}.`, icon: 'scripts' },
    { title: 'Marketplace listing', description: nextItemLabel, prompt: `Create a buyer-ready marketplace listing for ${nextItemLabel} in ${divisionLabel}.`, icon: 'listing' },
    { title: 'Weekly review', description: `Channel results for ${divisionLabel}`, prompt: `Review which channels produced enquiries and conversions this week for ${divisionLabel}.`, icon: 'review' },
  ];
}

function channelStatus({ enquiries, conversions }) {
  if (!enquiries) return 'Pause';
  const rate = conversions / enquiries;
  if (rate >= 0.25) return 'Scale';
  if (rate >= 0.1) return 'Keep';
  return 'Fix';
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function parseResponseBody(response) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try { return await response.json(); } catch { return null; }
  }
  try {
    const text = await response.text();
    return text ? { detail: text } : null;
  } catch {
    return null;
  }
}

async function postJson(path, payload, signal) {
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), signal,
  });
  const body = await parseResponseBody(response);
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    const message = isRecord(body) ? body.detail || body.error : null;
    const error = new Error(message || `Request failed with status ${response.status}`);
    error.status = response.status;
    throw error;
  }
  if (!isRecord(body)) throw new Error('The server returned an invalid response.');
  return body;
}

function normalizeAssistantMessage(data) {
  const supportedType = ['table', 'script', 'listing', 'plan'].includes(data.type) ? data.type : null;
  let resultType = supportedType;
  let payload = isRecord(data.result) ? data.result : data;
  if (data.type === 'disposal') {
    resultType = 'plan';
    payload = {
      title: `${data.classification?.display_name || data.classification?.item || 'Stock'} disposal plan`,
      steps: data.strategy?.action_steps || [
        `Prioritise ${data.classification?.classification || 'aged'} stock for buyer outreach.`,
        data.execution?.timeline ? `Execute within ${data.execution.timeline}.` : 'Launch buyer outreach this week.',
      ],
    };
  }
  return {
    role: 'assistant',
    content: typeof data.reply === 'string' && data.reply.trim() ? data.reply : 'The assistant returned no message.',
    resultType, payload,
    dataUsed: data.data_used || data.sources || (data.type === 'disposal' ? ['inventory_data', 'sales_data', 'sku_strategy'] : []),
    missingData: data.missing_data || data.missingData || [],
  };
}

function getErrorMessage(error) {
  if (error?.name === 'AbortError') return 'The analysis timed out after 30 seconds.';
  if (error?.status === 503) return 'The database is unavailable. Check PostgreSQL and retry.';
  return error?.message || 'Unable to complete the disposal analysis.';
}

function exportRows(message) {
  if (message.resultType === 'table' && Array.isArray(message.payload?.rows)) return message.payload.rows;
  if (message.resultType === 'plan') return (message.payload?.steps || []).map((step, index) => ({ order: index + 1, action: typeof step === 'string' ? step : step.action || step.task }));
  return [{ type: message.resultType || 'analysis', content: message.content }];
}

const exportColumns = (rows) => Object.keys(rows[0] || { content: '' }).map((key) => ({ header: key.replaceAll('_', ' '), key }));

export default function ChatAgent() {
  const { divisions, division, restricted, selectDivision, activeDivisionLabel } = useDivision();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [composerScope, setComposerScope] = useState('Free text');
  const [category, setCategory] = useState('All');
  const [age, setAge] = useState('365+');
  const [loading, setLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState('Reading stock file…');
  const [error, setError] = useState('');
  const [lastRequest, setLastRequest] = useState('');
  const [railOpen, setRailOpen] = useState(() => window.innerWidth >= 1280);
  const [historyQuery, setHistoryQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState('');
  const [dashboard, setDashboard] = useState(EMPTY_DASHBOARD);
  // TODO: Replace local recent runs with server-backed analysis history when available.
  const [recent, setRecent] = useState(() => {
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; }
  });
  const textareaRef = useRef(null);
  const bottomRef = useRef(null);
  const abortRef = useRef(null);

  const channels = useMemo(() => dashboard.channels.map((item) => ({ ...item, status: channelStatus(item) })), [dashboard.channels]);
  const kpiItems = useMemo(() => {
    const values = dashboard.kpis || {};
    return [
      { label: 'Aged Stock Value', value: formatAed(values.aged_stock_value), delta: '0%', empty: !values.aged_stock_value, prompt: `Show 365+ day aged stock value and the best enquiry opportunities for ${activeDivisionLabel}.` },
      { label: 'Enquiries', value: String(values.enquiries || 0), delta: '0%', empty: !values.enquiries, prompt: `Review this week’s enquiries for ${activeDivisionLabel} and recommend the next stock to promote.` },
      { label: 'Conversions', value: String(values.conversions || 0), delta: '0%', empty: !values.conversions, prompt: `Review this week’s enquiry conversions for ${activeDivisionLabel} and identify how to improve them.` },
      { label: 'Stock Cleared', value: formatAed(values.stock_cleared), delta: '0%', empty: !values.stock_cleared, prompt: `Show stock cleared this week for ${activeDivisionLabel} and the next disposal targets.` },
      { label: 'Top Channel', value: values.top_channel || 'No data', delta: '0%', empty: !values.top_channel || values.top_channel === 'No data', prompt: `Compare channel performance for ${activeDivisionLabel} and recommend where to focus.` },
    ];
  }, [activeDivisionLabel, dashboard.kpis]);
  const suggestions = useMemo(() => buildSuggestions(dashboard, activeDivisionLabel), [activeDivisionLabel, dashboard]);
  const scopedRecent = useMemo(() => activeDivisionLabel === 'All Divisions'
    ? recent
    : recent.filter((item) => item.division === activeDivisionLabel), [activeDivisionLabel, recent]);
  const scopeContext = { subject: input.trim(), scopeLabel: composerScope, category, age, division: activeDivisionLabel };

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    let active = true;
    setDashboard(EMPTY_DASHBOARD);
    fetchDisposalDashboard(division)
      .then((data) => { if (active) setDashboard({ ...EMPTY_DASHBOARD, ...data }); })
      .catch(() => { if (active) setDashboard(EMPTY_DASHBOARD); });
    return () => { active = false; };
  }, [division]);
  useEffect(() => {
    if (messages.length || loading) bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, loading]);
  useEffect(() => {
    const focusComposer = (event) => {
      const tag = event.target?.tagName?.toLowerCase();
      if (event.key === '/' && !['input', 'textarea', 'select'].includes(tag)) {
        event.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('keydown', focusComposer);
    return () => window.removeEventListener('keydown', focusComposer);
  }, []);
  useEffect(() => {
    if (!loading) return undefined;
    setLoadingStatus('Reading stock file…');
    const timer = window.setTimeout(() => setLoadingStatus('Scoring buyers…'), 1100);
    return () => window.clearTimeout(timer);
  }, [loading]);

  const prefill = (text) => {
    setInput(text);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const saveRecent = (scope) => {
    const next = [{ id: Date.now(), scope, division: activeDivisionLabel, timestamp: new Date().toLocaleString() }, ...recent].slice(0, 10);
    setRecent(next);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  };

  const sendMessage = async (override) => {
    const raw = (override || input).trim();
    if (!raw || loading) return;
    const visibleQuery = composerScope === 'Free text' ? raw : `Run disposal analysis for ${composerScope}: ${raw}`;
    const apiContent = `${visibleQuery}\n\n${guardrailContext({ division: activeDivisionLabel, category, age })}`;
    const userMessage = { role: 'user', content: visibleQuery, apiContent };
    const apiMessages = [...messages.filter((item) => !item.isError).map((item) => ({ role: item.role, content: item.apiContent || item.content })), { role: 'user', content: apiContent }];
    setMessages((current) => [...current, userMessage]);
    setInput('');
    setError('');
    setNotice('');
    setLastRequest(raw);
    setLoading(true);
    saveRecent(`${composerScope}: ${raw}`);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);
    try {
      const data = await postJson('/chat', { messages: apiMessages, division }, controller.signal);
      setMessages((current) => [...current, normalizeAssistantMessage(data)]);
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      window.clearTimeout(timeoutId);
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  };

  const copyMessage = async (message) => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const download = (message, format) => {
    const rows = exportRows(message);
    const columns = exportColumns(rows);
    const meta = { agent: 'AI Assistant', agentKey: 'assistant', reportType: 'Disposal Analysis', division: activeDivisionLabel };
    if (format === 'xlsx') downloadExcelFromRows('disposal-analysis.xlsx', rows, columns, meta);
    else downloadPdfFromRows('disposal-analysis.pdf', 'Inventory Disposal Analysis', rows, columns, meta);
  };

  const logEnquiry = () => {
    // TODO: Replace this local acknowledgement with the enquiry-log API when available.
    setNotice('Enquiry logged locally. CRM sync is pending.');
  };

  const clearConversation = () => {
    setMessages([]);
    setError('');
    setNotice('');
  };

  return (
    <div className={`chat-page ${railOpen ? 'chat-page--rail-open' : ''}`}>
      <header className="chat-header">
        <div className="chat-header-left"><div className="chat-avatar-header"><Bot size={22} /></div><div><span className="chat-eyebrow">Inventory Disposal Agent</span><h1>AI Inventory Assistant</h1><p>Stock synced {dashboard.freshness.stock} · Sales data to {dashboard.freshness.sales}</p></div></div>
        <div className="chat-header-actions"><span className="agent-active"><i /> AI Agent Active</span><RailToggle open={railOpen} onClick={() => setRailOpen((current) => !current)} />{messages.length > 0 && <button type="button" className="clear-chat" onClick={clearConversation}><Trash2 size={16} /> Clear</button>}</div>
      </header>
      <KpiStrip items={kpiItems} onSelect={prefill} />
      <ScopeBar division={division} divisions={divisions} restricted={restricted} onDivisionChange={selectDivision} category={category} onCategoryChange={setCategory} age={age} onAgeChange={setAge} />
      <GuardrailBar />
      <div className="assistant-layout">
        <main className="assistant-main">
          <div className="assistant-results">
            {messages.length === 0 && !loading && !error && <EmptyState suggestions={suggestions} onSelect={prefill} />}
            {messages.map((message, index) => message.role === 'user' ? (
              <div className="user-request" key={`${message.content}-${index}`}><span>You</span><p>{message.content}</p></div>
            ) : (
              <ResultCard key={`${message.content}-${index}`} message={message} onCopy={() => copyMessage(message)} onExportXlsx={() => download(message, 'xlsx')} onExportPdf={() => download(message, 'pdf')} onLogEnquiry={logEnquiry} onRegenerate={() => sendMessage(lastRequest)} />
            ))}
            {loading && <LoadingCards status={loadingStatus} />}
            {error && <ErrorCard message={error} onRetry={() => sendMessage(lastRequest)} />}
            {notice && <p className="assistant-notice" role="status">{notice}</p>}
            <div ref={bottomRef} />
          </div>
          <div className="assistant-composer-dock">
            <QuickActions context={scopeContext} onSelect={prefill} />
            <Composer value={input} onChange={setInput} onSubmit={() => sendMessage()} loading={loading} scope={composerScope} onScopeChange={setComposerScope} textareaRef={textareaRef} />
            <p className="composer-help">Enter sends · Shift+Enter adds a line · / focuses this composer</p>
          </div>
        </main>
        <RightRail open={railOpen} onClose={() => setRailOpen(false)} recent={scopedRecent} channels={channels} query={historyQuery} onQueryChange={setHistoryQuery} onReopen={(item) => prefill(item.scope.replace(/^[^:]+:\s*/, ''))} />
      </div>
      <CopyStatus visible={copied} />
    </div>
  );
}