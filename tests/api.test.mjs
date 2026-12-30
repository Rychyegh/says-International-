import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { api, request, getAuthToken, setAuthToken, setAuthUser, hasLiveDatabaseSession } from '../src/services/api.js';
function storage(){ const items=new Map(); return {getItem:k=>items.get(k)||null,setItem:(k,v)=>items.set(k,String(v)),removeItem:k=>items.delete(k)}; }
beforeEach(()=>{globalThis.localStorage=storage();globalThis.sessionStorage=storage();globalThis.window=new EventTarget();setAuthToken("synthetic");});
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
// Build the same API module with Vite's compile-time flag explicitly enabled.
// No project env file is changed and every HTTP request remains mocked.
let enabledApiPromise;
function paymentApiEnabled() {
  return enabledApiPromise ||= build({
    entryPoints:['src/services/api.js'],bundle:true,write:false,format:'esm',platform:'node',
    define:{'import.meta.env':JSON.stringify({VITE_ENABLE_PAYMENT_ALLOCATIONS:'true'})},
  }).then(result=>import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).then(module=>module.api);
}
test('unreadable network responses preserve uncertainty and never replay a payment', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new TypeError('Load failed'); };
  await assert.rejects(request('/finance/vouchers/test/items/test/disburse', {
    method: 'POST', headers: { 'Idempotency-Key': 'original-key' }, body: '{}',
  }), error => error.code === 'NETWORK_RESPONSE_UNAVAILABLE' && /outcome is unknown/.test(error.message));
  assert.equal(calls, 1);
});
test('session checks send opaque bearer tokens and still reject server-denied sessions', async () => {
  setAuthToken(null);
  assert.equal(hasLiveDatabaseSession(), false);
  setAuthToken('   ');
  assert.equal(hasLiveDatabaseSession(), false);
  setAuthToken('opaque-server-token');
  assert.equal(hasLiveDatabaseSession(), true);
  globalThis.fetch = async (url, options) => {
    assert.ok(url.endsWith('/auth/me'));
    assert.equal(options.headers.Authorization, 'Bearer opaque-server-token');
    return json({ user: { id: 'sub-admin', role: 'sub_admin' }, requiresSecondFactor: false });
  };
  assert.equal((await api.getVerifiedSession()).user.role, 'sub_admin');
  globalThis.fetch = async () => json({ detail: 'Session expired' }, 401);
  await assert.rejects(api.getVerifiedSession(), error => error.status === 401);
  setAuthToken(null);
  assert.equal(hasLiveDatabaseSession(), false);
});
test('sends authenticated JSON to the configured database API',async()=>{
  setAuthToken('opaque-token');let called;
  globalThis.fetch=async(url,opts)=>{called={url,opts};return json({ok:true});};
  await request('/test',{method:'POST',body:'{}'});
  assert.equal(called.opts.headers.Authorization,'Bearer opaque-token');assert.ok(called.url.endsWith('/api/v1/test'));
});
test('HTTP failures and success false never become success',async()=>{
  for(const response of [()=>json({detail:'Rejected'},403),()=>json({success:false,message:'Not committed'})]){
    globalThis.fetch=async()=>response();await assert.rejects(request('/test'));
  }
});
test('HTML and empty successful responses do not confirm database writes',async()=>{
  for(const text of ['<html>Proxy page</html>','']){globalThis.fetch=async()=>new Response(text);await assert.rejects(request('/test'));}
});
test('financial HTTP 500 is never replayed on a legacy route',async()=>{
  let calls=0;globalThis.fetch=async()=>{calls++;return json({detail:'Failed'},500);};
  await assert.rejects(api.approvePaymentVoucher('id',{}));assert.equal(calls,1);
});
test('voucher status update no longer recursively calls itself',async()=>{
  let calls=0;globalThis.fetch=async()=>{calls++;return json({id:'v',status:'REJECTED'});};
  await api.updatePaymentVoucherStatus('v',{status:'REJECTED'});assert.equal(calls,1);
});
test('voucher disbursement requests carry the original idempotency key',async()=>{
  const seen=[];globalThis.fetch=async(url,options)=>{seen.push(options.headers['Idempotency-Key']);return json({id:'ok'});};
  await api.disbursePaymentVoucher('voucher',{idempotencyKey:'pv-key'});
  assert.deepEqual(seen,['pv-key']);
});
test('disabled fee allocation payments never reach the backend',async()=>{
  let calls=0;globalThis.fetch=async()=>{calls++;return json({id:'must-not-save'});};
  for(const allocations of [undefined,[{accountName:'Tuition',accountCode:'10012',amount:10}]]) {
    await assert.rejects(api.recordFeePayment('invoice',{paidAmount:10,allocations,idempotencyKey:'fee-key'}),/disabled pending deployed backend verification/);
  }
  assert.equal(calls,0);
});
test('SMS uses only the backend and preserves the requested message',async()=>{
  let called;globalThis.fetch=async(url,options)=>{called={url,body:JSON.parse(options.body)};return json({id:'sms-1',status:'queued'});};
  const result=await api.sendSms({recipientPhone:'0241112222',messageText:'Exact text'});
  assert.equal(result.status,'queued');assert.ok(called.url.endsWith('/attendance/send-sms'));
  assert.equal(called.body.messageText,'Exact text');assert.equal(called.body.recipientPhone,'233241112222');
});
test('SMS failure is never replaced by attendance scan or fabricated queue',async()=>{
  let count=0;globalThis.fetch=async()=>{count++;return json({detail:'SMS down'},503);};
  await assert.rejects(api.sendSms({recipientPhone:'0241112222',messageText:'Hello'}));assert.equal(count,1);
  globalThis.fetch=async()=>json({success:true});await assert.rejects(api.sendSms({recipientPhone:'0241112222',messageText:'Hello'}));
});
test('SMS balance errors remain errors',async()=>{
  globalThis.fetch=async()=>json({detail:'Unavailable'},503);await assert.rejects(api.getSmsBalance());
});
test('score payload retains student identity and write kind',async()=>{
  let sent;globalThis.fetch=async(url,options)=>{sent=JSON.parse(options.body);return json({id:'score'});};
  await api.saveScoreSheet({studentId:'s2',subject:'Math',term:'Term 1',year:'2026/2027',submitKind:'class',entryKey:'key',arrivalTest:40,test1:40,test2:40,test3:40});
  assert.equal(sent.scores[0].student_id,'s2');assert.equal(sent.submit_kind,'class');assert.equal(sent.entry_key,'key');assert.equal(sent.scores[0].exam_score,null);
});

