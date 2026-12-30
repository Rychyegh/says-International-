// Isolated accounts and intercepted requests. No school API connection.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE});
const page=await browser.newPage();
const today=new Date().toISOString().slice(0,10);
const base=process.env.TEST_BASE_URL || 'http://127.0.0.1:5184';
const settings={academicYear:'2026/2027',academicTerm:'Term 1'};
const head={id:randomUUID(),role:'head_admin'};
const sub={id:randomUUID(),role:'sub_admin',full_name:'Synthetic Assistant',is_class_teacher:true,phone:'0241234567',
  email:'assistant@example.test',is_active:true,billing_all_classes:false,billing_class_supported:true};
const students=['A','A','B'].map((letter,i)=>({id:randomUUID(),full_name:'Learner '+i,student_id_code:'TEST-'+i,
  class_level:'Basic 1',class_section:'Basic 1'+letter,status:'Active'}));
const rates={baseBill:[{id:'T',details:'Tuition',amount:321,account_code:'INC'}],optionalBills:[{id:'bus',details:'Bus',amount:50}]};
let snapshot={...settings,version:1,feeSchedule:{'Basic 1':rates},stationerySchedule:[{classLevel:'Basic 1',amount:2}]};
const errors=[],fees=[],writes=[],checks=[],alerts=[];
let ready=true, failList=false, retryKey;
page.setDefaultTimeout(8000);
page.on('pageerror',e=>errors.push(e.stack));
page.on('dialog',d=>{alerts.push(d.message());return d.accept();});
await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.split('/api/v1').pop();
  if (url.origin!==base) return route.abort();
  if (!url.pathname.startsWith('/api/')) return route.continue();
  const write=req.method()==='PUT';
  let json=[],status=200;
  if(path==='/academic/settings')json=settings;
  if(path==='/students')json=students;
  if(path==='/academic/catalog/classes')json=[{name:'Basic 1',id:'b'},{name:'Basic 2',is_active:false}];
  if(path==='/academic/catalog/subclasses')json=['A','B'].map(name=>({name,class_id:'b',full_name:'Basic 1'+name}));
  if(path==='/users')json=[sub];
  if(path==='/users/me')json=sub;
  if(path==='/users/'+sub.id){
    if(write){writes.push(req.postDataJSON());Object.assign(sub,req.postDataJSON());sub.billing_all_classes=sub.main_class==="@billing:creche-basic9:v1";}
    json={user:sub};
  }
  if(path==='/finance/accounting/accounts')json={items:[{code:'INC',type:'income',status:'active'}]};
  if(path==='/finance/fee-templates'){
    if(write){
      const {expectedVersion,...data}=req.postDataJSON();
      assert.equal(expectedVersion,snapshot.version);
      assert.deepEqual(data.stationerySchedule,snapshot.stationerySchedule);
      assert.deepEqual(data.feeSchedule['Basic 1'],rates);
      snapshot={...data,version:expectedVersion+1};
    }
    json=snapshot;
  }
  if(path==='/finance/bills/readiness'){
    const q=Object.fromEntries(url.searchParams);
    checks.push(q);
    json={...q,ready,schedule_key:snapshot.feeSchedule[q.class_section]?q.class_section:q.class_level,
      schedule_version:snapshot.version,compulsory_count:1,detail:'Invalid income mapping'};
  }
  if(write && path==='/finance/fees/'+fees[0]?.id+'/items'){
    const body=req.postDataJSON();
    assert.ok(req.headers()['idempotency-key']);
    assert.equal(body.expected_version,1);
    assert.equal(body.items[1].catalog_item_id,'trip');
    assert.equal(body.items[2].catalog_item_id,'lab');
    if (!retryKey) {retryKey=req.headers()['idempotency-key'];return route.fulfill({status:500,json:{detail:'Interrupted'}});}
    assert.equal(req.headers()['idempotency-key'],retryKey);
    assert.equal(body.reason,'Correct tuition');
    assert.deepEqual(body.items.map(i=>i.amount),[300,65,12]);
    Object.assign(fees[0],{items_breakdown:body.items,billed_amount:377,balance:327,version:2});
    json={invoice:fees[0]};
  }
  if(path==='/finance/fees'){
    const filtered=url.searchParams.has('academic_year');
    if(filtered && failList) return route.fulfill({status:403,json:{detail:'Scope revoked'}});
    const visible=fees.filter(f=>sub.billing_all_classes || sub.main_class===f.class_level || (f.class_section && f.class_section===sub.main_class));
    json={studentFees:filtered ? visible.filter(f=>f.academic_year===url.searchParams.get('academic_year') && f.term===url.searchParams.get('term')) : visible};
  }
  if(path==='/finance/bills/student' && req.method()==='POST'){
    const bill=req.postDataJSON();
    assert.equal(bill.due_date,today);
    assert.equal(bill.class_level,'Basic 1');
    assert.equal(bill.class_section,'Basic 1A');
    assert.ok(req.headers()['idempotency-key']);
    assert.equal(bill.items_breakdown.length,fees.length ? 1 : 2);
    assert.equal(bill.items_breakdown[0].account_code,'INC');
    assert.equal(bill.items_breakdown[0].catalog_item_id,'T');
    if (!fees.length) {
      assert.deepEqual(bill.optional_services,[{service_id:'bus',name:'Bus',amount:50,selected:true}]);
      assert.deepEqual(bill.items_breakdown[1],{service_id:'bus',catalog_item_id:'bus',details:'Bus',amount:50,selected:true,is_optional:true});
      assert.equal(bill.tuition_fee,321);
      assert.equal(bill.total_payable,371);
    } else assert.deepEqual(bill.optional_services,[]);
    assert.ok(checks.some(q=>q.student_id===bill.student_id));
    status=201;
    json={id:randomUUID(),invoice_id:randomUUID(),total_billed:bill.total_payable};
    fees.push({...bill,id:json.invoice_id,billed_amount:bill.total_payable,paid_amount:50,balance:bill.total_payable-50,version:1});
  }
  await route.fulfill({json,status});
});
const button=name=>page.getByRole('button',{name,exact:true});
async function open({role,id},nav='Official Fee Schedule'){
  await page.goto(base+'/tests/store-harness.html?view=score-admin');
  await page.evaluate(({role,id,nav})=>{
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('says_admin_active_nav',nav);
    window.mountStore(role,true,id);
  },{role,id,nav});
  await page.waitForFunction(()=>window.testStore?.lastSyncedAt);
}
try {
  await open(sub);
  await page.getByText(/Your billing class has not been assigned/).waitFor();
  assert.equal(await button(/Bulk Post to Class/).count(),0);
  await open(head,'User Access Control (UAC)');
  await page.getByTitle('Edit Role & Details').first().click();
  const choice=page.getByLabel('Assigned Billing Class');
  await choice.selectOption('Basic 1A');
  assert.equal(await choice.locator('option').count(),5);
  await button('Save billing class').click();
  await page.getByText('Confirmed billing class · Basic 1A').waitFor();
  assert.deepEqual(writes,[{main_class:'Basic 1A'}]);
  await button('Save Changes').click();
  await choice.waitFor({state:'hidden'});
  assert.equal(writes.length,2);
  assert.ok(!('main_class' in writes[1]));
  await open(head,'User Access Control (UAC)');
  await page.getByTitle('Edit Role & Details').first().click();
  await page.getByText('Current assignment · Basic 1A').waitFor();
  assert.equal(await choice.inputValue(),'Basic 1A');
  ready=false;
  await open(sub);
  await page.getByText('Invalid income mapping').waitFor();
  const bulk=button(/Bulk Post to Class/);
  assert.ok(await bulk.isDisabled());
  assert.equal(await button('Basic 1B').count(),0);
  // Simulate an out-of-scope invoice in a stale client cache.
  fees.push({id:randomUUID(),student_id:students[2].id,student_name:'Learner 2',
    class_level:'Basic 1',class_section:'Basic 1B',prepared_by_id:head.id,billed_amount:120});
  await button('Edit saved bills').click();
  const manager = page.locator('.bill-manager');
  await manager.getByRole('button',{name:'Refresh',exact:true}).click();
  await manager.getByText(/No saved bills are available to this account/).waitFor();
  assert.equal(await manager.locator('tbody tr').count(),0);
  await button('Close bill manager').click();
  fees.pop();
  assert.equal(await button('Save billing class').count(),0);
  await open(head,'User Access Control (UAC)');
  await page.getByTitle('Edit Role & Details').first().click();
  await choice.selectOption('All classes (Creche through Basic 9)');
  await button('Save billing class').click();
  await page.getByText(/Confirmed billing class · All classes/).waitFor();
  assert.equal(sub.main_class,'@billing:creche-basic9:v1');
  await open(head,'User Access Control (UAC)');
  await page.getByText(/Billing class · All classes/).waitFor();
  assert.ok(!(await page.locator('body').innerText()).includes(sub.main_class));
  await open(sub);
  await page.getByText(/Assigned billing class · All classes/).waitFor();
  const historical={invoice_id:randomUUID(),id:randomUUID(),student_id:randomUUID(),student_name:'EXAMPLE LEARNER',
    student_code:'HIST-123',class_level:'Kindergarten 1',class_section:null,academic_year:'2026/2027',term:'Term 1',
    created_by_id:head.id,version:3,billed_amount:800,paid_amount:500,balance:300,
    items_breakdown:Array.from({length:8},(_,i)=>({id:randomUUID(),details:'Charge '+i,amount:100,is_optional:i===7,account_id:randomUUID()}))};
  fees.push(historical,
    {...historical,student_id:randomUUID(),student_code:randomUUID(),invoice_id:randomUUID(),student_name:'Other unpaid',paid_amount:0,balance:800,created_by_id:randomUUID()},
    {...historical,student_id:randomUUID(),student_code:randomUUID(),invoice_id:randomUUID(),student_name:'Other paid',paid_amount:800,balance:0,created_by_id:null});
  sub.billing_all_classes=false;
  sub.main_class='Kindergarten 1';
  await button('Edit saved bills').click();
  await manager.getByText(/Historical bill/).first().waitFor();
  assert.equal(await manager.locator('tbody tr').count(),3);
  sub.billing_all_classes=true;
  sub.main_class='@billing:creche-basic9:v1';
  await manager.getByRole('button',{name:'Refresh',exact:true}).click();
  await manager.getByText(/Historical bill/).first().waitFor();
  await manager.getByLabel('Filter class').selectOption('Kindergarten 1');
  assert.equal(await manager.getByLabel('Filter section').inputValue(),'');
  for(const q of ['EXAMPLE LEARNER','  learner   Example ','exam','hist-123']){
    await manager.getByLabel('Find student or bill').fill(q);
    assert.equal(await manager.locator('tbody tr').count(),1);
  }
  await button('Edit bill for EXAMPLE LEARNER').click();
  assert.equal(await manager.locator('.be-line').count(),8);
  assert.match(await manager.locator('.be-totals').last().innerText(),/800\.00[\s\S]*500\.00[\s\S]*300\.00/);
  await button('Back to saved bills').click();
  failList=true;
  await manager.getByRole('button',{name:'Refresh',exact:true}).click();
  await manager.getByText(/Billing access denied/).waitFor();
  assert.equal(await manager.locator('.bm-empty').count(),0);
  failList=false;
  await button('Close bill manager').click();
  fees.splice(0);
  await button('Basic 1B').click();
  await button('Basic 1A').click();
  ready=true;
  await button('Refresh billing setup').click();
  const verified=page.getByText('Saved compulsory rates verified.');
  await verified.waitFor();
  assert.equal(await page.getByLabel('Bill due date').inputValue(),today);
  await button(/Single Student Bill/).click();
  await page.locator('select').filter({hasText:'Choose Student to Bill'}).selectOption({index:1});
  const details=page.getByRole('region',{name:'Student posting details'});
  const post=button(/Post Single Bill to Ledger/);
  assert.equal(await details.getByLabel('Bill due date').inputValue(),today);
  await details.getByText('Ready to post compulsory fees.').waitFor();
  const bus=page.getByLabel('Include Bus');
  await bus.check();
  await bus.uncheck();
  await bus.check();
  const learners=page.locator('select').filter({hasText:'Choose Student to Bill'});
  await learners.selectOption({index:2});
  assert.equal(await bus.isChecked(),false);
  await learners.selectOption({index:1});
  assert.equal(await bus.isChecked(),true);
  await details.getByText('Ready to post selected fees.').waitFor();
  await post.click();
  await button('Done / Dismiss').click();
  await button(/Edit saved bill$/i).waitFor();
  assert.equal(fees.length,1);
  assert.equal(fees[0].billed_amount,371);
  await button(/Entire Class Bill/).first().click();
  await button('Open Rates & Schedule').click();
  await button('Save class rates to database').click();
  await page.getByText(/Saved and verified in the database/).waitFor();
  assert.equal(snapshot.version,2);
  assert.deepEqual(snapshot.feeSchedule['Basic 1A'],rates);
  snapshot.feeSchedule['Basic 1A']={...rates,baseBill:[{...rates.baseBill[0],amount:444}]};
  snapshot.version++;
  await button('Refresh billing setup').click();
  await verified.waitFor();
  await bulk.click();
  await button('Done / Dismiss').click();
  assert.equal(fees[1].billed_amount,444);
  await bulk.click();
  await page.getByText(/2 already billed/).first().waitFor();
  assert.deepEqual(fees.map(f=>f.student_id).sort(),students.slice(0,2).map(s=>s.id).sort());
  // Existing invoice prepared by a different authorized user.
  fees[0].prepared_by_id = head.id;
  await button('Edit saved bills').click();
  await manager.getByRole('button',{name:'Refresh',exact:true}).click();
  await button(/Edit bill for/).first().click();
  await button('Remove Bus').click();
  await button('Add optional fee').click();
  const optional=page.getByLabel('Select optional fee');
  await optional.waitFor();
  assert.equal(await optional.locator('option').count(),2);
  await button('Cancel').click();
  const section=snapshot.feeSchedule['Basic 1A'];
  section.optionalBills=[{id:'trip',details:'New trip',amount:65,enabled:false}];
  section.baseBill.push({id:'lab',details:'New lab',amount:12});
  snapshot.version++;
  await button('Add optional fee').click();
  await optional.waitFor();
  assert.equal(await optional.locator('option').count(),2);
  assert.match(await optional.innerText(),/New trip/);
  await optional.selectOption('0');
  assert.equal(await page.getByLabel('Item 2 amount').inputValue(),'65');
  await button('Add optional fee').click();
  await page.getByText(/No more saved optional fees/).waitFor();
  await button('Add compulsory fee').click();
  const compulsory=page.getByLabel('Select compulsory fee');
  await compulsory.waitFor();
  assert.equal(await compulsory.locator('option').count(),2);
  assert.match(await compulsory.innerText(),/New lab/);
  await compulsory.selectOption('0');
  assert.equal(await page.getByLabel('Item 3 amount').inputValue(),'12');
  await page.getByLabel('Item 1 amount').fill('300');
  assert.ok(await button('Save bill changes').isDisabled());
  await page.getByPlaceholder(/Reason for changes/).fill('Correct tuition');
  await button('Save bill changes').click();
  await page.getByText(/saved version is unchanged/).waitFor();
  assert.equal(await page.getByLabel('Item 1 amount').inputValue(),'300');
  await button('Save bill changes').click();
  await page.getByText(/Bill saved. The latest/).waitFor();
  assert.equal(fees[0].version,2);
  assert.equal(fees.length,2);
  await button('Close bill manager').click();
  await page.waitForFunction(()=>window.testStore.studentFees.some(f=>f.version===2 && f.balance===327 && f.paidAmount===50));
  await button(/Single Student Bill/).click();
  await learners.selectOption({index:1});
  const revised = page.locator('.saved-bill-statement').filter({hasText:'New trip'});
  await revised.first().waitFor();
  assert.match(await revised.first().innerText(),/AMOUNT DUE:.*327\.00/);
  await button(/Print Whole Class Bills/).first().click();
  const classCopy = page.locator('.class-bill-page .saved-bill-statement').filter({hasText:'New trip'});
  await classCopy.first().waitFor();
  assert.match(await classCopy.first().innerText(),/AMOUNT DUE:.*327\.00/);
  await open(sub);
  await button('Edit saved bills').click();
  await button(/Edit bill for/).first().click();
  assert.equal(await page.getByLabel('Item 1 amount').inputValue(),'300');
  assert.equal(await page.getByLabel('Item 2 amount').inputValue(),'65');
  assert.equal(await page.getByLabel('Item 3 amount').inputValue(),'12');
  assert.equal(fees[0].prepared_by_id,head.id);
  assert.match(await page.locator('.be-totals').last().innerText(),/377\.00[\s\S]*50\.00[\s\S]*327\.00/);
  assert.deepEqual(errors,[]);
  console.log('PASS assignment, session reload, readiness, shared rates, section save, individual and bulk posting, duplicate prevention');
} catch(e){
  console.error(alerts,errors,(await page.locator('body').innerText()).slice(-2200));throw e;
} finally {await browser.close();}
