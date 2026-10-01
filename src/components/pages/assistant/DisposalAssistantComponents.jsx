/* eslint-disable react-refresh/only-export-components */
import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  Clipboard,
  Copy,
  FileSpreadsheet,
  FileText,
  History,
  ListChecks,
  Mail,
  MessageCircle,
  PackageSearch,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Search,
  ShoppingBag,
  Target,
  Users,
  X,
} from 'lucide-react';

export const GUARDRAILS = [
  { label: 'EXW', detail: 'Buyer collection location must be confirmed for the selected division.' },
  { label: 'Sold as-is', detail: 'Stock condition is disclosed and accepted without rework.' },
  { label: 'Payment before release', detail: 'Cleared payment is required before goods leave the warehouse.' },
  { label: 'Below cost = Div Head + Finance approval', detail: 'Any below-cost offer needs both Division Head and Finance approval.' },
];

const SCOPE_OPTIONS = ['SKU', 'Brand', 'Subsidiary', 'Free text'];
const CATEGORY_OPTIONS = ['All', 'Pipes', 'Fittings', 'Flanges', 'Valves'];
const AGE_OPTIONS = ['All', '90-180', '180-365', '365+', '730+'];

const EMPTY_ICONS = { ranking: BarChart3, buyers: Users, plan: Target, scripts: MessageCircle, listing: ShoppingBag, review: ListChecks };

const ACTIONS = [
  ['Classify', PackageSearch],
  ['Buyers', Users],
  ['Channel Plan', Target],
  ['Scripts', MessageCircle],
  ['Listing', ShoppingBag],
  ['Follow-ups', RefreshCw],
  ['Weekly Review', BarChart3],
];

export function KpiStrip({ items, onSelect }) {
  return (
    <section className="disposal-kpis" aria-label="This week performance">
      {items.map((item) => (
        <button key={item.label} className="disposal-kpi" type="button" onClick={() => onSelect(item.prompt)}>
          <span>{item.label}</span>
          <strong>{item.value || '0'}</strong>
          <small className={item.delta.startsWith('+') ? 'is-positive' : ''}>{item.delta} vs last week</small>
          {item.empty && <span className="disposal-kpi__link">Log enquiry</span>}
        </button>
      ))}
    </section>
  );
}

