import * as XLSX from '@e965/xlsx';
import { reportBytes } from './estateExport';

const MAX_EXPORT_COLUMNS = 30;
const MAX_CELL_LENGTH = 5_000;

function safeCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const trimmed = value.slice(0, MAX_CELL_LENGTH);
    // Protect people opening an exported file from spreadsheet formula injection.
    return /^[=+\-@]/.test(trimmed) ? `'${trimmed}` : trimmed;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return String(value).slice(0, MAX_CELL_LENGTH);
}

export async function downloadWorkbook(filename: string, sheets: Record<string, object[]>, notices: string[] = []): Promise<void> {
  if (notices.length) {
    const bytes = reportBytes({ start: '', end: '', sheets: Object.entries(sheets).map(([name, rows]) => {
      const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, MAX_EXPORT_COLUMNS);
      return { name, notices, headerRows: [0], widths: headers.map(() => 22), rows: [headers, ...rows.map((row) => headers.map((header) => {
        const value = safeCell((row as Record<string, unknown>)[header]); return typeof value === 'boolean' ? String(value) : value;
      }))] };
    }) });
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = document.createElement('a'); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return;
  }
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, MAX_EXPORT_COLUMNS);
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows.map((row) => {
      const values = row as Record<string, unknown>;
      return headers.map((header) => safeCell(values[header]));
    })]);
    XLSX.utils.book_append_sheet(workbook, worksheet, name.slice(0, 31) || 'Sheet');
  }
  XLSX.writeFile(workbook, filename, { compression: true });
}
