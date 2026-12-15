# Payroll API handoff · 15 December 2026

The frontend now calls nine proposed endpoints under `/api/v1/payroll`. The backend still needs to implement and deploy them. The examples use synthetic records and illustrative deductions. No tax rates are implied. Reference the exact client in `src/services/payroll.js` and browser scenario in `tests/payroll-integration.mjs`.

## Portal entry points and permissions

| Portal | Navigation | Server permissions |
| --- | --- | --- |
| Head Admin | Payroll Management below Classes & Staff | Read staff payroll, set salaries, prepare, submit, approve, return, record payments, print and review history |
| Accountant | Financial Management → Payroll Management | Same operations except approve and return |
| Teacher | My Payslips | Read only the signed-in teacher's own paid slip |
| Sub-admin, students, parents, other users | None | Deny management and employee reads |

Revalidate the bearer session, verification requirements, current role, staff mapping and school on every request. Management roles are `head_admin` and `accountant`. The teacher UI recognizes `teacher`, `class_teacher` and `subject_teacher`. Derive ownership from the authenticated account. Reject IDs belonging to another school even when the caller knows the ID. Never include salaries or payment destinations in ordinary staff listings or portal snapshots.

**Policy decision for the school.** The current role matrix permits a head admin to prepare and approve. Confirm whether the approver must be a different person before enabling production payroll. Enforce that rule on the server if required. The UI supports returning a run for correction. There is no delete action.

## Transport and units

Use the existing bearer-authenticated proxy and JSON with snake_case keys. Return the top-level objects below directly. Send `Cache-Control: private, no-store`. Use `YYYY-MM` calendar months, `YYYY` calendar years, `YYYY-MM-DD` payment dates and ISO 8601 UTC audit timestamps. Resolve dates in the school timezone. All amounts are **integer pesewas** in GHS, so 330000 means GHS 3,300.00. Keep values and totals within safe integer bounds. Return zero explicitly. Lists must be complete, including staff beyond the first page. The client rejects incomplete exports. Use stable database IDs as strings. `staff_code` is a display value only.

## GET /api/v1/payroll/periods/{month}

Join the existing teaching and non-teaching staff directory by database staff ID, using effective dates for employment and pay terms. Include eligible employees without profiles with `profile: null`. Return `run: null` for an unprepared month, including when staff is empty. Reserve 404 for an unavailable route or missing resource. Include the most recent changes first in history.

Example draft response

```json
{
  "period": "2026-12",
  "version": "v3",
  "complete": true,
  "staff": [{
    "staff_id": "staff-1",
    "staff_code": "DEMO-001",
    "name": "Sample Employee",
    "eligible": true,
    "profile": {
      "basic": 330000,
      "method": "bank",
      "destination_masked": "Sample Bank •••• 1234",
      "allowances": [{"label": "Transport", "amount": 20000}],
      "deductions": []
    }
  }],
  "run": {
    "id": "run-1",
    "status": "draft",
    "stale": false,
    "lines": [{
      "staff_id": "staff-1",
      "staff_code": "DEMO-001",
      "name": "Sample Employee",
      "method": "bank",
      "destination_masked": "Sample Bank •••• 1234",
      "basic": 330000,
      "allowances": [{"label": "Transport", "amount": 20000}],
      "gross": 350000,
      "deductions": [{"label": "Example deduction", "amount": 40000}],
      "deductions_total": 40000,
      "net": 310000,
      "payment": null
    }]
  },
  "history": [{"at": "2026-12-15T11:30:00Z", "actor": "Test Accountant", "action": "Prepared draft"}]
}
```

- Require distinct staff IDs, one line per eligible employee in a current draft or submission, and unique nonempty component labels within each list. A noncash profile and management line must include a masked destination. Methods are `bank`, `mobile_money` and `cash`.
- Basic pay is positive. Gross is basic plus allowances. Deductions total is the sum of employee deductions. Net is gross less those deductions. Reject negative net pay and resolve exceptions before approval. Do not return an extra `paid` amount on individual lines. A non-null payment represents the full net amount.
- Profile deductions are recurring, fixed voluntary or other authorized deductions. Run deductions include all employee deductions. Calculate PAYE and SSNIT on the server from approved effective-period settings and validated payroll rules. Keep employer contributions separate from employee deductions. Block preparation if required rules, identifiers or accounting mappings are missing. Preserve the policy version, calculation detail and rounding on the snapshot. Reconcile any loan or advance against its authoritative balance before applying a deduction. The frontend does not maintain loan balances.
- The period version is an opaque, nonempty string. Invalidate it when eligible staff, salary terms, policy inputs, approvals or payment state change. Never rebuild historical approved lines from today's directory.

## POST /api/v1/payroll/periods/{month}/{action}

Every write sends `Idempotency-Key` and a JSON body containing `version` and `run_id`. The latter is null only when no run exists. The frontend reuses the same key for an identical actor, path and body. Require both optimistic concurrency and database uniqueness. Within one transaction lock the affected records, check authorization, handle exact retries, compare the version and run ID, enforce state, persist changes and record audit evidence. Replay the original receipt for identical retries even if the period version advanced. Reject key reuse with a different payload. Never log request bodies or raw payment details.

