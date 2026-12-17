import assert from 'node:assert/strict';
import type { AuthenticatedUser } from '../src/middleware/auth.ts';
import { db } from '../src/db/estate.ts';
import { estateContext } from '../src/services/aiContext.ts';
import { formatEstateAnswer } from '../src/services/aiAnswer.ts';
import { installFirestoreDouble } from './firestore-double.ts';

process.env.FIRESTORE_PROJECT_ID = 'demo-chandragiri-targeted-accuracy';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const uninstall = installFirestoreDouble();
const firestore = globalThis.fetch;
let writes = 0, queries = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.host, process.env.FIRESTORE_EMULATOR_HOST, 'Lookups may only access the isolated Firestore double');
  if (url.pathname.endsWith(':commit')) writes++;
  else queries++;
  return firestore(input, init);
};

const clock = '2024-03-01';
const timestamp = 1000;
const admin = { id: 'admin', username: 'test-admin', role: 'admin', updated_at: 1, permissions: {} } as AuthenticatedUser;
const regular = { ...admin, id: 'regular', role: 'user' } as AuthenticatedUser;
const scoped = { ...regular, id: 'scoped', permissions: { farm_ids: ['oak'] } } as AuthenticatedUser;
const noFarms = { ...scoped, permissions: { farm_ids: [] } } as AuthenticatedUser;
const results: Record<string, number> = {};
const failures: string[] = [];
async function test(category: string, title: string, check: () => Promise<void>) {
  const beforeWrites = writes;
  try {
    await check();
    assert.equal(writes, beforeWrites, 'A verified lookup must be read-only');
    results[category] = (results[category] || 0) + 1;
  } catch (error) {
    failures.push(category + ' / ' + title + '\n' + (error as Error).message);
  }
}

async function verified(prompt: string, actor = admin, previous = '') {
  const context = await estateContext(prompt, actor, previous, clock);
  assert(context.data && context.selection, 'Expected verified facts. ' + JSON.stringify(context));
  return { facts: context.data, selection: context.selection, reply: formatEstateAnswer(context.data) };
}

async function refuses(category: string, prompt: string, reason: RegExp, actor = admin, noReads = true) {
  await test(category, prompt, async () => {
    const before = queries;
    const context = await estateContext(prompt, actor, '', clock);
    assert('clarification' in context && !context.data, JSON.stringify(context));
    assert.match(context.clarification, reason);
    assert.doesNotMatch(context.clarification, /INR|Mira Patel|Nila Rao|Hidden Estate|Dev Private/);
    if (noReads) assert.equal(queries, before, 'The denied or ambiguous selection should be stopped before queries');
  });
}

// Independently tabulated amounts. Earned minus the stored paid balance gives
// Jaya 1050 - 100, Mira 1070 - 550, Nila 500 - 50, Arun and Dev 100,
// Zoya 80, Isha and Uma zero. The transaction ledger is intentionally different.
const pending = ['Jaya Rai · INR 950', 'Mira Patel · INR 520', 'Nila Rao · INR 450',
  'Arun Das · INR 100', 'Dev Private · INR 100', 'Zoya Sen (archived) · INR 80'];
const loan = ['Jaya Rai · INR 80', 'Mira Patel · INR 200', 'Zoya Sen (archived) · INR 5'];
const alphabeticPending = [pending[3], pending[4], pending[0], pending[1], pending[2], pending[5]];
const zeros = ['Isha Bell · INR 0', 'Uma Shah · INR 0'];
const feb = { start: '2024-02-01', end: '2024-02-29' };
const end = { start: '2024-02-29', end: '2024-02-29' };
const today = { start: clock, end: clock };
const toDDMMYYYY = (iso: string) => iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3-$2-$1');
const money = (label: string, value: number) => label + ': INR ' + new Intl.NumberFormat('en-IN').format(value) + '.';
const figureLines = (reply: string) => reply.split('\n').filter(line =>
  /^(?:Recorded (?:earnings|overtime pay|wage payments|loan advances|loan repayments|wage and advance disbursements|absent entries)|Current (?:outstanding wages|loan balance)|Attendance records|Worker-days|Full-day entries|Half-day entries|Work hours|Positive hourly entries|Zero-hour entries|Overtime records|Distinct workers with (?:any record|recorded absence)|Distinct present workers|Present across multiple farms)[^·]*: /.test(line));

