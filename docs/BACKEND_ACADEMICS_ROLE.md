# Head of Academics role for the Admin portal

**Release status** — The web client supports the new role locally. The following API changes and staging checks are required before enabling live accounts. All paths below are relative to `/api/v1`.

## Account setup and sign-in

1. Add `academics` to the database role enum or constraint, request validators, session serializer and authorization policy. Preserve all existing roles, accounts and permissions. No automatic user reassignment is needed.
2. Allow a Head Administrator to select **Head of Academics** in **User Access Control → Create New User** or edit an existing account. Accept `role: "academics"` on `POST /users` and `PUT /users/{id}`. Keep existing name, email, password, phone and account-status validation. Require no class, subclass, billing allocation or teacher passcode. On role change, clear obsolete teacher flags and revoke prior grants in the same transaction.
3. Return the saved ID and literal role in the account response and user directory. Keep role assignment out of public registration and self-service profile updates.
4. Use the existing Admin sign-in at `/#/admin`. Accept the Admin portal on `POST /auth/login`, preserve the existing PIN setup and verification flow through `POST /auth/admin-pin` and `POST /auth/verify-admin-pin`, and return the current role on `GET /auth/me`. Use `academics` consistently in role claims and canonical role fields. Block protected data until verification completes.

Example verified session user, using a synthetic ID

```json
{
  "user": {
    "id": "19c2a6df-549f-41bb-84e1-33e40864f73c",
    "role": "academics",
    "requiresSecondFactor": false
  }
}
```

## Permissions

The role uses the school's existing records. The dashboard shows pending results and links to the other three sections. The role can manage school-wide academic settings and moderate exam results. Preserve separate Head Admin controls for enrolment verification and final report authorization.

| Section | Permitted API operations |
| --- | --- |
| Dashboard | Compute pending counts from results and score sheets. No general admin statistics are needed. |
| Academics | Read `GET /sims/score-sheets` and `GET /sims/score-sheets/{id}`. Save scores with `POST /sims/score-sheets/entry`. Read and print reports from `GET /academic/assessment-reports`. |
| Academic Settings | `GET /academic/settings` and `PUT /academic/settings` for academic fields only. |
| Transcripts & Results | Read `GET /results` and score sheets, export and print. Use `PATCH /results/{id}/status` for approval or decline and `POST /sims/test-results/{id}/publish` for eligible submissions. |

**Supporting reads** — Allow school-scoped GET requests for `/students`, `/academic/catalog/classes`, `/academic/catalog/subclasses`, `/academic/catalog/subjects`, `/academic/teaching-assignments`, `/sims/semester-registration` and `/exams/registrations`. Return only fields needed for academic selection and reports. Include attendance totals in reports or permit a filtered `GET /attendance/logs` for the requested class, year and term. These reads confer no roster, registration, attendance or staff management rights.

**Settings** — Permit only `academicYear`, `academicTerm`, `classTestWeight`, `examWeight`, `gradingBands`, `gradingSystem`, `resumptionDate` and `vacationDate`. Accept `expectedVersion` for concurrency control and set the authoritative update time on the server. Validate weights, dates and grade bands. Reject stale updates with HTTP 409 and return the new version on success. Exclude fee schedules, billing codes and unrelated configuration from reads and writes.

**Results** — Validate the school, registration, term and current submission state before writes. Preserve existing review rules and reject stale or repeated decisions. A decline requires a nonempty `decline_note`. Notify the submitting teacher on the server and return `notification_id` or `notification.id` with the saved decision. Record the authenticated reviewer, timestamp, record ID and change in the audit log.

## Enforcement and release checks

- Authorize each API operation using the verified account and school. Deny unlisted operations by default. Reject unauthenticated requests with HTTP 401 and disallowed operations with HTTP 403. Invalidate sessions after role changes or suspension.
- Test creation, editing, PIN verification and refresh in staging. Confirm the four sections above appear once in navigation and search. Test score entry, settings, report printing, approval and decline using synthetic records.
- Verify direct requests for other schools, user management, credentials, finance, payroll, billing, vouchers, admissions, staff, roster changes, exam registration changes, messaging, timetable and security operations are denied. Test a mixed settings payload containing a fee change and confirm no fields are written.
- Confirm existing Head Admin and Sub-Admin accounts retain their sections. Enable the API policy before releasing the client. To roll back, suspend affected accounts and invalidate sessions before disabling the role. Preserve account history and audit records.
