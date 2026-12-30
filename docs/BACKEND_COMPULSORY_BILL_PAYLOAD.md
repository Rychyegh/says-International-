# Official Fee Schedule: compulsory bill payload

The single-student posting error `Submit the compulsory item breakdown with
saved catalogue identities` comes from POST `/api/v1/finance/bills/student`.
The previous adapter sent only aggregate tuition/stationery amounts and dropped
item IDs and classification while sanitizing the UI rows. This fix sends every
compulsory line in `items_breakdown` and preserves its existing catalogue ID and
any explicit account UUID/code/name through the class-loop and single paths.
It does not generate catalogue identities or infer income accounts from labels.

Example addition to the existing request (fictional identifiers):

```json
{
  "items_breakdown": [
    {"catalog_item_id":"saved-tuition-id","details":"Tuition","amount":100,"is_optional":false},
    {"catalog_item_id":"saved-books-id","details":"Exercise books","amount":23.45,"is_optional":false}
  ]
}
```

Compulsory item totals still equal `tuition_fee + stationery_fee`. Initial bills
contain compulsory charges only; optional services use the saved-invoice edit
workflow. An item's label does not decide whether it is optional. Aggregates
are summed in pesewas to avoid excess decimal precision from floating-point
addition. Missing/repeated catalogue IDs and invalid amounts fail before POST.

The existing full-payload idempotency key now includes the item identities and
breakdown. Identical retries retain their key. Failed/uncertain or duplicate
responses are not counted as confirmed bills. The backend's same-student,
year/term uniqueness and transactional posting remain in force. No legacy
fallback or automatic repost after a timeout is added. Reconcile an uncertain
submission against the saved invoice before another attempt.

## Release prerequisites

The owner must merge and deploy this frontend patch. The connected backend
account has read access to the owning frontend repository, not push/deploy
access. This patch does not change backend validation or any production bill.

A separate owner-authorized backend operation has now saved the approved
2026/2027 Term 1 catalogue with stable item IDs and explicitly confirmed income
account mappings. Load that shared snapshot instead of the browser defaults.
The catalogue uses canonical class keys such as Basic 1, which are the keys the
backend resolves during posting; Basic 1A alone is not a substitute.

The Rates & Schedule controls load the saved canonical class catalogue, including
Basic 1 for Basic 1A/1B when no section-specific override exists. Each saved fee
also has an editable income-account selector. A class catalogue shared by
sections is labelled with its canonical class name before saving.
Account edits preserve catalogue IDs and amounts, remove contradictory old
account aliases, and remain local until a versioned Save succeeds. Changing
period requires reloading its version. The server verifies active income
accounts and rejects stale versions; changed mappings affect future bills only.

Load a fresh saved template, preserve its item IDs, and verify any existing
invoice before posting. Do not create a production bill merely to test this
patch. No production bill, payment or student record was changed here.
