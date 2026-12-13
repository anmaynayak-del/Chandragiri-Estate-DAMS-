import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packagePath = process.env.CHANDRAGIRI_PLAYWRIGHT;
const playwright = await import(packagePath ? pathToFileURL(resolve(packagePath, 'index.mjs')).href : 'playwright');
const baseline = process.argv[2] === 'baseline';
const root = baseline ? resolve(process.env.CHANDRAGIRI_BASELINE || resolve(here, '../../../chandragiri-baseline-out')) : resolve(here, '../out');
const evidence = process.env.CHANDRAGIRI_BROWSER_EVIDENCE;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const workers = [
  { id: 'daily', name: 'Fictional Orchard Worker With a Very Long Name', role: 'Field Worker', daily_wage: 500, loan_amount: 12345678.90, paid_amount: 125 },
  { id: 'hourly', name: 'Fictional Hourly Worker', role: 'Irrigation', employment_type: 'hourly', hourly_rate: 120, loan_amount: 0, paid_amount: 60 },
];
const records = [
  { id: 'a', worker_id: 'daily', date: '2024-02-29', status: '0.5' },
  { id: 'b', worker_id: 'hourly', date: '2024-02-29', status: 'H:2.5' },
];
const widths = [320, 360, 375, 390, 414, 430, 768, 1024, 1152, 1280, 1366, 1440, 1920];
const aiPrompts = new Map([
  ['Who has the highest pending wages?', 'Current outstanding wages · 2024-03-01 (Asia/Kolkata)\nMira Patel · INR 520'],
  ['How much did Mira Patel earn and how much was she paid last month?', '2024-02-01 through 2024-02-29 (Asia/Kolkata) · Mira Patel\nRecorded earnings: INR 770.\nRecorded wage payments: INR 200.'],
  ['Show attendance for worker "Mira Patel" and Nila Rao yesterday.', 'Please ask for one worker or farm at a time, or ask for a combined total across permitted records.'],
]);
const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''));
    if (!file.startsWith(root + sep)) throw new Error('Invalid file');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }).end(data);
  } catch { res.writeHead(404).end(); }
});
async function run(name, origin) {
  const browser = await playwright[name].launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await context.addInitScript(() => localStorage.setItem('chandragiri_token', 'isolated-test'));
    let role = 'admin', scoped = false, fail = false, empty = false, count = 0, posted = [], simulateLoss = false, saved = new Map(), size = 2;
    const aiRequests = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const reply = (json, status = 200) => route.fulfill({ json, status });
      if (url.pathname === '/api/auth/me' || url.pathname === '/api/auth/profile') return reply({ user: { id: role, username: role, role, language: 'en', theme: 'estate-green', permissions: scoped ? { farm_ids: ['orchard'] } : {} } });
      if (url.pathname === '/api/ai/status') return reply({ available: false, lookupsAvailable: true, attendanceAvailable: true });
      if (url.pathname === '/api/ai/chats') return reply({ conversations: [] });
      if (url.pathname === '/api/ai' && request.method() === 'POST') {
        const data = request.postDataJSON();
        aiRequests.push(data);
        return reply({ reply: aiPrompts.get(data.prompt) || 'Unexpected test prompt' });
      }
      if (url.pathname === '/api/snapshot' || url.pathname === '/api/workers') {
        count++;
        if (fail) return reply({ error: 'Fixture service unavailable' }, 503);
        const data = empty ? [] : workers.concat(Array.from({ length: size - 2 }, (_, i) => ({ ...workers[0], id: 'bulk-' + i, name: 'Fictional Worker ' + i })));
        const balances = data.map(worker => {
          const transactions = [...saved.values()].filter(draft => draft.worker_id === worker.id);
          const sum = type => transactions.filter(draft => draft.type === type).reduce((total, draft) => total + draft.amount, 0);
          return { ...worker, paid_amount: worker.paid_amount + sum('wage'), loan_amount: worker.loan_amount + sum('advance_loan') - sum('settlement') };
        });
        return reply({ workers: balances, payments: [], attendanceRecords: records });
      }
      if (url.pathname === '/api/payments' && request.method() === 'POST') {
        const draft = request.postDataJSON();
        posted.push(draft);
        saved.set(draft.request_id, draft);
        if (simulateLoss) { simulateLoss = false; return route.abort(); }
        return reply({ payment: draft }, 201);
      }
      if (url.pathname === '/api/notifications' || url.pathname.startsWith('/api/notifications/')) return reply({ notifications: [], unreadCount: 0 });
      return reply({}, 404);
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/payments/');
    await page.getByText(workers[0].name, { exact: true }).waitFor();
    const card = page.locator('[data-payment-worker="daily"]');
    const title = 'Fictional Orchard Worker With a Very Long Name';
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
      if (!baseline) await (width < 1024 ? card : page.locator('table')).waitFor();
      const metrics = await page.evaluate(() => {
        const content = document.querySelector('main');
        const scroller = content.querySelector('.overflow-x-auto');
        const cards = [...content.querySelectorAll('[data-payment-worker]')];
        return { page: document.documentElement.scrollWidth, content: content.scrollWidth - content.clientWidth,
          internal: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
          cardOverflow: Math.max(0, ...cards.map(card => card.scrollWidth - card.clientWidth)) };
      });
      assert(metrics.page <= width + 1 && metrics.content <= 1 && metrics.cardOverflow <= 1, [width, JSON.stringify(metrics)]);
      if (!baseline && width < 1024) assert.equal(metrics.internal, 0);
      console.log(name, baseline ? 'before' : 'after', width, JSON.stringify(metrics));
      if (evidence && name === 'chromium' && [390, 1366].includes(width)) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: resolve(evidence, (baseline ? 'before' : 'after') + '-' + width + '.png'), animations: 'disabled' });
      }
    }
    assert.equal(count, 1, 'Resizing should not cause another data request');
    if (baseline) return;
    await page.setViewportSize({ width: 1024, height: 768 });
    const narrowed = await page.addStyleTag({ content: 'main { max-width: 780px !important }' });
    const table = page.locator('table');
    await table.waitFor();
    assert.equal(await card.count(), 0, 'Narrow laptop content must retain the desktop table');
    assert(await table.locator('..').evaluate(element => element.clientWidth < 880 && element.scrollWidth >= element.clientWidth));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await narrowed.evaluate(element => element.remove());
    await page.setViewportSize({ width: 390, height: 844 });
    await card.waitFor();
    assert.match(await card.innerText(), /125/);
    assert.match(await page.locator('[data-payment-worker="hourly"]').innerText(), /2 hours|2 Hour|2\s/i);
    await page.getByPlaceholder('Search worker by name...').fill('Hourly');
    await card.waitFor({ state: 'detached' });
    await page.getByPlaceholder('Search worker by name...').clear();
    await card.getByRole('button', { name: 'Pay', exact: true }).click();
    const dialog = page.getByRole('dialog');
    assert.match(await dialog.getByRole('heading').textContent(), /Fictional Orchard Worker/);
    const amount = dialog.locator('input[type=number]');
    assert.equal(await amount.getAttribute('inputmode'), 'decimal');
    await page.setViewportSize({ width: 320, height: 370 });
    await amount.fill('25');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(posted.length, 0);
    await card.getByRole('button', { name: 'Loan', exact: true }).click();
    assert.equal(await dialog.locator('select').inputValue(), 'advance_loan');
    await dialog.locator('select').selectOption('settlement');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await card.getByRole('button', { name: 'Pay', exact: true }).click();
    await amount.fill('25');
    simulateLoss = true;
    await dialog.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    await dialog.getByRole('alert').waitFor();
    await dialog.getByRole('button', { name: 'Record Payment' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(posted.length, 2);
    assert(posted[0].request_id);
    assert.equal(posted[0].request_id, posted[1].request_id);
    assert.equal(saved.size, 1);
    await card.getByText('₹100', { exact: true }).waitFor();
    const hourly = page.locator('[data-payment-worker="hourly"]');
    await hourly.getByRole('button', { name: 'Pay', exact: true }).click();
    await amount.fill('240');
    await dialog.getByRole('button', { name: 'Record Payment' }).click();
    await dialog.waitFor({ state: 'detached' });
    await hourly.getByText('₹300', { exact: true }).first().waitFor();
    for (const [type, value] of [['advance_loan', '20'], ['settlement', '5']]) {
      await hourly.getByRole('button', { name: 'Loan', exact: true }).click();
      await dialog.locator('select').selectOption(type);
      await amount.fill(value);
      await dialog.getByRole('button', { name: 'Record Payment' }).click();
      await dialog.waitFor({ state: 'detached' });
    }
    await hourly.getByText('₹15', { exact: true }).waitFor();
    assert.equal(saved.size, 4);
    await page.setViewportSize({ width: 844, height: 390 });
    await card.waitFor();
    assert.equal(await page.locator('table').count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    role = 'user'; scoped = true;
    await page.reload();
    await card.waitFor();
    assert.equal(await card.getByText('Unpaid Balance').count(), 0);
    assert.equal(await page.getByRole('button', { name: /export payments/i }).count(), 0);
    await card.getByRole('button', { name: 'Pay', exact: true }).click();
    await amount.fill('15.50');
    await dialog.getByRole('button', { name: 'Record Payment' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(saved.size, 5);
    await card.getByRole('link', { name: /edit/i }).click();
    await page.getByRole('dialog').getByRole('heading', { name: 'Edit Worker' }).waitFor();
    assert.equal(await page.getByRole('dialog').locator('input').first().inputValue(), title);
    fail = true;
    await page.goto(origin + '/payments/');
    await page.getByText('The latest payment data could not be loaded.').waitFor();
    fail = false; empty = true;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.getByText('No workers data available.').waitFor();
    empty = false; size = 250; scoped = false;
    const start = Date.now();
    await page.reload();
    await page.locator('[data-payment-worker]').last().waitFor();
    assert.equal(await page.locator('[data-payment-worker]').count(), size);
    const listMs = Date.now() - start;
    assert.equal(await page.locator('table').count(), 0);
    assert(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight));
    await page.getByPlaceholder('Search worker by name...').fill('Hourly');
    await page.getByText(title, { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-payment-worker]').count(), 1);
    await page.evaluate(() => { localStorage.setItem('chandragiri_lang', 'kn'); localStorage.setItem('chandragiri_theme', 'dark'); });
    await page.reload();
    await card.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await card.getByRole('button', { name: 'ಪಾವತಿಸಿ', exact: true }).count(), 1);
    await page.evaluate(() => { localStorage.setItem('chandragiri_lang', 'hi'); localStorage.setItem('chandragiri_theme', 'light'); });
    await page.reload();
    await card.getByRole('button', { name: 'भुगतान', exact: true }).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    for (const [width, prompts] of [[390, [...aiPrompts].slice(0, 2)], [1152, [...aiPrompts].slice(2)]]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(origin + '/ask-ai/');
      const input = page.getByRole('textbox', { name: 'Message Chandragiri AI' });
      for (const [prompt, reply] of prompts) {
        await input.fill(prompt);
        await page.getByRole('button', { name: 'Send message' }).click();
        const message = page.locator('article[aria-label="Chandragiri AI"]').last();
        await message.getByText(reply.replace(/\s+/g, ' '), { exact: true }).waitFor();
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    assert.deepEqual(aiRequests.map(request => request.prompt), [...aiPrompts.keys()]);
    assert.equal(new Set(aiRequests.map(request => request.requestId)).size, aiPrompts.size);
    assert.equal(aiRequests[0].conversationId, aiRequests[1].conversationId);
    assert.deepEqual(errors, []);
    console.log(name, 'workflow passed; 250-card navigation and render', listMs, 'ms');
  } finally { await browser.close(); }
}
(async () => {
  if (evidence) await mkdir(evidence, { recursive: true });
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', ok).once('error', fail));
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const engine of (process.env.CHANDRAGIRI_BROWSERS || 'chromium,firefox,webkit').split(',')) {
      try { await run(engine, origin); }
      catch (error) { console.error(engine, error); process.exitCode = 1; }
    }
  } finally { server.close(); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
