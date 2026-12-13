// Spreadsheet libraries are large. Load them only when an export is requested.
export const downloadEstateReport: typeof import('./estateExport').downloadEstateReport = async (...args) =>
  (await import('./estateExport')).downloadEstateReport(...args);
export const downloadWorkbook: typeof import('./excel').downloadWorkbook = async (...args) =>
  (await import('./excel')).downloadWorkbook(...args);
