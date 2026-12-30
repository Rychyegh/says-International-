import test from 'node:test';
import assert from 'node:assert/strict';
import {postingProblem,saveVerifiedRates,coversClass} from '../src/lib/billingSetup.js';

const rates={baseBill:[{details:'Tuition',amount:50,id:'t',accountCode:'INC'}],optionalBills:[]};
const snapshot={academicYear:'2026/2027',academicTerm:'Term 1',version:3,feeSchedule:{'Basic 1B':rates},stationerySchedule:[{classLevel:'Basic 1',amount:12}]};
test('fee save keeps other sections and stationery, checks version and actual readback',async()=>{
  const receipt={...snapshot,version:4,feeSchedule:{...snapshot.feeSchedule,'Basic 1A':rates}};
  const api={
    incomeAccounts:async()=>[{code:"INC",type:"income",status:"active"}],
    saveFeeTemplates:async input=>{
      assert.equal(input.expectedVersion,3);
      assert.deepEqual(input.stationerySchedule,snapshot.stationerySchedule);
      assert.deepEqual(input.feeSchedule,receipt.feeSchedule);
      return receipt;
    },
    getFeeTemplates:async()=>receipt
  };
  assert.equal(await saveVerifiedRates(api,snapshot,'Basic 1A',rates),receipt);
  for (const change of [{version:3},{version:5},{academicTerm:'Term 2'},{feeSchedule:snapshot.feeSchedule}]){
    await assert.rejects(saveVerifiedRates({...api,getFeeTemplates:async()=>({...receipt,...change})},snapshot,'Basic 1A',rates),/confirm/);
  }
});

test('single and bulk require a saved class, accounts, scope, period and catalogue IDs',()=>{
  const student={level:'Basic 1',classSection:'B'};
  assert.equal(coversClass('Basic 1','Basic 10'),false);
  for (const individual of [true,false]){
    const check=(saved,allocation='Basic 1',term='Term 1')=>postingProblem(saved,[student],()=>({academicYear:snapshot.academicYear,term}),'Basic 1B',rates,individual,allocation);
    assert.equal(check(snapshot),'');
    assert.ok(check(snapshot,'Basic 1A'));
    assert.ok(check(snapshot,''));
    assert.ok(check(snapshot,'Basic 1','Term 2'));
    assert.ok(check({...snapshot,version:0}));
    for (const change of [{id:''},{accountCode:''},{amount:-1}]){
      assert.ok(check({...snapshot,feeSchedule:{'Basic 1B':{...rates,baseBill:[{...rates.baseBill[0],...change}]}}}));
    }
  }
});

test('authenticated school-wide grant takes precedence and a marker alone grants nothing',async()=>{
  const {billingClass,schoolGrant,allBillingClasses}=await import('../src/lib/billingSetup.js');
  const user={role:'sub_admin',main_class:schoolGrant,billing_all_classes:true};
  assert.equal(billingClass(user),allBillingClasses);
  assert.equal(billingClass({...user,is_active:false}),'');
  assert.equal(billingClass({...user,billing_all_classes:false}),'');
  for (const name of ['Creche','Nursery 2','KG 1A','Basic 9B']) assert.ok(coversClass(billingClass(user),name));
  assert.ok(!coversClass(billingClass(user),'Basic 10'));
  assert.equal(billingClass({role:'sub_admin',billing_all_classes:true}),allBillingClasses);
  assert.equal(billingClass({role:'sub_admin',billing_all_classes:true,mainClass:'Basic 1A'}),allBillingClasses);
  assert.ok(!coversClass('Basic 1A','Basic 1B'));
  assert.ok(coversClass('Basic 1','Basic 1B'));
});

