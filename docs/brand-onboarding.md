# D5 onboarding

POST `/brand-applications` accepts multipart `logo` (JPEG/PNG/WebP), `document`
(image/PDF), name and contact fields. Each file is limited to 5 MB and kept private.
The caller becomes OWNER of a PENDING brand. Names are unique. GET
`/me/brand-applications` lists owned applications; PATCH `/brand-applications/:id`
edits and resubmits a rejected application, with optional replacement uploads.

Admins list/detail applications at `/admin/brand-applications`, retrieve short-lived
document/logo links, and POST `/admin/brands/:id/review` with action
approve/reject/suspend/reinstate and a 3–500 character reason. Transitions are locked
and audited atomically. The current list returns the oldest 100 brands.

Active members use GET `/brand/:brandId` and `/members`; owners can PATCH the
profile, POST `/invites` with exactly one email/phone and role, and DELETE
`/members/:id`. The last active owner cannot be removed. Invite creation returns a
one-time bearer token for the owner to share privately; only its SHA-256 hash is
stored. Tokens expire in seven days. POST `/brand-invites/accept` requires the
matching verified contact. Acceptance cannot downgrade an existing owner.

Legacy admin POST/PATCH/DELETE `/brands` now return 403. Catalog reads remain.
Application files are detached and durably deleted when the sole owner deletes
their account. Replacement uploads use the same cleanup outbox. Account exports
include review metadata, but never private storage keys or bearer tokens.

Apply migrations before deploying. Migration timestamps establish dependency order;
they are independent of the user-requested historical Git commit dates.