async function listCases(prompts: string[], expected: string[], count: number, subject: 'pending_wages' | 'loan', rank?: 'highest' | 'lowest') {
  for (const prompt of prompts) await test('Financial lists and ranking', prompt, async () => {
    const { facts, selection, reply } = await verified(prompt, regular);
    assert.equal(facts.kind, 'financial-list');
    assert.equal(facts.count, count);
    assert.equal(selection.financialList?.metric, subject);
    assert.equal(selection.financialList?.order, rank);
    assert.deepEqual(reply.split('\n').filter(line => / · INR /.test(line)), expected);
    assert.deepEqual(figureLines(reply), []);
    assert.match(reply, /01-03-2024.*Estate-wide/);
    assert(!selection.worker && !selection.farm);
  });
}

async function periodCases(category: string, prompts: string[], scope: { worker?: string; farm?: string; range?: typeof feb },
  expected: string[], options: { actor?: AuthenticatedUser; historical?: boolean; lines?: string[]; forbidden?: RegExp } = {}) {
  for (const prompt of prompts) await test(category, prompt, async () => {
    const { facts, selection, reply } = await verified(prompt, options.actor);
    assert.equal(facts.kind, 'period');
    assert.equal(selection.worker, scope.worker);
    assert.equal(selection.farm, scope.farm);
    assert.deepEqual(selection.range, scope.range);
    assert.equal(facts.complete, true);
    assert.deepEqual(figureLines(reply), expected);
    if (scope.range) assert(reply.startsWith(toDDMMYYYY(scope.range.start) + (scope.range.start === scope.range.end ? ' (' : ' through ' + toDDMMYYYY(scope.range.end) + ' (')));
    if (scope.worker) assert(reply.includes(' · ' + scope.worker));
    if (scope.farm) assert(reply.includes(' · ' + scope.farm));
    if (options.historical) assert.match(reply, /cannot be established from retained transactions/);
    else assert.doesNotMatch(reply, /cannot be established from retained transactions/);
    if (options.lines) assert.deepEqual(reply.split('\n').filter(line => /^\d{2}-\d{2}-\d{4} · /.test(line)), options.lines);
    if (options.forbidden) assert.doesNotMatch(reply, options.forbidden);
  });
}

