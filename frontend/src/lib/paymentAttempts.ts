import type { PaymentType } from '../types';

export type PaymentDraft = { worker_id: string; amount: number; type: PaymentType; date: string; notes?: string };
const memory = new Map<string, Record<string, string>>();
const storageKey = (accountId: string) => `chandragiri_pending_payments:${accountId}`;
const signature = (draft: PaymentDraft) => JSON.stringify([draft.worker_id, draft.amount, draft.type, draft.date, draft.notes?.trim() || null]);

function read(accountId: string): Record<string, string> {
  const cached = memory.get(accountId);
  if (cached) return { ...cached };
  try {
    const raw = typeof window === 'undefined' ? null : window.sessionStorage.getItem(storageKey(accountId));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)));
      }
    }
  } catch { /* A blocked or damaged browser store still has the in-memory fallback. */ }
  return { ...memory.get(accountId) };
}

function write(accountId: string, pending: Record<string, string>) {
  memory.set(accountId, pending);
  try {
    if (typeof window === 'undefined') return;
    if (Object.keys(pending).length) window.sessionStorage.setItem(storageKey(accountId), JSON.stringify(pending));
    else window.sessionStorage.removeItem(storageKey(accountId));
  } catch { /* Keep retries protected within this page when browser storage is unavailable. */ }
}

// Unconfirmed attempts survive modal closing and a page reload. A successful
// response clears the key so a later, intentional identical payment is new.
export function pendingPaymentId(accountId: string, draft: PaymentDraft): string {
  const pending = read(accountId);
  const key = signature(draft);
  if (!pending[key]) { pending[key] = crypto.randomUUID(); write(accountId, pending); }
  return pending[key];
}

export function finishPaymentAttempt(accountId: string, draft: PaymentDraft, requestId: string) {
  const pending = read(accountId);
  const key = signature(draft);
  if (pending[key] === requestId) { delete pending[key]; write(accountId, pending); }
}
