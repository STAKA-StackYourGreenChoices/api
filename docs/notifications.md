# D7 notifications

Device registration: POST `/me/devices` with token/platform (android, ios, web).
GET returns metadata only; DELETE `/:id` removes an owned device. At most 20 devices
per user. Re-registering a token transfers that installation to the current account.

GET `/me/notifications` returns the latest 100 inbox items. PATCH `/:id/read` and
POST `/me/notifications/read-all` are owner-scoped. GET/PATCH
`/me/notification-settings` controls email, push and brandClaims (default true).

Internal callers use `NotificationsService.enqueue(userId, kind, title, body,
dedupeKey, transaction?)`; keys are scoped to recipients. Notifications and pending
delivery live in PostgreSQL. A minute worker takes leased batches, records channel
progress and retries failures with backoff capped at one hour. Delivery is at least
once: a crash after provider success but before committing progress may duplicate
delivery. Closed-hour pending claim groups produce deduplicated brand-team digests;
disabled brandClaims settings suppress digest creation. Monitor pending job age.

Default push is console (logs device counts, not tokens). Set PUSH_DRIVER=firebase,
FIREBASE_PROJECT_ID, and standard Google Application Default Credentials (for local
development GOOGLE_APPLICATION_CREDENTIALS points to a private service-account file)
for FCM. Never commit credentials. Invalid device tokens are removed after delivery.
Firebase network delivery requires credentials and is not exercised by local tests.
Email requires SMTP_URL and a verified address; unset SMTP uses the existing console
mail fallback. Do not put credentials or receipt contents in notification bodies.

Account exports include inbox/settings/device metadata, excluding push tokens.
Deletion removes inbox, jobs, devices and settings. Already in-flight external
deliveries cannot be recalled. Apply migrations before deployment.
