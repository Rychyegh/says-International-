# SIMS score entry and approval

## Backend handoff · 18 December 2026

The remaining gap is learner-level exam subject registration. The teacher portal now checks registration before submission. The backend should enforce the same rule for direct requests and other clients.

## Existing safeguards

The reviewed backend score entry handler at `POST /api/v1/sims/score-sheets/entry` checks the school, learner, academic year, term and subject when looking up existing scores. It returns HTTP 409 for an already published sheet. Keep this protection. A published sheet from another period should never block a valid new entry.

The handler at `POST /api/v1/sims/test-results/{score_sheet_id}/publish` rejects declined sheets with HTTP 409 until correction and resubmission. It also rejects already published sheets and sheets without an exam score. These checks were verified in backend source. Live write operations were not tested.

## Required change

The entry handler checks class eligibility and resolves the subject in the school catalog. Neither check proves the learner registered for that subject.

- Before saving marks, resolve the authenticated school, learner ID, class and applicable section, academic year, term and subject. Require a matching active exam registration that includes the subject. Preserve existing teacher assignment and ownership checks.
- Use canonical IDs where available. Resolve class and period aliases consistently with existing score lookup. Avoid creating catalog entries from unregistered score submissions.
- Validate all learners before writing any rows. Reject missing, cancelled, wrong-period or wrong-subject registrations with a clear validation message. Suggested response is HTTP 422 with detail “This learner is not registered for this subject in the selected class and period.”
- Apply the check to other score entry and edit routes that can save equivalent marks. Preserve historical reports and published records.

## Acceptance tests

Use isolated test records. Verify that a subject present only in the school catalog cannot be scored. Repeat with a cancelled registration, another learner, a different term and a mixed batch. Confirm no writes on rejection.

Register the learner for the subject and submit a score, including a zero exam mark. Expect pending approval. Decline it, verify publication fails, correct and resubmit it, then approve. Verify edits to that published sheet fail and a separately registered new term accepts marks.

See [shared examination catalog](BACKEND_EXAM_SUBJECT_SYNC.md) and [decline notifications](BACKEND_RESULT_DECLINE_NOTIFICATIONS.md).
