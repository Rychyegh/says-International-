import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE });
try {
  const page = await browser.newPage({ viewport: { width: 880, height: 1200 } });
  const subjects = ['Mathematics', 'English Language', 'Religious & Moral Education', 'Creative Arts', 'Integrated Science'];
  const reports = ['Sample Learner One', 'Sample Learner Two'].map((student_name, i) => ({
    student_name, student_id: 'demo-' + i, student_code: 'DEMO-2026-00' + (i+1), class_level: 'Kindergarten 2',
    rows: subjects.slice(0, i ? 1 : 5).map((subject, j) => ({
      subject, class_score: 40, exam_score: j ? 42 : 0, total: j ? 82 : 40, grade: j ? 1 : 7, remark: j ? 'Excellent' : 'Pass'
    })),
    summary: { total_score: i ? 40 : 368, average_score: i ? 40 : 73.6 },
    teacher_comment: 'Shows steady progress in reading and class activities.',
    head_comment: 'Keep practising number work daily.'
  }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = path.endsWith('/academic/settings') ? { academicYear:'2026/2027', academicTerm:'Term 1' }
      : path.endsWith('/catalog/classes') ? ['Kindergarten 2']
      : path.endsWith('/assessment-reports') ? { reports } : [];
    return route.fulfill({ json });
  });
  await page.goto((process.env.TEST_ORIGIN || 'http://127.0.0.1:5179') + '/tests/store-harness.html?enabled=1&view=class-terminal');
  await page.getByLabel('Academic year', { exact:true }).selectOption('2026/2027');
  await page.getByLabel('Class level', { exact:true }).selectOption('Kindergarten 2');
  await page.getByRole('button', { name:'Preview report' }).click();
  const sheets = page.locator('.assessment-report-dialog .assessment-report-sheet');
  const first = sheets.first();
  await first.waitFor();
  assert.equal(await sheets.count(), 2);
  assert.equal(await first.locator('tbody tr').first().locator('td').nth(1).innerText(), '0');
  assert.ok(await first.locator('table').evaluate(table => table.clientWidth >= table.parentElement.clientWidth - 2));
  await page.evaluate(() => document.fonts.ready);
  await first.screenshot({ path:'terminal-preview.png' });
  await page.setViewportSize({ width:390, height:900 });
  assert.ok(await first.evaluate(sheet => sheet.scrollWidth <= sheet.clientWidth + 1));
  await page.setViewportSize({ width:880, height:1200 });
  await page.evaluate(() => { window.print = () => { window.printActive = document.body.classList.contains('accounting-printing'); }; });
  await page.getByRole('button', { name:'Print / Save PDF' }).click();
  assert.ok(await page.evaluate(() => window.printActive));
  await page.emulateMedia({ media:'print' });
  await page.evaluate(() => document.body.classList.add('accounting-printing'));
  assert.equal(await page.locator('.accounting-print .assessment-report-sheet:visible').count(), 2);
  await page.pdf({ path:'terminal-sample.pdf', format:'A4', printBackground:true, margin:{top:'12mm',bottom:'12mm',left:'12mm',right:'12mm'} });
  console.log('PASS: class preview, zero marks, narrow screens and print layout');
} finally { await browser.close(); }
