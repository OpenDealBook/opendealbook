# OpenDealbook

A multi-tenant acquisition platform for CPA firms and small-business acquirers. The
[system guide](docs/README.md) documents what it supports and how it works.

## Run it locally

You need:

- Node 24 (see `.nvmrc`) and pnpm (see `packageManager` in `package.json`)
- Docker with Compose v2
- The [Supabase CLI](https://github.com/supabase/cli/releases), version 2.114.0 as in CI

1. Install the dependencies and create the web app's settings:

   ```bash
   pnpm install
   cp apps/web/.env.example apps/web/.env.local
   ```

2. In `apps/web/.env.local`, set `SUPABASE_URL` and `SUPABASE_PUBLIC_URL` to
   `http://127.0.0.1:54321`. Copy `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` from
   `anon-key` and `service-key` under `x-supabase-keys` in `docker-compose.yml`; they are
   public demo keys. Add `ENABLE_BILLING=false`, or set the two `STRIPE_` keys.

3. Start the Docker services, apply the migrations, and run the web app and worker:

   ```bash
   pnpm run-dev
   ```

4. The first time, load the demo data from a second terminal:

   ```bash
   pnpm db:seed
   ```

Open <http://localhost:3000> and sign in with the password `password123`:

- `owner@opendealbook.test` owns the demo team and has finished onboarding.
- `member@opendealbook.test` starts at onboarding.

Example deals are hidden at first: tick **Examples** in the filters on the Deals page. Mail
the app sends arrives in Mailpit at <http://127.0.0.1:54324>.

E-signature, mailbox, calendar, notification and document reading features stay off until
you configure them; see [Configuration](docs/configuration.md).

Ports listen on `127.0.0.1` only. To use the app from another machine, see "Access from
another machine" in `.env.example`.

## More

- Git worktrees with their own stack: the notes at the top of `.env.example`
- End-to-end tests: [apps/e2e/README.md](apps/e2e/README.md)
- The background worker: [apps/workers/README.md](apps/workers/README.md)
- Deploying with Helm: [charts/opendealbook/README.md](charts/opendealbook/README.md)
