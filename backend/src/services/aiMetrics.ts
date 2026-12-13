export const attendanceMetrics = {
  full_day_records: [/\b(?:full[ -](?:working |work )?days?|full[ -]day (?:workers|records))\b/i, 'Full-day entries (including overtime)'],
  half_day_records: [/\bhalf[ -](?:working )?days?\b/i, 'Half-day entries'],
  absent_records: [/\babsen(?:t|ce)\b/i, 'Recorded absent entries'],
  hours_worked: [/\b(?:hourly work|(?<!zero[ -])hours? (?:worked|of work)|(?:work|working|total|how many) hours)\b/i, 'Work hours'],
  hourly_records: [/\b(?:hourly (?:attendance|workers|entries|records)|positive hourly)\b/i, 'Positive hourly entries'],
  zero_hour_records: [/\b(?:zero|0)[ -]hours?\b/i, 'Zero-hour entries'],
  overtime_records: [/\bovertime\b/i, 'Overtime records'],
  distinct_recorded_workers: [/\b(?:distinct|unique) (?:recorded )?workers\b/i, 'Distinct workers with any record'],
  unique_absent_workers: [/\b(?:how many|count|distinct|unique|number of)\b[^?.!]{0,35}\b(?:workers?|staff) (?:were |was |are |with (?:recorded )?)?absen(?:t|ce)\b/i, 'Distinct workers with recorded absence'],
  unique_present_workers: [/\bpresent\b/i, 'Distinct present workers'],
  multi_farm_workers: [/\b(?:multi[ -]?farm|multiple farms|more than one farm)\b/i, 'Present across multiple farms'],
} satisfies Record<string, [RegExp, string]>;

export type AttendanceMetric = keyof typeof attendanceMetrics;
export type PeriodMetric = AttendanceMetric | 'attendance_records' | 'days_worked' | 'earned' | 'overtime_pay'
  | 'wage_payments' | 'loan_advances' | 'loan_settlements' | 'wage_and_advance_outflow';
export type BalanceMetric = 'pending_wages' | 'loan';
export type DirectoryStatus = 'active' | 'inactive' | 'archived';
export type DirectorySelection = {
  status?: DirectoryStatus;
  workType?: 'daily' | 'hourly';
  list: boolean;
};
export type FinancialList = {
  metric: BalanceMetric;
  match: 'positive' | 'zero';
  order?: 'highest' | 'lowest';
  limit?: number;
  countOnly?: boolean;
};

export const pendingWords = /\b(?:pending|unpaid|outstanding|owed|owing|due|should i pay|arrears)\b/i;
export const loanWords = /\bloans?\b/i;
export const wageWords = /\b(?:wages?|salar(?:y|ies))\b/i;
export const countWords = /\b(?:how many|count|number of|headcount)\b/i;
export const listWords = /\b(?:who|which|list|show|display|names?|give me|tell me)\b/i;
export const currentWords = /\b(?:current(?:ly)?|right now|today['’]s|as of today|at present|now)\b/i;
const balanceWords = /\b(?:balances?|remaining)\b/i;

export function requestedBalances(text: string): BalanceMetric[] {
  const metrics = new Set<BalanceMetric>();
  for (const clause of text.split(/\b(?:and|plus|along with|as well as)\b|[,;&+]/i)) {
    if (pendingWords.test(clause) && (wageWords.test(clause) || /\bshould i pay\b/i.test(clause) || balanceWords.test(clause) && !loanWords.test(clause))) {
      metrics.add('pending_wages');
    }
    if (loanWords.test(clause) && (pendingWords.test(clause) || balanceWords.test(clause))) metrics.add('loan');
  }
  return [...metrics];
}

export function requestedAttendance(text: string): AttendanceMetric[] {
  const metrics = (Object.keys(attendanceMetrics) as AttendanceMetric[]).filter(metric => attendanceMetrics[metric][0].test(text));
  return metrics.filter(metric => !(metric === 'absent_records' && metrics.includes('unique_absent_workers')) &&
    !(metric === 'distinct_recorded_workers' && (metrics.includes('unique_absent_workers') || metrics.includes('unique_present_workers'))));
}

export function requestedTransactions(text: string): PeriodMetric[] {
  text = text.replace(/\b(?:pending|unpaid|outstanding|due)\s+(?:(?:wages?|salar(?:y|ies))\s+)?(?:payments?|payouts?)\b/gi, '');
  const advances = /\badvances?\b/i.test(text);
  const repayments = /\b(?:loan repayments?|repayments?|settlements?)\b/i.test(text);
  const wage = /\b(?:wages? payments?|payments? of wages?|wages? paid|paid wages?|paid|payouts?|(?:did|have) (?:i|we) (?:already )?pay)\b/i.test(text);
  const outflow = /\b(?:total (?:payments?|paid)|money paid|cash outflow)\b/i.test(text);
  const general = /\b(?:payments?|payment history)\b/i.test(text) && !wage && !advances && !repayments && !outflow;
  const metrics: PeriodMetric[] = [];
  if (wage || general) metrics.push('wage_payments');
  if (advances || general) metrics.push('loan_advances');
  if (repayments || general) metrics.push('loan_settlements');
  if (outflow) metrics.push('wage_and_advance_outflow');
  return metrics;
}

const numberWords = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export function readRank(text: string) {
  const high = /\b(?:highest|largest|most|biggest|top)\b/i.test(text);
  const low = /\b(?:lowest|smallest|least|bottom)\b/i.test(text);
  if (!high && !low) return;
  if (high && low) return 'invalid';
  const size = text.match(/\b(?:top|bottom)\s+([a-z]+|\d+(?:\.\d+)?)/i)?.[1]?.toLowerCase()
    || text.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:workers|staff|highest|lowest|largest|smallest)\b/i)?.[1]?.toLowerCase();
  const limit = size ? numberWords.includes(size) ? numberWords.indexOf(size) + 1 : Number(size) : 1;
  if (!Number.isSafeInteger(limit) || limit < 1 || /\b(?:top|bottom)\s*[-−]\s*\d/i.test(text)) return 'invalid';
  return { order: high ? 'highest' as const : 'lowest' as const, limit };
}
