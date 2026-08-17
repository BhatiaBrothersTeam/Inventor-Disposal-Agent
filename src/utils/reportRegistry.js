const STORAGE_KEY = 'intellistock.generated-reports';
const REPORTS_EVENT = 'intellistock:reports-updated';

const readReports = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
};

const writeReports = (reports) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
  window.dispatchEvent(new Event(REPORTS_EVENT));
};

export const registerGeneratedReport = ({ name, source, format, size = 'Generated locally' }) => {
  const report = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    source,
    format: format.toUpperCase(),
    size,
    generatedAt: new Date().toISOString(),
  };
  writeReports([report, ...readReports()].slice(0, 100));
  return report;
};

export const getGeneratedReports = () => readReports();

export const removeGeneratedReport = (id) => {
  writeReports(readReports().filter((report) => report.id !== id));
};

export const reportsUpdatedEvent = REPORTS_EVENT;
