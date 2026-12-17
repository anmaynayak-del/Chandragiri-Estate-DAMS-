import type { estateContext } from './aiContext';
import { formatDateDDMMYYYY } from './dates';
import { rateDescription } from './wages';
import { attendanceMetrics, countWords, listWords, type AttendanceMetric, type BalanceMetric, type PeriodMetric } from './aiMetrics';

type Facts = NonNullable<Awaited<ReturnType<typeof estateContext>>['data']>;
type Balance = NonNullable<Extract<Facts, { kind: 'pending' }>['selected_worker']>;
const currency = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const inr = (value: number) => {
  if (!Number.isFinite(value)) throw new Error('A calculated amount is invalid.');
  return 'INR ' + currency.format(value);
};

const calculationNote = 'Earnings use recorded work and its effective wage rates. Backdated rate changes can reprice earlier work.';
const ledgerNote = 'Recorded payments include retained transactions only. Opening balances, manual edits and removed transactions may differ from the current balances.';
const currentNote = 'Unpaid wages use earnings from all saved attendance less the current paid-wage balance, floored at zero per worker. Pending days and hours are approximate, using oldest earnings first. Loans are separate.';
const balanceLabels: Record<BalanceMetric, string> = { pending_wages: 'Outstanding wages', loan: 'Loan balance' };
const amountLabels = {
  earned: 'Recorded earnings', overtime_pay: 'Recorded overtime pay', wage_payments: 'Recorded wage payments',
  loan_advances: 'Recorded loan advances', loan_settlements: 'Recorded loan repayments', wage_and_advance_outflow: 'Recorded wage and advance disbursements',
};
const supplementalCounts = { attendance_records: 'Attendance records', days_worked: 'Worker-days' };
const paymentLabels = { wage_payments: 'Wage payment', loan_advances: 'Advance loan', loan_settlements: 'Loan repayment' };
const periodLabel = (range: Extract<Facts, { kind: 'period' }>['range']) =>
  range ? range.start === range.end ? formatDateDDMMYYYY(range.start) : formatDateDDMMYYYY(range.start) + ' through ' + formatDateDDMMYYYY(range.end) : 'All retained dates';

function balanceLines(row: Balance) {
  return [
    row.worker + (row.archived ? ' (archived)' : ''),
    'Outstanding wages: ' + inr(row.pending_wages) + '. Recorded earnings: ' + inr(row.earned) + '. Current paid-wage balance: ' + inr(row.paid) + '.',
    'Pending worker-days: ' + row.pending_days + '. Pending hours: ' + row.pending_hours + '. Current loan balance: ' + inr(row.loan) + '.',
  ];
}

