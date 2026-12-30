import { canonicalSchoolClass } from './classLabelMatch.js';
import { savedBillItems } from './savedBillItems.js';

export const unassigned = 'Your billing class has not been assigned. Please contact the Head Admin to assign your billing class under User Access Control.';
export const duplicate = 'A bill has already been prepared for this student for the selected academic year and term. Open the saved bill to review or make authorized corrections.';
export const changed = 'The saved fee schedule has changed. Reload the latest rates and review the bill before posting.';

export function billingQuery(year, term, level, section, studentId) {
  const full = canonicalSchoolClass(level);
  const parent = full.replace(/(\d)\s*[a-z]$/i,'$1');
  const target = /^[a-z]$/i.test(section) ? parent + section.toUpperCase() : canonicalSchoolClass(section || full);
  if (!year || !term || !parent || target.replace(/(\d)\s*[a-z]$/i,'$1') !== parent ||
      (full !== parent && target !== full)) throw new Error('Check the academic period, class and section on the student record.');
  return {academic_year:year, term, class_level:parent, ...(target !== parent && {class_section:target}),
    ...(studentId && {student_id:studentId})};
}

export function verifiedSchedule(snapshot, query, result) {
  const {class_level:level,class_section:section,academic_year:year,term} = query;
  if (result?.ready !== true) throw new Error(result?.detail?.message || result?.message ||
    (typeof result?.detail === 'string' && result.detail) || 'Billing prerequisites could not be verified.');
  const key = result.schedule_key;
  const exact = section && Object.keys(snapshot.feeSchedule).some(name=>name.trim().toLowerCase()===section.toLowerCase());
  const returnedSection = result.class_section && billingQuery(year,term,level,result.class_section).class_section;
  const rates = snapshot.feeSchedule[key];
  if (snapshot.academicYear !== year || snapshot.academicTerm !== term ||
      ['academic_year','term','class_level'].some(k=>result[k] && result[k] !== query[k]) ||
      returnedSection && returnedSection !== section ||
      key?.trim().toLowerCase() !== (exact ? section : level).toLowerCase() || !rates || !snapshot.version ||
      result.schedule_version !== snapshot.version || !rates.baseBill.length ||
      result.compulsory_count !== rates.baseBill.length) throw new Error(changed);
  return key;
}

export function preparedInvoice(row) {
  if (/cancel|void|revers/i.test(row.status || '')) return false;
  return Boolean(row.bill_uuid || row.invoice_number || row.last_bill_posted_at ||
    Number(row.billedAmount ?? row.billed_amount ?? row.total_billed ?? row.total_payable) > 0 ||
    savedBillItems(row).some(item => item.amount > 0));
}

export function periodAccounts(rows, query) {
  return rows.filter(row => (row.academic_year || row.academicYear) === query.academic_year &&
    row.term === query.term && (!query.student_id ||
    [row.student_uuid,row.studentUuid,row.student_id,row.studentId].includes(query.student_id)));
}

export function billingError(error, query, writing=false) {
  const target = query.class_section || query.class_level;
  let message = error.message;
  if (error.status === 401) message = 'Please sign in again.';
  else if (error.status === 403) message += ' You do not have billing permission for ' + target + '. Please contact the Head Admin.';
  else if (writing && (!error.status || error.status >= 500)) message += ' Posting could not be confirmed. Reconcile the ledger before retrying.';
  else if (error.status === 409 && /already (exists|prepared|billed)/i.test(message)) message = duplicate;
  else if (/save the fee catalogue|no saved fee schedule/i.test(message))
    message = 'No saved fee schedule is available for ' + query.class_level + ' for ' + query.academic_year + ' ' + query.term + '. Please complete Rates & Schedule before posting.';
  else if (/amount.*(changed|match)|schedule.*changed/i.test(message)) message = changed;
  else if (error.status === 422) message += ' Review the selected learner and saved rates.';
  return Object.assign(new Error(message), {status:error.status});
}

export function verifyIncomeAccounts(rates, accounts) {
  for (const item of rates.baseBill) {
    const fields = {id:[item.account_id,item.accountId],code:[item.account_code,item.accountCode],name:[item.account_name,item.accountName,item.billAccount]};
    const matches = accounts.filter(account => account.type === 'income' && account.status === 'active' && account.is_active !== false &&
      Object.entries(fields).every(([key,values]) => values.every(value => !value || String(account[key]).trim().toLowerCase() === String(value).trim().toLowerCase())));
    if (!Object.values(fields).flat().some(Boolean) || matches.length !== 1)
      throw new Error('Choose a verified active income account for ' + item.details + '. Check the account ID, code and name.');
  }
}

export function schoolDueDate(settings,year,term,now = new Date()) {
  if (settings && settings.academicYear === year && settings.academicTerm === term) {
    const date = String(settings.billDueDate || settings.feeDueDate || settings.bill_due_date || settings.fee_due_date || '').slice(0,10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0,10) === date) return date;
  }
  return new Intl.DateTimeFormat('sv-SE', {timeZone:'Africa/Accra',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
