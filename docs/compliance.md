# Account data, environmental claims and sharing

Implementation notes for D3 (STA-26), reviewed December 8, 2026. This records
implemented controls and remaining release obligations; it is not a claim of
complete legal or app-store compliance.

## Account data and DPDP

India's DPDP framework includes the Act of 2023 and Rules of 2025, with phased
commencement. Check the applicable provisions and dates before release using
the [official Rules](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf)
and [government implementation overview](https://www.pib.gov.in/PressReleseDetailm.aspx?PRID=2190655&lang=2&reg=48).
Product/legal owners must publish an understandable privacy notice, purposes,
consent/withdrawal routes, grievance contact and retention policy, and review
processor contracts, security, breach handling and children's data obligations.
These API endpoints support access and erasure workflows; JSON export alone
does not discharge every statutory access or disclosure obligation.

`GET /me/export` requires a current bearer token and returns a consistent JSON
snapshot of the caller's profile, cards (including variants), claims, shares,
orders and OTP challenge metadata. It excludes credentials, password/reset/
verification tokens, OTP hashes, receipt files and storage locations. Both
account-data routes use `Cache-Control: no-store`. Clients must also keep exports
out of analytics, crash reports and public storage.

`DELETE /me` requires a current bearer token plus exactly one confirmation:

- `{ "password": "current password" }`, or
- `{ "challengeId": "UUID", "code": "123456" }` from `/auth/otp/request` for
  the account's current verified phone. Another phone, a link-phone challenge,
  a consumed/expired code or an exhausted challenge cannot confirm deletion.

Five failed confirmations per user in fifteen minutes trigger HTTP 429 with
`Retry-After`. OTP issuance and per-challenge limits also apply. Success is
HTTP 200 `{ "success": true }`; this acknowledges committed account erasure and
scheduled file cleanup, not completion of physical file deletion.

The transaction clears name (replaced by `Deleted user`), email, phone, password,
bio, avatar URL, verification/reset tokens and verification flags; makes the
account inactive; revokes refresh tokens and shares; removes receipt references
and free-text rejection reasons; and closes pending claims. Existing access
tokens fail the active-user check, and public tags return 404. Existing phone
sign-in challenges are removed. User-bound phone-link challenges become unusable
immediately and are removed by the cleanup worker.

The user ID remains as a tombstone. Cards, orders/items, claim IDs and decision
metadata, revoked share rows and timestamps remain linked to it to preserve
transactional references. This is removal of direct identifiers, not a guarantee
that retained records are irreversibly anonymous. Product/legal owners must
approve and disclose specific retention reasons and periods and implement any
required expiry before production. A later registration using the old contact
details creates a new account; it cannot recover the tombstone's data.

## Durable cleanup and operational responsibilities

D4 extends these routes to brand memberships, owner-visible contacts, invitation
metadata, disputes and audit-event metadata. Deletion removes memberships and
relevant invitations, scrubs dispute text and actor audit metadata, and suspends
an active brand when its last active owner deletes their account. See the
[brand lifecycle contract](brand-foundations.md#d3-account-lifecycle-integration)
for the exact handling and retained business records.

`AccountDeletionTask` is a PostgreSQL outbox committed with the deletion. The API
worker polls every 60 seconds, takes up to ten due jobs, and uses a conditional
five-minute lease so multiple instances can safely process jobs. It deletes
receipts through T1's `StorageService` and removes user-bound OTP records. Success
removes the task. Missing files are treated as already deleted; storage failures
retry with exponential delay capped at one hour, without a retry-count cutoff.
Restarted workers recover expired leases. No password, phone, email or receipt
contents are placed in job logs. A storage failure cannot roll back an already
completed account deletion.

Monitor the count and age of `AccountDeletionTask` rows and investigate repeated
attempts; task rows intentionally persist until successful cleanup. Keep at least
one API worker running. Local storage requires a shared persistent uploads volume
across workers; production should use the private S3 driver. Apply the new migration
before starting this version. A receipt upload that races with deletion is rejected
under the user-row lock, and failed upload cleanup is also durably scheduled.

Already-issued receipt URLs can remain usable until object cleanup or their
five-minute expiry. Previously downloaded files cannot be recalled. S3 versioning,
object-lock retention, replicas, backups, SMS/email provider logs and application
logs require separate retention/deletion procedures; deleting the current S3 key
does not purge historical versions. Never log confirmation bodies or exports.
Backup restoration must reapply account deletions before serving traffic.

## App-store release requirements

[Apple's account deletion guidance](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)
requires an in-app deletion path for apps supporting account creation; temporary
deactivation alone is insufficient. The mobile client must expose this endpoint,
explain retained data and timing, and clear local credentials/cache on success.
If Sign in with Apple is added later, include its token-revocation requirements.

[Google Play's deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en-EN)
include an in-app path and an accessible external web resource to request deletion.
The web route, privacy disclosures and Play Console Data safety answers are release
work outside this API branch. Disclose justified retention and ensure the published
policy matches actual storage and processor behavior.

## Environmental claims: CCPA guidelines

The [CCPA's 2024 greenwashing guidelines](https://consumeraffairs.gov.in/public/upload/admin/cmsfiles/whatsnews/The_Guidelines_for_Prevention_and_Regulation_of_Greenwashing_or_Misleading_Environmental_Claims%2C_2024_whatsnews.pdf)
require support and accessible qualification for environmental claims, including
generic terms such as sustainable or eco-friendly. Comparative claims need
verifiable, relevant data. Apply these rules to product cards, exports of product
information, public tags, captions and future impact/points features:

- Identify the scope (product, material, packaging or lifecycle stage), measurement
  unit, methodology, evidence source and date. Make supporting information accessible.
- Keep brand assertions separate from independent verification; show the certifier
  only when evidence supports that claim. Ownership verification is not proof of
  environmental performance.
- Do not invent carbon savings or imply purchases/points prove an environmental
  benefit. Label estimates and their assumptions; avoid unsupported comparisons.
- Missing evidence should produce an explicit unknown/unverified state, not a green
  badge. Update or withdraw unsupported claims when evidence changes.

## Social-platform sharing

STAKA's product rule is explicit user-initiated sharing through a native share sheet
or supported platform dialog. Users choose the destination and can cancel. Do not
upload contacts, post automatically or claim that opening the share sheet proves a
post was published. Sharing is optional; receipts and private account fields never
belong in a public preview.

[Meta's sharing guidance](https://developers.facebook.com/documentation/sharing/best-practices)
describes public Open Graph previews, app links and private Message Dialog sharing.
Keep preview metadata minimal and public-safe; platform crawlers can cache their
own copies. Public tags use `no-store` and stop resolving after revocation/deletion,
but that cannot remove third-party screenshots, posts or cached previews. Purge
any previously cached STAKA tag responses at rollout.

[WhatsApp's messaging guidelines](https://www.whatsapp.com/legal/messaging-guidelines)
prohibit spam and abusive bulk/automated messaging. Use a user-selected recipient
and supported share flow; future business-initiated messaging needs a separate
review under WhatsApp Business policies. Review each platform's current terms
before adding automated posting, SDK permissions or share-based incentives.
