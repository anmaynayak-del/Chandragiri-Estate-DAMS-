import * as XLSX from '@e965/xlsx';
import { request } from './api';
import { formatDateDDMMYYYY } from './dates';

export type ReportCell = string | number | null | { value: number; formula: string };
export type ReportSheet = { name: string; rows: ReportCell[][]; merges?: number[][]; widths?: number[]; headerRows?: number[]; notices?: string[] };
export type EstateReport = { start: string; end: string; sheets: ReportSheet[] };
export type ReportFilters = { start?: string; end?: string; farms?: string[]; audit?: boolean; allChats?: boolean; chatsOnly?: boolean; masters?: boolean };
const xml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
const col = (index: number): string => index < 26 ? String.fromCharCode(65 + index) : col(Math.floor(index / 26) - 1) + String.fromCharCode(65 + index % 26);

// Generate OOXML directly so the calendar grid, merges, styles and formula caches
// are retained consistently by Excel and other spreadsheet applications.
export function reportBytes(report: EstateReport): Uint8Array {
  const offsets = new Map(report.sheets.map((sheet) => [sheet.name, sheet.notices?.length || 0]));
  const shiftFormula = (formula: string, current: string) => formula.replace(/(?:'([^']+)'!)?(\$?[A-Z]{1,3})(\$?)(\d+)(?::(\$?[A-Z]{1,3})(\$?)(\d+))?/g, (match, name: string | undefined, column: string, absolute: string, row: string, endColumn?: string, endAbsolute?: string, endRow?: string) => {
    const offset = offsets.get(name || current) || 0;
    return `${name ? `'${name}'!` : ''}${column}${absolute}${Number(row) + offset}${endColumn ? `:${endColumn}${endAbsolute}${Number(endRow) + offset}` : ''}`;
  });
  const zip = XLSX.CFB.utils.cfb_new();
  const add = (path: string, data: string) => XLSX.CFB.utils.cfb_add(zip, path, new TextEncoder().encode(data));
  const preamble = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  add('[Content_Types].xml', preamble + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + report.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>');
  add('_rels/.rels', preamble + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  add('xl/workbook.xml', preamble + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>' + report.sheets.map((sheet, i) => `<sheet name="${xml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
  add('xl/_rels/workbook.xml.rels', preamble + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + report.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + `<Relationship Id="rId${report.sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  add('xl/styles.xml', preamble + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.##"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFCC0000"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE0E8D1"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD0D0D0"/></left><right style="thin"><color rgb="FFD0D0D0"/></right><top style="thin"><color rgb="FFD0D0D0"/></top><bottom style="thin"><color rgb="FFD0D0D0"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  for (const [i, sheet] of report.sheets.entries()) {
    const headers = new Set(sheet.headerRows || [0]);
    const offset = offsets.get(sheet.name) || 0;
    const columns = Math.max(2, ...sheet.rows.map((row) => row.length));
    const noticeRows = (sheet.notices || []).map((notice, row) => `<row r="${row + 1}" ht="42" customHeight="1"><c r="A${row + 1}" s="3" t="inlineStr"><is><t>${xml(notice)}</t></is></c></row>`).join('');
    const rows = noticeRows + sheet.rows.map((values, row) => `<row r="${row + 1 + offset}" ht="${headers.has(row) ? 30 : 21}" customHeight="1">` + values.map((value, c) => {
      const ref = `${col(c)}${row + 1 + offset}`;
      const style = headers.has(row) ? 2 : typeof value === 'number' || (value && typeof value === 'object') ? 1 : 0;
      if (value === null) return `<c r="${ref}" s="${style}"/>`;
      if (typeof value === 'object') return `<c r="${ref}" s="${style}"><f>${xml(shiftFormula(value.formula, sheet.name))}</f><v>${value.value}</v></c>`;
      if (typeof value === 'number') return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
      return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
    }).join('') + '</row>').join('');
    const mergeRanges = [...(sheet.notices || []).map((_, r) => [r, 0, r, columns - 1]), ...(sheet.merges || []).map(([r1,c1,r2,c2]) => [r1 + offset,c1,r2 + offset,c2])];
    const merges = mergeRanges.length ? `<mergeCells count="${mergeRanges.length}">` + mergeRanges.map(([r1,c1,r2,c2]) => `<mergeCell ref="${col(c1)}${r1 + 1}:${col(c2)}${r2 + 1}"/>`).join('') + '</mergeCells>' : '';
    const widths = (sheet.widths || [18, 22, 16, 16, 30]).map((width, c) => `<col min="${c + 1}" max="${c + 1}" width="${width}" customWidth="1"/>`).join('');
    add(`xl/worksheets/sheet${i + 1}.xml`, preamble + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="21"/><cols>' + widths + '</cols><sheetData>' + rows + '</sheetData>' + merges + '<pageMargins left="0.25" right="0.25" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>');
  }
  return new Uint8Array(XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }));
}

export async function downloadEstateReport(filter: ReportFilters) {
  const query = new URLSearchParams();
  if (filter.start) query.set('start', filter.start);
  if (filter.end) query.set('end', filter.end);
  if (filter.farms?.length) query.set('farms', filter.farms.join(','));
  if (filter.audit) query.set('audit', 'true');
  if (filter.allChats) query.set(filter.chatsOnly ? 'allUsers' : 'allChats', 'true');
  if (filter.masters) query.set('masters', 'true');
  const report = await request<EstateReport>(`${filter.chatsOnly ? '/ai/chats/export' : '/reports'}?${query}`);
  const bytes = reportBytes(report);
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = document.createElement('a'); link.href = url; link.download = `Chandragiri_${formatDateDDMMYYYY(report.start)}_${formatDateDDMMYYYY(report.end)}.xlsx`;
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
