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
  await page.addInitScript(()=>{ window.printCount=0; window.print=()=>{ window.printCount++; }; });
  const errors = [], requests = [], rosterRequests = [];
  let releaseSlow;
  page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(45000);
  page.on('pageerror', e => {errors.push(e.message); console.error(e.message);});
  const learner = {id:randomUUID(),student_id_code:'TEST-001',full_name:'Test Learner',class_level:'Basic 1',sub_class:'Basic 1A'};
  const scores = ['Mathematics','Science','English','Computing'].map((subject,i)=>({
    id:'score-'+i,student_id:learner.id,student_name:learner.full_name,subject,academic_year:'2026/2027',
    class_level:'Basic 1',sub_class:'Basic 1A',term:i%2?'Term 2':'Term 1',class_score:30,
    exam_score:40+i,total_score:70+i,status:i<2?'Pending Approval':'Approved'
  }));
  let settings = {academicYear:'2026/2027',academicTerm:'Term 1',classTestWeight:50,examWeight:50,version:1};
  let published = 0;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.split('/api/v1').pop();
    requests.push(path);
    let json = [];
    if (path === '/academic/settings') {
      if (route.request().method()==='PUT') settings={...settings,...route.request().postDataJSON(),version:2};
      json=settings;
    }
    if (path === '/students') {
      const level = url.searchParams.get('class_level');
      rosterRequests.push(level);
      if (level === 'Basic 2' && !releaseSlow) return new Promise(resolve=>{
        releaseSlow = () => resolve(route.fulfill({json:[]}));
      });
      if (level === 'Basic 3' && rosterRequests.filter(v=>v===level).length===1)
        return route.fulfill({status:400,json:{detail:'Test failure'}});
      json=[learner,{...learner,id:randomUUID(),student_id_code:'TEST-002',full_name:'Other Learner',class_level:'Basic 2',sub_class:'Basic 2B'}];
    }
    if (path === '/academic/catalog/subjects') json=['Music','English'];
    if (path === '/exams/registrations') json=[{id:'reg',student_id:learner.id,class_level:'Basic 1',
      sub_class:'Basic 1A',term:'Term 1',academic_year:'2026/2027',subjects:['Music'],score_entry_ready:true}];
    if (path === '/sims/score-sheets/entry') {
      const body=route.request().postDataJSON();
      const row=body.scores[0];
      const exam=row.exam_score!=null || row.raw_exam_score!=null || row.has_exam_score;
      json={entry:{...body,...row,id:'entry-test',student_id:learner.id,has_exam_score:Boolean(exam),
        status:exam?'Pending Approval':'Class Score Recorded',class_score_converted:32,
        exam_score_converted:exam?48:null,total_score:exam?80:null}};
      delete json.entry.scores;
    }
    if (path === '/academic/catalog/classes') json=['Basic 1'];
    if (path === '/academic/assessment-reports') json={reports:[{
      student_name:learner.full_name,student_id:learner.id,student_code:learner.student_id_code,
      class_level:'Basic 1',sub_class:'Basic 1A',attendance_percentage:90,
      rows:[{subject:'English',class_score:30,exam_score:42,total:72,grade:3}],summary:{total_score:72}
    }]};
    if (path === '/sims/score-sheets') json=scores;
    if (path === '/sims/score-sheets/score-0') json=scores[0];
    if (path === '/sims/test-results/score-0/publish') {
      published++;
      scores[0].status='Approved';
      json={status:'PUBLISHED',score_sheet_id:'score-0'};
    }
    return route.fulfill({json});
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
  const nav = page.locator('.hoa nav button');
  const home = page.locator('.hoa .grid');
  await home.getByText('Mathematics').waitFor();
  assert.equal(await nav.count(),3);
  assert.equal(await page.locator('.portal__sidebar,.topbar').count(),0);
  await page.evaluate(() => ['Payroll Management','Dashboard'].forEach(nav=>window.dispatchEvent(
    new CustomEvent('says_navigate',{detail:{portal:'admin',nav,isCreatingApp:true}}))));
  await page.locator('h1').getByText('Academics',{exact:true}).waitFor();
  if(process.env.SNAP_DIR) await page.screenshot({path:process.env.SNAP_DIR+'/home.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.SNAP_DIR) await page.screenshot({path:process.env.SNAP_DIR+'/mobile.png',fullPage:true});
  await page.setViewportSize({width:1400,height:950});
  const search=page.getByLabel('Search subjects or classes');
  await search.fill('english');
  assert.equal(await home.locator('tbody tr').count(),1);
  await home.getByRole('button',{name:'Open'}).click();
  await page.getByRole('dialog').getByText('Test Learner').waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
  await search.fill('');
  assert.deepEqual(rosterRequests,[]);
  const classes = page.getByLabel('Filter score sheets by class');
  const slow = page.waitForRequest(req=>req.url().includes('class_level=Basic+2'));
  await classes.selectOption('Basic 2');
  await slow;
  await classes.selectOption('Basic 1');
  await home.getByText('Basic 1 · 1 student',{exact:true}).waitFor();
  releaseSlow();
  await page.evaluate(()=>window.testStore.refreshBackendData());
  assert.deepEqual(rosterRequests,['Basic 2','Basic 1']);
  assert.deepEqual(await page.evaluate(()=>window.testStore.onboardedStudents.map(s=>s.fullName)),['Test Learner']);
  await classes.selectOption('Basic 3');
  await home.getByRole('button',{name:'Retry'}).click();
  await home.getByText('Basic 3 · 0 students',{exact:true}).waitFor();
  await classes.selectOption('');
  await home.getByText('Enter scores').click();
  const entry=page.getByRole('dialog');
  await entry.getByLabel('Class',{exact:true}).selectOption('Basic 2');
  await entry.getByLabel("Student's Name",{exact:true}).waitFor();
  await entry.getByLabel('Class',{exact:true}).selectOption('Basic 1');
  await entry.getByLabel("Student's Name",{exact:true}).waitFor();
  await entry.getByRole('button',{name:/Close/}).first().click();
  await home.getByText('Refresh class').click();
  await home.getByText('Basic 1 · 1 student',{exact:true}).waitFor();
  for(const button of [home.getByText('Enter scores'),...await home.locator('.link').all()]){
    await button.click();
    const dialog=page.getByRole('dialog');
    await dialog.locator('select').first().waitFor();
    if ((await button.innerText()).includes('terminal report')) {
      await dialog.getByLabel('Class level',{exact:true}).selectOption('Basic 1');
      if ((await button.innerText()).includes('Individual')) await dialog.getByLabel('Student',{exact:true}).selectOption(learner.id);
      await dialog.getByText('Preview report',{exact:true}).click();
      await dialog.getByRole('button',{name:'Print / Save PDF'}).click();
    }
    await dialog.getByRole('button',{name:/Close/}).first().click();
  }
  await nav.nth(1).click();
  if(process.env.SNAP_DIR) await page.screenshot({path:process.env.SNAP_DIR+'/settings.png',fullPage:true});
  await page.getByLabel('Class weight').fill('40');
  await page.getByLabel('Exam weight').fill('60');
  await page.getByText('Grading bands').click();
  assert.equal(await page.getByLabel('Band 1 min').count(),1);
  await page.getByText('Save changes').click();
  await page.getByText(/Academic Settings Synchronized/).waitFor();
  assert.equal(settings.classTestWeight,40);
  await nav.first().click();
  await home.locator('tr').filter({hasText:'Mathematics'}).getByText('Review',{exact:true}).click();
  await page.getByText('Show all scores').waitFor();
  if(process.env.SNAP_DIR) await page.screenshot({path:process.env.SNAP_DIR+'/results.png',fullPage:true});
  const approve=page.getByRole('button',{name:/Approve Result/});
  assert.equal(await approve.count(),1);
  await page.getByText('Show all scores').click();
  assert.equal(await approve.count(),2);
  await page.locator('tr').filter({hasText:'Mathematics'}).getByRole('button',{name:/Approve Result/}).click();
  await page.getByText(/APPROVED by Head of Academics/).waitFor();
  assert.equal(published,1);
  await nav.first().click();
  await home.getByText('Review results').click();
  await page.getByText('Export Filtered Results (CSV)').waitFor();
  const transcriptClass = page.getByLabel('Transcript class',{exact:true});
  await transcriptClass.selectOption('');
  assert.ok(await page.getByText('Print Class Results Sheet').isDisabled());
  assert.ok(await page.getByText('Export Filtered Results (CSV)').isDisabled());
  await transcriptClass.selectOption('Basic 2');
  await page.locator('tr').filter({hasText:'Other Learner'}).getByText('View Transcript PDF').waitFor();
  await transcriptClass.selectOption('Basic 1');
  await page.locator('tr').filter({hasText:'Test Learner'}).getByText('View Transcript PDF').waitFor();
  assert.equal(await page.getByText('Other Learner').count(),0);
  const periods=page.locator('select').filter({hasText:'All periods'});
  for (const term of ['Term 1','Term 2']) {
    await periods.selectOption(term+' · 2026/2027');
    const file=page.waitForEvent('download');
    await page.getByText('Export Filtered Results (CSV)').click();
    const csv=await (await import('node:fs/promises')).readFile(await (await file).path(),'utf8');
    assert.match(csv,term==='Term 1'?/71(\.0+)?%/:/73(\.0+)?%/);
  }
  await page.getByText('Print Class Results Sheet').click();
  await page.getByText('View Transcript PDF').click();
  const transcript=page.getByRole('dialog');
  assert.match(await transcript.innerText(),/Term 2 · 2026\/2027/i);
  await transcript.getByText('Print / Save PDF').click();
  assert.equal(await page.evaluate(()=>window.printCount),4);
  await page.emulateMedia({media:'print'});
  assert.equal(await page.locator('.hoa-shell').isVisible(),false);
  assert.ok(await page.locator('.official-transcript-printable').isVisible());
  await page.emulateMedia({media:'screen'});
  await transcript.getByRole('button',{name:/Close/}).click();
  await nav.first().click();
  await home.getByText('Enter scores').click();
  const form=page.getByRole('dialog');
  await form.getByLabel("Student's Name",{exact:true}).selectOption(learner.id);
  await form.getByLabel('Subject title',{exact:true}).selectOption('Music');
  for (const label of ['Arrival test','Class test 1','Class test 2','Class test 3']) await form.getByLabel(label,{exact:true}).fill('80');
  await form.getByText('Save class scores',{exact:true}).click();
  await form.getByText(/Class scores saved to the database/).waitFor();
  await form.getByLabel('Exam score',{exact:true}).fill('80');
  await form.getByText('Submit exam for approval').click();
  await form.getByText(/Exam score saved to the database/).waitFor();
  await form.getByRole('button',{name:/View Test Roll/}).click();
  await form.getByText(/Saved test roll/).waitFor();
  await form.getByRole('button',{name:/Hide Test Roll/}).click();
  await form.getByRole('button',{name:/Close/}).first().click();
  assert.equal(requests.filter(path=>path==='/sims/score-sheets/entry').length,2);
  assert.equal(await page.evaluate(() => localStorage.getItem('says_admin_active_nav')), 'Payroll Management');
  assert.ok(requests.includes('/results'));
  assert.doesNotMatch(requests.join(' '), /finance|payroll|users|staff|payment-vouchers|applications|fees|security-alerts/);
  assert.ok(rosterRequests.every(Boolean));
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
