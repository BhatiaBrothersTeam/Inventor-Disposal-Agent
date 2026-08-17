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

export const downloadCsvFromRows = (fileName, rows, columns) => {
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
  registerGeneratedReport({ name: link.download, source: 'AI Agent', format: 'CSV' });
};

export const downloadExcelFromRows = (fileName, rows, columns) => {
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
  XLSX.writeFile(workbook, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
  registerGeneratedReport({ name: fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`, source: 'AI Agent', format: 'XLSX' });
};

export const downloadPdfFromRows = (fileName, title, rows, columns) => {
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

  doc.save(fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`);
  registerGeneratedReport({ name: fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`, source: 'AI Agent', format: 'PDF' });
};
