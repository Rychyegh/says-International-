import { savedBillItems } from '../../lib/savedBillItems';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Pencil, RefreshCw, Search, X } from 'lucide-react';
import ViewportModal from '../Modal/ViewportModal';
import { mapFeeFromApi, usePortalData } from '../../data/PortalStore';
import { money } from '../../lib/accountingRules';
import BillItemEditor from './BillItemEditor';
import './SavedBillManager.css';

import { api, getAuthUser } from '../../services/api';
import { billingClass } from '../../lib/billingSetup';
import { unassigned, preparedInvoice } from '../../lib/billingChecks';
import { invoiceClass, invoiceMatches, billingError } from '../../lib/savedInvoiceList';

const options = values => [...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));

export default function SavedBillManager({ onClose, onPrepareBill, delegated, period }) {
  const { studentFees: allBills = [], refreshAccounts, academicSettings = {} } = usePortalData();
  const actor = getAuthUser();
  const scoped = delegated || actor?.role === 'sub_admin';
  const [year,setYear] = useState(period?.academicYear || academicSettings.academicYear || '');
  const [term,setTerm] = useState(period?.term || academicSettings.academicTerm || '');
  const [search,setSearch] = useState('');
  const [classLevel,setClassLevel] = useState('');
  const [section,setSection] = useState('');
  const [editing,setEditing] = useState(null);
  const [notice,setNotice] = useState('');
  const [studentFees,setFees] = useState([]);
  const [loading,setLoading] = useState(true);
  const [failure,setFailure] = useState('');
  const request = useRef(0);
  const years = options([year,period?.academicYear,academicSettings.academicYear,...allBills.map(b=>b.academicYear)]);
  const terms = options([term,'Term 1','Term 2','Term 3',...allBills.filter(b=>b.academicYear===year).map(b=>b.term)]);

  async function load() {
    const seq = ++request.current;
    setLoading(true);
    setFailure('');
    try {
      if (scoped) {
        const profile = await api.getBillingProfile();
        if (profile.role !== 'sub_admin' || (profile.id && profile.id !== actor?.id))
          throw new Error('Billing identity changed. Sign in again.');
        if (!billingClass(profile)) throw new Error(unassigned);
      }
      const response = await api.getFees({...(year && {academic_year:year}), ...(term && {term})});
      const data = response.data ?? response;
      const list = Array.isArray(data) ? data : data.studentFees ?? data.student_fees ?? data.fees;
      if (!Array.isArray(list)) throw new Error('The server did not return the saved invoice list.');
      const bills = list.map(raw => {
        const bill = mapFeeFromApi(raw);
        if (!raw.invoice_id && !raw.id && !raw.fee_id) throw new Error('Missing invoice ID. Refresh saved bills.');
        return {...bill,studentCode:raw.student_code || raw.student_id_code || raw.studentCode,
          ...invoiceClass(bill)};
      });
      if (seq !== request.current || actor?.id !== getAuthUser()?.id) return;
      setFees(bills);
      return bills;
    } catch (error) {
      if (seq === request.current) {setFailure(billingError(error));setFees([]);}
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }

  useEffect(()=>{
    setEditing(null);
    setNotice('');
    load();
    return ()=>{request.current++;};
  },[actor?.id,year,term,scoped]);

  async function verify(bill) {
    const rows = await load();
    const current = rows?.find(row=>row.id === bill.id);
    if (!current || Number(current.version) !== Number(bill.version)) {
      await refreshAccounts().catch(()=>{});
      throw new Error('Could not confirm the original version. Return to saved bills and review the latest record before editing.');
    }
  }

  async function saved(invoice) {
    setEditing(null);
    try {localStorage.setItem('says_finance_changed',String(Date.now()));} catch { /* storage is optional */ }
    const [rows,accounts] = await Promise.all([load(),refreshAccounts().catch(()=>null)]);
    const current = list => list?.some(row=>row.id === (invoice.invoice_id || invoice.id) && Number(row.version)>=Number(invoice.version));
    if (current(rows) && current(accounts)) setNotice('Bill saved. The latest fees and balance have been loaded.');
    else setFailure('Bill saved. Refresh the accounts and saved bills before printing. Do not submit again.');
  }

  const blocked = loading || Boolean(failure);
  const classes = options(studentFees.map(b=>b.parent));
  const sections = options(studentFees.filter(b=>!classLevel || b.parent===classLevel).map(b=>b.section));
  const rows = blocked ? [] : studentFees.filter(b=>(!classLevel || b.parent===classLevel) &&
    (!section || b.section===section) && invoiceMatches(b,search));
  const resetFilters = () => {setClassLevel('');setSection('');setNotice('');};
  return <ViewportModal className="bill-manager-overlay" onClose={onClose} aria-labelledby="bill-manager-title">
    <section className="bill-manager">
      <header className="bm-header"><div><span className="bm-eyebrow">STUDENT BILLING</span><h2 id="bill-manager-title">{editing ? 'Edit student bill' : 'Manage saved bills'}</h2><p>{editing ? 'Review the fees, make your changes, then save.' : scoped ? 'Find a student in your assigned classes and click Edit bill to update their fees.' : 'Find a student and click Edit bill to update their fees.'}</p></div><button type="button" className="bm-icon" aria-label="Close bill manager" onClick={onClose}><X size={19}/></button></header>
      <div className="bm-body">
        <div className="bm-steps"><span className={!editing ? 'active' : ''}>1 <b>Find bill</b></span><span className={editing ? 'active' : ''}>2 <b>Edit fees / add services</b></span><span>3 <b>Save changes</b></span></div>
        {notice && <p className="bm-success" role="status"><CheckCircle2 size={17}/>{notice}</p>}
        {editing ? <>
          <button type="button" className="bm-back" onClick={() => setEditing(null)}><ArrowLeft size={15}/> Back to saved bills</button>
          <div className="bm-student"><div><strong>{editing.studentName}</strong><span>{editing.studentCode || editing.studentId}</span></div>
            <span>{editing.section || editing.parent} · {editing.academicYear} · {editing.term}</span></div>
          {!savedBillItems(editing).length && onPrepareBill && !preparedInvoice(editing) && !editing.paidAmount &&
            <button type="button" onClick={()=>onPrepareBill(editing)}>Prepare compulsory bill</button>}
          <BillItemEditor onConflict={verify} key={editing.id} bill={editing} onSaved={saved}/>
        </> : <>
          <div className="bm-filters">
            <label className="bm-search"><Search size={17}/><input aria-label="Find student or bill" placeholder="Search name, student code or bill number" value={search} onChange={e=>setSearch(e.target.value)}/></label>
            <select aria-label="Filter class" value={classLevel} onChange={e=>{setClassLevel(e.target.value);setSection('');}}>
              <option value="">All classes</option>{classes.map(c=><option key={c}>{c}</option>)}
            </select>
            <select aria-label="Filter section" value={section} onChange={e=>setSection(e.target.value)}>
              <option value="">All Sections</option>{sections.map(c=><option key={c}>{c}</option>)}
            </select>
            <select aria-label="Bill academic year" value={year} onChange={e=>{resetFilters();setYear(e.target.value);}}>
              <option value="">All years</option>{years.map(c=><option key={c}>{c}</option>)}
            </select>
            <select aria-label="Bill term" value={term} onChange={e=>{resetFilters();setTerm(e.target.value);}}>
              <option value="">All terms</option>{terms.map(c=><option key={c}>{c}</option>)}
            </select>
            <button type="button" onClick={load} disabled={loading}><RefreshCw size={14}/>Refresh</button>
          </div>
          <p className="bm-hint">Compulsory fees are billed first. Add bus, feeding or another optional service to a student's existing bill only when requested.</p>
          {loading && <p role="status">Loading saved bills…</p>}
          {failure && <p role="alert" className="bm-warning">{failure}</p>}
          {!blocked && <div className="bm-table-scroll"><table>
            <thead><tr><th>Student</th><th>Class / period</th><th>Billed</th><th>Paid</th><th>Balance</th><th>Action</th></tr></thead>
            <tbody>{rows.map(bill=><tr key={bill.id}>
              <td><strong>{bill.studentName || 'Unnamed student'}</strong><small>{bill.studentCode || bill.studentId}</small></td>
              <td>{bill.section || bill.parent}<small>{bill.academicYear} · {bill.term}</small>
                {!bill.section && preparedInvoice(bill) && <small>Historical bill — Section not recorded</small>}</td>
              <td>{money(bill.billedAmount)}</td><td>{money(bill.paidAmount)}</td><td>{money(bill.balance)}</td>
              <td><button className="bm-edit" type="button" onClick={()=>{setEditing(bill);setNotice('');}} aria-label={`${savedBillItems(bill).length ? 'Edit bill' : 'View account'} for ${bill.studentName}`}>
                <Pencil size={13}/>{savedBillItems(bill).length ? 'Edit bill' : 'View account'}</button></td>
            </tr>)}</tbody></table></div>}
          {!blocked && !rows.length && <p className="bm-empty" role="status">
            {studentFees.length ? 'No saved bills match your filters. Clear the search and select All classes.'
              : scoped ? 'No saved bills are available to this account. If a bill already exists, ask the Head Admin or Accountant to review it. Do not post it again.'
              : 'No saved bills are available.'}
          </p>}
          {!blocked && <p className="bm-record-count">{rows.length} saved bill{rows.length === 1 ? '' : 's'}</p>}
        </>}
      </div>
    </section>
  </ViewportModal>;
}