test('application retries retain an idempotency key and concurrent creates share one request',async()=>{
  let calls=[];
  globalThis.fetch=async(url,opts)=>{calls.push(opts.headers['Idempotency-Key']);await new Promise(r=>setTimeout(r,20));return json({id:'application-id'});};
  const body={learner_name:'Same Name',form_data:{dob:'2016-01-01'}};
  await Promise.all([api.submitApplication(body),api.submitApplication(body)]);
  assert.equal(calls.length,1);
  await api.submitApplication(body);
  assert.equal(calls.length,1, 'a repeated confirmed submission reuses the saved response');
});
test('login does not publish a provisional session',async()=>{
  setAuthToken(null);
  globalThis.fetch=async()=>json({token:'eyJ-test-token',user:{id:'admin-id',role:'admin'}});
  await api.login({email:'admin@test.com',password:'test',portal:'admin'});
  assert.equal(localStorage.getItem('auth_token'),null);
  assert.equal(localStorage.getItem('auth_user'),null);
  assert.equal(sessionStorage.getItem('auth_token'),null);
});
test('assessment writes require raw POST with a kind, key and all tests',async()=>{
 let calls=[];
 globalThis.fetch=async(url,options)=>{calls.push({url,options});return json(url.includes('?')?{scores:[{id:'score',student_id:'student',raw_class_score:80,raw_exam_score:60,has_exam_score:true}]}:{scores:[{id:'score'}]});};
 const entry={studentId:'student',arrivalTest:80,test1:80,test2:80,test3:80,examScore:60,teacherNote:'Practice',entryKey:'stable',submitKind:'exam'};
 for (const patch of [{submitKind:undefined},{entryKey:''},{test1:null},{examScore:null}])
   await assert.rejects(api.saveScoreSheet({...entry,...patch}));
 assert.equal(calls.length,0);
 await api.saveScoreSheet(entry);
 assert.ok(calls[0].url.endsWith('/sims/score-sheets/entry'));
 const body=JSON.parse(calls[0].options.body);
 assert.equal(body.score_format,'raw');
 assert.equal(body.submit_kind,'exam');
 assert.equal(body.scores[0].class_score,80);
 assert.equal(body.scores[0].teacher_note,'Practice');
 assert.equal(body.class_test_max,undefined);
 const rows=await api.getScoreSheetEntries({term:'Term 1'});assert.equal(rows[0].id,'score');
 await api.publishScoreSheet('score');assert.ok(calls[2].url.endsWith('/sims/test-results/score/publish'));
});
test('corrections require invoice identity and cancellation uses a separate endpoint',async()=>{
 let calls=[];globalThis.fetch=async(url,options)=>{calls.push({url,options});return json({fee:{id:'invoice',balance:-20}});};
 await assert.rejects(api.adjustStudentBill({studentId:'student',amount:20}));assert.equal(calls.length,0);
 await api.adjustStudentBill({feeId:'invoice',adjustmentType:'CREDIT',amount:20,reason:'Approved discount'},'stable-key');
 assert.ok(calls[0].url.endsWith('/finance/fees/invoice/adjust'));assert.equal(calls[0].options.headers['Idempotency-Key'],'stable-key');
 await api.cancelStudentBill('invoice','Duplicate','cancel-key');assert.ok(calls[1].url.endsWith('/finance/fees/invoice/cancel'));
});
test('unfinished bulk billing makes no backend request',async()=>{
 let calls=0;globalThis.fetch=async()=>{calls++;return json({});};
 await assert.rejects(api.postClassBillsBatch({classLevel:'Basic 1'}),/approved fee structures/);assert.equal(calls,0);
});

test('failed admission retries keep one key and still reach the backend', async () => {
  const keys=[];let fail=true;
  globalThis.fetch=async(url,opts)=>{keys.push(opts.headers['Idempotency-Key']);return fail?json({detail:'Unavailable'},503):json({id:'saved-app'});};
  const body={learner_name:'Retry learner'};
  await assert.rejects(api.submitApplication(body));fail=false;
  assert.equal((await api.submitApplication(body)).id,'saved-app');
  assert.equal(keys.length,2);assert.equal(keys[0],keys[1]);
});
test('bill retries retain amount and key, and mismatched totals never post', async () => {
  const calls=[];let fail=true;
  globalThis.fetch=async(url,opts)=>{calls.push({body:JSON.parse(opts.body),key:opts.headers['Idempotency-Key']});return fail?json({detail:'Unavailable'},503):json({bill_id:'bill',total_payable:123.45});};
  const bill={studentId:'student-uuid',academicYear:'2026/2027',term:'Term 1',items:[{id:'saved-tuition',details:'Tuition',amount:100},{id:'saved-stationery',details:'Stationery',amount:23.45}],totalAmount:123.45,dueDate:'2027-01-01'};
  await assert.rejects(api.postStudentAcademicBill(bill));fail=false;await api.postStudentAcademicBill(bill);
  assert.equal(calls[0].key,calls[1].key);assert.equal(calls[1].body.total_payable,123.45);
  assert.equal(calls[1].body.tuition_fee+calls[1].body.stationery_fee,123.45);
  await assert.rejects(api.postStudentAcademicBill({...bill,totalAmount:150}),/total must equal/);assert.equal(calls.length,2);
  globalThis.fetch=async()=>json({bill_id:'wrong',total_billed:1800});
  await assert.rejects(api.postStudentAcademicBill(bill),/different bill amount/);
  globalThis.fetch=async()=>json({success:true});
  await assert.rejects(api.postStudentAcademicBill(bill),/did not confirm/);
});

