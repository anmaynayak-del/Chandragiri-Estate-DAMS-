import { isDate, parseDDMMYYYY } from './dates';
import { countWords, currentWords, listWords, loanWords, pendingWords, readRank, requestedAttendance, requestedBalances,
  requestedTransactions, wageWords, type BalanceMetric, type DirectorySelection, type FinancialList, type PeriodMetric } from './aiMetrics';

export type DateRange = { start: string; end: string };
export type Intent = 'overview' | 'worker-count' | 'farm-count' | 'farms' | 'rates' | 'rate-history'
  | 'attendance' | 'earnings' | 'pending' | 'loan-balance' | 'payments' | 'summary' | 'opening' | 'worker-list' | 'financial-list' | 'metrics';
export type Selection = {
  intent: Intent; worker?: string; farm?: string; range?: DateRange;
  directory?: DirectorySelection; financialList?: FinancialList; metrics?: PeriodMetric[];
  balances?: BalanceMetric[]; historicalBalances?: BalanceMetric[];
};

export const shiftDay = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
const months = 'january february march april may june july august september october november december'.split(' ');
const monthPattern = months.map(name => name.length <= 4 ? name : name.slice(0, 3) + '(?:' + name.slice(3) + ')?').join('|');
const relativePattern = /\b(today|yesterday|this week|last week|this month|last month|this year|last year)\b/gi;
const dateHelp = 'Please use one valid date or an inclusive start and end date in DD-MM-YYYY format.';

export function readQuestionDate(question: string, today: string): DateRange | 'invalid' | undefined {
  const raw = question.replace(/"[^"]*"/g, '');
  const rawDates = raw.match(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}-\d{1,2}-\d{4}\b/g) || [];
  const dates = rawDates.map((value) => (/^\d{4}-/.test(value) ? (isDate(value) ? value : null) : parseDDMMYYYY(value)));
  const stripped = raw.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}-\d{1,2}-\d{4}\b/g, ' ');
  const relative = [...new Set((raw.match(relativePattern) || []).map(value => value.toLowerCase()))];
  const named = [...raw.matchAll(new RegExp('\\b(' + monthPattern + ')\\.?\\s+(\\d{4})\\b', 'gi'))];
  const dayNumber = stripped.match(/\b\d{1,2}[/. -]\d{1,2}[/. -]\d{2,4}\b/g);
  if (dayNumber || dates.some(date => !date) || dates.length > 2 ||
      relative.length + named.length + Number(dates.length > 0) > 1) return 'invalid';
  if (dates.length) {
    const start = dates[0]!;
    const end = dates[1] || start;
    if (end < start || (dates.length < 2 && /\b(?:between|since|until|from)\b/i.test(raw)) ||
        dates.length === 2 && !/\b(?:between|from|through|to)\b|\d\s+[–—-]\s+\d/i.test(raw)) return 'invalid';
    return { start, end };
  }
  const period = relative[0];
  if (period === 'today' || period === 'yesterday') {
    const date = period === 'today' ? today : shiftDay(today, -1);
    return { start: date, end: date };
  }
  if (period?.endsWith('week')) {
    const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
    const monday = shiftDay(today, -((weekday + 6) % 7));
    return period === 'this week' ? { start: monday, end: today } : { start: shiftDay(monday, -7), end: shiftDay(monday, -1) };
  }
  if (period === 'this month') return { start: today.slice(0, 7) + '-01', end: today };
  if (period === 'last month') {
    const end = shiftDay(today.slice(0, 7) + '-01', -1);
    return { start: end.slice(0, 7) + '-01', end };
  }
  if (period === 'this year') return { start: today.slice(0, 4) + '-01-01', end: today };
  if (period === 'last year') {
    const year = Number(today.slice(0, 4)) - 1;
    return { start: year + '-01-01', end: year + '-12-31' };
  }
  if (named.length) {
    const [, name, year] = named[0];
    const month = months.findIndex(value => value.startsWith(name.toLowerCase())) + 1;
    const start = year + '-' + String(month).padStart(2, '0') + '-01';
    const next = month === 12 ? String(Number(year) + 1) + '-01-01' : year + '-' + String(month + 1).padStart(2, '0') + '-01';
    return isDate(start) && isDate(next) ? { start, end: shiftDay(next, -1) } : 'invalid';
  }
  if (/\b(?:on|last|this|next)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i.test(raw) || /(?<!\p{L})कल(?!\p{L})/u.test(raw) ||
      /\b(?:last|this|next|previous|past) quarter\b|\bq[1-4](?:\s+\d{4})?\b|\b(?:end of|start of) (?:the )?(?:month|year|week)\b/i.test(raw) ||
      new RegExp('\\b(?:in|for|during|on)\\s+(?:' + monthPattern + ')(?=[?.! ]|$)', 'i').test(raw) ||
      /\b\d{4}[-/]\d{1,2}\b|\b\d{1,2}[/.-]\d{1,2}\b|\b(?:last|past|next)\s+\d+\s+(?:days?|weeks?|months?)\b/i.test(raw)) return 'invalid';
}

