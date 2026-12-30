import test from 'node:test';
import assert from 'node:assert/strict';
import {billCatalogueClass} from '../src/lib/billCatalogue.js';
import {catalogueIncomeAccounts,changeCatalogueAccount} from '../src/lib/feeTemplateContract.js';

test('mapping directory exposes active income accounts only',()=>{
  const active={id:'income',code:'4010',name:'Tuition',account_type:'income',is_active:true};
  assert.deepEqual(catalogueIncomeAccounts({accounts:[null,active,{...active,id:'expense',account_type:'expense'},
    {...active,id:'archived',is_active:false},{...active,id:'inactive',status:'archived'}],income_accounts:[active]}),[active]);
});

test('editing a mapping preserves item identity, price, selection and other class data',()=>{
  const saved={ 'Basic 1':{baseBill:[{id:'saved-fee',details:'Tuition',amount:1350,accountId:'old',accountCode:'OLD',
    accountName:'Old income',billAccount:'Old income'}],optionalBills:[{id:'bus',amount:600,selected:false}]},
    'Basic 2':{baseBill:[],optionalBills:[]} };
  const original=JSON.stringify(saved);
  const account={id:'new-income',code:'4010',name:'Approved income',account_type:'income',is_active:true};
  const changed=changeCatalogueAccount(saved,'Basic 1','baseBill',0,account);
  assert.equal(JSON.stringify(saved),original);
  assert.deepEqual(changed['Basic 1'].baseBill[0],{id:'saved-fee',details:'Tuition',amount:1350,
    account_id:'new-income',account_code:'4010',account_name:'Approved income'});
  assert.deepEqual(changed['Basic 1'].optionalBills,saved['Basic 1'].optionalBills);
  assert.deepEqual(changed['Basic 2'],saved['Basic 2']);
  assert.throws(()=>changeCatalogueAccount(saved,'Basic 1','baseBill',0,{...account,account_type:'expense'}));
  assert.throws(()=>changeCatalogueAccount(saved,'Basic 1','baseBill',0,undefined),/active income account/);
});

 test('section views load the canonical saved class catalogue without creating overrides', () => {
  const snapshot={feeSchedule:{'Basic 1':{baseBill:[],optionalBills:[]}}};
  assert.equal(billCatalogueClass(snapshot,{level:'Basic 1A'},'Basic 1A'),'Basic 1');
  assert.equal(billCatalogueClass(snapshot,{level:'Basic 1B'},'Basic 1B'),'Basic 1');
  snapshot.feeSchedule['Basic 1A']={baseBill:[],optionalBills:[]};
  assert.equal(billCatalogueClass(snapshot,{level:'Basic 1A'},'Basic 1A'),'Basic 1A');
});