test('single and class-loop bill posts retain every compulsory catalogue identity and amount', async () => {
  const learner={id:'11111111-1111-4111-8111-111111111111',level:'Basic 1',billingAcademicYear:'2026/2027',billingTerm:'Term 1'};
  const calls=[];
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith('/students')) return json([learner]);
    const body=JSON.parse(options.body);
    calls.push({body,key:options.headers['Idempotency-Key']});
    return json({bill_id:'saved-bill',total_billed:123.45});
  };
  const items=[{id:'tuition-catalog-id',details:'Tuition',amount:100,accountId:'income-uuid'},
    {catalog_item_id:'books-catalog-id',details:'Exercise books',amount:20.1,account_code:'4020'},
    {id:'levy-catalog-id',details:'Compulsory feeding levy',amount:3.35,is_optional:false}];
  const before=JSON.stringify(items);
  const request={studentId:learner.id,classLevel:'Basic 1A',academicYear:'2026/2027',term:'Term 1',
    items,totalAmount:123.45,dueDate:'2027-01-01'};
  await api.postStudentAcademicBill(request);
  const saved=await api.persistPostedAcademicBills({students:[learner],items,totalAmount:123.45,dueDate:'2027-01-01'});
  assert.equal(saved.posted,1);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].body.items_breakdown,calls[0].body.items_breakdown);
  assert.deepEqual(calls[0].body.items_breakdown,[
    {details:'Tuition',amount:100,is_optional:false,catalog_item_id:'tuition-catalog-id',account_id:'income-uuid'},
    {details:'Exercise books',amount:20.1,is_optional:false,catalog_item_id:'books-catalog-id',account_code:'4020'},
    {details:'Compulsory feeding levy',amount:3.35,is_optional:false,catalog_item_id:'levy-catalog-id'}]);
  assert.equal(calls[0].body.tuition_fee,103.35);
  assert.equal(calls[0].body.stationery_fee,20.1);
  assert.deepEqual(calls[0].body.optional_services,[]);
  assert.equal(JSON.stringify(items),before);
  const originalKey=calls[0].key;
  await api.postStudentAcademicBill(request);
  assert.equal(calls.at(-1).key,originalKey);
  await api.postStudentAcademicBill({...request,items:items.map((item,i)=>i?item:{...item,id:'different-saved-catalog-id'})});
  assert.notEqual(calls.at(-1).key,originalKey);
});

test('missing catalogue IDs and invalid amounts never submit; duplicate response never counts as a new bill',async()=>{
  let writes=0;
  globalThis.fetch=async(url,options)=>{
    if(!options?.method) return json([]);
    writes++;
    return json({detail:'Bill already exists; reconcile original invoice'},409);
  };
  const bill={studentId:'11111111-1111-4111-8111-111111111111',classLevel:'Basic 1',academicYear:'2026/2027',term:'Term 1',
    items:[{details:'Tuition',amount:100}],totalAmount:100,dueDate:'2027-01-01'};
  await assert.rejects(api.postStudentAcademicBill(bill),/saved catalogue ID/);
  assert.equal(writes,0);
  await assert.rejects(api.persistPostedAcademicBills({students:[{id:bill.studentId,level:'Basic 1',billingAcademicYear:'2026/2027',billingTerm:'Term 1'}],
    items:[{id:'saved',details:'Tuition',amount:NaN}],totalAmount:100}), /valid non-negative amount/);
  assert.equal(writes,0);
  const conflict=await api.persistPostedAcademicBills({students:[{id:bill.studentId,level:'Basic 1',billingAcademicYear:'2026/2027',billingTerm:'Term 1'}],
    items:[{id:'saved',details:'Tuition',amount:100}],totalAmount:100});
  assert.equal(conflict.posted,0);assert.equal(conflict.failed,1);assert.equal(writes,1);
});

test('admissions use the published multipart metadata contract', async () => {
  const payload={learner_name:'Multipart learner',form_data:{firstName:'Multipart'}};
  globalThis.fetch=async(url,opts)=>{
    assert.ok(opts.body instanceof FormData);
    assert.deepEqual(JSON.parse(opts.body.get('metadata')),payload);
    assert.equal(opts.headers['Content-Type'],undefined);
    return json({id:'saved-multipart'});
  };
  await api.submitApplication(payload);
});
test('proposed merge integration requires UUIDs, reviewed preview and visible backend errors', async () => {
 const canonicalStudentId='11111111-1111-4111-8111-111111111111', duplicateStudentIds=['22222222-2222-4222-8222-222222222222'];
 await assert.rejects(api.previewStudentMerge({canonicalStudentId:'Name',duplicateStudentIds}),/UUIDs/);
 await assert.rejects(api.commitStudentMerge({canonicalStudentId,duplicateStudentIds,reason:'Duplicate'}),/preview/);
 let calls=[];globalThis.fetch=async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body),key:opts.headers['Idempotency-Key']});return json({preview_token:'reviewed'});};
 await api.previewStudentMerge({canonicalStudentId,duplicateStudentIds});
 assert.ok(calls[0].url.endsWith('/students/merges/preview'));assert.equal(calls[0].body.canonical_student_id,canonicalStudentId);
 const merge={canonicalStudentId,duplicateStudentIds,previewToken:'reviewed',reason:'Confirmed duplicate'};
 await api.commitStudentMerge(merge);await api.commitStudentMerge(merge);assert.equal(calls[1].key,calls[2].key);
 globalThis.fetch=async()=>json({detail:'Not Found'},404);await assert.rejects(api.previewStudentMerge({canonicalStudentId,duplicateStudentIds}),/Not Found/);
});