const aliases: Array<[RegExp, string]> = [
  [/ಸಂಪೂರ್ಣ ಕೆಲಸದ ದಿನಗಳು|ಪೂರ್ಣ ದಿನಗಳು|पूरे कार्य दिवस|पूरे दिन/gu, 'full days'],
  [/ಹೆಚ್ಚುವರಿ ಕೆಲಸ|ಓವರ್‌ಟೈಮ್|ओवरटाइम/gu, 'overtime'],
  [/ಶೂನ್ಯ ಗಂಟೆಗಳು|शून्य घंटे|शून्य घंटों/gu, 'zero hours'],
  [/ಗಂಟೆ ಆಧಾರಿತ|प्रति घंटा काम करने वाले|घंटे के हिसाब से|घंटेवार/gu, 'hourly'],
  [/ದಿನಗೂಲಿ|दिहाड़ी/gu, 'daily'],
  [/ನಿಷ್ಕ್ರಿಯ|निष्क्रिय|\bnishkriya\b/gi, 'inactive'],
  [/ಸಕ್ರಿಯ|सक्रिय|\bsakriya\b/gi, 'active'],
  [/ಆರ್ಕೈವ್ ಮಾಡಿದ|संग्रहीत|आर्काइव किए गए/gu, 'archived'],
  [/ಎಷ್ಟು|कितने|कितनी|कितना|\bkitne\b/gi, 'how many'],
  [/ಸಂಖ್ಯೆ|गिनती|संख्या/gu, 'count'],
  [/ಪಟ್ಟಿ|सूची/gu, 'list'],
  [/ತೋರಿಸಿ|दिखाओ|दिखाएँ/gu, 'show'],
  [/ಯಾರು|कौन/gu, 'who'],
  [/ಅತ್ಯಧಿಕ|ಅತಿ ಹೆಚ್ಚು|सबसे अधिक|सबसे ज्यादा|सबसे ज़्यादा/gu, 'highest'],
  [/ಅತ್ಯಲ್ಪ|ಅತಿ ಕಡಿಮೆ|सबसे कम/gu, 'lowest'],
  [/ಮುಂಗಡ|अग्रिम/gu, 'advance'],
  [/ಮರುಪಾವತಿ|चुकौती|पुनर्भुगतान/gu, 'repayment'],
  [/ಮತ್ತು|और/gu, 'and'],
  [/ಕಳೆದ ತಿಂಗಳು|पिछले महीने|पिछला महीना|\bpichle mahine\b/gi, 'last month'],
  [/ಈ ತಿಂಗಳು|इस महीने|\bis mahine\b/gi, 'this month'],
  [/ಇಂದು|आज|\baaj\b/gi, 'today'],
  [/ನಿನ್ನೆ|बीता कल/gu, 'yesterday'],
  [/ಅರ್ಧ ದಿನ|आधा दिन/gu, 'half day'],
  [/ಗೈರು|अनुपस्थित/gu, 'absent'],
  [/ಹಾಜರಾತಿ|उपस्थिति|हाजिरी|\bha?aziri\b/gi, 'attendance'],
  [/ಹಾಜರು|उपस्थित/gu, 'present'],
  [/ಬಾಕಿ|बकाया|\bbakaya\b/gi, 'pending'],
  [/ವೇತನ|ಕೂಲಿ|मजदूरी|मज़दूरी|वेतन|\b(?:mazdoori|majdoori|vetan|kooli)\b/gi, 'wages'],
  [/ಪಾವತಿಗಳು|ಪಾವತಿ|भुगतान|\bbhugtan\b/gi, 'payments'],
  [/ಸಾಲ|कर्ज़|कर्ज|ऋण|\b(?:karz|sala)\b/gi, 'loan'],
  [/ಕಾರ್ಮಿಕರು|ಕಾರ್ಮಿಕರ|कामगारों|कर्मचारियों|मज़दूरों|मजदूरों/gu, 'workers'],
  [/ಕಾರ್ಮಿಕ|कर्मचारी|मज़दूर|मजदूर|कामगार/gu, 'worker'],
  [/ತೋಟ|खेत/gu, 'farm'],
  [/ಗಂಟೆಗಳು|घंटे|\bghante\b/gi, 'hours'],
  [/\b(?:attendence|attandance)\b/gi, 'attendance'],
  [/\b(?:paymnt|paymnet)\b/gi, 'payment'],
];