function periodAnswer(facts: Extract<Facts, { kind: 'period' }>) {
  const { totals, range, detail, attendance_details, payment_details } = facts;
  const dates = periodLabel(range);
  const lines = [dates + ' (Asia/Kolkata)' + (facts.worker ? ' · ' + facts.worker + (facts.archived ? ' (archived)' : '') : '') +
    (facts.attendance_requested ? ' · ' + facts.scope : ' · Estate-wide worker payments')];
  if (facts.attendance_requested) {
    if (!totals.attendance_records) lines.push('No matching attendance records. Work and absence for unrecorded periods are unknown.');
    else if (facts.intent !== 'earnings') {
      lines.push('Attendance records: ' + totals.attendance_records + '. Present entries: ' + totals.present_records +
        '. Recorded absent entries: ' + totals.absent_records + '.');
      lines.push('Distinct workers with any record: ' + totals.distinct_recorded_workers + '.');
      lines.push('Distinct present workers: ' + totals.unique_present_workers + '. Distinct workers with recorded absence: ' + totals.unique_absent_workers +
        '. Present across multiple farms: ' + totals.multi_farm_workers + '.');
      lines.push('Half-day entries: ' + totals.half_day_records + '. Positive hourly entries: ' + totals.hourly_records + '. Zero-hour entries: ' + totals.zero_hour_records + '.');
      lines.push('Worker-days: ' + totals.days_worked + '. Work hours: ' + totals.hours_worked + '. Counts can include multiple farm entries, and a worker can appear in both presence and absence totals.');
    }
    if (facts.intent === 'earnings' || facts.intent === 'summary' || /\bearn(?:ed|ings)?\b/i.test(detail)) {
      lines.push('Recorded earnings: ' + inr(totals.earned) + ', including ' + inr(totals.overtime_pay) + ' overtime. Recorded worker-days: ' +
        totals.days_worked + '. Recorded hours: ' + totals.hours_worked + '.');
      lines.push(calculationNote);
    }
    if (facts.intent === 'attendance' || facts.worker && (facts.intent === 'earnings' || facts.intent === 'summary')) {
      const byStatus = /\babsent\b/i.test(detail) && !/\bpresent\b/i.test(detail) ? ['absent']
        : /\bhalf.day\b/i.test(detail) ? ['half day']
        : /\bzero[ -]hours?\b/i.test(detail) ? ['zero hours']
        : /\bhourly workers\b/i.test(detail) ? ['hourly', 'zero hours']
        : /\bpresent\b/i.test(detail) && !/\babsent\b/i.test(detail) ? ['full day', 'half day', 'hourly'] : undefined;
      let rows = byStatus ? attendance_details.filter(row => byStatus.includes(row.status)) : attendance_details;
      if (/\bmulti.?(?:ple )?farms?\b/i.test(detail) && /\bwho|which|list|show\b/i.test(detail)) {
        const locations = new Map<string, Set<string>>();
        for (const row of rows.filter(row => !['absent', 'zero hours'].includes(row.status))) {
          const set = locations.get(row.worker_id) || new Set<string>();
          set.add(row.farm);
          locations.set(row.worker_id, set);
        }
        rows = rows.filter(row => (locations.get(row.worker_id)?.size || 0) > 1 && !['absent', 'zero hours'].includes(row.status));
      }
      if (byStatus && !rows.length && attendance_details.length) lines.push('No entries matched the requested attendance status.');
      for (const row of rows.slice(0, 25)) {
        lines.push([formatDateDDMMYYYY(row.date), row.worker, row.farm, row.label].join(' · ') +
          (facts.intent !== 'attendance' ? ' · ' + inr(row.earned) : ''));
      }
      if (rows.length > 25) lines.push('Displayed the first 25 matching attendance entries. Totals cover the complete selected records.');
    }
  }
  if (facts.payments_requested) {
    lines.push('Recorded wage payments: ' + inr(totals.wage_payments) + '. Recorded loan advances: ' + inr(totals.loan_advances) +
      '. Recorded loan repayments: ' + inr(totals.loan_settlements) + '.');
    if (/\b(?:total (?:payments?|paid)|money paid|cash outflow)\b/i.test(detail)) {
      lines.push('Recorded wage and advance disbursements: ' + inr(totals.wage_and_advance_outflow) + '. Loan repayments are incoming.');
    }
    lines.push(totals.payment_records ? 'Payment transactions: ' + totals.payment_records + '.' : 'No matching payment transactions were found.');
    if (/\b(history|transactions?|list|details?|show recorded)\b/i.test(detail)) {
      let rows = payment_details;
      if (/\badvances?\b/i.test(detail) && !/\b(?:settlements?|repayments?|wages?)\b/i.test(detail)) rows = rows.filter(row => row.type === 'Advance loan');
      if (/\b(?:settlements?|repayments?)\b/i.test(detail) && !/\b(?:advances?|wages?)\b/i.test(detail)) rows = rows.filter(row => row.type === 'Loan repayment');
      for (const row of rows.slice(0, 25)) lines.push([formatDateDDMMYYYY(row.date), row.worker, row.type, inr(row.amount)].join(' · '));
      if (rows.length > 25) lines.push('Displayed the first 25 matching payment entries. Totals cover the complete selected records.');
    }
    lines.push(ledgerNote);
  }
  return lines.join('\n');
}