test('provider persistence trims fields and keeps server errors visible', async () => {
 let payload;
 globalThis.fetch=async(url,opts)=>{payload=JSON.parse(opts.body);return json({id:'11111111-1111-4111-8111-111111111111',...payload});};
 const saved=await api.createServiceProvider({name:' Supplier ',telephone:' 123 ',email:'',address:''});
 assert.deepEqual(payload,{name:'Supplier',phone:'123',email:null,address:null});assert.equal(saved.name,'Supplier');
 globalThis.fetch=async()=>json({detail:'Not permitted'},403);await assert.rejects(api.createServiceProvider({name:'Forbidden supplier'}),/Not permitted/);
});
test('PV failure never drops lines or replays through a legacy endpoint', async () => {
 const calls=[];globalThis.fetch=async(url,opts)=>{calls.push({url,key:opts.headers['Idempotency-Key'],body:JSON.parse(opts.body)});return json({detail:'Database unavailable'},500);};
 const pv={provider:'Test vendor',providerId:'provider-uuid',description:'Supplies',qty:2,cost:25,amount:50,items:[{description:'Supplies',qty:2,costPerItem:25,totalAmount:50}]};
 await assert.rejects(api.createPaymentVoucher(pv));await assert.rejects(api.createPaymentVoucher(pv));
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.url.endsWith('/finance/vouchers')));assert.equal(calls[0].key,calls[1].key);assert.equal(calls[0].body.items.length,1);
});
test('whole voucher approval uses documented pre-audit then approve routes', async () => {
 const calls=[];globalThis.fetch=async(url,opts)=>{calls.push({url,body:opts.body&&JSON.parse(opts.body)});return json({id:'pv',status:url.endsWith('/approve')?'APPROVED':url.endsWith('/pre-audit')?'PRE_AUDITED':'DRAFT'});};
 const saved=await api.reviewPaymentVoucher('pv',{action:'Validated',remarks:'Checked',items:[{status:'Validated'}]});assert.equal(saved.status,'APPROVED');
 assert.ok(calls[1].url.endsWith('/pre-audit'));assert.deepEqual(calls[1].body,{decision:'approve',audit_notes:'Checked'});assert.ok(calls[2].url.endsWith('/approve'));
 await assert.rejects(api.reviewPaymentVoucher('pv',{action:'Partially Approved',items:[]}),/backend supports/);
});

test('enrollment uses a persisted random key and UUID application route',async()=>{
 setAuthUser({id:'retry-test-actor'});const keys=[];
 globalThis.fetch=async(url,opts)=>{assert.ok(url.endsWith('/admissions/applications/app-uuid/enroll'));keys.push(opts.headers['Idempotency-Key']);return json({detail:'Retry later'},503);};
 await assert.rejects(api.enrollApplication('app-uuid',{level:'Basic 7'}));
 await assert.rejects(api.enrollApplication('app-uuid',{level:'Basic 7'}));
 assert.match(keys[0],/^[0-9a-f-]{36}$/);assert.equal(keys[0],keys[1]);
 await assert.rejects(api.enrollApplication('app-uuid',{level:'Basic 8'}),/unresolved/);assert.equal(keys.length,2);
});
test('timetable draft and publication use revisioned endpoints without fallback', async () => {
  const workspace = { contract_version: 1, id: 'w1', revision: 3, entries: [], catalogs: { classes: [], teachers: [], subjects: [], rooms: [] } };
  const calls = [];
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return json({ ...workspace, published_revision: 3 }); };
  await api.saveTimetableDraft(workspace);
  await api.publishTimetable(workspace);
  assert.ok(calls[0].url.endsWith('/timetables/workspace'));
  assert.equal(calls[0].opts.method, 'PUT');
  assert.equal(JSON.parse(calls[0].opts.body).revision, 3);
  assert.equal(calls[1].opts.headers['Idempotency-Key'], 'timetable-w1-3');
  globalThis.fetch = async () => json({ ...workspace, published_revision: 2 });
  await assert.rejects(api.publishTimetable(workspace), /did not confirm/);
  let count = 0;
  globalThis.fetch = async () => { count++; return json({ detail: 'Revision conflict' }, 409); };
  await assert.rejects(api.saveTimetableDraft(workspace));
  assert.equal(count, 1);
});

test('provider transport retries persist random keys, with new keys only after confirmed completion', async () => {
 setAuthUser({id:'provider-retry-actor'});
 const keys=[];
 globalThis.fetch=async(url,options)=>{keys.push(options.headers['Idempotency-Key']);throw new TypeError('Connection lost');};
 await assert.rejects(api.createServiceProvider({name:'Provider Retry Test'}));
 // An independent module instance simulates losing all in-memory request state.
 const fresh=await import(`../src/services/api.js?retry-test=${Date.now()}`);
 globalThis.fetch=async(url,options)=>{keys.push(options.headers['Idempotency-Key']);return json({id:'11111111-1111-4111-8111-111111111111',name:'Provider Retry Test'});};
 await fresh.api.createServiceProvider({name:'Provider Retry Test'});
 await fresh.api.createServiceProvider({name:'Provider Retry Test'});
 assert.match(keys[0],/^[0-9a-f-]{36}$/);
 assert.equal(keys[0],keys[1]);
 assert.notEqual(keys[1],keys[2]);
});

test('voucher totals reject a one-cent difference and provider aliases must agree', async () => {
 const base={provider_id:'provider-uuid',quantity:2,unit_cost:10,amount:20};
 assert.equal(api.normalizePaymentVoucherPayload(base).payee_id,'provider-uuid');
 for(const amount of [19.99,20.01]) assert.throws(()=>api.normalizePaymentVoucherPayload({...base,amount}),/exactly match/);
 assert.throws(()=>api.normalizePaymentVoucherPayload({...base,payee_id:'different'}),/same saved provider/);
 const aggregate=api.normalizePaymentVoucherPayload({provider_id:'provider-uuid',amount:10,quantity:3});
 assert.equal(aggregate.quantity,1);assert.equal(aggregate.unit_cost,10);assert.equal(aggregate.amount,10);
});

