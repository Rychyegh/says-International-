import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE });
const output = process.env.REPORT_OUTPUT || '/tmp';
const person = {
  staff_id: 'staff-1',
  name: 'Sample Employee',
  staff_code: 'DEMO-001',
  eligible: true,
  profile: null,
};
const workspace = { staff: [person], version: 'v1', history: [], run: null, complete: true };
const requests = [];
let page;
try {
  page = await browser.newPage({ viewport: { width: 1350, height: 930 } });
  page.setDefaultTimeout(45000);
  page.on('pageerror', (e) => console.error(e.message));
  let fail = false;
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      p = url.pathname;
    if (!p.includes('/api/')) return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
    if (!p.includes('/payroll/')) return route.fulfill({ json: [] });
    requests.push(p);
    if (fail) return route.fulfill({ status: 403, json: { detail: 'Denied' } });
    if (p.includes('/me/'))
      return route.fulfill({
        json: { user_id: 'test-user', period: workspace.period, payslip: workspace.run.lines[0] },
      });
    if (p.includes('/reports/'))
      return route.fulfill({
        json: {
          complete: true,
          year: workspace.period.slice(0, 4),
          months: [
            {
              period: workspace.period,
              gross: 350000,
              net: 310000,
              deductions_total: 40000,
              paid: 310000,
              status: 'paid',
            },
          ],
        },
      });
    if (request.method() === 'GET') {
      workspace.period = p.split('/').pop();
      return route.fulfill({ json: workspace });
    }
    const action = p.split('/').pop(),
      body = request.postDataJSON();
    assert.match(request.headers()['idempotency-key'], /^payroll-[a-f0-9]{64}$/);
    assert.equal(body.version, workspace.version);
    workspace.version += 'x';
    if (action === 'profile') {
      assert.equal(body.basic, 330000);
      assert.equal(body.allowances[0].amount, 20000);
      person.profile = body;
    }
    if (action === 'prepare')
      workspace.run = {
        id: 'run1',
        status: 'draft',
        stale: false,
        lines: [
          {
            ...person,
            ...person.profile,
            deductions: [{ label: 'Test deduction', amount: 40000 }],
            gross: 350000,
            net: 310000,
            deductions_total: 40000,
            payment: null,
          },
        ],
      };
    if (action === 'submit') workspace.run.status = 'submitted';
    if (action === 'approve') workspace.run.status = 'approved';
    if (action === 'payment') {
      assert.equal(body.amount, 310000);
      workspace.run.status = 'paid';
      workspace.run.lines[0].payment = body;
    }
    return route.fulfill({ json: { action, period: workspace.period, version: workspace.version } });
  });
  const open = async (view, role) => {
    await page.goto('http://127.0.0.1:5179/tests/store-harness.html?view=' + view);
    await page.addStyleTag({ path: 'src/index.css' });
    await page.evaluate((role) => {
      localStorage.setItem('says_admin_active_nav', 'Payroll Management');
      localStorage.setItem('says_teacher_active_nav', 'My Payslips');
      window.mountStore(role, false);
    }, role);
  };
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const text = (value) => page.getByText(value, { exact: true }).first().waitFor();
  const label = (name) =>
    ['Employee', 'Payment method'].includes(name)
      ? page.getByRole('combobox', { name, exact: true })
      : page.getByLabel(name, { exact: true });
  await open('payroll-admin', 'sub_admin');
  await page.getByText(/module is restricted/).waitFor();
  assert.equal(requests.length, 0);
  await open('accounts', 'accountant');
  await click('Payroll Management');
  await page.locator('.pr-directory').waitFor();
  const month = label('Payroll month'),
    year = label('Payroll year');
  const originalMonth = await month.inputValue(),
    originalYear = await year.inputValue();
  const nextMonth = originalMonth === '01' ? '02' : '01';
  const previousYear = String(Number(originalYear) - 1);
  assert.equal(await month.locator('option').count(), 12);
  await month.selectOption(nextMonth);
  await page.locator('.pr-directory').waitFor();
  assert.ok(requests.at(-1).endsWith('/' + originalYear + '-' + nextMonth));
  await year.selectOption(previousYear);
  await page.locator('.pr-directory').waitFor();
  assert.ok(requests.at(-1).endsWith('/' + previousYear + '-' + nextMonth));
  await year.selectOption(originalYear);
  await month.selectOption(originalMonth);
  await click('Set up salaries');
  await label('Employee').selectOption('staff-1');
  await label('Basic salary (GHS)').fill('3300');
  await label('Payment method').selectOption('cash');
  await click('+ Add allowance');
  await label('Description').fill('Transport');
  await label('Amount (GHS)').fill('200');
  await label('Reason for change').fill('Synthetic setup');
  await click('Save salary terms');
  await text('Changes saved.');
  await click('Prepare & review');
  await click('Prepare draft');
  await click('Submit for approval');
  await page.getByText(/· Awaiting approval/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve payroll' }).count(), 0);
  await open('payroll-admin', 'head_admin');
  await click('Prepare & review');
  await page.getByLabel(/I reviewed/).check();
  await page.locator('.pr-workspace').screenshot({ path: output + '/payroll-review.png' });
  await click('Approve payroll');
  await page.getByText(/· Approved/).waitFor();
  await click('Disbursements');
  await label('Employee').selectOption('staff-1');
  await label('Transaction or receipt reference').fill('SAMPLE-PAYMENT');
  await page.getByLabel(/I verified/).check();
  await click('Record payment');
  await page.getByText(/SAMPLE-PAYMENT/).waitFor();
  await click('Monthly report');
  await text(
    'Payroll register · ' +
      new Date(workspace.period + '-01T12:00:00Z').toLocaleDateString('en-GB', {
        month: 'long',
        year: 'numeric',
      }) +
      ' · GHS',
  );
  await click('Annual report');
  await page
    .getByText(/Approved payroll ·/)
    .first()
    .waitFor();
  await click('Overview');
  await page.getByText(/· Paid/).waitFor();
  await page.locator('.pr-workspace').screenshot({ path: output + '/payroll-overview.png' });
  const filter = page.getByRole('searchbox', { name: 'Search employees' });
  await filter.fill('missing');
  await text('No matching employees.');
  await filter.fill('demo-001');
  await page.locator('.pr-person').filter({ hasText: 'Sample Employee' }).waitFor();
  await filter.clear();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Payroll section').waitFor();
  const workspacePanel = page.locator('.pr-workspace');
  assert.ok(await workspacePanel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.getByRole('heading', { name: 'Payroll Management' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.ok(await month.evaluate((el) => el.clientWidth >= 125));
  assert.ok(await year.evaluate((el) => el.clientWidth >= 85));
  await page.screenshot({ path: output + '/payroll-mobile.png', fullPage: true });
  await page.getByLabel('Payroll section').selectOption('report');
  await page.locator('.pr-paper').waitFor();
  await page.getByLabel('Payroll section').selectOption('overview');
  await page.locator('.pr-directory').waitFor();
  await page.setViewportSize({ width: 1350, height: 930 });
  fail = true;
  await click('Refresh payroll');
  await text('Your account cannot access this payroll operation.');
  assert.equal(await page.locator('.pr-summary').count(), 0);
  fail = false;
  const before = requests.length;
  await open('teacher-classes', 'teacher');
  await page
    .locator('.pr-paper')
    .getByText(/SAMPLE-PAYMENT/)
    .waitFor();
  assert.ok(requests.slice(before).every((p) => p.includes('/me/payslips/')));
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('#root').isVisible(), false);
  assert.equal(await page.locator('.pr-print-only').isVisible(), true);
  console.log(
    'PASS admin, sub-admin, accountant, salary, preparation, approval, payment, reports, access failure and teacher print',
  );
} catch (e) {
  console.error(await page.locator('.pr-workspace').allInnerTexts(), requests);
  throw e;
} finally {
  await browser.close();
}