function requestedPeriodAnswer(facts: Extract<Facts, { kind: 'period' }>, metrics: PeriodMetric[]) {
  const { totals, range, detail, attendance_details, payment_details } = facts;
  const subject = facts.worker ? ' · ' + facts.worker + (facts.archived ? ' (archived)' : '') : '';
  const lines: string[] = [];
  if (metrics.length || facts.historicalBalances?.length) {
    lines.push(periodLabel(range) + ' (Asia/Kolkata)' + subject +
      (facts.attendance_requested ? ' · ' + facts.scope : ' · Estate-wide worker payments'));
    for (const metric of metrics) {
      if (Object.hasOwn(attendanceMetrics, metric)) {
        lines.push(attendanceMetrics[metric as AttendanceMetric][1] + ': ' + totals[metric] + '.');
      } else if (metric === 'attendance_records' || metric === 'days_worked') {
        lines.push(supplementalCounts[metric] + ': ' + totals[metric] + '.');
      } else {
        const amountMetric = metric as keyof typeof amountLabels;
        lines.push(amountLabels[amountMetric] + ': ' + inr(totals[amountMetric]) + '.');
      }
    }
  }
  if (facts.attendance_requested && !totals.attendance_records) {
    lines.push('No matching attendance records. Work and absence for unrecorded periods are unknown.');
  }
  if (facts.attendance_requested && !countWords.test(detail) && (listWords.test(detail) || facts.worker)) {
    const matchesStatus = (row: typeof attendance_details[number]) =>
      metrics.includes('full_day_records') && row.status === 'full day' ||
      metrics.includes('half_day_records') && row.status === 'half day' ||
      (metrics.includes('absent_records') || metrics.includes('unique_absent_workers')) && row.status === 'absent' ||
      metrics.includes('zero_hour_records') && row.status === 'zero hours' ||
      (metrics.includes('hours_worked') || metrics.includes('hourly_records')) && row.status === 'hourly' ||
      metrics.includes('overtime_records') && row.overtime ||
      metrics.includes('distinct_recorded_workers') ||
      (metrics.includes('unique_present_workers') || metrics.includes('multi_farm_workers') && row.across_farms) &&
        row.status !== 'absent' && row.status !== 'zero hours';
    const rows = attendance_details.filter(matchesStatus);
    for (const row of rows.slice(0, 25)) lines.push([formatDateDDMMYYYY(row.date), row.worker, row.farm, row.label].join(' · '));
    if (rows.length > 25) lines.push('Displayed the first 25 matching attendance entries. Totals cover the complete selected records.');
  }
  if (metrics.includes('earned') || metrics.includes('overtime_pay')) lines.push(calculationNote);
  if (facts.payments_requested) {
    const types = Object.entries(paymentLabels).filter(([metric]) => metrics.includes(metric as PeriodMetric)).map(([, label]) => label);
    if (metrics.includes('wage_and_advance_outflow')) types.push('Wage payment', 'Advance loan');
    const rows = payment_details.filter(row => types.includes(row.type));
    if (!rows.length) lines.push('No matching payment transactions were found.');
    if (/\b(history|transactions?|list|details?|show recorded)\b/i.test(detail)) {
      for (const row of rows.slice(0, 25)) lines.push([formatDateDDMMYYYY(row.date), row.worker, row.type, inr(row.amount)].join(' · '));
      if (rows.length > 25) lines.push('Displayed the first 25 matching payment entries. Totals cover the complete selected records.');
    }
    if (metrics.includes('wage_and_advance_outflow')) lines.push('Loan repayments are incoming.');
    lines.push(ledgerNote);
  }
  if (facts.historicalBalances?.length) {
    lines.push('Only the current balance can be verified. Historical ' +
      facts.historicalBalances.map(metric => balanceLabels[metric].toLowerCase()).join(' and ') +
      ' cannot be established from retained transactions, opening values and manual adjustments.');
  }
  const current = Object.entries(facts.currentValues) as [BalanceMetric, number][];
  if (current.length) {
    lines.push('Current balances · ' + formatDateDDMMYYYY(facts.today) + ' (Asia/Kolkata)' + subject + (subject ? '' : ' · Estate-wide, including archived workers'));
    for (const [metric, value] of current) lines.push('Current ' + balanceLabels[metric].toLowerCase() + ': ' + inr(value) + '.');
  }
  return lines.join('\n');
}