test('verified PIN uses server role and replacement token; provisional responses never authorize',async()=>{
 setAuthToken('eyJ-primary');setAuthUser({id:'admin-user',role:'head_admin',requiresSecondFactor:true});
 globalThis.fetch=async(url,opts)=>{
  assert.ok(url.endsWith('/auth/verify-admin-pin'));assert.deepEqual(JSON.parse(opts.body),{pin:'2468'});
  assert.equal(opts.headers.Authorization,'Bearer eyJ-primary');
  return json({token:'eyJ-complete',requiresSecondFactor:false,user:{id:'admin-user',role:'sub_admin',portalRole:'admin'}});
 };
 const result=await api.verifyAdminPin('2468');assert.equal(result.role,'sub_admin');assert.equal(getAuthToken(),'eyJ-complete');
 globalThis.fetch=async()=>json({token:'eyJ-incomplete',requiresSecondFactor:true,user:{id:'admin-user',role:'head_admin'}});
 await assert.rejects(api.verifyAdminPin('2468'),/fully verified/);assert.equal(getAuthToken(),'eyJ-complete');
});
test('PIN enrollment sends account password and lockout retains Retry-After',async()=>{
 setAuthToken('eyJ-primary');
 globalThis.fetch=async(url,opts)=>{
  assert.ok(url.endsWith('/auth/admin-pin'));assert.deepEqual(JSON.parse(opts.body),{pin:'2468',password:'password-test'});
  return new Response(JSON.stringify({detail:'Locked'}),{status:429,headers:{'Content-Type':'application/json','Retry-After':'900'}});
 };
 try {await api.verifyAdminPin('2468','password-test');assert.fail('Expected lockout');}catch(error){assert.equal(error.status,429);assert.equal(error.retryAfter,'900');}
});

test('ambiguous successful provider response cannot retire its retry key',async()=>{
 setAuthUser({id:'ambiguous-actor'});const keys=[];
 globalThis.fetch=async(url,opts)=>{keys.push(opts.headers['Idempotency-Key']);return json({success:true});};
 await assert.rejects(api.createServiceProvider({name:'Unconfirmed'}),/did not confirm/);
 globalThis.fetch=async(url,opts)=>{keys.push(opts.headers['Idempotency-Key']);return json({id:'11111111-1111-4111-8111-111111111111',name:'Unconfirmed'});};
 await api.createServiceProvider({name:'Unconfirmed'});assert.equal(keys[0],keys[1]);
});

test('Accounts fee feed rejects malformed success instead of interpreting it as an empty ledger', async () => {
 globalThis.fetch=async()=>json({success:true});await assert.rejects(api.getFees(),/invalid fee list/);
 globalThis.fetch=async()=>json({data:{fees:[]}});assert.deepEqual(await api.getFees(),{data:{fees:[]}});
});

test('application page retains server count without changing legacy list reads', async () => {
  const records = [{ id: 'page-record' }];
  globalThis.fetch = async () => new Response(JSON.stringify(records), { headers: { 'X-Total-Count': '125' } });
  assert.deepEqual(await api.getApplicationsPage(), { data: records, total: 125 });
  assert.deepEqual(await api.getApplications(), records);
  for (const count of [null, '', 'unknown', '-1']) {
    globalThis.fetch = async () => new Response(JSON.stringify(records), { headers: count == null ? {} : { 'X-Total-Count': count } });
    assert.equal((await api.getApplicationsPage()).total, null);
  }
});

test('multi-provider vouchers preserve item payees and require a declared server contract', async () => {
 setAuthToken('opaque-token');setAuthUser({id:'head-provider-test',role:'head_admin'});
 const pv={description:'Two providers',quantity:1,unit_cost:75,amount:75,items:[
  {description:'Books',providerId:'provider-a',provider:'Books supplier',qty:1,costPerItem:25,totalAmount:25},
  {description:'Repairs',providerId:'provider-b',provider:'Repair supplier',qty:1,costPerItem:50,totalAmount:50},
 ]};
 let writes=0;
 globalThis.fetch=async()=>json({paths:{}});
 await assert.rejects(api.createPaymentVoucher(pv),/nothing was submitted/);
 const schema={paths:{'/api/v1/finance/vouchers':{post:{requestBody:{content:{'application/json':{schema:{$ref:'#/components/schemas/Create'}}}}}}},components:{schemas:{Create:{properties:{items:{type:'array',items:{$ref:'#/components/schemas/Item'}}}},Item:{properties:{payee_id:{type:'string'},payee_name:{type:'string'}}}}}};
 globalThis.fetch=async(url,opts)=>{
  if(url.endsWith('/openapi.json')) return json(schema);
  writes++;const body=JSON.parse(opts.body);
  assert.equal(body.payee_id,null);assert.equal(body.payee_name,'Multiple providers');
  assert.deepEqual(body.items.map(item=>item.payee_id),['provider-a','provider-b']);
  assert.deepEqual(body.items.map(item=>item.payee_name),['Books supplier','Repair supplier']);
  return json({id:'33333333-3333-4333-8333-333333333333',...body});
 };
 await api.createPaymentVoucher(pv);
 assert.equal(writes,1);
 const arraySchema=schema.components.schemas.Create.properties.items;
 schema.components.schemas.Create.properties.items={anyOf:[arraySchema,{type:'null'}]};
 await api.createPaymentVoucher(pv);
 assert.equal(writes,2, 'nullable item arrays permit a single voucher write with both payees');
 delete schema.components.schemas.Item.properties.payee_id;
 await assert.rejects(api.createPaymentVoucher(pv),/nothing was submitted/);
 assert.equal(writes,2, 'nullable arrays without item-level provider IDs must not write');
 globalThis.fetch=async(url)=>{
  assert.ok(url.endsWith('/openapi.json'), 'unavailable contracts must not trigger a write');
  return json({detail:'Unavailable'},503);
 };
 await assert.rejects(api.createPaymentVoucher(pv),/nothing was submitted/);
});

