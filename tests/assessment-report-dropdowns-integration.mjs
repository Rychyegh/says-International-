import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE });
const output = process.env.REPORT_OUTPUT || '/tmp';
const scope = {
  academic_year: '2026/2027',
  term: 'Term 1',
  class_level: 'Kindergarten 2',
  sub_class: 'Kindergarten 2A',
};
const records = Array.from({ length: 205 }, (_, i) => {
  const code = String(i + 1).padStart(3, '0');
  return {
    ...scope,
    student_id: '11111111-1111-4111-8111-111111111' + code,
    student_name: 'Sample Learner ' + code,
    student_code: 'DEMO-' + code,
    id: 'math-' + code,
    subject: 'Mathematics',
    teacher_name: 'Test Teacher',
    category: 'Core',
    status: 'Approved',
    arrival_test: 80,
    class_test_1: 80,
    class_test_2: 80,
    class_test_3: 80,
    class_test_total: 320,
    class_score_converted: 40,
    raw_exam_score: 84,
    exam_score_converted: 42,
    total_score: 82,
    grade: 'A',
    remarks: 'Excellent',
  };
});
const zero = {
  ...records[1],
  arrival_test: null,
  class_test_1: null,
  class_test_2: null,
  class_test_3: null,
  class_test_total: null,
  class_score_converted: 0,
  raw_exam_score: null,
  exam_score_converted: 0,
  total_score: 0,
  grade: 'F',
  remarks: 'Needs support',
};
try {
  for (const consolidated of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1350, height: 980 } });
    page.setDefaultTimeout(9000);
    page.on('pageerror', (e) => console.error(e.message));
    let mode = 'empty',
      sent = {};
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url()),
        path = url.pathname;
      if (!path.includes('/api/')) return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
      let data = [];
      if (path.endsWith('/academic/settings')) data = { academicYear: '2026/2027', academicTerm: 'Term 1' };
      if (path.endsWith('/academic/catalog/classes')) data = [{ name: 'Kindergarten 2' }];
      if (path.endsWith('/academic/catalog/subjects')) data = [{ name: 'Mathematics' }];
      if (url.searchParams.has('academic_year')) {
        const list = consolidated
          ? [records[0], zero, { ...records[0], id: 'science', subject: 'Science', total_score: 60 }]
          : records;
        if (path.endsWith('/students'))
          data = { students: records.map((r) => ({ id: r.student_id })), total: 205 };
        if (path.endsWith('/results') || path.endsWith('/score-sheets')) {
          sent = Object.fromEntries(url.searchParams);
          if (mode === 'conflict')
            return route.fulfill({ status: 409, json: { detail: 'Reconcile historical enrollment' } });
          if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 400));
          data = mode === 'empty' ? [] : list;
        }
      }
      return route.fulfill({ json: data });
    });
    await page.goto(
      'http://127.0.0.1:5179/tests/store-harness.html?enabled=1&view=' +
        (consolidated ? 'consolidated' : 'assessment-reports'),
    );
    const select = (label, value) => page.getByLabel(label, { exact: true }).selectOption(value);
    await select('Academic year', scope.academic_year);
    await select('Term', scope.term);
    await select('Class level', scope.class_level);
    await select('Subclass', scope.sub_class);
    if (!consolidated) await select('Subject', 'Mathematics');
    const preview = () => page.getByRole('button', { name: 'Preview report' }).click();
    await preview();
    await page.getByText('No approved assessments match this selection.').waitFor();
    assert.deepEqual(sent, consolidated ? scope : { ...scope, subject: 'Mathematics' });
    mode = 'slow';
    await preview();
    await select('Term', 'Term 2');
    await page.waitForTimeout(550);
    assert.equal(await page.locator('.subject-sheet').count(), 0);
    await select('Term', scope.term);
    mode = 'ok';
    await preview();
    const sheet = page.locator('.subject-scroll .subject-sheet');
    await sheet.waitFor();
    assert.equal(await sheet.locator('tbody tr').count(), consolidated ? 2 : 205);
    if (consolidated) assert.equal(await sheet.locator('tfoot td').first().innerText(), '142');
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
    const name = output + '/' + (consolidated ? 'consolidated' : 'subject');
    await page.screenshot({ path: name + '.png' });
    await page.evaluate(() => document.body.classList.add('accounting-printing'));
    await page.pdf({ path: name + '.pdf', preferCSSPageSize: true, printBackground: true });
    await page.evaluate(() => document.body.classList.remove('accounting-printing'));
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    mode = 'conflict';
    await preview();
    await page.getByText(/HTTP 409.*Reconcile historical enrollment/).waitFor();
    assert.equal(await page.locator('.subject-sheet').count(), 0);
    await page.close();
    console.log('PASS', name);
  }
} finally {
  await browser.close();
}
