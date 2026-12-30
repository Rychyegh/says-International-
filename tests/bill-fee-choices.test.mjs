import test from 'node:test';
import assert from 'node:assert/strict';
import { billFeeChoices, revisionLine } from '../src/lib/billFeeChoices.js';

const bill = {academicYear:'2026/2027',term:'Term 1',classLevel:'Basic 1',classSection:'A'};
const snapshot = {academicYear:bill.academicYear,academicTerm:bill.term,version:3,feeSchedule:{
  'Basic 1':{baseBill:[{details:'Parent',amount:12}],optionalBills:[]},
  'Basic 1A':{baseBill:[{details:'Lab',amount:20}],optionalBills:[
    {details:'Bus',amount:50},{details:'Trip',amount:'23.50',enabled:false,id:'fee-trip'},
    {details:' trip ',amount:23.5},{details:'Invalid',amount:null}
  ]}
}};

test('bill additions use the section, separate categories and exclude existing charges',()=>{
  const items=[{details:'OPTIONAL: BUS'}];
  assert.deepEqual(billFeeChoices(snapshot,bill,true,items),[{details:'Trip',amount:23.5,is_optional:true,catalog_item_id:'fee-trip'}]);
  assert.deepEqual(billFeeChoices(snapshot,bill,false,items),[{details:'Lab',amount:20,is_optional:false}]);
  assert.equal(billFeeChoices(snapshot,{...bill,classSection:'B'},false,[])[0].details,'Parent');
});
test('reject unsaved and unrelated rates',()=>{
  for (const patch of [{version:0},{academicTerm:'Term 2'},{academicYear:'2025/2026'}])
    assert.throws(()=>billFeeChoices({...snapshot,...patch},bill,true,[]),/No saved rates/);
});

test('identically named rates keep distinct catalogue IDs and posted lines keep their invoice IDs', () => {
  const schedule = structuredClone(snapshot);
  const fees = schedule.feeSchedule['Basic 1A'].optionalBills;
  fees.push({id:'second-trip',details:'Trip',amount:40});
  const first = {id:'issued-line',details:'Trip',amount:23.5,is_optional:true,catalog_item_id:'fee-trip'};
  const options = billFeeChoices(schedule,bill,true,[first]);
  const fee = options.find(item => item.details === 'Trip');
  assert.equal(fee.catalog_item_id,'second-trip');
  assert.deepEqual(revisionLine({...fee,savedRate:40,amount:'55.00'}),{...fee,amount:55});
  assert.deepEqual(revisionLine({...first,enabled:false,selected:true,icon:'bus',service_id:'fee-trip'}),first);
  assert.equal(billFeeChoices(schedule,bill,true,[first,fee]).length,1);
  assert.equal(fees.at(-1).amount,40);
  fees.push({...fees.at(-1)});
  assert.throws(() => billFeeChoices(schedule,bill,true,[]),/duplicate fee IDs/);
});
