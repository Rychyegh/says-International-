import { canonicalSchoolClass } from './classLabelMatch.js';

export function invoiceClass(bill) {
  const level = canonicalSchoolClass(bill.classLevel);
  const parent = level.replace(/(\d)[a-z]$/i, '$1');
  const recorded = String(bill.classSection || '').trim();
  const section = /^[a-z]$/i.test(recorded) ? parent + recorded.toUpperCase()
    : canonicalSchoolClass(recorded) || (level !== parent ? level : '');
  return {parent, section};
}

export function invoiceMatches(bill, search) {
  const text = [bill.studentName, bill.studentId, bill.studentCode, bill.studentUuid,
    bill.billId, bill.id, bill.invoice_number].filter(Boolean).join(' ').toLowerCase();
  return search.trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

export function billingError(error) {
  if (error.status === 401) return 'Your session expired. Sign in again.';
  if (error.status === 403) return 'Billing access denied. ' + error.message;
  return error.message || 'Unable to verify saved bills. Refresh before trying again.';
}
