# api

NestJS + Prisma + PostgreSQL.

## Run it

```bash
cp .env.example .env
pnpm install
pnpm prisma generate
pnpm migrate:deploy
pnpm seed          # optional
pnpm start:dev     # http://localhost:7070
```

That assumes a PostgreSQL on `localhost:5432` with user `dev` / password `dev`
and a database called `app` — which is what `DATABASE_URL` in `.env.example`
points at. If you don't have one, start it with Docker:

```bash
docker compose -f ../infra/docker-compose.dev.yml up -d    # start
docker compose -f ../infra/docker-compose.dev.yml down     # stop
```

If you already run Postgres natively, skip the Docker step — port 5432 can only
have one owner. Point `DATABASE_URL` at your own database instead, or create the
expected one:

```bash
psql -d postgres -c "CREATE ROLE dev LOGIN PASSWORD 'dev' CREATEDB;"
createdb -O dev app
```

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

`MeModule` is registered for the account endpoints coming in D2/D3 and currently
exposes no routes. `EventsModule`, `PointsModule`, `NotificationsModule`, and
`AuditModule` export injectable placeholder services. Import the corresponding
module in consumers; the services intentionally have no methods or side effects
until their feature branches define the contracts and implementations.

## Docker

```bash
docker build -t api:local .
```

`prisma` is a **production** dependency on purpose — the image runs
`prisma migrate deploy` at startup, after dev dependencies are pruned.

## Migrations

```bash
pnpm migrate:dev --name add_refunds
```

Migrations live in `prisma/migrations/` and are committed alongside the code
that reads them.