export function ScopeBar({ division, divisions, restricted, onDivisionChange, category, onCategoryChange, age, onAgeChange }) {
  return (
    <section className="scope-bar" aria-label="Analysis scope">
      <strong>Scope</strong>
      <label className="scope-select">
        <span>Division</span>
        <select value={division} onChange={(event) => onDivisionChange(event.target.value)} aria-label="Division scope">
          {!restricted && <option value="">All Divisions</option>}
          {divisions.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </label>
      <label className="scope-select">
        <span>Category</span>
        <select value={category} onChange={(event) => onCategoryChange(event.target.value)} aria-label="Category scope">
          {CATEGORY_OPTIONS.map((item) => <option key={item}>{item}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </label>
      <label className="scope-select">
        <span>Age</span>
        <select value={age} onChange={(event) => onAgeChange(event.target.value)} aria-label="Age bucket">
          {AGE_OPTIONS.map((item) => <option key={item}>{item}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </label>
    </section>
  );
}

export function GuardrailBar() {
  return (
    <section className="guardrail-bar" aria-label="Disposal guardrails">
      <strong>Guardrails</strong>
      {GUARDRAILS.map((rule) => (
        <span key={rule.label} className="guardrail-chip" title={rule.detail} tabIndex="0">{rule.label}</span>
      ))}
    </section>
  );
}

export function QuickActions({ context, onSelect }) {
  const makePrompt = (label) => {
    const subject = context.subject || context.scopeLabel;
    const target = subject === 'Free text' ? `${context.category} stock` : subject;
    const suffix = `${target}, category ${context.category}, aging ${context.age}, division ${context.division}.`;
    const prompts = {
      'Classify': `Classify the disposal priority for ${suffix} Rank by aged value, demand and condition risk.`,
      'Buyers': `Identify the highest-intent buyer types for ${suffix} Include dormant and cross-division accounts.`,
      'Channel Plan': `Build a 7-day multi-channel plan to generate enquiries for ${suffix} Include WhatsApp, email, LinkedIn, calls to dormant accounts, marketplaces, tenders.`,
      'Scripts': `Write enquiry-generating WhatsApp, email, LinkedIn and call scripts for ${suffix}`,
      'Listing': `Create a buyer-ready marketplace listing for ${suffix}`,
      'Follow-ups': `Create a five-touch follow-up sequence for prospects interested in ${suffix}`,
      'Weekly Review': `Review which channels generated enquiries and conversions this week for ${suffix} Recommend next actions.`,
      'Price/Channel Changes': `Recommend price and channel changes to generate more enquiries for ${suffix} Flag any approval required.`,
    };
    return prompts[label];
  };

  return (
    <div className="quick-actions" aria-label="Quick actions">
      {ACTIONS.map(([label, Icon]) => (
        <button key={label} type="button" onClick={() => onSelect(makePrompt(label))}>
          <Icon size={15} aria-hidden="true" /> {label}
        </button>
      ))}
    </div>
  );
}

export function Composer({ value, onChange, onSubmit, loading, scope, onScopeChange, textareaRef }) {
  const placeholders = {
    SKU: 'Enter SKU or item code',
    Brand: 'Enter a brand name',
    Subsidiary: 'Enter subsidiary or division',
    'Free text': 'Ask what aging stock to move next',
  };
  const disabledReason = loading ? 'Wait for the current analysis to finish' : 'Enter a disposal scope or question first';
  const isDisabled = loading || !value.trim();

  return (
    <div className="composer">
      <div className="composer__scopes" role="tablist" aria-label="Composer scope">
        {SCOPE_OPTIONS.map((item) => (
          <button key={item} type="button" role="tab" aria-selected={scope === item} className={scope === item ? 'is-active' : ''} onClick={() => onScopeChange(item)}>{item}</button>
        ))}
      </div>
      <div className="composer__input">
        <textarea
          ref={textareaRef}
          value={value}
          rows="1"
          placeholder={placeholders[scope]}
          aria-label={placeholders[scope]}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              onSubmit();
            }
          }}
        />
        <span title={isDisabled ? disabledReason : undefined}>
          <button className="composer__submit" type="button" onClick={onSubmit} disabled={isDisabled} aria-label="Run Disposal Analysis">
            Run Disposal Analysis
          </button>
        </span>
      </div>
    </div>
  );
}

export function EmptyState({ suggestions, onSelect }) {
  return (
    <section className="assistant-empty">
      <h2>What stock should we move today?</h2>
      <div className="assistant-empty__grid">
        {suggestions.map(({ title, description, prompt, icon }) => {
          const Icon = EMPTY_ICONS[icon] || PackageSearch;
          return <button key={title} type="button" onClick={() => onSelect(prompt)}>
            <Icon size={20} aria-hidden="true" />
            <span><strong>{title}</strong><small>{description}</small></span>
          </button>;
        })}
      </div>
    </section>
  );
}

function TableResult({ payload }) {
  const columns = payload.columns || (payload.rows?.[0] ? Object.keys(payload.rows[0]) : []);
  const [sort, setSort] = useState({ key: columns[0], asc: true });
  const rows = useMemo(() => [...(payload.rows || [])].sort((left, right) => {
    const result = String(left?.[sort.key] ?? '').localeCompare(String(right?.[sort.key] ?? ''), undefined, { numeric: true });
    return sort.asc ? result : -result;
  }), [payload.rows, sort]);
  return (
    <div className="result-table-wrap"><table><thead><tr>{columns.map((column) => <th key={column}><button type="button" onClick={() => setSort({ key: column, asc: sort.key === column ? !sort.asc : true })}>{column}</button></th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={row.id || index}>{columns.map((column) => <td key={column}>{String(row[column] ?? '—')}</td>)}</tr>)}</tbody></table></div>
  );
}

function ScriptResult({ payload }) {
  const channel = payload.channel || 'Email';
  const text = payload.script || payload.content || '';
  return <div className="script-result"><span className="channel-badge">{channel}</span><p>{text}</p>{channel.toLowerCase() === 'whatsapp' && <small>{text.length} characters</small>}</div>;
}

function ListingResult({ payload }) {
  return (
    <div className="listing-result">
      <h3>{payload.title || 'Aged stock clearance lot'}</h3>
      {payload.bullets?.length > 0 && <ul>{payload.bullets.map((item) => <li key={item}>{item}</li>)}</ul>}
      {payload.specs && <dl>{Object.entries(payload.specs).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>}
      <div className="listing-result__terms"><strong>Terms</strong><span>EXW</span><span>Sold as-is</span><span>Payment before release</span></div>
    </div>
  );
}

function PlanResult({ payload }) {
  const steps = payload.days || payload.steps || [];
  const [completed, setCompleted] = useState([]);
  return <div className="plan-result">{steps.map((step, index) => { const label = typeof step === 'string' ? step : `${step.day || `Day ${index + 1}`}: ${step.action || step.task}`; return <label key={`${label}-${index}`}><input type="checkbox" checked={completed.includes(index)} onChange={() => setCompleted((current) => current.includes(index) ? current.filter((item) => item !== index) : [...current, index])} /><span>{label}</span></label>; })}</div>;
}

export function ResultCard({ message, onCopy, onExportXlsx, onExportPdf, onLogEnquiry, onRegenerate }) {
  const type = message.resultType;
  const payload = message.payload || {};
  return (
    <article className={`result-card result-card--${type || 'markdown'}`}>
      <header><div><span className="result-card__type">{type || 'Analysis'}</span><h3>{payload.title || 'Disposal analysis'}</h3></div></header>
      <div className="result-card__body">
        {type === 'table' && <TableResult payload={payload} />}
        {type === 'script' && <ScriptResult payload={payload} />}
        {type === 'listing' && <ListingResult payload={payload} />}
        {type === 'plan' && <PlanResult payload={payload} />}
        {!['table', 'script', 'listing', 'plan'].includes(type) && <ReactMarkdown components={{ table: (props) => <div className="result-table-wrap"><table {...props} /></div> }}>{message.content}</ReactMarkdown>}
      </div>
      {message.missingData?.length > 0 && <div className="missing-data"><AlertTriangle size={17} /><div><strong>Missing data</strong><p>{message.missingData.join(', ')}</p></div></div>}
      <details className="data-used"><summary>Data used</summary><p>{message.dataUsed?.length ? message.dataUsed.join(' · ') : 'No source disclosure returned.'}</p></details>
      <footer>
        <button type="button" onClick={onCopy}><Copy size={15} /> Copy</button>
        <button type="button" onClick={onExportXlsx}><FileSpreadsheet size={15} /> Export XLSX</button>
        <button type="button" onClick={onExportPdf}><FileText size={15} /> Export PDF</button>
        <button type="button" onClick={onLogEnquiry}><Mail size={15} /> Log as Enquiry</button>
        <button type="button" onClick={onRegenerate}><RefreshCw size={15} /> Regenerate</button>
      </footer>
    </article>
  );
}

export function LoadingCards({ status }) {
  return <div className="loading-results" aria-live="polite"><p>{status}</p><div className="skeleton-card" /><div className="skeleton-card skeleton-card--short" /></div>;
}

export function ErrorCard({ message, onRetry }) {
  return <div className="assistant-error" role="alert"><AlertTriangle size={20} /><div><strong>Analysis failed</strong><p>{message}</p><button type="button" onClick={onRetry}>Retry</button></div></div>;
}

export function RightRail({ open, onClose, recent, channels, query, onQueryChange, onReopen }) {
  const filtered = recent.filter((item) => item.scope.toLowerCase().includes(query.toLowerCase()));
  return (
    <aside className={`assistant-rail ${open ? 'is-open' : ''}`} aria-label="Analysis history">
      <div className="assistant-rail__header"><div><History size={18} /><h2>Recent Analyses</h2></div><button type="button" onClick={onClose} aria-label="Close history rail"><X size={18} /></button></div>
      <label className="rail-search"><Search size={16} /><input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Search history" aria-label="Search analysis history" /></label>
      <div className="recent-list">{filtered.length ? filtered.map((item) => <button key={item.id} type="button" onClick={() => onReopen(item)}><strong>{item.scope}</strong><span>{item.timestamp}</span></button>) : <p>No analyses found.</p>}</div>
      <section className="channel-performance"><h2>Channel Performance</h2>{channels.map((channel) => <div key={channel.name}><span><strong>{channel.name}</strong><small>{channel.enquiries} enquiries · {channel.conversions} conversions</small></span><b className={`status-${channel.status.toLowerCase()}`}>{channel.status}</b></div>)}</section>
    </aside>
  );
}

export function RailToggle({ open, onClick }) {
  return <button type="button" className="rail-toggle" onClick={onClick} aria-label={open ? 'Hide analysis history' : 'Show analysis history'}>{open ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}<span>History</span></button>;
}

export function CopyStatus({ visible }) {
  return visible ? <span className="copy-status" role="status"><Check size={14} /> Copied</span> : null;
}

export function guardrailContext({ division, category, age }) {
  return `SYSTEM CONTEXT — Inventory Disposal Agent. Goal: generate buyer enquiries to clear aging stock. Scope: division ${division || 'All Divisions'}, category ${category}, age ${age}. Mandatory guardrails: ${GUARDRAILS.map((item) => item.label).join('; ')}.`;
}

export function getResultIcon(type) {
  return type === 'script' ? Clipboard : type === 'listing' ? ShoppingBag : type === 'plan' ? ListChecks : BarChart3;
}