test('multi-item approval uses separate authorization with latest voucher version and no aggregate approve',async()=>{
 setAuthToken('opaque');setAuthUser({id:'reviewer'});
 const id='11111111-1111-4111-8111-111111111111',a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 let voucher={id,status:'PRE_AUDITED',version:2,items:[{id:a,status:'PENDING'},{id:b,status:'PENDING'}]},posts=[];
 globalThis.fetch=async(url,options)=>{
  if(options.method!=='POST') return json(voucher);
  assert.ok(url.endsWith('/authorize'));assert.ok(options.headers['Idempotency-Key']);
  const body=JSON.parse(options.body);posts.push(body);
  assert.equal(body.version,voucher.version);
  const target=url.split('/').at(-2);
  voucher={...voucher,version:voucher.version+1,status:target===b?'APPROVED':'PRE_AUDITED',items:voucher.items.map(item=>item.id===target?{...item,status:body.decision==='approve'?'APPROVED':'DECLINED'}:item)};
  return json({voucher});
 };
 await api.reviewPaymentVoucher(id,{action:'Partially Approved',remarks:'Review',items:[{id:a,status:'Validated'},{id:b,status:'Declined',auditRemarks:'Not required'}]});
 assert.deepEqual(posts,[{decision:'approve',version:2,notes:'Review'},{decision:'decline',version:3,notes:'Not required'}]);
});

test('accountant verification accepts only the accountant role and rotates the token',async()=>{
 setAuthToken('account-primary');setAuthUser({id:'accountant-1',role:'accountant',requiresSecondFactor:true});
 globalThis.fetch=async()=>json({token:'account-complete',requiresSecondFactor:false,user:{id:'accountant-1',role:'accountant'}});
 const result=await api.verifySessionPin('2468',undefined,'accountant');assert.equal(result.role,'accountant');assert.equal(getAuthToken(),'account-complete');
 globalThis.fetch=async()=>json({token:'wrong-role',requiresSecondFactor:false,user:{id:'admin-1',role:'sub_admin'}});
 await assert.rejects(api.verifySessionPin('2468',undefined,'accountant'),/selected portal/);assert.equal(getAuthToken(),'account-complete');
});
test('verification-required 403 requests reauthentication but ordinary forbidden responses do not',async()=>{
 let count=0;window.addEventListener('says_reauthenticate',()=>count++);
 globalThis.fetch=async()=>json({detail:'Complete session verification before accessing this resource'},403);
 await assert.rejects(request('/finance/accounting/journals'),e=>e.status===403);assert.equal(count,1);
 globalThis.fetch=async()=>json({code:'SESSION_VERIFICATION_REQUIRED',detail:'Verify your session'},403);
 await assert.rejects(request('/finance/fees'),e=>e.status===403);assert.equal(count,2);
 globalThis.fetch=async()=>json({detail:'Accountants cannot approve vouchers'},403);
 await assert.rejects(request('/finance/vouchers/1/approve',{method:'POST',body:'{}'}),e=>e.status===403);assert.equal(count,2);
});


test('verified Head Admin can enter Accountant portal without changing identity or role',async()=>{
 setAuthToken('head-primary');setAuthUser({id:'head-1',role:'head_admin',requiresSecondFactor:true});
 globalThis.fetch=async()=>json({token:'head-complete',requiresSecondFactor:false,user:{id:'head-1',role:'head_admin'}});
 const result=await api.verifySessionPin('2468',undefined,'accountant');assert.equal(result.role,'head_admin');assert.equal(getAuthToken(),'head-complete');
 const {sessionRoleAllowed}=await import('../src/lib/sessionVerification.js');
 assert.equal(sessionRoleAllowed('accountant','head_admin'),true);
 assert.equal(sessionRoleAllowed('accountant','accountant'),true);
 for(const role of ['admin','sub_admin','teacher','student','parent'])assert.equal(sessionRoleAllowed('accountant',role),false);
});

test('complete applications read fetches later pages using server total', async () => {
 const pages = [];
 globalThis.fetch = async url => {
  const query = new URL(url, 'https://test.invalid').searchParams;
  const page = Number(query.get('page')); pages.push(page);
  assert.equal(query.get('limit'), '500');
  const records = page === 1 ? [{id:'app-1'}, {id:'app-2'}] : [{id:'app-3'}];
  return new Response(JSON.stringify(records), {headers:{'X-Total-Count':'3'}});
 };
 assert.deepEqual(await api.getAllApplications(), {data:[{id:'app-1'},{id:'app-2'},{id:'app-3'}], total:3});
 assert.deepEqual(pages,[1,2]);
});
test('complete applications read supports envelopes and fails on repeated or incomplete pages', async () => {
 globalThis.fetch = async () => json({items:[{id:'app-1'}],total:1});
 assert.deepEqual((await api.getAllApplications()).data,[{id:'app-1'}]);
 globalThis.fetch = async () => json({items:[{id:'app-1'}],total:2});
 await assert.rejects(api.getAllApplications(), /repeated a page/);
 let calls = 0;
 globalThis.fetch = async () => json({items: calls++ === 0 ? [{id:'app-1'}] : [],total:2});
 await assert.rejects(api.getAllApplications(), /incomplete/);
});

