// Isolated approval board. Every API request is intercepted.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE});
try {
  const page = await browser.newPage();
  const pending = {id:'score-1',student_id:'student-1',subject:'Mathematics',academic_year:'2026/2027',
    term:'Term 1',class_level:'KG 2',exam_score:0,total_score:40,status:'Pending Approval'};
  const declined = {...pending,id:'score-2',student_id:'student-2',subject:'English',status:'Declined',decline_note:'Check marks'};
  let published = 0, latest = pending;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let json = [];
    if (path.endsWith('/sims/score-sheets')) json = [latest,declined];
    if (path.endsWith('/sims/score-sheets/score-1')) json = latest;
    if (path.endsWith('/publish')) { published++; json = {status:'PUBLISHED'}; }
    await route.fulfill({json});
  });
  await page.goto('http://127.0.0.1:5179/tests/store-harness.html?view=score-admin');
  await page.evaluate(()=>{
    localStorage.setItem('says_admin_active_nav','Transcripts & Results');
    window.mountStore('head_admin', true, 'reviewer');
  });
  await page.getByText('Awaiting teacher correction and resubmission').waitFor();
  assert.equal(await page.getByRole('button',{name:/Approve Result/}).count(),1);
  const tryApproval = id => page.evaluate(id => window.testStore.approveResult(id).catch(e=>e.message),id);
  assert.match(await tryApproval('score-2'), /Only pending/);
  latest = {...pending,status:'Declined'};
  assert.match(await tryApproval('score-1'), /changed/);
  await page.getByRole('button',{name:/Approve Result/}).waitFor({state:'detached'});
  assert.equal(published,0);
  console.log('PASS: declined and stale pending rows cannot be published.');
} finally {await browser.close();}
