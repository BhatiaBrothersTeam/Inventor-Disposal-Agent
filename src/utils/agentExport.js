import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { registerGeneratedReport } from './reportRegistry';

const sanitizeValue = (value) => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
};

const csvEscape = (value) => {
  const text = String(sanitizeValue(value));
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const saveToRegistry = (name, format, meta = {}, payload = null, fileSizeBytes = 0) => {
  if (meta.skipRegistry) return;
  registerGeneratedReport({
    name,
    source: meta.source || meta.agent || 'AI Agent',
    agent: meta.agent || meta.source || 'AI Agent',
    agentKey: meta.agentKey || '',
    division: meta.division || '',
    reportType: meta.reportType || 'Agent Output',
    status: meta.status || 'Completed',
    format,
    size: fileSizeBytes ? `${Math.max(1, Math.round(fileSizeBytes / 1024))} KB` : 'Generated locally',
    fileSizeBytes,
    fileLocation: meta.fileLocation || `client-download/${name}`,
    payload,
  });
};

/** Saves a generated agent result to System Reports without triggering a file download. */
export const registerAgentReport = ({ name, title, rows, columns, agent, agentKey, division, source, reportType, status, format = 'XLSX' }) => {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const payload = { title: title || name, rows, columns };
  return registerGeneratedReport({
    name,
    source: source || agent || 'AI Agent',
    agent: agent || source || 'AI Agent',
    agentKey: agentKey || '',
    division: division || '',
    reportType: reportType || 'Agent Output',
    status: status || 'Completed',
    format,
    fileSizeBytes: new Blob([JSON.stringify(payload)]).size,
    fileLocation: `system-reports/${name}`,
    payload,
  });
};

export const downloadCsvFromRows = (fileName, rows, columns, meta = {}) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  const lines = [
    columns.map((column) => csvEscape(column.header)).join(','),
    ...safeRows.map((row) => columns.map((column) => csvEscape(row?.[column.key])).join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName.endsWith('.csv') ? fileName : `${fileName}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  saveToRegistry(link.download, 'CSV', meta, { title: meta.title || link.download, rows: safeRows, columns }, blob.size);
};

export const downloadExcelFromRows = (fileName, rows, columns, meta = {}) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  const normalized = safeRows.map((row) => {
    const next = {};
    for (const col of columns) {
      next[col.header] = sanitizeValue(row?.[col.key]);
    }
    return next;
  });

  const worksheet = XLSX.utils.json_to_sheet(normalized);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Report');
  const excelName = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  XLSX.writeFile(workbook, excelName);
  saveToRegistry(excelName, 'XLSX', meta, { title: meta.title || excelName, rows: safeRows, columns }, buffer?.byteLength || 0);
};

export const downloadPdfFromRows = (fileName, title, rows, columns, meta = {}) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  const doc = new jsPDF({
    orientation: columns.length > 7 ? 'landscape' : 'portrait',
    unit: 'pt',
    format: 'a4',
  });

  doc.setFontSize(14);
  doc.text(title || 'Agent Report', 40, 40);

  const headers = [columns.map((c) => c.header)];
  const body = safeRows.map((row) => columns.map((c) => String(sanitizeValue(row?.[c.key]))));

  autoTable(doc, {
    head: headers,
    body,
    startY: 60,
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235] },
    styles: { fontSize: 8, cellPadding: 4 },
  });

  const pdfName = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  doc.save(pdfName);
  let pdfSize = 0;
  try {
    pdfSize = doc.output('blob')?.size || 0;
  } catch {
    pdfSize = 0;
  }
  saveToRegistry(pdfName, 'PDF', meta, { title: title || meta.title || pdfName, rows: safeRows, columns }, pdfSize);
};