test('enabled split-account payment sends structured amounts once with the original total and key', async () => {
 const enabledApi=await paymentApiEnabled();
 setAuthToken('opaque-token');
 const allocations=[{accountName:'Tuition',accountCode:'10012',amount:75},{accountName:'PTA',accountCode:'10124',amount:25}];
 let calls=0;
 globalThis.fetch=async(url,options)=>{
  calls++;
  assert.ok(url.endsWith('/finance/fees/invoice-1/pay'));
  const body=JSON.parse(options.body);
  assert.deepEqual(body.allocations,[{accountCode:'10012',amount:'75.00'},{accountCode:'10124',amount:'25.00'}]);
  assert.equal('receivingAccount' in body,false);
  assert.match(body.notes,/Tuition \[10012\]: GHS 75.00/);
  assert.match(body.notes,/PTA \[10124\]: GHS 25.00/);
  assert.equal(body.paidAmount,'100.00');
  assert.equal(body.idempotencyKey,'split-payment-key');
  assert.equal(options.headers['Idempotency-Key'],'split-payment-key');
  return json({updatedFee:{id:'invoice-1'},receipt_number:'ONE-RECEIPT'});
 };
 const response=await enabledApi.recordFeePayment('invoice-1',{paidAmount:100,allocations,receivingAccount:'Tuition / PTA',idempotencyKey:'split-payment-key'});
 assert.equal(calls,1);assert.equal(response.receipt_number,'ONE-RECEIPT');
});
test('enabled fee payment failure is not replayed or replaced with a success',async()=>{
 const enabledApi=await paymentApiEnabled();let calls=0;
 globalThis.fetch=async(url,options)=>{calls++;assert.equal(options.headers['Idempotency-Key'],'same-fee-key');return json({detail:'Payment not saved'},500);};
 await assert.rejects(enabledApi.recordFeePayment('invoice-1',{paidAmount:10,allocations:[{accountName:'Tuition',accountCode:'10012',amount:10}],idempotencyKey:'same-fee-key'}),/Payment not saved/);
 assert.equal(calls,1);
});

test('bill posts use each learner period instead of an old shared year', async () => {
 setAuthToken('opaque-token');
 const students=[{id:'11111111-1111-4111-8111-111111111111',level:'Basic 1',billingAcademicYear:'2026/2027',billingTerm:'Term 1'},{id:'22222222-2222-4222-8222-222222222222',level:'Basic 1',billingAcademicYear:'2025/2026',billingTerm:'Term 2'}];
 const posted=[];
 globalThis.fetch=async(url,opts)=>{
  if(url.includes('/students'))return json(students);
  const body=JSON.parse(opts.body);posted.push(body);
  return json({bill_id:body.student_id,total_payable:100});
 };
 const result=await api.persistPostedAcademicBills({students,items:[{id:'saved-tuition',details:'Tuition',amount:100}],totalAmount:100,academicYear:'2025/2026',term:'Term 3'});
 assert.equal(result.posted,2);
 assert.deepEqual(posted.map(row=>[row.academic_year,row.term]),[['2026/2027','Term 1'],['2025/2026','Term 2']]);
 await assert.rejects(api.postStudentAcademicBill({studentId:students[0].id,items:[{details:'Tuition',amount:100}],totalAmount:100}),/registered academic year/);
});

test('read failures do not claim an uncertain payment and validation identifies the field', async () => {
 globalThis.fetch=async()=>{throw new TypeError('Load failed');};
 await assert.rejects(request('/finance/receipts'), error => /Could not load/.test(error.message) && !/save outcome/.test(error.message));
 globalThis.fetch=async()=>json({detail:[{loc:['body','contact_email'],msg:'Invalid email address',type:'value_error'}]},422);
 await assert.rejects(request('/admissions/applications',{method:'POST',body:'{}'}), error => error.message==='contact_email: Invalid email address' && error.payload.detail[0].type==='value_error');
});

test('bill item revisions require a saved version and confirm the same invoice', async () => {
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.ok(url.endsWith('/finance/fees/invoice/items'));
    assert.equal(options.headers['Idempotency-Key'], 'revision-key');
    assert.equal(JSON.parse(options.body).expected_version, 3);
    return json({invoice:{id:'invoice',version:4}});
  };
  await assert.rejects(api.reviseBillItems('invoice', {}, 'revision-key'));
  assert.equal(calls, 0);
  await api.reviseBillItems('invoice', {expected_version:3,items:[],reason:'Correction'}, 'revision-key');
  assert.equal(calls, 1);
  globalThis.fetch = async () => json({invoice:{id:'other-invoice',version:4}});
  await assert.rejects(api.reviseBillItems('invoice', {expected_version:3}, 'revision-key'), /did not confirm/);
});

test('assessment report request preserves scope and surfaces backend rejection', async () => {
  globalThis.fetch = async url => {
    const query = new URL(url,'https://test.invalid').searchParams;
    assert.equal(query.get('academic_year'), '2026/2027');
    assert.equal(query.get('subject'), 'Language & Literacy');
    assert.equal(query.get('report_type'), 'subject');
    return json({reports:[]});
  };
  assert.deepEqual(await api.getAssessmentReport({academic_year:'2026/2027',subject:'Language & Literacy',report_type:'subject'}), {reports:[]});
  globalThis.fetch = async () => json({detail:'Report permission denied'},403);
  await assert.rejects(api.getAssessmentReport({report_type:'class'}), error=>error.status===403);
});

test('UAC teacher subject assignment sends subjects only and uses the account identity', async () => {
  let called;
  globalThis.fetch = async (url, options) => {called={url, options}; return json({assignment:{user_id:'teacher-id',classes:['Basic 4'],subjects:['English']}});};
  await api.assignTeacherSubjects('teacher-id', ['English']);
  assert.ok(called.url.endsWith('/academic/teachers/teacher-id/subjects'));
  assert.equal(called.options.method, 'PUT');
  assert.deepEqual(JSON.parse(called.options.body), {subjects:['English']});
  globalThis.fetch = async () => json({detail:'Teacher is not in this school'},404);
  await assert.rejects(api.assignTeacherSubjects('foreign-teacher', ['English']), error=>error.status===404);
});

