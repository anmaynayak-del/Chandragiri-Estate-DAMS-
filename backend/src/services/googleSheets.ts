import { accessToken } from '../db/firestore';
import { runtimeValue } from '../config/runtime';

// Append operations are deliberately not retried here: callers verify stable IDs
// before retrying, including when Google accepted a request but its reply was lost.
export async function googleRequest(id: string, path: string, method = 'POST', body?: unknown): Promise<any> {
  const credentials = runtimeValue('FIRESTORE_SERVICE_ACCOUNT');
  if (!credentials) throw new Error('The server Google service account is not configured');
  const token = await accessToken(credentials, 'https://www.googleapis.com/auth/spreadsheets');
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null) as any;
    if (response.status === 403 || response.status === 404) throw new Error('Google Sheets access failed. Enable the Sheets API and share this spreadsheet with the service account shown above as Editor.');
    throw new Error(`Google Sheets request failed (${response.status}): ${error?.error?.message || 'Please try again'}`);
  }
  return response.status === 204 ? {} : response.json();
}
