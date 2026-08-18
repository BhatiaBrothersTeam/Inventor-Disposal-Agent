import { createAgentReport, getActiveDivision } from '../services/api';

const STORAGE_KEY = 'intellistock.generated-reports';
const REPORTS_EVENT = 'intellistock:reports-updated';
const MAX_REPORTS = 100;
// Only the newest reports keep their row payload so localStorage stays within quota.
const MAX_PAYLOAD_REPORTS = 25;
const MAX_PAYLOAD_ROWS = 500;

const AGENT_KEYS = {
  'classification agent': 'classification',
  'strategy agent': 'strategy',
  'execution agent': 'execution',
  'pricing recommendation agent': 'pricing',
  'marketplace recommendation agent': 'marketplace',
  'ai assistant': 'assistant',
};

export const inferAgentKey = (value) => {
  const text = String(value || '').trim().toLowerCase();
  if (AGENT_KEYS[text]) return AGENT_KEYS[text];
  const match = Object.entries(AGENT_KEYS).find(([label, key]) => text.includes(key) || text.includes(label));
  return match ? match[1] : 'assistant';
};

const readReports = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
};

const stripPayload = (report) => ({ ...report, payload: null });

const writeReports = (reports) => {
  const trimmed = reports
    .slice(0, MAX_REPORTS)
    .map((report, index) => (index < MAX_PAYLOAD_REPORTS ? report : stripPayload(report)));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed.map(stripPayload)));
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }
  window.dispatchEvent(new Event(REPORTS_EVENT));
};

const normalizePayload = (payload) => {
  if (!payload || !Array.isArray(payload.rows) || !Array.isArray(payload.columns)) return null;
  return {
    title: payload.title || '',
    columns: payload.columns,
    rows: payload.rows.slice(0, MAX_PAYLOAD_ROWS),
    truncated: payload.rows.length > MAX_PAYLOAD_ROWS,
  };
};

export const registerGeneratedReport = ({
  name,
  source,
  format,
  size = 'Generated locally',
  agent = '',
  agentKey = '',
  division = '',
  reportType = '',
  status = 'Completed',
  fileSizeBytes = 0,
  fileLocation = '',
  payload = null,
}) => {
  const normalizedPayload = normalizePayload(payload);
  const report = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    source,
    agent: agent || source,
    agentKey: agentKey || inferAgentKey(agent || source),
    division: division || getActiveDivision() || 'All Divisions',
    reportType: reportType || 'Agent Output',
    status,
    format: String(format || '').toUpperCase(),
    size,
    fileSizeBytes,
    fileLocation,
    generatedAt: new Date().toISOString(),
    payload: normalizedPayload,
  };
  writeReports([report, ...readReports()]);

  // Persist to the shared multi-division report store; local copy stays as fallback.
  createAgentReport({
    agent: report.agentKey,
    report_name: report.name,
    division: division || undefined,
    report_type: report.reportType,
    file_format: report.format,
    file_size_bytes: fileSizeBytes,
    file_location: fileLocation,
    status: report.status,
    payload: normalizedPayload || {},
    metadata: { source: report.source, agent_label: report.agent },
  }).catch(() => {
    /* offline or unauthorized: local registry still holds the report */
  });

  return report;
};

export const getGeneratedReports = () => readReports();

export const getGeneratedReport = (id) => readReports().find((report) => report.id === id) || null;

export const removeGeneratedReport = (id) => {
  writeReports(readReports().filter((report) => report.id !== id));
};

export const reportsUpdatedEvent = REPORTS_EVENT;