try {
  for (const [id, name] of [['oak', 'Oak Orchard'], ['pine', 'Pine Ridge'], ['hidden', 'Hidden Estate']]) {
    await db.farm.create({ data: { id, name, created_at: timestamp, updated_at: timestamp } });
  }
  for (const worker of [
    { id: 'jaya', name: 'Jaya Rai', daily_wage: 400, overtime_charge: 50, paid_amount: 100, loan_amount: 80 },
    { id: 'mira', name: 'Mira Patel', daily_wage: 300, overtime_charge: 20, paid_amount: 550, loan_amount: 200 },
    { id: 'nila', name: 'Nila Rao', employment_type: 'hourly', hourly_rate: 100, paid_amount: 50 },
    { id: 'arun', name: 'Arun Das', daily_wage: 200 },
    { id: 'zoya', name: 'Zoya Sen', employment_type: 'hourly', hourly_rate: 80, loan_amount: 5 },
    { id: 'dev', name: 'Dev Private', daily_wage: 100 },
    { id: 'isha', name: 'Isha Bell', employment_type: 'hourly', hourly_rate: 80 },
    { id: 'uma', name: 'Uma Shah', daily_wage: 50, is_active: false },
  ]) await db.worker.create({ data: { ...worker, created_at: timestamp, updated_at: timestamp } });
  await db.saveAttendance('2024-02-28', 'oak', [['mira', 'OT'], ['nila', 'H:2'], ['arun', '0'], ['jaya', '1'], ['isha', 'H:0']], 'fixture');
  await db.saveAttendance('2024-02-29', 'oak', [['mira', '0.5'], ['nila', 'H:3'], ['jaya', '0'], ['isha', 'H:0']], 'fixture');
  await db.saveAttendance('2024-02-29', 'pine', [['mira', '1'], ['jaya', 'OT'], ['zoya', 'H:1'], ['arun', '0.5']], 'fixture');
  await db.saveAttendance('2024-02-29', 'hidden', [['dev', '1']], 'fixture');
  await db.saveAttendance(clock, 'oak', [['mira', '1'], ['nila', 'H:0'], ['jaya', '0.5']], 'fixture');
  await db.worker.patch([await db.worker.findUniqueOrThrow({ where: { id: 'arun' } })], { is_active: false });
  await db.worker.patch([await db.worker.findUniqueOrThrow({ where: { id: 'zoya' } })], { is_active: false, archived_at: timestamp });
  for (const [worker_id, date, type, amount] of [
    ['mira', '2024-02-28', 'wage', 140], ['mira', '2024-02-28', 'advance_loan', 15],
    ['mira', '2024-02-29', 'wage', 60], ['mira', '2024-02-29', 'advance_loan', 25], ['mira', '2024-02-29', 'settlement', 10],
    ['mira', clock, 'wage', 100], ['mira', clock, 'settlement', 5],
    ['jaya', '2024-02-29', 'wage', 70], ['jaya', '2024-02-29', 'advance_loan', 100], ['jaya', '2024-02-29', 'settlement', 40],
  ] as const) await db.payment.create({ data: { worker_id, date, type, amount, created_at: timestamp } });

  await listCases(['Who has the highest pending wages?', 'Which worker has the biggest unpaid wage balance?',
    'Highest pending wages', 'ಅತಿ ಹೆಚ್ಚು ಬಾಕಿ ವೇತನ ಯಾರಿಗೆ?', 'सबसे अधिक बकाया मजदूरी किसके पास है?'], pending.slice(0, 1), 6, 'pending_wages', 'highest');
  await listCases(['Which worker has the lowest outstanding wages?', 'Who is owed the least wages?',
    'Smallest outstanding wage balance', 'ಅತಿ ಕಡಿಮೆ ಬಾಕಿ ಕೂಲಿ who?', 'सबसे कम bakaya mazdoori who?'], [pending[5]], 6, 'pending_wages', 'lowest');
  await listCases(['Show the top five workers with pending wages.', 'Top 5 workers by outstanding wages', 'Give me the top five unpaid wage balances'],
    pending.slice(0, 5), 6, 'pending_wages', 'highest');
  await listCases(['Bottom three workers with unpaid wages', 'Bottom 3 workers by pending wages'], [pending[5], pending[3], pending[4]], 6, 'pending_wages', 'lowest');
  await listCases(['List workers with pending wages.', 'Display workers with outstanding wages', 'Which workers are owed wages?',
    'ಬಾಕಿ ವೇತನ ಇರುವ ಕಾರ್ಮಿಕರ ಪಟ್ಟಿ', 'बकाया मजदूरी वाले कर्मचारियों की सूची'], alphabeticPending, 6, 'pending_wages');
  await listCases(['Which workers have outstanding loans?', 'Show workers with outstanding loans.', 'List staff with an unpaid loan balance',
    'ಬಾಕಿ ಸಾಲ ಇರುವ ಕಾರ್ಮಿಕರ ಪಟ್ಟಿ', 'बकाया कर्ज वाले कर्मचारियों की सूची'], loan, 3, 'loan');
  await listCases(['Who has the highest outstanding loan?', 'Largest loan balance'], [loan[1]], 3, 'loan', 'highest');
  await listCases(['Show workers with zero pending wages.', 'Which workers have no outstanding wages?', 'List workers with 0 pending wages',
    'Show staff without outstanding wages', 'ಬಾಕಿ ವೇತನ zero workers ಪಟ್ಟಿ'], zeros, 2, 'pending_wages');

  for (const [prompts, status, workType, count, names] of [
    [['Total workers', 'How many workers are there?', 'What is the total number of workers?', 'Worker count', 'What is the workforce headcount?'], undefined, undefined, 8],
    [['How many active workers?', 'Count active staff', 'Number of workers who are active', 'ಸಕ್ರಿಯ ಕಾರ್ಮಿಕರು ಎಷ್ಟು?', 'सक्रिय कर्मचारी कितने हैं?'], 'active', undefined, 5],
    [['Inactive worker count', 'How many workers are inactive?', 'Count inactive workers', 'ನಿಷ್ಕ್ರಿಯ ಕಾರ್ಮಿಕರ ಸಂಖ್ಯೆ', 'निष्क्रिय कर्मचारियों की गिनती'], 'inactive', undefined, 2],
    [['How many archived workers?', 'Count archived workers', 'Number of archived staff', 'ಆರ್ಕೈವ್ ಮಾಡಿದ ಕಾರ್ಮಿಕರು ಎಷ್ಟು?', 'संग्रहीत कर्मचारियों की संख्या'], 'archived', undefined, 1],
    [['How many daily workers?', 'Count daily staff', 'ದಿನಗೂಲಿ ಕಾರ್ಮಿಕರು ಎಷ್ಟು?', 'दिहाड़ी कर्मचारियों की संख्या'], undefined, 'daily', 5],
    [['How many hourly workers?', 'Count hourly staff', 'ಗಂಟೆ ಆಧಾರಿತ ಕಾರ್ಮಿಕರ ಸಂಖ್ಯೆ', 'घंटेवार कर्मचारी कितने हैं?'], undefined, 'hourly', 3],
    [['Count active hourly workers', 'Number of active hourly staff'], 'active', 'hourly', 2],
    [['Show all hourly workers.', 'List hourly workers', 'Display the names of hourly staff', 'ಗಂಟೆ ಆಧಾರಿತ ಕಾರ್ಮಿಕರ ಪಟ್ಟಿ', 'घंटेवार कर्मचारियों की सूची'],
      undefined, 'hourly', 3, ['Isha Bell', 'Nila Rao', 'Zoya Sen (archived)']],
    [['List inactive workers', 'Show inactive staff'], 'inactive', undefined, 2, ['Arun Das', 'Uma Shah']],
    [['List archived workers'], 'archived', undefined, 1, ['Zoya Sen (archived)']],
  ] as const) {
    for (const prompt of prompts) await test('Worker directory', prompt, async () => {
      const { facts, selection, reply } = await verified(prompt);
      assert.equal(facts.kind, !status && !workType ? 'count' : 'directory');
      assert.equal(facts.count, count);
      assert.equal(selection.directory?.status, status);
      assert.equal(selection.directory?.workType, workType);
      assert.equal(selection.intent, names ? 'worker-list' : 'worker-count');
      assert(!selection.worker && !selection.farm && !selection.range);
      assert.deepEqual(reply.split('\n').slice(1), names || []);
      assert.doesNotMatch(reply, /INR|\/hour|\/day|per hour|recorded earnings/i);
    });
  }

  const earned = money('Recorded earnings', 770);
  const wagesPaid = money('Recorded wage payments', 200);
  const miraFeb = { worker: 'Mira Patel', range: feb };
  await periodCases('Combined figures', ['How much did Mira Patel earn and how much was the worker paid last month?',
    'How much did Mira Patel earn and how much did we pay last month?',
    'How much did worker "Mira Patel" earn and get paid last month?', 'Show earned wages and wage payments for worker "Mira Patel" in February 2024',
    'Earned wages and wages paid for Mira Patel from 2024-02-01 to 2024-02-29',
    'Earned wages and वेतन भुगतान for worker "Mira Patel" पिछले महीने',
    'Earned wages and wage ಪಾವತಿ worker "Mira Patel" ಕಳೆದ ತಿಂಗಳು'], miraFeb, [earned, wagesPaid], { forbidden: /Nila Rao|Hidden Estate|Current outstanding wages:/ });
  await periodCases('Combined figures', ['Show earned wages, wage payments and current outstanding wages for worker "Mira Patel" last month.',
    'Earned wages and wages paid last month plus current pending wages for Mira Patel',
    'Last month how much did Mira Patel earn and get paid along with current outstanding wages?'],
  miraFeb, [earned, wagesPaid, money('Current outstanding wages', 520)]);
  await periodCases('Combined figures', ['Show earned wages, payments and current outstanding wages.'], {},
    [money('Recorded earnings', 2900), money('Recorded wage payments', 370), money('Recorded loan advances', 140),
      money('Recorded loan repayments', 55), money('Current outstanding wages', 2200)]);
  await periodCases('Combined figures', ['Show advances and loan repayments last month.', 'Advances plus settlements in February 2024',
    'अग्रिम और कर्ज चुकौती पिछले महीने', 'ಮುಂಗಡ ಮತ್ತು ಸಾಲ ಮರುಪಾವತಿ ಕಳೆದ ತಿಂಗಳು'],
  { range: feb }, [money('Recorded loan advances', 140), money('Recorded loan repayments', 50)]);
  await periodCases('Combined figures', ['Advances and loan repayments for "Mira Patel" yesterday'], { worker: 'Mira Patel', range: end },
    [money('Recorded loan advances', 25), money('Recorded loan repayments', 10)], { forbidden: /Jaya Rai|Recorded wage payments:/ });
  await periodCases('Combined figures', ['Outstanding wages and current loan balance for worker "Mira Patel"'], { worker: 'Mira Patel' },
    [money('Current outstanding wages', 520), money('Current loan balance', 200)]);
  await periodCases('Historical balance limits', ['Earned wages and outstanding wages for "Mira Patel" last month',
    'Show earned wages and outstanding wages at the end of February 2024 for worker "Mira Patel"'], miraFeb,
  [earned], { historical: true });
  await periodCases('Historical balance limits', ['Show wage payments and outstanding loan balance for "Mira Patel" last month',
    'What were the wage payments and current loan balance as of February 2024 for worker "Mira Patel"?'], miraFeb, [wagesPaid], { historical: true });
  await periodCases('Historical balance limits', ['Outstanding wages at the end of February 2024 and current loan balance for worker "Mira Patel"'],
    miraFeb, [money('Current loan balance', 200)], { historical: true });
  await periodCases('Combined figures', ['Show attendance and wage payments for worker "Mira Patel" yesterday'],
    { worker: 'Mira Patel', range: end }, [money('Recorded wage payments', 60), 'Attendance records: 2.']);
  await periodCases('Combined figures', ['Count half days and loan repayments for "Mira Patel" yesterday'],
    { worker: 'Mira Patel', range: end }, [money('Recorded loan repayments', 10), 'Half-day entries: 1.']);

  for (const [prompts, scope, expected] of [
    [['How many full working days yesterday?', 'Count full days on 2024-02-29', 'ಪೂರ್ಣ ದಿನಗಳು count ನಿನ್ನೆ', 'पूरे दिन कितने बीता कल'], { range: end }, ['Full-day entries (including overtime): 3.']],
    [['How many half-days yesterday?', 'Count half days on 2024-02-29', 'ಅರ್ಧ ದಿನ ಎಷ್ಟು ನಿನ್ನೆ', 'आधा दिन कितने बीता कल'], { range: end }, ['Half-day entries: 2.']],
    [['How many absent days yesterday?', 'Count absence records on 2024-02-29', 'ಗೈರು count ನಿನ್ನೆ', 'अनुपस्थित दिनों की गिनती बीता कल'], { range: end }, ['Recorded absent entries: 1.']],
    [['How much hourly work yesterday?'], { range: end }, ['Work hours: 4.']],
    [['Count hourly attendance on 2024-02-29'], { range: end }, ['Positive hourly entries: 2.']],
    [['How many zero-hour records yesterday?', 'Count 0-hour entries on 2024-02-29', 'ಶೂನ್ಯ ಗಂಟೆಗಳು count ನಿನ್ನೆ', 'शून्य घंटे count बीता कल'], { range: end }, ['Zero-hour entries: 1.']],
    [['How many overtime records yesterday?', 'Count overtime on 2024-02-29', 'ಹೆಚ್ಚುವರಿ ಕೆಲಸ count ನಿನ್ನೆ', 'ओवरटाइम गिनती बीता कल'], { range: end }, ['Overtime records: 1.']],
    [['Count distinct workers yesterday', 'How many unique workers on 2024-02-29?'], { range: end }, ['Distinct workers with any record: 7.']],
    [['How many workers were present yesterday?', 'Count workers present on 2024-02-29', 'How many staff were present yesterday?',
      'ಹಾಜರು ಕಾರ್ಮಿಕರು ಎಷ್ಟು ನಿನ್ನೆ?', 'उपस्थित कर्मचारी कितने बीता कल?'], { range: end }, ['Distinct present workers: 6.']],
    [['How many workers were present today?'], { range: today }, ['Distinct present workers: 2.']],
    [['How many workers were absent yesterday?', 'Count distinct workers with recorded absence yesterday'], { range: end }, ['Distinct workers with recorded absence: 1.']],
    [['How many workers worked across multiple farms yesterday?', 'Count multi-farm attendance yesterday'], { range: end }, ['Present across multiple farms: 1.']],
    [['Count full days and half-days and overtime yesterday'], { range: end }, ['Full-day entries (including overtime): 3.', 'Half-day entries: 2.', 'Overtime records: 1.']],
    [['Count absent days and zero hours yesterday'], { range: end }, ['Recorded absent entries: 1.', 'Zero-hour entries: 1.']],
    [['Count half-days for Mira Patel yesterday', 'How many half days for worker "Mira Patel" yesterday?'], { worker: 'Mira Patel', range: end }, ['Half-day entries: 1.']],
    [['Count full days at farm "Pine Ridge" yesterday', 'How many full days at Pine Ridge yesterday?'], { farm: 'Pine Ridge', range: end }, ['Full-day entries (including overtime): 2.']],
    [['How many hours worked at farm "Oak Orchard" yesterday?'], { farm: 'Oak Orchard', range: end }, ['Work hours: 3.']],
    [['Show overtime pay at farm "Pine Ridge" yesterday', 'Overtime earnings at Pine Ridge yesterday'], { farm: 'Pine Ridge', range: end }, [money('Recorded overtime pay', 50)]],
  ] as const) await periodCases('Specific attendance', [...prompts], scope, [...expected]);
  await periodCases('Specific attendance', ['Who worked across multiple farms yesterday?'], { range: end }, ['Present across multiple farms: 1.'],
    { lines: ['29-02-2024 · Mira Patel · Oak Orchard · Half Day', '29-02-2024 · Mira Patel · Pine Ridge · Full Day'], forbidden: /Jaya Rai|Dev Private|Hidden Estate/ });
  await periodCases('Authorization', ['How many workers were present yesterday?', 'Count present workers yesterday'], { range: end },
    ['Distinct present workers: 2.'], { actor: scoped, forbidden: /Pine Ridge|Hidden Estate|Dev Private/ });
  await periodCases('Authorization', ['How many workers worked across multiple farms yesterday?'], { range: end },
    ['Present across multiple farms: 0.'], { actor: scoped, forbidden: /Pine Ridge|Hidden Estate|Dev Private/ });

  for (const prompt of [
    'Show attendance for worker "Mira Patel" and Nila Rao yesterday.',
    'Show attendance for Mira Patel and Nila Rao yesterday.',
    'Show attendance for Mira Patel and "Nila Rao" yesterday.',
    'Show attendance for "Mira Patel" and "Nila Rao" yesterday.',
    'Show attendance for worker "Mira Patel", worker Nila Rao yesterday.',
    'Show attendance for Mira Patel & Nila Rao yesterday.',
    'Show attendance for Mira Patel or Nila Rao yesterday.',
    'Show attendance for worker "Mira Patel" along with Nila Rao yesterday.',
    'Show attendance at Oak Orchard and Pine Ridge yesterday.',
    'Show attendance at farm "Oak Orchard" and Pine Ridge yesterday.',
    'Show attendance at Oak Orchard and farm "Pine Ridge" yesterday.',
    'Show attendance at "Oak Orchard" and "Pine Ridge" yesterday.',
    'Attendance at Oak Orchard, Pine Ridge yesterday.',
    'ಹಾಜರಾತಿ worker "Mira Patel" ಮತ್ತು Nila Rao ನಿನ್ನೆ',
    'उपस्थिति worker "Mira Patel" और Nila Rao बीता कल',
    'Show wages earned for Mira Patel and wage payments for Nila Rao last month',
    'How much did Mira Patel earn and how much was Nila Rao paid last month?',
    'Mira Patel and Nila Rao attendance yesterday',
  ]) await refuses('Multiple references', prompt, /one worker or farm/);
  for (const prompt of ['Which workers had outstanding loans last month?', 'Pending wages for Mira Patel as of 2024-02-29',
    'Show the top five workers with pending wages in February 2024', 'Outstanding loan balance for "Jaya Rai" yesterday',
    'What was the outstanding wage balance for "Mira Patel"?', 'Historical loan balance for worker "Jaya Rai"']) {
    await refuses('Historical balance limits', prompt, /Only the current balance/);
  }
  for (const prompt of ['How many active or inactive workers?', 'Show earned wages and tax deductions last month',
    'How many workers were present last Monday?', 'Who has the highest and lowest outstanding wages?',
    'Show the top 0 workers with pending wages', 'Show the top 2.5 workers with pending wages',
    'Attendance on 2024-02-27 and 2024-02-29', 'What about that worker yesterday?', 'Show overtime records and worker bank details yesterday',
    'How much did a worker earn and how much was the worker paid last month?', 'Her payments last month']) {
    await refuses('Ambiguous and unsupported', prompt, /Please|Ask/);
  }
  for (const prompt of ['Who has the highest pending wages?', 'Which workers have outstanding loans?', 'Show workers with no outstanding wages',
    'Earned wages and wage payments for "Mira Patel" last month', 'Show advances and loan repayments last month',
    'Earned wages last month and current pending wages for "Mira Patel"']) {
    await refuses('Authorization', prompt, /unavailable/, scoped);
  }
  await refuses('Authorization', 'Count hourly workers', /permitted farms/, scoped);
  await refuses('Authorization', 'Full days at farm "Hidden Estate" yesterday', /within your access/, scoped, false);
  await refuses('Authorization', 'Count overtime records yesterday', /no assigned farms/, noFarms);

  await test('Conversation context', 'Rank follow-up preserves definition and rechecks authorization', async () => {
    const first = await verified('Show the top five workers with pending wages');
    const previous = JSON.stringify([{ selection: first.selection, assistant: 'INR 999,999' }]);
    const next = await verified('What about now?', admin, previous);
    assert.equal(next.facts.kind, 'financial-list');
    assert.deepEqual(next.reply.split('\n').filter(line => / · INR /.test(line)), pending.slice(0, 5));
    const denied = await estateContext('What about now?', scoped, previous, clock);
    assert('clarification' in denied && /unavailable/.test(denied.clarification));
  });
  await test('Conversation context', 'Ranking follow-up can change direction without changing the balance type', async () => {
    const first = await verified('Who has the highest pending wages?');
    const next = await verified('What about the lowest?', admin, JSON.stringify([{ selection: first.selection }]));
    assert.equal(next.selection.financialList?.order, 'lowest');
    assert.deepEqual(next.reply.split('\n').filter(line => / · INR /.test(line)), [pending[5]]);
  });
  await test('Conversation context', 'Multiple workers in a follow-up cannot inherit a partial selection', async () => {
    const first = await verified('Count full days for "Mira Patel" yesterday');
    const next = await estateContext('What about Mira Patel and Nila Rao?', admin, JSON.stringify([{ selection: first.selection }]), clock);
    assert('clarification' in next && !next.data);
  });
  await test('Conversation context', 'Changing the date retains the specific attendance metric', async () => {
    const first = await verified('Count absent days for "Mira Patel" yesterday');
    const next = await verified('What about today?', admin, JSON.stringify([{ selection: first.selection }]));
    assert.deepEqual(next.selection.range, today);
    assert.equal(next.selection.worker, 'Mira Patel');
    assert.deepEqual(figureLines(next.reply), ['Recorded absent entries: 0.']);
  });

  for (let i = 0; i < 31; i++) await db.worker.create({ data: {
    id: 'batch-' + i, name: 'Batch Hourly ' + String(i).padStart(2, '0'), employment_type: 'hourly', hourly_rate: 1,
    loan_amount: i + 300, created_at: timestamp, updated_at: timestamp,
  } });
  await test('Completeness', 'Directory count and display limits remain separate', async () => {
    const { reply, facts } = await verified('Show all hourly workers');
    assert.equal(facts.kind, 'directory');
    assert.equal(facts.count, 34);
    assert.equal(facts.rows.length, 25);
    assert.match(reply, /first 25 of 34 matching workers/);
  });
  await test('Completeness', 'Loan ranking sorts the complete dataset before selecting display rows', async () => {
    const { reply, facts } = await verified('Top 30 workers with outstanding loans');
    assert.equal(facts.kind, 'financial-list');
    assert.equal(facts.count, 34);
    assert.deepEqual(reply.split('\n').filter(line => / · INR /.test(line)),
      Array.from({ length: 25 }, (_, i) => 'Batch Hourly ' + String(30 - i).padStart(2, '0') + ' · INR ' + (330 - i)));
    assert.match(reply, /first 25 of 30 requested results from 34 matching workers/);
  });
  await test('Completeness', 'Exceeded record limits yield clarification instead of a financial result or roster', async () => {
    const ordinaryFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const response = await ordinaryFetch(input, init);
      const query = JSON.parse(String(init?.body || '{}')).structuredQuery;
      if (!query || query.limit !== 5001 || query.from[0].collectionId !== 'workers') return response;
      const [example] = await response.json();
      return Response.json(Array.from({ length: 5001 }, (_, i) => ({ document: {
        ...example.document, name: example.document.name.replace(/[^/]+$/, 'overflow-' + i),
      } })));
    };
    try {
      for (const prompt of ['Top five workers with pending wages', 'Show workers with outstanding loans', 'Count active workers']) {
        const context = await estateContext(prompt, admin, '', clock);
        assert('clarification' in context && !context.data);
        assert.match(context.clarification, /No partial total was calculated/);
      }
    } finally { globalThis.fetch = ordinaryFetch; }
  });
  await test('Completeness', 'A truncated attendance history cannot determine a ranking', async () => {
    const ordinaryFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const response = await ordinaryFetch(input, init);
      const query = JSON.parse(String(init?.body || '{}')).structuredQuery;
      if (!query || query.limit !== 5001 || query.from[0].collectionId !== 'attendance') return response;
      const [example] = await response.json();
      return Response.json(Array.from({ length: 5001 }, (_, i) => ({ document: {
        ...example.document, name: example.document.name.replace(/[^/]+$/, 'overflow-' + i),
      } })));
    };
    try {
      const context = await estateContext('Who has the highest pending wages?', admin, '', clock);
      assert('clarification' in context && !context.data);
      assert.match(context.clarification, /No partial total was calculated/);
    } finally { globalThis.fetch = ordinaryFetch; }
  });
  const passed = Object.values(results).reduce((total, count) => total + count, 0);
  console.log(JSON.stringify({ passed, failed: failures.length, categories: results }, null, 2));
  if (failures.length) console.error(failures.join('\n\n'));
  assert(passed >= 100 && failures.length === 0, failures.length + ' new benchmark cases failed');
} finally {
  globalThis.fetch = firestore;
  uninstall();
}
