import React, { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { usePortalData } from '../../data/PortalStore';
import { api } from '../../services/api';
import { billEditorTotals } from '../../lib/billEditorTotals';
import { savedBillItems } from '../../lib/savedBillItems';
import { billFeeChoices, revisionLine } from '../../lib/billFeeChoices';
import { money } from '../../lib/accountingRules';
import './SavedBillManager.css';

function FeePicker({ bill, items, optional, onAdd, onClose }) {
  const { onboardedStudents = [] } = usePortalData();
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const label = optional ? 'optional fee' : 'compulsory fee';
  useEffect(() => {
    let current = true;
    async function load() {
      try {
        if (!bill.academicYear || !bill.term || !bill.classLevel) throw new Error('This bill is missing its class or billing period.');
        const saved = await api.getFeeTemplates({ academicYear: bill.academicYear, academicTerm: bill.term });
        if (current) setSnapshot(saved);
      } catch (err) {
        if (current) setError(err.message);
      }
    }
    load();
    return () => { current = false; };
  }, [bill.academicYear, bill.term, bill.classLevel, bill.classSection, optional]);

  let choices = [], message = error;
  if (snapshot) {
    try {
      // Some invoice projections only include the parent class.
      const id = bill.studentUuid || bill.studentId;
      const learner = id && onboardedStudents.find(student =>
        [student.studentUuid, student.id, student.studentId].includes(id) &&
        student.level === bill.classLevel);
      const classSection = bill.classSection || learner?.classSection;
      choices = billFeeChoices(snapshot, { ...bill, classSection }, optional, items);
    }
    catch (err) { message = err.message; }
  }
  return <div className="be-picker">
    {message ? <p role="alert">{message}</p> : !snapshot ? <span role="status">Loading saved fees…</span> :
      !choices.length ? <p role="status">No more saved {label}s to add. Check Rates &amp; Schedule.</p> :
      <select aria-label={'Select ' + label} value="" onChange={event => {
        const fee = choices[event.target.value];
        if (fee) onAdd({ ...fee, savedRate: fee.amount });
      }}>
        <option disabled value="">Select {label}</option>
        {choices.map((fee, index) => <option key={fee.catalog_item_id || fee.details} value={index}>
          {fee.details} · {money(fee.amount)}
          {choices.some(other => other !== fee && other.details.toLowerCase() === fee.details.toLowerCase())
            ? ' · ' + fee.catalog_item_id : ''}
        </option>)}
      </select>}
    <button type="button" onClick={onClose}>Cancel</button>
  </div>;
}

export default function BillItemEditor({ bill, onSaved, onConflict }) {
  const [picker, setPicker] = useState(null);
  const original = savedBillItems(bill);
  const [items, setItems] = useState(() => original);
  const [reason, setReason] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const change = fn => {setItems(fn); setKey(crypto.randomUUID());};
  useEffect(() => {
    setPicker(null);
    setItems(savedBillItems(bill));
    setKey(crypto.randomUUID());
    setError('');
  }, [bill.id, bill.version]);
  const editAmount = (index, amount) => change(rows => rows.map((row, i) =>
    i === index ? { ...row, amount } : row));
  const totals = billEditorTotals(bill, items);
  const unavailable = bill.version == null || !original.length;
  if (!original.length) return <div className="be-missing" role="status"><h3>No saved fee items available</h3><p>{Number(bill.billedAmount || 0) === 0 && Number(bill.paidAmount || 0) === 0 ? 'This account shows no billed amount and no fee items. Prepare and post the compulsory bill first. If a bill was already posted, refresh the records; its saved details need to be returned by the server.' : 'This bill has a saved balance, but its fee breakdown was not returned. Refresh the records. If it is still missing, the backend needs to return the original invoice items before they can be edited.'}</p><p>Existing billed: <strong>{money(bill.billedAmount)}</strong> · Paid: <strong>{money(bill.paidAmount)}</strong> · Balance: <strong>{money(bill.balance)}</strong></p></div>;
  return <form className="bill-edit-form" onSubmit={async event => {
    event.preventDefault(); if (busy || unavailable) return;
    if (reason.trim().length < 3) {setError('Enter a reason with at least 3 characters.'); return;}
    setBusy(true); setError('');
    try { await api.reviseBillItems(bill.id,{expected_version:bill.version,reason:reason.trim(),items:items.map(revisionLine)},key); await onSaved(); }
    catch(err) {
      if ([404,409].includes(err.status)) await onConflict?.().catch(()=>{});
      setError(/historical line.*posting account/i.test(err.message) ? 'Changes were not saved. An existing bill item has no verified active accounting account. Accounts must reconcile its original posting account on the server before this bill can be edited. Your entered changes are still shown here.' : err.message);} finally {setBusy(false);}
  }}>
    <div className="be-intro"><h3>Bill items</h3><p>Change an amount or add a saved fee from Rates & Schedule.</p></div>
    {unavailable && <p className="bm-warning" role="alert">{!original.length ? 'This record has no saved fee breakdown. Ask the backend administrator to restore its invoice items before editing.' : 'This bill is missing its revision version. The backend must return it before changes can be saved.'}</p>}
    <fieldset disabled={busy || unavailable}>
      <div className="be-lines">{items.map((item, i) =>
        <div className="be-line" key={item.id || item.catalog_item_id || i}>
          <label>
            <span className={'be-badge ' + (item.is_optional ? 'optional' : '')}>
              {item.is_optional ? 'Optional service' : 'Compulsory fee'}
            </span>
            <input aria-label={'Item ' + (i+1) + ' description'} readOnly value={item.details}/>
          </label>
          <label>
            <span>Amount · GHS</span>
            <input aria-label={'Item ' + (i+1) + ' amount'} type="number" required min="0" step="0.01"
              value={item.amount} onChange={e => editAmount(i, e.target.value)}/>
          </label>
          <button className="be-remove" type="button" aria-label={'Remove ' + (item.details || 'item')}
            onClick={() => change(rows => rows.filter((_, j) => j !== i))}><Trash2 size={16}/></button>
          {item.savedRate != null && item.amount !== '' && Number(item.amount) !== item.savedRate &&
            <div className="be-override" role="status">
              <span>Saved rate {money(item.savedRate)}. Only this bill will use {money(item.amount)}. Explain the difference below.</span>
              <button type="button" onClick={() => editAmount(i, item.savedRate)}>Use saved rate</button>
            </div>}
        </div>
      )}</div>
      <div className="be-add">
        <button className="be-add-optional" type="button" onClick={()=>setPicker({request:crypto.randomUUID(),optional:true})}><Plus size={15}/> Add optional fee</button>
        <button type="button" onClick={()=>setPicker({request:crypto.randomUUID(),optional:false})}><Plus size={15}/> Add compulsory fee</button>
      </div>
      {picker && <FeePicker key={picker.request} bill={bill} items={items} optional={picker.optional}
        onClose={()=>setPicker(null)} onAdd={fee=>{change(rows=>[...rows,fee]);setPicker(null);}}/>}
      {totals.discrepancy !== 0 && <p className="bm-warning" role="alert">The saved fee breakdown differs from the saved bill total by {money(totals.discrepancy)}. Refresh bill records. If this persists, Accounts must reconcile the saved items and total before relying on this estimate.</p>}
      <div className="be-totals"><span>Currently saved bill <strong>{money(totals.savedTotal)}</strong></span><span>Fee subtotal <strong>{money(totals.subtotal)}</strong></span><span>Previous balance <strong>{money(totals.arrears)}</strong></span><span>Discount <strong>{money(totals.discount)}</strong></span></div>
      <div className="be-totals"><span>Revised bill <strong>{money(totals.total)}</strong></span><span>Already paid <strong>{money(totals.paid)}</strong></span><span>Estimated balance <strong>{money(totals.balance)}</strong></span></div>
      <label className="be-reason">Reason for changes <textarea required minLength={3} rows={2} placeholder="Reason for changes (at least 3 characters)" value={reason} onChange={e=>{setReason(e.target.value);setKey(crypto.randomUUID());}}/></label>
      <div className="be-save-row"><p>Saving updates this student's bill and ledger. Existing payments are preserved.</p><button className="be-save" disabled={!items.length || reason.trim().length < 3}><Save size={15}/>{busy ? 'Saving…' : 'Save bill changes'}</button></div>
    </fieldset>
    {error && <p className="bm-warning" role="alert">{error}</p>}
  </form>;
}