| Action | Allowed state | Required result |
| --- | --- | --- |
| profile | No run, draft or returned | Save effective terms. Mark an existing draft stale and invalidate affected open future projections |
| prepare | No run, draft or returned | Create or rebuild a nonempty draft. Recalculate every eligible employee from verified records. Clear stale flag |
| submit | Current draft | Freeze submitted snapshot and move to submitted |
| return | Submitted | Head admin records a reason and moves to returned. Include return_reason on the run and reason in history |
| approve | Submitted | Head admin confirms the unchanged snapshot and moves to approved |
| payment | Approved or partially_paid | Record one completed payment per employee. Move to partially_paid until all lines are paid, then paid |

Profile example

```json
{
  "version":"v1", "run_id":null, "staff_id":"staff-1",
  "basic":330000, "method":"bank", "reason":"Approved salary setup",
  "destination":{"provider":"Sample Bank","account":"DEMO-1234"},
  "allowances":[{"label":"Transport","amount":20000}],
  "deductions":[]
}
```

Apply terms from the requested month until superseded. Never overwrite a closed period. Omitted destination retains an existing destination for the same noncash method. Require a destination for a new or changed noncash method. Clear it for cash. Encrypt or tokenize sensitive fields, validate provider formats, and return only masked values. Reject duplicate or reserved statutory labels and blank reasons.

Prepare, submit and approve send only the common fields. Return additionally sends a nonblank reason.

```json
{"version":"v4","run_id":"run-1","reason":"Verify the allowance against the staff register"}
```

Payment example

```json
{"version":"v5","run_id":"run-1","staff_id":"staff-1","method":"bank","amount":310000,"reference":"DEMO-PAY-001","date":"2026-12-15"}
```

**Payment records an external transaction already completed. It must never initiate a bank or mobile transfer.** Verify amount and method against the approved line, reject future dates and duplicate settlements, and validate references against supporting records. Save date, reference and method under the line's payment object. Use one unique settlement per school, run and staff ID. Enforce closed accounting periods. Confirm payroll expense, payable, deductions and cash or bank mappings with Finance, including the existing Staff Salaries Account 50022. Prevent double posting through the payment voucher flow. Use an audited reversal process for corrections after approval.

Success requires a committed change. Return HTTP 200 or 201 with the exact action, period and new version, for example

```json
{"action":"prepare","period":"2026-12","version":"v3"}
```

The UI reloads the period after every confirmed write. A generic success flag or empty 204 cannot confirm a change. Keep append-only audit evidence for actor, time, action, affected IDs, reason, versions and masked before/after changes.

## GET /api/v1/payroll/reports/{year}

Return approved, partially paid and paid months once each in calendar order. Include the full year requested. Omit draft, returned and submitted runs. Paid is the sum of settled net amounts. Return an empty months array for a year without approved runs.

```json
{"year":"2026","complete":true,"months":[{"period":"2026-12","status":"paid","gross":350000,"deductions_total":40000,"net":310000,"paid":310000}]}
```

## GET /api/v1/payroll/me/payslips/{month}

Resolve the single staff record through the signed-in user and school. Do not accept staff or user selectors. Return the paid line from the immutable snapshot with the authenticated user ID, without any other employee, profile, bank account or audit details. A person with no paid line gets a null payslip. Ambiguous or missing staff mappings must fail closed.

```json
{
  "period":"2026-12","user_id":"teacher-1",
  "payslip":{
    "staff_id":"staff-1","staff_code":"DEMO-001","name":"Sample Employee",
    "basic":330000,"allowances":[{"label":"Transport","amount":20000}],
    "gross":350000,"deductions":[{"label":"Example deduction","amount":40000}],
    "deductions_total":40000,"net":310000,"method":"bank",
    "payment":{"reference":"DEMO-PAY-001","date":"2026-12-15","method":"bank"}
  }
}
```

## Errors and release checks

Use a safe JSON detail string, for example `{"detail":"The payroll period has changed. Refresh and review it."}`. Use 401 for missing or expired authentication, 403 for forbidden access, 409 for stale versions, state conflicts or duplicate settlements and 422 for invalid input. Redact salary details and identifiers from diagnostics.

1. Test with an isolated school, synthetic employees and separate accountant, head admin, teacher and sub-admin accounts. Verify cross-school denial, direct endpoint role checks, and own-slip isolation.
2. Add salary terms, reload in a fresh session, prepare more than 100 employees, and verify exact totals. Test missing profiles, duplicate labels, changed employment, stale drafts and locked periods.
3. Submit, return with a reason, rebuild, resubmit and approve. Check rejection of accountant approval and concurrent version conflicts. Confirm approval snapshots remain unchanged after later profile edits.
4. Record one payment, retry after a simulated lost response and race a second request. Verify exactly one settlement, one accounting effect and one audit event. Confirm unpaid staff have no slip. Finish the batch and reconcile paid and annual totals.
5. Check monthly and annual printouts and teacher payslips after fresh sign-ins. Test backend failures and session expiry. Never use real pay details in sample files or screenshots.
6. Return the backend migration and release IDs, test results, redacted response examples and any policy decisions before enabling production payroll.

Frontend checks are in `tests/payroll.test.mjs` and `tests/payroll-integration.mjs`. The browser test uses mocked requests with Vite on port 5179. Live backend verification is outstanding.