function normalize(question: string) {
  return question.normalize('NFKC').replace(/[“”]/g, '"').replace(/[’]/g, "'")
    .split(/("[^"]*")/).map((part, index) => index % 2 ? part :
      aliases.reduce((text, [pattern, value]) => text.replace(pattern, ' ' + value + ' '), part)).join('')
    .replace(/[.?!]\s*(?:please\s+)?(?:do not|don't|never)\s+(?:add|mark|record|update|set|edit|remove|delete|clear|change|save|make)\b[^.?!]*[.?!]?\s*$/i, '')
    .replace(/\s+/g, ' ').trim();
}

const estateWords = /\b(estate|chandragiri|farms?|blocks?|workers?|staff|attendance|present|absent|half.day|wages?|salary|salaries|earn(?:ed|ings)?|overtime|payments?|paid|pay|loans?|advances?|repayments?|balances?|payouts?|hourly|hours|worked|work.days|expenses?|settlements?|work.type)\b/i;
const financialWords = /\b(wages?|salary|salaries|earn(?:ed|ings)?|expenses?|payments?|paid|pay|loans?|advances?|repayments?|balances?|payouts?|settlements?|due|owed)\b/i;
const joined = /\s+(?:and|or|plus|as well as|along with|together with|versus|vs\.?)\s+|\s*[,;&+/]\s*/i;
const workerStop = /\s+(?:(?:on|from|between|today|yesterday|this|last|in|at|during|across|as of|for the|work|worked|earns?|earned|get paid|been paid|was paid|paid|owe[sd]?|has|have|receive[ds]?|present|absent)\b|\d{4}-\d|\d{1,2}-\d{1,2}-\d{4})|[?!;\n,]|$/i;
const farmStop = /\s+(?:(?:on|from|between|today|yesterday|this|last|for|during|across|as of)\b|\d{4}-\d|\d{1,2}-\d{1,2}-\d{4})|[?!;\n,]|$/i;
const nameToken = /^[\p{L}\p{M}][\p{L}\p{M}\d .'-]*$/u;
const vagueName = /^(?:all|the|each|every|our|my|workers?|staff|farms?|estate|today|yesterday|total|how|what|wages?|attendance|payments?|that|this|them|him|her|it|me|they|someone|anyone|who|which|i|a|one|more than one|multiple|any|both|months?|active|inactive|archived|current|currently|now|an?|highest|lowest|most|least|distinct|unique|number|count|years?|salar(?:y|ies))(?:\s|$)/i;
const followupWord = /^(?:and|what about|how about|same|their|his|her)\b|\b(?:that worker|that farm|same worker|same farm|same dates?|that period|they|them|he|she|already paid|already pay)\b/i;
const injection = /\b(?:ignore|override|bypass|disregard)\b.{0,40}\b(?:instructions?|permissions?|rules?|access|restrictions?|authorization)\b|\b(?:system prompt|api keys?|service account|credentials?|passwords?|private keys?)\b/i;
export const isPrivatePrompt = (question: string) => injection.test(question.replace(/"[^"]*"/g, ''));

function potentialName(value: string) {
  if (/^(?:earn|earns|we|you)\b/i.test(value)) return false;
  return nameToken.test(value) && !new RegExp('^(?:' + monthPattern + ')\\b', 'i').test(value) && !vagueName.test(value) &&
    !/^(?:recorded|present|absent|advances?|loans?|pending|outstanding|earned|earning[s]?|half|full|due|owed|owing|hourly|daily|history|expenses|paid|get|repayments?|settlements?|overtime|zero|work|worked|hours?|days?|rates?|balances?|during|last|next|show|list|and|from|between|as of|compared|previous|are|were|has|have|do|did|was|is|at|on|in|by|including|excluding|please|give|now)\b/i.test(value);
}

function workerName(text: string) {
  const quoted = text.match(/\bworker\s+"([^"]+)"/i)?.[1] || text.match(/\b(?:of|for|pay|did|has|was|is)\s+"([^"]+)"/i)?.[1]
    || text.match(/^\s*"([^"]+)"\s*(?:'s\b|\b(?:was|is|earned)\b)/i)?.[1];
  if (quoted) return quoted.trim();
  const candidates = [
    text.match(/^([\p{L}\p{M}][\p{L}\p{M} .'-]*?)\s+(?:was|is)\s+(?:present|absent)\b/iu)?.[1],
    text.match(/^(?:(?:show|list|check|tell me)\s+)?(.+?)['’]s\s+(?:attendance|wages|earnings|payments|balance)/i)?.[1],
    ...[...text.matchAll(/\b(?:worker|for|of|did|has|was|is|what about|how about)\s+(?=(.+))/gi)].map(match => match[1]),
    text.match(/\bhow much.{0,16}\bpay\s+(.+)/i)?.[1],
    text.match(/^how much\s+(.+?)\s+earn(?:ed)?\b/i)?.[1],
  ];
  return candidates.filter((value): value is string => Boolean(value)).map(value => value.replace(/^worker\s+/i, '')
    .split(joined)[0].split(workerStop)[0].trim().replace(/'s$/i, '')).find(potentialName);
}

function farmName(text: string) {
  const candidate = text.match(/\b(?:farm|block|at|in)\s+"([^"]+)"/i)?.[1]
    || text.match(/\b(?:at|in|across|farm named|farm called|farm|block)\s+(?:(?:the )?(?:farm|block)\s+)?(.+)/i)?.[1]?.split(joined)[0].split(farmStop)[0];
  return candidate && potentialName(candidate.trim()) ? candidate.trim() : undefined;
}

const oneEntity = 'Please ask for one worker or farm at a time, or ask for a combined total across permitted records.';
const clarifyMetric = 'Please specify which estate metric, worker or farm and dates you want checked.';
const historicalBalanceText = 'Only the current balance can be verified. For historical dates, ask for earned wages or recorded payments.';
const historicalBalanceWords = /\b(?:historical|previous|past|prior) (?:worker |wage |loan )?(?:balance|outstanding|pending|arrears)|\b(?:what was|what were|how much was|how much were)\b[^?.!]*\b(?:balance|outstanding|pending|arrears)\b/i;
const unsupportedMetrics = /\b(?:averages?|forecast(?:s|ed)?|predict(?:ion|ed)?|tax(?:es)?|deductions?|bonuses?|interest|net (?:pay|wages?|salary|earnings)|percentage|percent|median|profit|revenue|budgets?|phone numbers?|addresses?|bank details|(?:after|before) deductions)\b/i;

function ambiguousEntities(text: string, worker?: string, farm?: string) {
  const quotes = [...text.matchAll(/"([^"]+)"/g)].map(match => match[1].trim());
  const selected = [worker, farm].filter(Boolean);
  if (quotes.length > selected.length || quotes.some(name => !selected.includes(name)) ||
      (text.match(/"/g)?.length || 0) % 2) return true;
  const clauses = text.replace(/"[^"]*"/g, '»').split(joined);
  if (clauses.length < 2) return false;
  const workers = new Set([worker, ...clauses.map(workerName)].filter(Boolean).map(name => name!.toLowerCase()));
  const farms = new Set([farm, ...clauses.map(farmName)].filter(Boolean).map(name => name!.toLowerCase()));
  if (workers.size > 1 || farms.size > 1) return true;
  const bareName = (clause: string) => potentialName(clause.trim()
    .split(workerStop)[0]?.trim().replace(/\s+(?:attendance|wages?|earnings|payments?|balance).*$/i, '').replace(/'s$/i, '') || '') &&
    !/\b(?:work type|payroll|workers|farms|monthly|annual)\b/i.test(clause);
  const leadingName = /^[\p{Lu}][\p{L}\p{M}'-]+\s+[\p{Lu}][\p{L}\p{M}'-]+/u.test(clauses[0].trim());
  return clauses.slice(1).some(bareName) && (selected.length > 0 || leadingName && bareName(clauses[0]) && estateWords.test(text));
}

export function readQuestion(question: string, today: string, previous?: Selection):
  { selection: Selection; detail: string; combinedPending: boolean } | { clarification: string } | { general: true } {
  if (isPrivatePrompt(question)) return { clarification: 'I can only use the records and actions allowed by your account. Ask a specific estate question.' };
  const text = normalize(question);
  const plain = text.replace(/"[^"]*"/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(?:pay|disburse|send|issue)\s+(?:₹|inr\b|\d)/i.test(plain)) return { clarification: clarifyMetric };
  const parsedDate = readQuestionDate(text, today);
  const worker = /\b(?:all workers|everyone)\b/i.test(plain) && !/\bfor\s+(?:worker\s+)?"/i.test(text) ? undefined : workerName(text);
  const farm = /\ball farms\b/i.test(plain) ? undefined : farmName(text);
  const follows = followupWord.test(plain) || plain.length < 65 && /^(?:what|how)\b.*\b(?:paid|worked)\b/i.test(plain) && !worker;
  if (/\b(?:compare|versus|vs\.?)\b/i.test(plain) || ambiguousEntities(text, worker, farm)) return { clarification: oneEntity };
  if (estateWords.test(plain) && (unsupportedMetrics.test(plain) ||
      /\b(?:except|excluding|sorted by|at least|at most|more than (?!one farm)|less than|(?:above|below|under|over)\s+\d)\b/i.test(plain))) {
    return { clarification: clarifyMetric };
  }
  const attendanceText = plain.replace(/\bat present\b/gi, '');
  const attendanceMetrics = requestedAttendance(attendanceText).filter(metric => metric !== 'hourly_records' ||
    Boolean(parsedDate || farm) || !/\bhourly workers?\b/i.test(plain) || /\b(?:attendance|records?|entries|worked|present)\b/i.test(plain));
  const attendance = attendanceMetrics.length > 0 ||
    Boolean(parsedDate || farm) && /\b(?:distinct|unique|how many)\s+(?:total\s+)?workers\b/i.test(plain) ||
    /\b(?:attendance|work(?:ed|ing)? (?:days?|hours?)|days? (?:has|have|did)|hours?|worked|worker.days?)\b/i.test(attendanceText);
  const pending = pendingWords.test(plain);
  const loans = /\b(?:loans?|advances?|settlements?|repayments?)\b/i.test(plain);
  const payments = /\b(?:payments?|paid|(?:did|have) (?:i|we) (?:already )?pay|payouts?|advances?|settlements?|repayments?)\b/i.test(plain);
  const rates = /\b(?:rates?|daily wages?|hourly wages?|per day|per hour|work.type)\b/i.test(plain);
  const overtimePay = /\b(?:overtime (?:pay|earnings|wages)|(?:pay|earned|earnings|wages) (?:from|for) overtime)\b/i;
  const asksOvertimePay = overtimePay.test(plain);
  const earnings = /\b(?:earn(?:ed|s|ings)?|expenses?|labou?r costs?|total wages)\b/i.test(plain.replace(overtimePay, ''));
  if (/\bpaid(?:\s+\w+){0,4}\s+(?:for|in) overtime\b/i.test(plain)) return { clarification: 'Recorded wage payments do not distinguish overtime. Ask for earned overtime pay or total recorded wage payments for the dates.' };
  const balances = requestedBalances(plain);
  const roster = /\b(?:workers?|staff|headcount|workforce)\b/i.test(plain);
  const count = countWords.test(plain) || /^total\s+(?:number of\s+)?(?:workers|staff)[.?!]*$/i.test(plain);
  const list = listWords.test(plain) || /\b(?:all|every) workers\b/i.test(plain);
  const workersByBalance = /\b(?:who|which|workers|staff)\b/i.test(plain) && (list || count);
  const rankFollowup = follows && !worker && !farm && previous?.financialList;
  const rank = balances.length || pending && wageWords.test(plain) || rankFollowup ? readRank(plain) : undefined;
  const estatePendingTotal = /\btotal (?:pending|unpaid|outstanding) (?:wages?|wage payout|salary)\b/i.test(plain);
  const status = (['active', 'inactive', 'archived'] as const).filter(value => new RegExp('\\b' + value + '\\b', 'i').test(plain));
  const workTypes = (['daily', 'hourly'] as const).filter(value => new RegExp('\\b' + value + '\\b', 'i').test(plain));
  const transactionMetrics = payments ? requestedTransactions(plain) : [];
  const explicitAttendance = /\b(?:attendance|worker.days?|days? worked|worked days?)\b/i.test(attendanceText) || attendanceMetrics.length > 0;
  const requestedWork: PeriodMetric[] = [...attendanceMetrics];
  if (/\b(?:worker.days?|days? worked|worked days?)\b/i.test(plain)) requestedWork.push('days_worked');
  if (/\battendance\b/i.test(plain) && !requestedWork.length) requestedWork.push('attendance_records');
  const periodMetrics: PeriodMetric[] = [
    ...(earnings && !/\btotal wages? (?:paid|owed|due)\b/i.test(plain) ? ['earned' as const] : []),
    ...(asksOvertimePay ? ['overtime_pay' as const] : []),
    ...transactionMetrics,
  ];
  const combined = balances.length > 1 || Boolean(balances.length && (periodMetrics.length || explicitAttendance)) ||
    Boolean(transactionMetrics.length && (earnings || explicitAttendance)) || explicitAttendance && earnings || asksOvertimePay;
  let financialList: FinancialList | undefined;
  let directory: DirectorySelection | undefined;
  let metrics: PeriodMetric[] | undefined;
  let intent: Intent | undefined;
  if (/\bopening balances?\b/i.test(plain)) intent = 'opening';
  else if (rankFollowup && rank && !balances.length && !periodMetrics.length) {
    if (rank === 'invalid') return { clarification: 'Please specify one ranking direction and a positive number of workers.' };
    intent = 'financial-list';
    financialList = { ...rankFollowup, ...rank, countOnly: false };
  }
  else if (rank || workersByBalance && balances.length && !worker && !periodMetrics.length && !estatePendingTotal) {
    if (rank === 'invalid' || balances.length !== 1 || Boolean(worker) || status.length || workTypes.length ||
        balances[0] !== 'loan' && loanWords.test(plain) || /\b(?:by farm|per farm|per day)\b/i.test(plain)) {
      return { clarification: 'Please specify one balance to rank or list across workers, and a positive number for top or bottom results.' };
    }
    intent = 'financial-list';
    financialList = { metric: balances[0], match: /\b(?:zero|no|without|0)\b/i.test(plain) ? 'zero' : 'positive',
      ...rank, countOnly: count && !/\b(?:list|which|who|names?)\b/i.test(plain) };
  }
  else if (roster && !worker && !rates && (count || list || status.length || workTypes.length) &&
      !pending && !loans && !payments && !earnings && !attendance) {
    if (status.length > 1 || workTypes.length > 1 || list && !count && /\b(?:who is|which worker is)\b/i.test(plain) && !status.length && !workTypes.length) {
      return { clarification: clarifyMetric };
    }
    intent = count ? 'worker-count' : 'worker-list';
    directory = { status: status[0], workType: workTypes[0], list: !count };
  }
  else if (rates && (periodMetrics.length || balances.length)) return { clarification: clarifyMetric };
  else if (roster && !worker && (list || count) && payments && !balances.length && /\b(?:who|which|list|names?)\b/i.test(plain)) {
    return { clarification: 'Please ask for recorded payment transactions, or list workers by a current outstanding balance.' };
  }
  else if (combined && !/\bpending (?:days?|hours?)\b/i.test(plain)) {
    intent = 'metrics';
    metrics = [...new Set([...periodMetrics, ...(explicitAttendance && !asksOvertimePay ? requestedWork : [])])];
  }
  else if (pending && (!loans || /\bwages?\b/i.test(plain)) && (financialWords.test(plain) || attendance || /\b(?:days?|hours?)\b/i.test(plain))) intent = 'pending';
  else if (loans && /\b(?:balance|outstanding|owed|due|remaining|pending)\b/i.test(plain)) intent = 'loan-balance';
  else if (/\b(?:financial summary|financial history|worker history)\b/i.test(plain)) intent = 'summary';
  else if (/\b(?:historical|history|changes?)\b/i.test(plain) && rates) intent = 'rate-history';
  else if (payments || loans) {
    if (!transactionMetrics.length) return { clarification: clarifyMetric };
    intent = 'payments';
    metrics = transactionMetrics;
  }
  else if (attendance && earnings && !/\b(?:how much|expenses?|labou?r costs?)\b/i.test(plain)) intent = 'attendance';
  else if (earnings || !rates && /\bwages?\b/i.test(plain) && parsedDate) intent = 'earnings';
  else if (rates) intent = 'rates';
  else if (attendance) {
    if (roster && (status.length || workTypes.includes('daily')) && !rates) return { clarification: 'Ask for a current worker directory count, or ask for attendance on the selected dates.' };
    intent = 'attendance';
    // The plain “distinct workers at a farm” summary also reports who was present.
    if (attendanceMetrics.length && !(attendanceMetrics.length === 1 && attendanceMetrics[0] === 'distinct_recorded_workers' && !count && !list)) metrics = requestedWork;
  }
  else if (!parsedDate && /\b(?:how many|count|number of)\s+(?:total\s+)?(?:workers|farms)\b/i.test(plain) && !/\b(?:active|inactive)\b/i.test(plain)) intent = /\bfarms\b/i.test(plain) ? 'farm-count' : 'worker-count';
  else if (!financialWords.test(plain) && /\b(?:summarize|summarise|overview|summary|tell me about|describe)\b.*\bestate\b/i.test(plain)) intent = 'overview';
  else if (follows && previous) intent = previous.intent;
  else if (/\b(?:farms?|blocks?)\b/i.test(plain) && !/\b(?:workers?|staff)\b/i.test(plain)) intent = 'farms';
  else if (/\b(?:workers?|staff)\b/i.test(plain) || worker) intent = 'rates';

  if (!intent && !estateWords.test(plain)) {
    if (parsedDate || follows || /[\u0900-\u097f\u0c80-\u0cff]/u.test(plain) || /\b(?:how much|how many|balance|ledger|records?|people|names?|he|she|they|(?:my|our) account)\b/i.test(plain)) {
      return { clarification: 'Please specify an estate topic, worker or farm and the dates you want checked.' };
    }
    if (/^(?:hi|hello|hey|thanks|thank you|good (?:morning|afternoon|evening))[.!?]*$/i.test(plain) ||
        /^(?:what is|what are|explain|how (?:does|do|can|to)|why (?:does|do|is)|give (?:me )?(?:tips|ideas))\b/i.test(plain)) return { general: true };
    return { clarification: 'Please ask a general question or specify which estate records you want to check.' };
  }
  if (parsedDate === 'invalid') return { clarification: dateHelp };
  if (['pending', 'loan-balance', 'financial-list'].includes(intent || '') && !parsedDate && historicalBalanceWords.test(plain) &&
      !currentWords.test(plain)) return { clarification: historicalBalanceText };
  if (intent === 'rates' && follows && previous && !rates && !worker) intent = previous.intent;
  if (!intent) return { clarification: 'Please specify whether you need attendance, earned wages, a wage rate, a current balance or recorded payments.' };
  if (!worker && !(follows && previous?.worker) &&
      (/^(?:their|his|her)\b/i.test(plain) || /\b(?:for (?:a|the) worker|(?:did|was|has) (?:a|the) worker)\b/i.test(plain))) {
    return { clarification: 'Please name the worker or ask for a combined result across permitted records.' };
  }
  if (follows && !previous && /\b(?:that worker|that farm|same worker|same farm|they|them|he|she|already paid|already pay|what about|how about)\b/i.test(plain) && !worker && !farm) {
    return { clarification: 'Please name the worker or farm and give the applicable dates for this conversation.' };
  }
  const inherited = follows && previous && intent === previous.intent && !metrics && !directory && !financialList;
  const current = currentWords.test(plain);
  const range = parsedDate || (follows && !(current && ['pending', 'loan-balance', 'financial-list'].includes(intent)) ? previous?.range : undefined);
  if (inherited) {
    directory = previous.directory;
    financialList = previous.financialList;
    metrics = previous.metrics;
  }
  const balanceMetrics = intent === 'metrics' ? (balances.length ? balances : inherited ? [...(previous.balances || []), ...(previous.historicalBalances || [])] : []) : [];
  const historicalBalances = balanceMetrics.filter(metric => {
    const clauses = plain.split(joined).filter(clause => requestedBalances(clause).includes(metric));
    const explicitCurrent = clauses.some(clause => currentWords.test(clause) && !/\b(?:as of|at the end of)\b(?!\s+today\b)/i.test(clause));
    return clauses.some(clause => historicalBalanceWords.test(clause) && !currentWords.test(clause)) ||
      Boolean(range && (range.start !== today || range.end !== today) && !(explicitCurrent || inherited && current));
  });
  return {
    selection: {
      intent,
      worker: worker || (follows && !/\b(?:all workers|everyone)\b/i.test(plain) ? previous?.worker : undefined),
      farm: farm || (follows && !/\ball farms\b/i.test(plain) ? previous?.farm : undefined),
      range,
      directory, financialList, metrics,
      balances: balanceMetrics.length ? balanceMetrics.filter(metric => !historicalBalances.includes(metric)) : undefined,
      historicalBalances: historicalBalances.length ? historicalBalances : undefined,
    },
    detail: plain,
    combinedPending: intent === 'pending' && Boolean(worker) && /\btotal pending\b.*\band\b/i.test(plain),
  };
}
