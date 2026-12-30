import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { billCatalogueClass } from '../../lib/billCatalogue.js';
import { catalogueIncomeAccounts, changeCatalogueAccount } from '../../lib/feeTemplateContract.js';

export default function FeeTemplateSync({ academicYear, academicTerm, classKey, rates, onLoaded }) {
  const [snapshot, setSnapshot] = useState(null);
  const [catalogueKey, setCatalogueKey] = useState(classKey);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('Load the saved catalogue before editing. Saving rates does not post bills.');
  const [accounts, setAccounts] = useState([]);
  const [accountNotice, setAccountNotice] = useState('');
  const lock = useRef(false);
  const scope = `${academicYear}:${academicTerm}:${classKey}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const loadedScope = useRef(null);
  useEffect(() => {
    setSnapshot(null);
    loadedScope.current = null;
    setCatalogueKey(classKey);
  }, [scope]);

  const run = async save => {
    if (lock.current || !academicYear || !academicTerm || (save && (!snapshot || loadedScope.current !== scope))) return;
    lock.current = true;
    setBusy(true);
    try {
      let saved;
      if (save) {
        const baseBill = rates.baseBill.map(item => ({ ...item, id: item.id || crypto.randomUUID() }));
        const missing = baseBill.find(item => ![item.accountCode, item.account_code, item.accountName,
          item.account_name, item.accountId, item.account_id, item.billAccount].some(Boolean));
        if (missing) throw new Error('Enter the saved income account code for ' + missing.details + '.');
        saved = await api.saveFeeTemplates({
          academicYear, academicTerm, expectedVersion: snapshot.version,
          feeSchedule: { ...snapshot.feeSchedule, [catalogueKey]: { ...rates, baseBill } },
          stationerySchedule: snapshot.stationerySchedule,
        });
      } else {
        saved = await api.getFeeTemplates({ academicYear, academicTerm });
      }
      if (currentScope.current !== scope) return;
      if (saved.academicYear !== academicYear || saved.academicTerm !== academicTerm) throw new Error('Incorrect catalogue period.');
      let key = catalogueKey;
      if (!save) {
        try { key = billCatalogueClass(saved, { level: classKey }, classKey); }
        catch { key = classKey; }
      }
      const config = saved.feeSchedule[key];
      if (save && (!config || saved.version <= snapshot.version)) throw new Error('Save was not confirmed. Reload the catalogue.');
      if (!save && config && !window.confirm('Replace local rates with the saved catalogue for ' + key + '? Sections using this catalogue share these rates and mappings.')) return;
      if (config) onLoaded(config);
      setSnapshot(saved);
      loadedScope.current = scope;
      setCatalogueKey(key);
      setNotice(save ? 'Catalogue rates and account mappings saved. Existing bills and payments are unchanged.' : config ? 'Saved rates loaded · version ' + saved.version + '.' :
        'No saved rates for this section. Review the local rates and account codes before saving.');
      if (!save) {
        try {
          const directory = await api.getPaymentAccounts();
          if (currentScope.current !== scope) return;
          const active = catalogueIncomeAccounts(directory);
          setAccounts(active);
          setAccountNotice(active.length ? '' : 'No active income accounts were returned. Refresh the account directory before changing mappings.');
        } catch (error) {
          if (currentScope.current === scope) setAccountNotice('Account directory unavailable: ' + error.message);
        }
      }
    } catch (error) {
      if (currentScope.current !== scope) return;
      if ([409, 412].includes(error.status)) { setSnapshot(null); loadedScope.current = null; }
      setNotice(error.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const updateMapping = (group, index, accountId) => {
    try {
      const account = accounts.find(row => String(row.id) === accountId);
      onLoaded(changeCatalogueAccount({ [catalogueKey]: rates }, catalogueKey, group, index, account)[catalogueKey]);
      setNotice('Account mapping changed in this draft. Save class rates to database to apply it to future bills.');
    } catch (error) { setNotice(error.message); }
  };

  return <section className="no-print" style={{ padding:16, marginBottom:20, background:'#f0f9ff', borderRadius:10 }}>
    <h3>Shared fee catalogue · {catalogueKey} · {academicYear} · {academicTerm}</h3>
    <p role="status">{notice}</p>
    <button type="button" disabled={busy || !academicYear || !academicTerm} onClick={() => run(false)}>Load saved rates</button>{' '}
    <button type="button" disabled={busy || !snapshot || loadedScope.current !== scope} onClick={() => run(true)}>Save class rates to database</button>
    <details style={{ marginTop:12 }}>
      <summary>Fee income-account mappings</summary>
      <p>Load the saved catalogue, select an income account, then save. Changes apply to future bills. Saved invoices and payments retain their original postings.</p>
      {accountNotice && <p role="status">{accountNotice}</p>}
      {['baseBill', 'optionalBills'].map(group => <div key={group}>
        <h4>{group === 'baseBill' ? 'Compulsory fees' : 'Optional offerings'}</h4>
        {(rates?.[group] || []).map((item, index) => <label key={item.id || index} style={{ display:'flex', gap:12, margin:'8px 0', alignItems:'center' }}>
          <span style={{ minWidth:180 }}>{item.details}</span>
          <select aria-label={`${catalogueKey} ${item.details} income account`} value={String(item.account_id || item.accountId || '')}
            disabled={busy || !snapshot || loadedScope.current !== scope || !item.id || !accounts.length}
            onChange={event => updateMapping(group, index, event.target.value)}>
            <option value="">Select a saved income account</option>
            {accounts.map(account => <option key={account.id} value={String(account.id)}>{account.code} · {account.name}</option>)}
          </select>
        </label>)}
      </div>)}
    </details>
  </section>;
}
