# api

NestJS + Prisma + PostgreSQL.

## Run it

```bash
cp .env.example .env
pnpm install
pnpm prisma generate
pnpm migrate:deploy
pnpm seed          # optional: demo users and a few products
pnpm seed:catalog  # optional: 20 brands, 1,000 products with variants (never in production)
pnpm start:dev     # http://localhost:7070
```

That assumes a PostgreSQL on `localhost:5432` with user `dev` / password `dev`
and a database called `app` — which is what `DATABASE_URL` in `.env.example`
points at. If you don't have one, start it with Docker:

```bash
docker compose -f infra/docker-compose.dev.yml up -d    # start
docker compose -f infra/docker-compose.dev.yml down     # stop
```

If you already run Postgres natively, skip the Docker step — port 5432 can only
have one owner. Point `DATABASE_URL` at your own database instead, or create the
expected one:

```bash
psql -d postgres -c "CREATE ROLE dev LOGIN PASSWORD 'dev' CREATEDB;"
createdb -O dev app
```

If PostgreSQL is already running, start only Redis with
`docker compose -f infra/docker-compose.dev.yml up -d redis`. This Compose file
belongs to the API repo; the sibling `../infra` repo is independent.

Redis is required for protected authentication attempts and background jobs.
Set `REDIS_URL` and `REDIS_NAMESPACE` (the same values on every API instance).
Redis data persists in the development volume; `noeviction` prevents losing
limit counters or queued work under memory pressure. Limiter outages return 503.

`TRUSTED_PROXY_IPS` accepts comma-separated web-server IPs or narrow CIDRs.
Empty means no proxy is trusted. The web server must append the actual client
address to `X-Forwarded-For` (or overwrite it), and be the API's immediate peer.
Only that peer is trusted; earlier entries supplied by a client are ignored.
The `Retry-After` header is exposed to browser clients through CORS.

Authentication limits preserve the mobile handoff contract: login permits ten
wrong passwords per address/email per 15 minutes; change-password permits five
per user; forgot-password and resend-verification permit three requests per
15 minutes per address/email and user respectively. A successful password check
clears that bucket. Counts are stored atomically in Redis, with HMAC identities.
Concurrent password checks reserve slots and refund non-authentication failures.
See `../mobile/docs/handoff/PHASE4_BACKEND_SYNC.md` for the original rules; that
repo documents Arham's API branch as local-only, so this implements its contract.

Feature modules can import `BullModule.registerQueue({ name: 'feature-name' })`
and use `@InjectQueue` / `@Processor` from `@nestjs/bullmq`. `JobsModule` configures
the shared Redis connection, namespace, three attempts, exponential backoff,
and bounded completed/failed job retention. Workers must implement idempotent
processing. Queue/worker lifecycle cleanup is handled by Nest's BullMQ module.

- Swagger UI — `/docs`
- Health (no token required) — `/health` (200 when the DB is reachable, 503
  otherwise), `/health/live` (no dependencies)

## Scripts

| Command | What it does |
|---|---|
| `pnpm start:dev` | Run with watch mode |
| `pnpm build` | Compile to `dist/` |
| `pnpm start:prod` | Run the compiled build |
| `pnpm lint` | ESLint, autofixing what it can |
| `pnpm test` | Unit tests (mocked, no Docker) |
| `pnpm migrate:dev` | Create and apply a migration |
| `pnpm migrate:deploy` | Apply existing migrations (what the server runs) |
| `pnpm openapi:generate` | Regenerate `openapi.json` |

CI runs lint, typechecking, unit tests, integration tests, and e2e tests on every
push and pull request. It also regenerates `openapi.json` and rejects contract
drift. Run `pnpm openapi:generate` before committing endpoint changes.

`pnpm test:integration` and `pnpm test:e2e` use disposable PostgreSQL databases
via Testcontainers, so they need Docker running. Migrations run before each
database-backed suite. Test configuration supplies an ephemeral JWT secret and
disables SMTP delivery; it does not use your development database or mail server.
To check health routing without Docker, run
`pnpm test:e2e --testPathPatterns=health.e2e-spec.ts`.

## Environment secrets

Only `.env.example` belongs in git. `.env` and all `.env.*` backups are ignored.
Generate a private JWT secret for each environment instead of using the example
value. The previously tracked `.env.bak` and `.env.before-ngrok` have been removed
from the working tree; their old values still exist in git history and must be
treated as compromised.

After changing a local secret, restart the API. Deployment owners must also
replace `JWT_SECRET` in every deployed environment that used an exposed value
and restart those instances. Updating local `.env` does not rotate deployment
secrets. Previously issued access tokens signed with the old secret will fail
verification after rotation; stored refresh tokens have a separate lifecycle.

## API v2 foundations (STA-21)

This issue is split into two commits:

