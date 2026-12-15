import test from 'node:test';
import assert from 'node:assert/strict';
import {
  permitted,
  validateWorkspace,
  validateLine,
  totals,
  pesewas,
  writePayroll,
  readPayroll,
} from '../src/services/payroll.js';
const period = '2026-12';
const line = {
  staff_id: 's1',
  staff_code: 'T01',
  name: 'Sample',
  basic: 10000,
  allowances: [{ label: 'Travel', amount: 3000 }],
  deductions: [{ label: 'Example', amount: 500 }],
  gross: 13000,
  deductions_total: 500,
  net: 12500,
  payment: null,
  method: 'cash',
};
const run = { id: 'run-1', status: 'draft', lines: [line], stale: false };
const data = {
  version: 'v1',
  period,
  complete: true,
  history: [],
  staff: [
    {
      staff_id: 's1',
      name: 'Sample',
      staff_code: 'T01',
      eligible: true,
      profile: { basic: 10000, method: 'cash', allowances: [], deductions: [] },
    },
  ],
  run,
};
test('exact pesewas and safe profile input', () => {
  assert.equal(pesewas('10.01'), 1001);
  assert.equal(pesewas('0.3'), 30);
  for (const x of ['', '-1', '1e4', '1.345', 'Infinity']) assert.throws(() => pesewas(x));
});
test('only head admin can approve or return, no payment before approval', () => {
  for (const role of ['accountant', 'sub_admin', 'teacher'])
    assert.equal(permitted(role, 'approve', 'submitted'), false);
  assert.ok(permitted('head_admin', 'return', 'submitted'));
  assert.ok(permitted('accountant', 'payment', 'partially_paid'));
  assert.equal(permitted('head_admin', 'payment', 'submitted'), false);
  assert.equal(permitted('accountant', 'profile', 'paid'), false);
  assert.equal(permitted('sub_admin', 'prepare', 'open'), false);
});
test('period, completeness, duplicate staff, monetary reconciliation and payment guards', () => {
  assert.equal(validateWorkspace(data, period), data);
  assert.throws(() => validateWorkspace(data, '2027-01'));
  for (const change of [
    { complete: false },
    { staff: [...data.staff, ...data.staff] },
    { run: { ...run, status: 'paid' } },
    { run: { ...run, lines: [line, line] } },
  ])
    assert.throws(() => validateWorkspace({ ...data, ...change }, period));
  for (const change of [
    { gross: null },
    { net: 0 },
    { deductions_total: -1 },
    { basic: 2.1 },
    { allowances: [...line.allowances, ...line.allowances] },
  ])
    assert.throws(() => validateLine({ ...line, ...change }));
  assert.deepEqual(
    totals([line, { ...line, payment: { date: '2026-12-01', reference: 'test', method: 'cash' } }]),
    { gross: 26000, deductions_total: 1000, net: 25000, paid: 12500 },
  );
});
test('retry uses same key, ignores generic success, rejects stale draft and mismatched personal slip', async (t) => {
  const user = { role: 'accountant', id: 'u1' };
  globalThis.localStorage = { getItem: (key) => (key === 'auth_user' ? JSON.stringify(user) : null) };
  const keys = [];
  globalThis.fetch = async (url, options) => {
    keys.push(options.headers['Idempotency-Key']);
    return new Response(
      JSON.stringify(
        url.includes('/me/')
          ? {
              period,
              user_id: 'u2',
              payslip: { ...line, payment: { method: 'cash', date: '2026-12-01', reference: 'test' } },
            }
          : { success: true },
      ),
    );
  };
  t.after(() => {
    delete globalThis.localStorage;
    delete globalThis.fetch;
  });
  for (let i = 0; i < 2; i++) await assert.rejects(writePayroll(data, 'submit'), /inconsistent/);
  assert.match(keys[0], /^payroll-/);
  assert.equal(keys[0], keys[1]);
  await assert.rejects(writePayroll({ ...data, run: { ...run, stale: true } }, 'submit'), /unavailable/);
  assert.equal(keys.length, 2);
  user.role = 'teacher';
  await assert.rejects(readPayroll(period, 'self'), /inconsistent/);
});
