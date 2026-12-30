import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCompulsoryInitialBill, compulsoryBillBreakdown } from '../src/lib/initialBillRules.js';
test('initial billing accepts compulsory fees and rejects optional charges regardless of selection', () => {
  assert.doesNotThrow(()=>assertCompulsoryInitialBill([{details:'Tuition',amount:1000,is_optional:false}]));
  for (const item of [{details:'Bus',is_optional:true},{details:'Bus',isOptional:true},{details:'Bus',optional:true},{details:'OPTIONAL: Feeding'}]) {
    assert.throws(()=>assertCompulsoryInitialBill([{details:'Tuition',amount:1000},item]), /Post compulsory fees first/);
  }
});
test('compulsory breakdown preserves saved IDs and mappings without leaking UI fields', () => {
  assert.deepEqual(compulsoryBillBreakdown([{id:'saved-catalog-1',details:'School fees',amount:'12.34',
    accountId:'income-uuid',accountCode:'4010',accountName:'School income',icon:'visual-only'}]),
    [{catalog_item_id:'saved-catalog-1',details:'School fees',amount:12.34,is_optional:false,
      account_id:'income-uuid',account_code:'4010',account_name:'School income'}]);
  for (const item of [{details:'No identity',amount:1},{id:'saved',details:'Negative',amount:-1},
    {id:'saved',details:'Invalid',amount:NaN},{id:'saved',details:'Precision',amount:1.001}]) {
    assert.throws(()=>compulsoryBillBreakdown([item]));
  }
  assert.throws(()=>compulsoryBillBreakdown([{id:'one',details:'First',amount:1},{id:'one',details:'Duplicate',amount:1}]),/more than once/);
});