1. Environment backup cleanup, public health checks, CI, and module scaffolds.
2. Redis/BullMQ, Redis-backed authentication attempt limits, and trusted-proxy
   client IP handling.

`MeModule` contains D2's account endpoints and will host D3's export/deletion.
`EventsModule`, `PointsModule`, `NotificationsModule`, and
`AuditModule` export injectable placeholder services. Import the corresponding
module in consumers; the services intentionally have no methods or side effects
until their feature branches define the contracts and implementations.

## Phone OTP sign-in (STA-24, part 1)

`POST /auth/otp/request` accepts `{ phone }` in E.164 format (for example
`+919876543210`) and always returns `{ challengeId, expiresInSeconds: 300,
resendInSeconds: 30 }` regardless of account existence. The development SMS
driver writes the six-digit code to the API log. Codes are never returned over
HTTP and only a keyed hash is stored in PostgreSQL.

`POST /auth/otp/verify` accepts `{ challengeId, code, name? }`. A correct code
for a new number without a name returns `{ result: "NAME_REQUIRED" }`; submit
the same challenge/code with a name to finish. Success returns
`{ result: "SIGNED_IN", accessToken, refreshToken, user, isNewUser }`.
`/auth/me` and token responses include `phoneVerified` and `hasPassword`; email
can be null. Existing email/password registration and sign-in remain available.

Codes expire after five minutes. Five wrong codes exhaust a challenge; further
verification returns 429 with `Retry-After`. Requests are limited to one per
phone per 30 seconds, five per phone per hour, and twenty per client IP per hour.
Resending invalidates previous challenges for the same phone and purpose.
Row and phone locks prevent concurrent consumption or duplicate user creation.
Inactive/deleted accounts cannot sign in. The migration preserves all v1 users
and initially marks their previously unverified phone numbers as unverified.

## Account sign-in methods (STA-24, part 2)

All `/me/*` routes require a bearer access token:

| Method and route | Body | Result |
|---|---|---|
| `POST /me/phone` | `{ phone }` | OTP challenge; current phone stays unchanged |
| `POST /me/phone/verify` | `{ challengeId, code }` | Updated safe user, including `hasPassword` |
| `DELETE /me/phone` | None | Removes phone only if email and password remain |
| `POST /me/email` | `{ email }` | Adds an email to an account without one; sends verification |
| `POST /me/password` | `{ newPassword }` | Sets the first password; revokes refresh tokens |

Phone-link challenges are bound to their requesting user and cannot sign in or
be used by another account. Duplicate phones/emails return 409, including a
phone claimed between code request and verification. Existing email/password
values cannot be overwritten using setup endpoints; password changes continue
through `/auth/change-password` with the current password. First-password setup
accepts 8–72 UTF-8 bytes and at least eight characters.

`PATCH /users/:id` now rejects email and phone fields (including null), so profile
editing cannot bypass phone verification or remove the last sign-in method.
Clients should use the `/me` routes for sign-in methods; name, bio, and avatar
updates are unchanged. Phone-link requests are additionally capped at five per
user per 15 minutes, email setup at three, and password setup at five.

The two commits for STA-24 separate schema/OTP sign-in from account management.
No real SMS provider is configured; the console driver is for development.

## Building the Docker image

```bash
docker build -t api:local .
```

`prisma` is a **production** dependency on purpose — the image runs
`prisma migrate deploy` at startup, after dev dependencies are pruned.

## Account export and deletion (STA-26)

`GET /me/export` requires a bearer token and downloads a private JSON snapshot
(`Cache-Control: no-store`). It contains the current user's profile, cards with
variant information, claims, active/revoked shares, orders, and OTP metadata.
Password hashes, refresh/reset/verification tokens, OTP hashes, receipt files,
and receipt storage locations are excluded. A repeatable-read transaction keeps
the snapshot consistent. Data belonging to other users is excluded.

`DELETE /me` accepts either `{ "password": "current password" }` or
`{ "challengeId": "UUID", "code": "123456" }` using a fresh sign-in OTP for the
current verified phone. It returns `{ "success": true }` after anonymizing the
account, revoking tokens/shares and scheduling receipt cleanup. Clear client
credentials after success. Deleted users cannot authenticate and their public tags
return 404; tag responses are not cached.

Run `pnpm migrate:deploy` before deploying: `AccountDeletionTask` stores durable
cleanup jobs. The API polls every minute and retries storage errors indefinitely
with backoff capped at an hour. Monitor pending job count/age and keep a worker
running with access to the configured storage. See [compliance notes](docs/compliance.md)
for retained records, signed-link expiry, backups and app-store release obligations.

## Database migrations

Brand schema, guard usage, `/auth/me` memberships and D3 account lifecycle behavior
are documented in [D4 brand foundations](docs/brand-foundations.md).

```bash
pnpm migrate:dev --name add_refunds
```

Migrations live in `prisma/migrations/` and are committed alongside the code
that reads them.
