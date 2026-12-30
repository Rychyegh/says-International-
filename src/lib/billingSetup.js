import {verifyIncomeAccounts} from './billingChecks.js';
import { billCatalogueClass, resolveBillCatalogue } from './billCatalogue.js';
import { canonicalSchoolClass } from './classLabelMatch.js';

export const schoolGrant = '@billing:creche-basic9:v1';
export const allBillingClasses = 'All classes (Creche through Basic 9)';


export function billingClass(user) {
  const value = String(user?.main_class ?? user?.mainClass ?? '').trim();
  if (user?.is_active === false) return '';
  if (user?.role === 'sub_admin' && user.billing_all_classes === true) return allBillingClasses;
  if (value === schoolGrant) return '';
  return value === allBillingClasses ? '' : value;
}

export function coversClass(allocation, className) {
  const allowed = canonicalSchoolClass(allocation).toLowerCase();
  const target = canonicalSchoolClass(className).toLowerCase();
  if (allocation === allBillingClasses)
    return /^(creche|nursery [12]|kindergarten [12]|basic [1-9])[a-z]?$/.test(target);
  return !!allowed && (allowed === target || target.replace(/(\d)[a-z]$/, '$1') === allowed);
}

export function learnerBillingClass(student) {
  const level = student.level || student.classLevel || student.class_level || '';
  const section = student.classSection || student.class_section || student.subClass || student.sub_class || student.section || student.stream;
  return /^[a-z]$/i.test(section || '') ? level.replace(/(\d)\s*[a-z]$/i,'$1')+section : section || level;
}

export function savedRateSource(snapshot, classKey) {
  if (!snapshot?.version) return;
  const level = classKey.replace(/(\d)\s*[a-z]$/i, '$1');
  try {
    return billCatalogueClass(snapshot, {level, classSection:classKey}, classKey);
  } catch {
    return undefined;
  }
}

export function rateProblem(rates) {
  if (!rates?.baseBill?.length) return 'Add compulsory fees.';
  const ids = new Set();
  for (const row of rates.baseBill) {
    if (!row || typeof row.details!=='string') return 'Enter a description for each compulsory item.';
    if (row.is_optional || row.isOptional || row.optional) return 'Move optional services out of compulsory fees.';
    if (!row.details?.trim() || !String(row.id || '').trim() || ids.has(row.id)) return 'Save distinct catalogue IDs for all compulsory fees.';
    ids.add(row.id);
    if (!['accountCode','account_code','accountName','account_name','accountId','account_id','billAccount']
      .some(key => String(row[key] || '').trim())) return 'Enter an income account for ' + row.details + '.';
    if (row.amount == null || String(row.amount).trim()==='' || !Number.isFinite(+row.amount) ||
      +row.amount < 0 || +Number(row.amount).toFixed(2) !== +row.amount) return 'Check the amount for ' + row.details + '.';
  }
  return rates.baseBill.some(row=>+row.amount>0) ? '' : 'Enter a positive bill total.';
}

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])]));
}
const same = (a,b) => JSON.stringify(ordered(a))===JSON.stringify(ordered(b));

export async function saveVerifiedRates(api, snapshot, classKey, rates) {
  const {academicYear,academicTerm,version,...metadata} = snapshot;
  const baseBill = rates.baseBill.map(row=>({...row,id:row.id || crypto.randomUUID()}));
  const config = {...rates,baseBill};
  const issue = rateProblem(config);
  if (issue) throw new Error(issue);
  verifyIncomeAccounts(config, await api.incomeAccounts());
  const receipt = await api.saveFeeTemplates({
    ...metadata,academicYear,academicTerm,expectedVersion:version,
    feeSchedule:{...snapshot.feeSchedule,[classKey]:config},
    stationerySchedule:snapshot.stationerySchedule
  });
  const saved = await api.getFeeTemplates({academicYear,academicTerm});
  if (receipt.version!==version+1 || saved.version!==receipt.version ||
    [receipt,saved].some(row=>row.academicYear!==academicYear || row.academicTerm!==academicTerm ||
      !same(row.feeSchedule[classKey],config))) {
    throw new Error('Could not confirm the saved rates and version. Reload the database schedule before continuing.');
  }
  return saved;
}

export function postingProblem(snapshot, targets, periodFor, requested, rates, individual, allocation) {
  if (!snapshot?.version) return 'Save a fee schedule for this period.';
  if (!targets.length) return 'Select at least one learner.';
  if (individual && targets.length !== 1) return 'A customised bill requires exactly one learner.';
  for (const student of targets) {
    const period = periodFor(student);
    if (period.academicYear!==snapshot.academicYear || period.term!==snapshot.academicTerm)
      return 'Check the learner’s billing period (' + period.academicYear + ' ' + period.term + ') before posting.';
    const actual = learnerBillingClass(student);
    if (allocation!==undefined && !coversClass(allocation, actual)) return 'Learner outside your billing class. Check the allocation.';
    try {
      const key = billCatalogueClass(snapshot,student,requested);
      const saved = snapshot.feeSchedule[key];
      const issue = rateProblem(saved);
      if (issue) return key + ' · ' + issue;
      const expected = individual ? saved.baseBill.filter(row => rates.baseBill.some(item => item.id === row.id)) : saved.baseBill;
      if (!same(expected,rates.baseBill)) return 'Load or save the current rates for ' + key + '.';
      const lines = rates.baseBill.map(item=>({details:item.details,amount:Number(item.amount),serviceId:item.id}));
      resolveBillCatalogue(snapshot,student,requested,lines,individual);
      if (!lines.some(line=>line.amount>0)) return 'Enter a positive bill total.';
    } catch (error) { return error.message; }
  }
  return '';
}