test('bill revisions omit optional-service read metadata without losing charges or mutating originals', async () => {
  const items = [{details:'Tuition',amount:2050,is_optional:false}, {details:'Books',amount:695,is_optional:true,service_id:'books',serviceId:'books',id:'line-books',account_id:'account-books'}];
  const payload = {expected_version:3,reason:'Requested services',items};
  globalThis.fetch = async (url, options) => {
    const sent = JSON.parse(options.body);
    assert.deepEqual(sent.items, [{details:'Tuition',amount:2050,is_optional:false},{details:'Books',amount:695,is_optional:true,id:'line-books',account_id:'account-books'}]);
    assert.equal(sent.reason, payload.reason);
    assert.equal(sent.expected_version,3);
    assert.equal(options.headers['Idempotency-Key'],'same-revision-key');
    return json({invoice:{id:'invoice',version:4}});
  };
  await api.reviseBillItems('invoice', payload, 'same-revision-key');
  assert.equal(items[1].service_id,'books');
  assert.equal(items[1].serviceId,'books');
});

test('UAC credentials SMS includes the issued login and correct portal', async () => {
  window.location = { origin: 'https://school.example' };
  let sent;
  globalThis.fetch = async (url, options) => { sent = JSON.parse(options.body); return json({id:'credentials-sms',status:'queued'}); };
  const result = await api.sendUserCredentialsSms({fullName:'Test Teacher', email:'teacher@example.test', password:'Issued123!', phone:'0241112222', role:'preschool_teacher'});
  assert.equal(result.status,'queued');
  assert.equal(sent.recipientPhone,'233241112222');
  assert.match(sent.messageText,/Login email: teacher@example.test/);
  assert.match(sent.messageText,/Password: Issued123!/);
  assert.match(sent.messageText,/https:\/\/www\.remaljcarewell\.com\/#\/teacher/);
});
test('UAC credentials SMS skips accounts without a phone and reports gateway failure', async () => {
  globalThis.fetch = async () => { throw new Error('must not send'); };
  assert.equal((await api.sendUserCredentialsSms({})).status,'not_requested');
  window.location = { origin:'https://school.example' };
  globalThis.fetch = async () => json({detail:'Gateway unavailable'},503);
  await assert.rejects(api.sendUserCredentialsSms({phone:'0241112222',password:'Issued123!'}));
});

test('UAC create and edit reject missing or invalid phone before making requests', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return json({id:'saved-user'}); };
  for (const phone of ['', '   ', 'abc', '123']) {
    await assert.rejects(api.createUserAccount({fullName:'Test User', email:'user@example.test', phone}), /valid phone number is required/);
    await assert.rejects(api.updateUserAccount('test-user',{phone}), /valid phone number is required/);
  }
  assert.equal(calls,0);
  await api.createUserAccount({fullName:'Test User', email:'user@example.test', phone:'024 111 2222'});
  await api.updateUserAccount('test-user',{phone:'+233 24 111 2222'});
  assert.equal(calls,2);
});

test('single then overlapping bulk uses saved item IDs, skips only duplicate invoices and keeps other conflicts visible', async () => {
  const students = [1,2,3].map(n => ({studentId:'S' + n,level:'Basic 1',classSection:'A'}));
  const posted = new Set();
  let reads = 0;
  const requests = [];
  const items = [{details:'Feeding',amount:25},{details:'Stationery',amount:5.25}];
  globalThis.fetch = async (url, opts) => {
    if (url.includes('/fee-templates?')) {
      reads++;
      return json({academicYear:'2026/2027',academicTerm:'Term 1',version:1,stationerySchedule:[],
        feeSchedule:{'Basic 1A':{baseBill:items.map((item,i)=>({...item,id:'fee'+i})),optionalBills:[]}}});
    }
    if (!url.endsWith('/finance/bills/student')) return json(students);
    const bill = JSON.parse(opts.body);
    requests.push(bill);
    if (bill.student_id === 'S3') return json({detail:'An existing fee ledger must be reconciled before issuing an accrual invoice'},409);
    if (posted.has(bill.student_id)) return json({detail:'Bill for student S1 (2026/2027 Term 1) already exists (Invoice: INV-1)'},409);
    posted.add(bill.student_id);
    return json({bill_id:'bill-'+bill.student_id,fee_id:'ledger-'+bill.student_id,total_billed:30.25});
  };
  const post = targets => api.persistPostedAcademicBills({students:targets,items,academicYear:'2026/2027',term:'Term 1',verifyCatalogue:true});
  assert.equal((await post([students[0]])).posted,1);
  const bulk = await post([...students,students[1]]);
  assert.deepEqual([bulk.posted,bulk.skipped,bulk.failed],[1,1,1]);
  assert.match(bulk.errors[0],/reconciled/);
  assert.deepEqual(bulk.billIds,['ledger-S2']);
  assert.equal(reads,2);
  assert.equal(requests.length,4);
  for (const body of requests) {
    assert.equal(body.class_level,'Basic 1A');
    assert.deepEqual(body.items_breakdown,items.map((item,i)=>({...item,is_optional:false,catalog_item_id:'fee'+i})));
    assert.deepEqual(body.optional_services,[]);
    assert.equal(body.total_payable,30.25);
  }
});

test('concurrent bill submissions send one request, and invalid amounts cannot post', async () => {
  let count = 0;
  globalThis.fetch = async () => { count++; return json({bill_id:'B',total_billed:20}); };
  const bill = {studentId:'S1',academicYear:'2026/2027',term:'Term 1',items:[{id:'saved-tuition',details:'Tuition',amount:20}]};
  const results = await Promise.allSettled([api.postStudentAcademicBill(bill),api.postStudentAcademicBill(bill)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(api.persistPostedAcademicBills({items:[{details:'Fee',amount:1.555}]}),/two decimal/);
  assert.equal(count,1);
});

test('sub admins cannot submit teaching allocations', async () => {
  setAuthUser({role:'sub_admin',id:'assistant'});
  let calls=0;
  globalThis.fetch=async()=>{calls++;return json({});};
  await assert.rejects(api.setStaffAllocations('staff',[],[],'teacher'),{status:403});
  assert.equal(calls,0);
});