export function formatEstateAnswer(facts: Facts): string {
  switch (facts.kind) {
    case 'overview':
      return 'Estate record counts, including archived records\nFarms: ' + facts.counts.farms + '. Workers: ' + facts.counts.workers + '. Attendance records: ' +
        facts.counts.attendance_records + '. Payment transactions: ' + facts.counts.payments + '.';
    case 'count':
      return 'Recorded ' + facts.label + ' count, including archived records: ' + facts.count + '.';
    case 'directory': {
      const { directory, count, rows } = facts;
      const label = [directory?.status, directory?.workType, 'workers'].filter(Boolean).join(' ');
      const archived = !directory?.status && directory?.workType ? ', including archived records' : directory?.status === 'inactive' ? ', excluding archived records' : '';
      return ['Current ' + label + archived + ' · ' + formatDateDDMMYYYY(facts.today) + ' (Asia/Kolkata): ' + count + '.',
        ...rows.map(row => row.name + (row.archived ? ' (archived)' : '')),
        ...directory?.list && rows.length < count ? ['Displayed the first ' + rows.length + ' of ' + count + ' matching workers.'] : []].join('\n');
    }
    case 'financial-list': {
      const { financialList, count, rows, requested } = facts;
      const label = balanceLabels[financialList.metric];
      return [
        'Current ' + label.toLowerCase() + ' · ' + formatDateDDMMYYYY(facts.today) + ' (Asia/Kolkata) · Estate-wide, including archived workers',
        'Workers with ' + (financialList.match === 'zero' ? 'zero ' : 'positive ') + label.toLowerCase() + ': ' + count + '.',
        ...(financialList.order && !financialList.countOnly ? ['Showing ' + rows.length + ' with the ' + financialList.order + ' balances.'] : []),
        ...rows.map(row => row.worker + (row.archived ? ' (archived)' : '') + ' · ' + inr(row.amount)),
        ...(rows.length < requested && !financialList.countOnly ? ['Displayed the first ' + rows.length + ' of ' + requested + ' requested results from ' + count + ' matching workers.'] : []),
      ].join('\n');
    }
    case 'farms':
      return ['Permitted farms' + (facts.complete ? '' : ' (first 25 only)'), ...facts.rows.map(row => row.name + (row.archived ? ' (archived)' : '') +
        (row.location ? ' · ' + row.location : '')), ...facts.rows.length ? [] : ['No matching farms.']].join('\n');
    case 'rates':
      return ['Effective on ' + formatDateDDMMYYYY(facts.date) + ' (Asia/Kolkata)' + (facts.complete ? '' : ' · first 25 workers only'),
        ...facts.workers.map(row => row.name + (row.archived ? ' (archived)' : row.active ? '' : ' (inactive)') + ' · ' + rateDescription(row)),
        ...facts.workers.length ? [] : ['No matching workers.']].join('\n');
    case 'rate-history':
      return [facts.name + (facts.archived ? ' (archived)' : ''), 'Effective on ' + formatDateDDMMYYYY(facts.asOf) + ': ' + rateDescription(facts.current),
        ...facts.entries.map(row => (row.effective_from === '0001-01-01' ? 'Recorded baseline' : 'Effective ' + formatDateDDMMYYYY(row.effective_from)) + ' · ' + rateDescription(row)),
        ...facts.entries.length ? [] : ['No saved rate changes for this selection.'],
        ...facts.complete ? [] : ['Displayed the first 25 saved rate entries.'], calculationNote].join('\n');
    case 'loan':
      return facts.worker + ' · ' + formatDateDDMMYYYY(facts.today) + ' (Asia/Kolkata)\nCurrent loan balance: ' + inr(facts.loan_balance) + '.\n' + ledgerNote;
    case 'pending':
      return ['Current balances · ' + formatDateDDMMYYYY(facts.today) + ' (Asia/Kolkata)',
        ...facts.estateWide ? ['Estate total, including archived workers: ' + inr(facts.totals.pending_wages) + ' outstanding across ' +
          facts.totals.workers_with_pending_wages + ' workers. Recorded earnings: ' + inr(facts.totals.earned) +
          '. Current paid-wage balances: ' + inr(facts.totals.paid) + '. Pending worker-days: ' + facts.totals.pending_days +
          '. Pending hours: ' + facts.totals.pending_hours + '.'] : [],
        ...facts.selected_worker ? balanceLines(facts.selected_worker) : [],
        currentNote, calculationNote, ledgerNote].join('\n');
    case 'period':
      return facts.metrics ? requestedPeriodAnswer(facts, facts.metrics) : periodAnswer(facts);
  }
}
