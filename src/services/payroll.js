import { request, getAuthUser } from './api.js';

export const states = ['draft', 'submitted', 'returned', 'approved', 'partially_paid', 'paid'];
export const released = ['approved', 'partially_paid', 'paid'];
export const actions = {
  prepare: ['open', 'draft', 'returned'],
  submit: ['draft'],
  approve: ['submitted'],
  return: ['submitted'],
  payment: ['approved', 'partially_paid'],
};
export function permitted(role, action, status) {
  return (
    ['accountant', 'head_admin'].includes(role) &&
    (!['approve', 'return'].includes(action) || role === 'head_admin') &&
    (actions[action]?.includes(status) ||
      (action === 'profile' && ['open', 'draft', 'returned'].includes(status)))
  );
}
export function pesewas(input) {
  const value = String(input).trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value))
    throw new Error('Enter a non-negative amount with up to two decimal places.');
  const [whole, part = ''] = value.split('.');
  return Number(whole) * 100 + Number(part.padEnd(2, '0'));
}
export const money = (value) =>
  new Intl.NumberFormat('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100);
const id = (value) => typeof value === 'string' && !!value.trim();
const amount = (n) => Number.isSafeInteger(n) && n >= 0;
function ensure(condition) {
  if (!condition) throw new Error('Incomplete or inconsistent payroll response. Refresh before continuing.');
}
function list(rows, field) {
  ensure(
    Array.isArray(rows) &&
      rows.every((r) => id(r?.[field])) &&
      new Set(rows.map((r) => r[field])).size === rows.length,
  );
}
function validateItems(rows) {
  list(rows, 'label');
  ensure(rows.every((r) => amount(r.amount)));
}
const validMethod = (value) => ['bank', 'cash', 'mobile_money'].includes(value);
const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);
export function validateLine(row) {
  ensure(
    id(row?.staff_id) &&
      id(row.name) &&
      id(row.staff_code) &&
      validMethod(row.method) &&
      amount(row.basic) &&
      amount(row.gross) &&
      amount(row.net) &&
      amount(row.deductions_total),
  );
  validateItems(row.allowances);
  validateItems(row.deductions);
  ensure(
    row.basic + sum(row.allowances) === row.gross &&
      sum(row.deductions) === row.deductions_total &&
      row.gross - row.deductions_total === row.net,
  );
  ensure(
    row.payment === null ||
      (id(row.payment?.reference) &&
        row.payment.method === row.method &&
        /^\d{4}-\d{2}-\d{2}$/.test(row.payment.date)),
  );
}
export function totals(rows) {
  return rows.reduce(
    (t, r) => ({
      gross: t.gross + r.gross,
      deductions_total: t.deductions_total + r.deductions_total,
      net: t.net + r.net,
      paid: t.paid + (r.paid ?? (r.payment ? r.net : 0)),
    }),
    { gross: 0, deductions_total: 0, net: 0, paid: 0 },
  );
}
export function validateWorkspace(data, period) {
  ensure(
    data?.period === period &&
      data.complete === true &&
      id(data.version) &&
      Array.isArray(data.history) &&
      data.history.every((e) => id(e?.at) && id(e.actor) && id(e.action)),
  );
  list(data.staff, 'staff_id');
  for (const s of data.staff) {
    ensure(id(s.name) && id(s.staff_code) && typeof s.eligible === 'boolean');
    if (s.profile === null) continue;
    const p = s.profile;
    ensure(
      amount(p?.basic) &&
        p.basic > 0 &&
        validMethod(p.method) &&
        (p.method === 'cash' || id(p.destination_masked)),
    );
    validateItems(p.allowances);
    validateItems(p.deductions);
  }
  const run = data.run;
  if (run === null) return data;
  ensure(
    id(run?.id) &&
      states.includes(run.status) &&
      typeof run.stale === 'boolean' &&
      (!run.stale || run.status === 'draft'),
  );
  list(run.lines, 'staff_id');
  ensure(run.lines.length > 0);
  run.lines.forEach(validateLine);
  if (!run.stale && ['draft', 'submitted'].includes(run.status)) {
    const eligible = new Set(data.staff.filter((s) => s.eligible && s.profile).map((s) => s.staff_id));
    ensure(
      eligible.size === data.staff.filter((s) => s.eligible).length &&
        eligible.size === run.lines.length &&
        run.lines.every((r) => eligible.has(r.staff_id)),
    );
  }
  for (const line of run.lines) {
    ensure((line.method === 'cash' || id(line.destination_masked)) && line.paid === undefined);
  }
  const paid = run.lines.filter((r) => r.payment).length;
  ensure(
    run.status === 'paid'
      ? paid === run.lines.length
      : run.status === 'partially_paid'
        ? paid > 0 && paid < run.lines.length
        : paid === 0,
  );
  return data;
}
const root = '/payroll';
export async function readPayroll(period, view) {
  const self = view === 'self',
    annual = view === 'annual';
  const path = self
    ? '/me/payslips/' + period
    : annual
      ? '/reports/' + period.slice(0, 4)
      : '/periods/' + period;
  const data = await request(root + path, { cache: 'no-store' });
  if (self) {
    ensure(data.period === period);
    if (data.payslip !== null) {
      validateLine(data.payslip);
      ensure(data.payslip.payment !== null && data.user_id === getAuthUser()?.id && id(data.user_id));
    }
  } else if (annual) {
    ensure(data.year === period.slice(0, 4) && data.complete === true);
    list(data.months, 'period');
    for (const r of data.months)
      ensure(
        r.period.startsWith(data.year + '-') &&
          /^\d{4}-(0[1-9]|1[0-2])$/.test(r.period) &&
          released.includes(r.status) &&
          [r.gross, r.deductions_total, r.net, r.paid].every(amount) &&
          r.gross - r.deductions_total === r.net &&
          r.paid <= r.net,
      );
  } else validateWorkspace(data, period);
  return data;
}
export async function writePayroll(workspace, action, fields = {}) {
  const user = getAuthUser(),
    { period, version, run } = workspace;
  if (!user?.id || !permitted(user.role, action, run?.status || 'open') || (action === 'submit' && run.stale))
    throw new Error('This payroll action is unavailable.');
  const body = JSON.stringify({ ...fields, version, run_id: run?.id ?? null });
  const path = root + '/periods/' + period + '/' + action;
  const bytes = new TextEncoder().encode(JSON.stringify([user.id, path, body]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const key = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  if (user.id !== getAuthUser()?.id || user.role !== getAuthUser()?.role)
    throw new Error('Account changed. Refresh payroll.');
  const response = await request(path, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'payroll-' + key },
    body,
  });
  ensure(
    response.action === action &&
      response.period === period &&
      id(response.version) &&
      response.version !== version,
  );
  return response;
}