test('readiness cannot substitute a sibling, another period or a parent for a broken override', async()=>{
  const {verifiedSchedule,billingQuery}=await import('../src/lib/billingChecks.js');
  const query=billingQuery(snapshot.academicYear,snapshot.academicTerm,'Basic 1','A');
  const saved={...snapshot,feeSchedule:{...snapshot.feeSchedule,'Basic 1':rates}};
  const ready={ready:true,schedule_key:'Basic 1',schedule_version:snapshot.version,compulsory_count:1};
  assert.equal(verifiedSchedule(saved,query,ready),'Basic 1');
  assert.equal(verifiedSchedule(saved,query,{...ready,class_section:'A'}),'Basic 1');
  assert.throws(()=>verifiedSchedule(saved,query,{...ready,class_section:'B'}));
  assert.throws(()=>verifiedSchedule(saved,query,{...ready,schedule_key:'Basic 1B'}));
  assert.throws(()=>verifiedSchedule(saved,query,{...ready,term:'Term 2'}));
  assert.throws(()=>verifiedSchedule(snapshot,query,ready));
  saved.feeSchedule['Basic 1A']={baseBill:[]};
  assert.throws(()=>verifiedSchedule(saved,query,ready));
  saved.feeSchedule['Basic 1A']=rates;
  assert.equal(verifiedSchedule(saved,query,{...ready,schedule_key:'Basic 1A'}),'Basic 1A');
});

test('conflicting, inactive and non-income account mappings stop the template write',async()=>{
  for(const change of [{status:'inactive'},{type:'asset'},{id:'other'},{name:'Other'}]){
    const account={code:'INC',id:'test',name:'Tuition',status:'active',type:'income',...change};
    const config={...rates,baseBill:[{...rates.baseBill[0],account_id:'test',account_name:'Tuition'}]};
    await assert.rejects(saveVerifiedRates({incomeAccounts:async()=>[account],saveFeeTemplates:()=>assert.fail('unexpected write')},
      snapshot,'Basic 1B',config),/verified active income/);
  }
});

test('auto-fill the term deadline or today in Ghana when no valid deadline applies',async()=>{
  const {schoolDueDate}=await import('../src/lib/billingChecks.js');
  const settings={academicYear:'2026/2027',academicTerm:'Term 1',feeDueDate:'2027-01-15'};
  const date=options=>schoolDueDate(options,'2026/2027','Term 1',new Date('2026-12-31T23:30:00-01:00'));
  assert.equal(date(settings),'2027-01-15');
  assert.equal(date(undefined),'2027-01-01');
  assert.equal(date({...settings,academicTerm:'Term 2'}),'2027-01-01');
  assert.equal(date({...settings,feeDueDate:'2027-02-30'}),'2027-01-01');
});

test('only a single customised invoice may omit saved fees, without altering the class',()=>{
  const baseBill=[...rates.baseBill,{details:'Card',amount:125,id:'card',accountCode:'INC'}];
  const saved={...snapshot,feeSchedule:{'Basic 1B':{baseBill}}};
  const student={level:'Basic 1',classSection:'B'};
  const check=(lines,individual=true,targets=[student])=>postingProblem(saved,targets,
    ()=>({academicYear:snapshot.academicYear,term:'Term 1'}),'Basic 1B',{baseBill:lines},individual,'Basic 1');
  assert.equal(check([baseBill[1]]),'');
  assert.ok(check([baseBill[1]],false));
  assert.ok(check([baseBill[1]],true,[student,student]));
  assert.ok(check([{...baseBill[1],amount:50}]));
  assert.ok(check([baseBill[1],baseBill[1]]));
  assert.ok(check([]));
  assert.equal(check(baseBill,false),'');
  assert.equal(saved.feeSchedule['Basic 1B'].baseBill.length,2);
});

test('optional services must be unique, current and explicitly selected',async()=>{
  const {selectedBillServices}=await import('../src/lib/billCatalogue.js');
  const bus={id:'bus',details:'Bus',amount:45,enabled:true};
  const schedule={optionalBills:[bus]};
  assert.deepEqual(selectedBillServices(schedule,[],[]),[]);
  assert.equal(selectedBillServices(schedule,[bus],[])[0].amount,45);
  assert.throws(()=>selectedBillServices(schedule,[bus,bus],[]));
  assert.throws(()=>selectedBillServices(schedule,[bus],[{details:'BUS'}]));
  assert.throws(()=>selectedBillServices(schedule,[{...bus,amount:30}],[]));
  assert.throws(()=>selectedBillServices(schedule,[{...bus,id:'other'}],[]));
});
