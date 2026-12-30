// Run against a local Vite server with synthetic identities and intercepted API calls.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sessionRoleAllowed, portalLink } from '../src/lib/sessionVerification.js';
import { portalForRole } from '../src/lib/recordRules.js';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5186';
const pages = ['Dashboard', 'Academics', 'Academic Settings', 'Transcripts & Results'];
assert.equal(portalForRole('academics'), 'admin');
assert.ok(portalLink('academics').endsWith('#/admin'));
for (const portal of ['admin','teacher','student','parent','accountant']) {
  assert.equal(sessionRoleAllowed(portal,'academics'), portal === 'admin');
}
const browser = await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE});
try {
  const page = await browser.newPage();
  const errors = [], requests = [];
  page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(45000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.split('/api/v1').pop();
    requests.push(path);
    return route.fulfill({json: path === '/academic/settings' ? {academicYear:'2026/2027',academicTerm:'Term 1'} : []});
  });
  await page.goto(base+'/tests/store-harness.html?view=admin-alerts');
  await page.waitForFunction(() => window.testStore);
  await page.evaluate(() => {
    localStorage.setItem('says_admin_active_nav','Payroll Management');
    localStorage.setItem('says_academics_active_nav','User Access Control (UAC)');
  });
  const mount = role => page.evaluate(([role,id]) => window.mountStore(role,true,id), [role,randomUUID()]);
  const sidebar = page.locator('aside button > span:nth-child(2)');
  await mount('academics');
  await page.getByText('Academic Dashboard').waitFor();
  assert.deepEqual(await sidebar.allTextContents(), pages);
  await page.locator('aside').getByText('HEAD OF ACADEMICS', {exact:true}).waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('says_navigate',
    {detail:{portal:'admin',nav:'Payroll Management',isCreatingApp:true}})));
  await page.locator('.dashboard-search__input').focus();
  await page.locator('.dashboard-search__item-title').first().waitFor();
  assert.deepEqual(await page.locator('.dashboard-search__item-title').allTextContents(), pages);
  await page.getByText('Academic Dashboard').waitFor();
  await page.locator('.dashboard-search__item-title').nth(1).click();
  await page.getByText('Open Score Sheet [Entry]',{exact:false}).first().waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /Register (Candidates )?for Exams|Student Roster/i);
  await sidebar.nth(2).click();
  await page.getByText('Save & Synchronize Academic Settings').waitFor();
  await sidebar.nth(3).click();
  await page.getByText('Export Filtered Results (CSV)').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('says_admin_active_nav')), 'Payroll Management');
  assert.ok(requests.includes('/results'));
  assert.doesNotMatch(requests.join(' '), /finance|payroll|users|staff|payment-vouchers|applications|fees|security-alerts/);
  for (const role of ['sub_admin','head_admin']) {
    await page.evaluate(() => localStorage.setItem('says_admin_active_nav','Dashboard'));
    await mount(role);
    await page.locator('aside').getByText('Student Roster').waitFor();
    for (const label of pages) assert.ok((await sidebar.allTextContents()).includes(label));
  }
  await page.locator('aside').getByText('User Access Control (UAC)').click();
  await page.getByText('Create New User',{exact:true}).click();
  await page.locator('form').getByRole('button',{name:'Subject Teacher'}).click();
  await page.locator('form').getByRole('button',{name:'Head of Academics',exact:true}).click();
  assert.equal(await page.locator('form [aria-label="Main Class"]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Head of Academics role integration passed');
} finally {
  await browser.close();
}
