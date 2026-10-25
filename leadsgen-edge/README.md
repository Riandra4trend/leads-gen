# leadsgen-edge

The Cloudflare Worker behind https://sales.weaveward.com. It serves the `leadsgen-web` UI behind a sign-in page, runs the lead-gen API (the Rust behaviour ported to TypeScript, on D1), and adds the team's mail workspace: compose, scheduled sends, campaigns, templates, suppressions, an inbox fed by Email Routing, and Resend delivery webhooks.

- One Worker, `leadsgen-edge`, on the custom domain only (no `workers.dev` URL). Bindings: D1 `DB`, KV `FILES`, `ASSETS` (`../leadsgen-web/dist`), a cron trigger every minute and an `email()` handler.
- Every request runs the Worker first (`run_worker_first`). Without a session only `/login`, the Svix-signed webhook and `/robots.txt` answer; everything else redirects to `/login` or returns 401.
- Users exist only through `seed:user`. Passwords are PBKDF2-SHA256 (100,000 iterations); sessions live in D1 behind the `__Host-lg_session` cookie.
- Every outbound email is a row in one outbox that the cron dispatches, under one global daily cap (`DAILY_SEND_CAP`, overridden in Settings; `0` stops all sending).
- Wrangler and CI never touch Email Routing: `wrangler.jsonc` has no `addresses` key, and CI fails if one appears.

The Rust app (`cargo run -p leadsgen-api`) keeps working as before with the same UI; the mail pages appear only against this Worker.

## Contents

- [Layout and commands](#layout-and-commands)
- [Local development](#local-development)
- [Ops scripts](#ops-scripts)
- [First-time production setup](#first-time-production-setup)
- [Continuous deployment](#continuous-deployment)
- [Smoke tests and post-deploy checks](#smoke-tests-and-post-deploy-checks)
- [Switching Email Routing to the Worker](#switching-email-routing-to-the-worker)
- [Rollback and emergency controls](#rollback-and-emergency-controls)
- [Routine operations](#routine-operations)
- [Troubleshooting](#troubleshooting)

Commands run from the repository root in Git Bash or PowerShell. `wr` below is short for `pnpm --dir leadsgen-edge exec wrangler`; type it out in full. Wrangler uses your OAuth login (`wrangler login`) on account `0d7029cdc2d7265d3942b468cbf903ab`. No secret ever goes into a command line, a committed file or a log.

## Layout and commands

```text
leadsgen-edge/
  wrangler.jsonc        Worker config: bindings, cron, custom domain, vars (no secrets)
  migrations/           D1 schema, applied in order and never edited once applied
  src/                  the Worker (Hono app, auth, lead-gen port, mail engine, scheduler)
  test/                 Vitest in workerd: foundation, leads, mail and script tests
  scripts/cloudflare/   bootstrap, seed-user, import-profile, smoke (print a plan unless --apply)
  scripts/local/        tick, inbound, check-fixtures (local helpers)
  scripts/lib/          shared helpers for the scripts
  seeds/dev.sql         local demo identities and templates (never users)
```

| Command (`pnpm --dir leadsgen-edge ...`)               | What it does                                                                     |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `dev`                                                  | `wrangler dev` on http://localhost:8787 with local D1 and KV                     |
| `typecheck` / `lint` / `format:check`                  | `wrangler types`, then `tsc` for the Worker and the scripts; ESLint; Prettier    |
| `test`                                                 | `wrangler types`, then Vitest inside workerd (no network)                        |
| `build`                                                | `wrangler deploy --dry-run --outdir dist`: bundles offline, needs no credentials |
| `deploy`                                               | `wrangler deploy` (production)                                                   |
| `db:migrate:local` / `db:migrate:remote`               | apply pending migrations to the local or the production database                 |
| `db:seed:local`                                        | load `seeds/dev.sql` into the local database                                     |
| `cf:bootstrap`, `seed:user`, `import:profile`, `smoke` | ops scripts, see [Ops scripts](#ops-scripts)                                     |
| `tick`, `mail:inbound`, `check:fixtures`               | local helpers, see [Ops scripts](#ops-scripts)                                   |

## Local development

The five-minute path (nothing is really sent: `.dev.vars` sets `MAILER=log`):

```bash
pnpm --dir leadsgen-web install && pnpm --dir leadsgen-web build   # the assets directory must exist
pnpm --dir leadsgen-edge install
cp leadsgen-edge/.dev.vars.example leadsgen-edge/.dev.vars          # MAILER=log: nothing is sent
pnpm --dir leadsgen-edge db:migrate:local
pnpm --dir leadsgen-edge db:seed:local                              # demo identities and templates
pnpm --dir leadsgen-edge seed:user -- --local --email dev@weaveward.com --name "Dev" --apply
pnpm --dir leadsgen-edge dev                                        # http://localhost:8787, sign in there
```

`seed:user` asks for the password twice with hidden input. In Git Bash, if it reports that there is no terminal, pass the password through `LEADSGEN_SEED_PASSWORD` instead (see [seed:user](#seeduser)).

| Want                                      | Command                                                                                                                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend with hot reload against the edge | `LEADSGEN_API_TARGET=http://127.0.0.1:8787 pnpm --dir leadsgen-web dev`, then open http://localhost:5173. PowerShell: `$env:LEADSGEN_API_TARGET='http://127.0.0.1:8787'; pnpm --dir leadsgen-web dev` |
| Run the scheduler once, or every minute   | `pnpm --dir leadsgen-edge tick` / `pnpm --dir leadsgen-edge tick -- --watch` (local dev never runs crons by itself)                                                                                   |
| Run the cleanup steps now                 | `pnpm --dir leadsgen-edge tick -- --cleanup` (cleanup runs when the UTC minute % 15 is 7)                                                                                                             |
| Simulate inbound mail                     | `pnpm --dir leadsgen-edge mail:inbound -- --to sales@weaveward.com --file test/fixtures/mail/plain.eml`                                                                                               |
| Import the outreach profile locally       | `pnpm --dir leadsgen-edge import:profile -- --local --config ../leadsgen.toml --apply` (you run it; see [import:profile](#importprofile))                                                             |
| Check the running Worker                  | `pnpm --dir leadsgen-edge smoke -- --base http://localhost:8787`                                                                                                                                      |
| Really send from local dev                | put `RESEND_API_KEY` and `MAILER=resend` in `.dev.vars` (sends count against the real Resend quota)                                                                                                   |
| Legacy mode (unchanged)                   | `cargo run -p leadsgen-api` and `pnpm --dir leadsgen-web dev`                                                                                                                                         |
| Tests                                     | `pnpm --dir leadsgen-edge test` (workerd, local D1 and KV, no network)                                                                                                                                |
| Reset local data                          | stop `dev`, delete `leadsgen-edge/.wrangler/state`, then migrate and seed again                                                                                                                       |

Good to know:

- Browsers treat `http://localhost` as a secure context, so the `__Host-` cookie works through `wrangler dev` (8787) and the Vite proxy (5173) in Chrome and Firefox. Safari needs `wr dev --local-protocol https`.
- Because of the custom-domain route, `wrangler dev` hands the Worker every request as `http://sales.weaveward.com/...` and rewrites a localhost `Origin` header to that host. Browsers still pass the CSRF check through `Sec-Fetch-Site: same-origin`. Tools that do not send it (curl, scripts) must add `-H 'Sec-Fetch-Site: same-origin'` to POST, PUT, PATCH and DELETE requests; `smoke` already does.
- Git Bash rewrites curl arguments that start with `/` into Windows paths. Prefix such curl commands with `MSYS_NO_PATHCONV=1`, but never export it for the whole shell: it breaks the `pnpm` launcher.
- A second dev server needs its own ports and state, for example `wr dev --port 8788 --inspector-port 9230 --persist-to .wrangler/state-a`. Pass the same `--persist-to` to `db:migrate:local` (as `wr d1 migrations apply leadsgen --local --persist-to ...`), `seed:user` and `import:profile`. Keep the path short: Windows cannot open the local database once its full path passes 260 characters.
- Stopping `dev` from a task manager can leave a `workerd` process holding port 8787; see [Troubleshooting](#troubleshooting).

## Ops scripts

Conventions for everything under `scripts/`:

- Scripts that can change remote state (`cf:bootstrap`, `seed:user`, `import:profile`) **print a plan by default and act only with `--apply`**. The local helpers (`tick`, `mail:inbound`) act directly, and `smoke` and `check:fixtures` only read.
- Wherever a database is touched, exactly one of `--local` or `--remote` is required, so an accidental run cannot reach production.
- Wrangler is started from `node_modules/wrangler/bin/wrangler.js` without a shell. SQL goes through a private temporary file that is deleted afterwards. Free text travels as hex-encoded UTF-8, so no user text is ever spliced into SQL.
- Output never contains a password, a hash, a token, a cookie or the contents of `leadsgen.toml`. Secrets are read from hidden prompts or environment variables, never from arguments.
- The scripts target account `0d7029cdc2d7265d3942b468cbf903ab`; set `CLOUDFLARE_ACCOUNT_ID` to use another one. Each exits non-zero when it cannot run (for example, Wrangler is not logged in).
- Node 24 runs them directly (type stripping). `pnpm --dir leadsgen-edge <script> -- <flags>` and `node leadsgen-edge/scripts/... <flags>` are equivalent.

### seed:user

```text
pnpm --dir leadsgen-edge seed:user -- --email <address> [--name "<display name>"] (--local | --remote)
                                      [--reset-password | --disable] [--persist-to <dir>] [--apply]
```

| Aspect              | Behaviour                                                                                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan (no `--apply`) | validates the input and prints `Would create user <email> on remote D1 leadsgen` (or the reset or disable). It asks for no password, hashes nothing, writes nothing and does not call Wrangler                    |
| Password            | `LEADSGEN_SEED_PASSWORD` when it is set and non-empty, otherwise a hidden prompt asked twice. A run without a terminal and without the variable stops. 12 to 256 characters after NFKC, and not the email address |
| Hash                | `hashPassword` from `src/auth/password.ts`, the code the Worker verifies with (100,000 iterations)                                                                                                                |
| Create              | inserts the user unless the address exists (`Seeded <email> (exists, use --reset-password)`), with audit `auth.user_seeded`                                                                                       |
| `--reset-password`  | sets the new hash, re-enables the user, deletes every session of that user, audit `auth.user_seeded`; creates the user when missing                                                                               |
| `--disable`         | sets `disabled = 1`, deletes every session, audit `auth.user_disabled`. Running Worker isolates forget cached sessions within 15 seconds                                                                          |
| Output              | `Seeded <email> (created \| exists, use --reset-password \| password reset; sessions revoked: n \| disabled; sessions revoked: n)`                                                                                |

`--name` is used only when the user is created. To pass an out-of-band password without leaving it in shell history:

```bash
# Git Bash
read -rsp 'Password: ' LEADSGEN_SEED_PASSWORD && echo && export LEADSGEN_SEED_PASSWORD
pnpm --dir leadsgen-edge seed:user -- --remote --email riandradiva@weaveward.com --name "Riandra Diva" --apply
unset LEADSGEN_SEED_PASSWORD
```

In PowerShell, leave the variable unset and type the password at the hidden prompt. The script removes the variable from its own environment before it starts Wrangler.

### import:profile

```text
pnpm --dir leadsgen-edge import:profile -- --config <path to leadsgen.toml> (--local | --remote)
                                           [--resume <path> | --no-resume] [--persist-to <dir>] [--apply]
```

- **You run it on your machine.** It reads `leadsgen.toml` locally and uploads only profile fields and the resume. An agent may run it only with your explicit approval, and agents never open `leadsgen.toml`.
- It reads **only** `[email].from` and `from_name`, `[applicant]` (`name`, `email`, `portfolio`, `max_highlights`, `highlights`, `resume_path`), `[template]` and `[outreach]` (`daily_limit`, `min_delay_secs`, `max_delay_secs`). `[email].api_token`, `provider` and `cloudflare_account_id` are never read, printed or written. The mapping is `scripts/lib/profile-mapping.ts`, tested in workerd against `leadsgen.example.toml`.
- It validates with the same schema as `PUT /api/profile` and checks the sender against `SENDER_DOMAINS` in `wrangler.jsonc`. The sender is lowercased and `daily_limit` is clamped to 0..100, each with a warning. Errors name field paths, never values.
- Resume: `--resume <path>`, or `resume_path` resolved next to the TOML file. `.pdf`, `.doc`, `.docx` or `.txt`, at most 5 MiB, and a `.pdf` must really be a PDF. `--no-resume`, or a TOML without `resume_path`, keeps the stored resume (the plan says `resume unchanged`). The base64 content goes to KV first (`att/<attachment id>`), then one SQL batch adds the attachment row, updates the whole profile (version + 1), counts the KV write and writes audit `settings.profile_updated`. A failed SQL step leaves one unreferenced KV object, never a row pointing at nothing.
- Plan output, counts only: `Would import profile: 4 highlights, subject 58 chars, body 812 chars, daily_limit 20, sender riandradiva@weaveward.com, resume Resume.pdf (182 KB)`.

### cf:bootstrap

```text
pnpm --dir leadsgen-edge cf:bootstrap -- [--apply] [--secrets]
```

| Mode           | What happens                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| plan (default) | shows the ids in `wrangler.jsonc`, then (read-only, with your login) which D1 databases (`leadsgen`, `leadsgen-preview`) and KV namespaces (`leadsgen-files`, `leadsgen-files-preview`) exist or will be created, and the migrations pending on the remote `leadsgen` database. Without a login it still lists the steps, then stops with an error                           |
| `--apply`      | creates what is missing (`wrangler d1 create leadsgen --location apac`, `wrangler d1 create leadsgen-preview`, `wrangler kv namespace create leadsgen-files` and `leadsgen-files-preview`), writes their ids over the four all-zero placeholders in `wrangler.jsonc` (comments kept, the change printed as a diff) and runs `wrangler d1 migrations apply leadsgen --remote` |
| `--secrets`    | hidden prompts for `RESEND_API_KEY`, `INBOUND_FORWARD_TO` and `RESEND_WEBHOOK_SECRET`; a blank answer skips one. Each value goes to the stdin of `wrangler secret put <NAME>` and is never echoed or stored. Needs the Worker to be deployed                                                                                                                                 |
| never          | Email Routing, DNS (beyond what the custom-domain deploy creates) or API tokens                                                                                                                                                                                                                                                                                              |

It is idempotent: a second run finds the databases and namespaces by name and only reports them. It never overwrites an id that already points at a different resource. The location hint `apac` keeps session lookups fast from Indonesia. The KV titles carry the project name so they cannot collide with another project's namespace in the same account.

### smoke

```text
pnpm --dir leadsgen-edge smoke -- --base <origin> [--login] [--webhook]
```

Checks a running Worker from outside and prints PASS, FAIL or WARN per check; any FAIL exits 1. The checks are listed in [Smoke tests and post-deploy checks](#smoke-tests-and-post-deploy-checks). Without flags it only reads, so CI runs it after every deploy. `--login` (local runs only; refused when `CI` is set) signs in with `LEADSGEN_SMOKE_EMAIL` and `LEADSGEN_SMOKE_PASSWORD` and signs out again. `--webhook` posts a fake `email.delivered` event signed with `RESEND_WEBHOOK_SECRET`. Cookies and passwords are never printed.

### tick, mail:inbound and check:fixtures

| Command                                                                                    | Behaviour                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tick -- [--base <origin>] [--watch] [--cleanup]`                                          | calls `wrangler dev`'s `/cdn-cgi/local/scheduled` with the current minute (`--base` defaults to http://localhost:8787). `--watch` repeats at the start of every minute until Ctrl+C; `--cleanup` uses the latest minute that runs the cleanup steps                      |
| `mail:inbound -- --to <address> --file <message.eml> [--from <address>] [--base <origin>]` | posts the raw message to `/cdn-cgi/local/email` the way Email Routing would. `--from` defaults to the message's `From` address, and a `Message-ID` is added when the file has none. Forwards are simulated and reported with the recipient masked                        |
| `check:fixtures`                                                                           | checks that the fixture copies equal their originals: `test/fixtures/leads/*` against `leadsgen-infra/tests/fixtures/*` and `test/fixtures/scripts/leadsgen.example.toml` against `leadsgen.example.toml`, by the SHA-256 of their LF form (what git stores). CI runs it |

## First-time production setup

Once, locally, with your Wrangler OAuth login. Each step is safe to repeat.

| Step | Command or action                                                                                                                                                                                                                                                                                                                 | Result                                                                                                                                                                                           |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | In the Cloudflare dashboard, check that `weaveward.com` DNS has **no** record named `sales` (an existing CNAME blocks the custom domain)                                                                                                                                                                                          | the hostname is free                                                                                                                                                                             |
| 2    | `pnpm --dir leadsgen-edge install`, then `wr whoami` shows account `0d7029cdc2d7265d3942b468cbf903ab`                                                                                                                                                                                                                             | Wrangler ready                                                                                                                                                                                   |
| 3    | `pnpm --dir leadsgen-edge cf:bootstrap` (read the plan), then `pnpm --dir leadsgen-edge cf:bootstrap -- --apply`                                                                                                                                                                                                                  | D1 `leadsgen` and `leadsgen-preview`, KV `leadsgen-files` and `leadsgen-files-preview`, ids written into `wrangler.jsonc`, migrations applied to `leadsgen`                                      |
| 4    | Commit `leadsgen-edge/wrangler.jsonc` (`chore(edge): add Cloudflare resource ids`)                                                                                                                                                                                                                                                | CD stops refusing placeholder ids. The ids are identifiers, not secrets                                                                                                                          |
| 5    | `pnpm --dir leadsgen-web build`, then `pnpm --dir leadsgen-edge deploy`                                                                                                                                                                                                                                                           | the Worker is live at https://sales.weaveward.com (Cloudflare creates the DNS record and certificate). The gate works, sending reports "not configured", the cron idles and routing is untouched |
| 6    | `pnpm --dir leadsgen-edge cf:bootstrap -- --apply --secrets`                                                                                                                                                                                                                                                                      | `RESEND_API_KEY` (the existing sending-only key) and `INBOUND_FORWARD_TO` (the team Gmail, a verified Email Routing destination) stored; leave `RESEND_WEBHOOK_SECRET` blank until step 10       |
| 7    | `pnpm --dir leadsgen-edge seed:user -- --remote --email riandradiva@weaveward.com --name "Riandra Diva" --apply`, then the same for `aliffirdaus@weaveward.com`. Each password is agreed out of band and typed at the hidden prompt (or passed as in [seed:user](#seeduser)); share it in person, never in chat or email          | two users                                                                                                                                                                                        |
| 8    | **You** run `pnpm --dir leadsgen-edge import:profile -- --remote --config ../leadsgen.toml`, read the plan, then repeat with `--apply`                                                                                                                                                                                            | outreach profile, sender and resume                                                                                                                                                              |
| 9    | In the app, Settings > Identities: add `sales@`, `support@`, `partnership@` (and your own addresses) at `weaveward.com`, and mark a default                                                                                                                                                                                       | sending identities                                                                                                                                                                               |
| 10   | Resend dashboard > Webhooks: add `https://sales.weaveward.com/api/webhooks/resend` with the events `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.failed` and `email.suppressed` (opens and clicks stay off). Then run step 6 again and fill only `RESEND_WEBHOOK_SECRET` | delivery status, bounces and suppressions                                                                                                                                                        |
| 11   | Choose the CD path: connect Workers Builds **or** add the GitHub secrets for `deploy.yml` ([Continuous deployment](#continuous-deployment))                                                                                                                                                                                       | continuous deployment                                                                                                                                                                            |
| 12   | Smoke test and post-deploy checks ([below](#smoke-tests-and-post-deploy-checks))                                                                                                                                                                                                                                                  | verified                                                                                                                                                                                         |

Secrets go in after the first deploy because a Worker must exist to hold them; the app tolerates their absence meanwhile. Deploys never delete secrets. `weaveward.com` is verified at Resend (region ap-northeast-1). Resend's DKIM and `send.` return-path records do not touch the apex MX records that Email Routing uses.

## Continuous deployment

Wrangler's OAuth login cannot create API tokens, so automated deploys need one action from you after the first manual deploy. Two paths are ready; **enable exactly one**. Two deployers would race.

|                | Path 1: Cloudflare Workers Builds                                                                      | Path 2: GitHub Actions `deploy.yml`                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Your action    | Dashboard: Workers & Pages > `leadsgen-edge` > Settings > Builds > Connect > `Riandra4trend/leads-gen` | create the API token below and store `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository secrets |
| GitHub Actions | `ci.yml` runs the checks; `deploy.yml` skips with a notice (no secret)                                 | `ci.yml` runs the checks, then `deploy.yml` deploys after a green CI run on `main`                            |
| Credential     | a build token that Cloudflare manages                                                                  | your token                                                                                                    |

If Workers Builds is connected, leave `CLOUDFLARE_API_TOKEN` unset.

### Path 1: Workers Builds settings

| Setting                      | Value                                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production branch            | `main`                                                                                                                                                                             |
| Root directory               | `leadsgen-edge`                                                                                                                                                                    |
| Build command                | `pnpm install --frozen-lockfile && pnpm --dir ../leadsgen-web install --frozen-lockfile && pnpm --dir ../leadsgen-web build`                                                       |
| Deploy command               | `pnpm exec wrangler d1 migrations apply leadsgen --remote && pnpm exec wrangler deploy`                                                                                            |
| Non-production branch builds | disabled. If you enable them later, the `previews` block in `wrangler.jsonc` keeps them on their own D1 and KV with `MAILER=log`; apply the migrations to `leadsgen-preview` first |
| Build variables              | `NODE_VERSION=24`, `PNPM_VERSION=12.6.0` (the `packageManager` field in `package.json` also selects pnpm 12)                                                                       |
| Build watch paths            | `leadsgen-edge/*`, `leadsgen-web/*` (Rust-only commits do not redeploy)                                                                                                            |

The build token Cloudflare creates may lack D1 Edit. If the first build fails at `migrations apply`, add D1 Edit to that token in the dashboard. Migrations always run before the deploy and never inside the Worker.

### Path 2: GitHub Actions

`.github/workflows/deploy.yml` runs when CI succeeds for a push to `main` from this repository, or by hand (Actions > Deploy > Run workflow on `main`). GitHub starts `workflow_run` workflows only once the file is on the default branch. Without `CLOUDFLARE_API_TOKEN` the job succeeds with every step skipped and a notice. With it, the job requires `CLOUDFLARE_ACCOUNT_ID` too, refuses placeholder ids, builds the web app, applies the D1 migrations, deploys and runs `smoke` against https://sales.weaveward.com. The token reaches only the two Wrangler steps.

Create a custom API token (Cloudflare dashboard > My Profile > API Tokens), restricted to this account and zone, with a one-year expiry:

| Scope                                      | Permission             | Why                                                      |
| ------------------------------------------ | ---------------------- | -------------------------------------------------------- |
| Account `0d7029cdc2d7265d3942b468cbf903ab` | Workers Scripts: Edit  | upload and deploy the Worker, crons and binding metadata |
| same account                               | D1: Edit               | `d1 migrations apply --remote`                           |
| same account                               | Account Settings: Read | Wrangler's account lookups                               |
| Zone `weaveward.com` only                  | Workers Routes: Edit   | the custom domain                                        |
| Zone `weaveward.com` only                  | Zone: Read             | zone lookup for the custom domain                        |

Never add Email Routing (routing stays out of CI) or DNS Edit (Cloudflare creates the custom-domain record itself). KV permissions are not needed: deploys write no KV keys. The "Edit Cloudflare Workers" template plus Account D1 Edit, restricted to this account and zone, also works. If a deploy fails with an authorization error naming a missing permission, add only that one. Store the secrets with the value typed at the prompt:

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo Riandra4trend/leads-gen
gh secret set CLOUDFLARE_ACCOUNT_ID --repo Riandra4trend/leads-gen
```

## Smoke tests and post-deploy checks

```bash
pnpm --dir leadsgen-edge smoke -- --base https://sales.weaveward.com
```

| #    | Request                                                                                           | Expected                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | GET `/login`                                                                                      | 200 `text/html`; the CSP starts with `default-src 'none'` and has a nonce; HSTS; a `name="password"` field and **no** `/assets/` reference   |
| 2    | GET `/`                                                                                           | 302 to `/login?next=%2F`                                                                                                                     |
| 3    | GET `/mail/inbox`                                                                                 | 302 to `/login?next=%2Fmail%2Finbox`                                                                                                         |
| 4    | GET `/assets/probe.js`                                                                            | 302 to `/login?next=...`                                                                                                                     |
| 5    | GET `/api/health` and `/api/settings`                                                             | 401 JSON with `code: "unauthenticated"` and `Cache-Control: no-store`                                                                        |
| 6    | POST `/api/hunt` from `Origin: https://evil.example`, alone and with `Sec-Fetch-Site: cross-site` | 403 `csrf_rejected` both times                                                                                                               |
| 7    | POST `/api/webhooks/resend` without Svix headers (and without `Origin`, like Resend)              | 400 (503 means `RESEND_WEBHOOK_SECRET` is not set yet: WARN; 403 means the webhook lost its CSRF exemption)                                  |
| 8    | GET `/robots.txt`                                                                                 | 200 containing `Disallow: /`                                                                                                                 |
| 9-14 | `--login`: sign in; `/api/settings`; `/`; `/api/mail/quota`; sign out; reuse of the old cookie    | 303 with the exact cookie attributes; `capabilities` include `auth` and `mail`; the SPA shell with the SPA CSP and `no-store`; 200; 200; 401 |
| 15   | `--webhook`: a signed fake `email.delivered` for an unknown id                                    | 200                                                                                                                                          |

Browser-style requests carry `Origin: <base>`, plus `Sec-Fetch-Site: same-origin` on POSTs as a browser sends them. Check 6 tests both CSRF rules: the evil `Origin` alone (the fallback for clients without `Sec-Fetch-Site`) and with `Sec-Fetch-Site: cross-site`. The webhook checks send neither header, as Resend does. To include the sign-in checks:

```bash
# Git Bash
export LEADSGEN_SMOKE_EMAIL=riandradiva@weaveward.com
read -rsp 'Password: ' LEADSGEN_SMOKE_PASSWORD && echo && export LEADSGEN_SMOKE_PASSWORD
pnpm --dir leadsgen-edge smoke -- --base https://sales.weaveward.com --login
unset LEADSGEN_SMOKE_PASSWORD
```

```powershell
# PowerShell
$env:LEADSGEN_SMOKE_EMAIL = 'riandradiva@weaveward.com'
$env:LEADSGEN_SMOKE_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host -AsSecureString 'Password')).Password
pnpm --dir leadsgen-edge smoke -- --base https://sales.weaveward.com --login
Remove-Item Env:LEADSGEN_SMOKE_PASSWORD
```

`--webhook` reads `RESEND_WEBHOOK_SECRET` from the environment the same way.

Manual checklist after the first deploy:

- the login page theme matches the app;
- Explore, Auto hunt (dry run, advancing about 2 startups per minute) and Applications work;
- compose and send to yourself (the quota badge goes up);
- schedule a message 2 minutes ahead and watch it send;
- a campaign with two internal recipients: test send, then launch;
- the DevTools console shows no CSP violations;
- signing out and pressing Back shows `/login`, not the app;
- `wr tail --format json` shows a cron tick every minute without errors.

Checks that only the real platform can answer (tests cannot):

- the `cpuTime` of `POST /login` and of a busy tick in Workers Logs. If `EXCEEDED_CPU` appears, lower `HUNT_STARTUPS_PER_TICK` (a var) or raise the unit costs in `CPU_UNITS` (`src/lib/budget.ts`). If sign-ins keep failing with error 1102, lowering the PBKDF2 cost needs a deliberate decision; stored hashes keep working because each records its own iteration count;
- an inbound HTML email renders in its sandboxed frame under the app CSP in Chrome and Firefox;
- Resend answers a repeated idempotency key with the original id, so a retried message never becomes a second email;
- an end-to-end inbound test on a test address before the routing switch ([below](#switching-email-routing-to-the-worker)).

Optional hardening: one Cloudflare WAF rate-limiting rule on `POST /login` (for example 10 requests per minute per IP, action Block), if the free plan's rule allowance permits.

## Switching Email Routing to the Worker

A separate step that you confirm yourself. It is never done through Wrangler or CI, and the Worker receives no mail until you do it.

1. Confirm that `INBOUND_FORWARD_TO` is a **verified** destination in Email Routing.
2. Create a test rule: `inbound-test@weaveward.com`, action "Send to a Worker", Worker `leadsgen-edge` (the Worker must be deployed to appear). Send a mail to it from an outside account. It must appear in the Inbox **and** arrive in Gmail with the `X-Leadsgen-Inbound-Id` header, and Activity must show `inbox.received`.
3. With everyone's go-ahead, switch `riandradiva@`, `support@`, `partnership@` and `sales@` from "Forward to" to "Send to a Worker", one at a time, repeating the test each time.
4. Rollback: switch any rule back to "Forward to <Gmail>". It takes effect at once, needs no deploy, and the stored mail stays in the Inbox.

## Rollback and emergency controls

| Situation                             | Action                                                                                                                                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bad code release                      | `wr deployments list`, then `wr rollback <version-id>` (or redeploy an earlier commit). Migrations only ever add, so the previous version runs on the newer schema                                                                                                                          |
| Sending must stop now (kill switch)   | Settings > Sending > daily cap `0`, or `wr d1 execute leadsgen --remote --command "UPDATE app_config SET daily_send_cap = 0, version = version + 1 WHERE id = 1"`. Every reservation then fails, so nothing sends, while drafts, scheduling and the inbox keep working. Undo it in Settings |
| Resend key leaked, or runaway sending | `wr secret delete RESEND_API_KEY` (sending fails closed as "not configured"), then revoke the key in Resend                                                                                                                                                                                 |
| Suspected account compromise          | `pnpm --dir leadsgen-edge seed:user -- --remote --email <address> --disable --apply`, review Activity, then `--reset-password`                                                                                                                                                              |
| Inbound processing broken             | switch the routing rules back to "Forward to" ([step 4 above](#switching-email-routing-to-the-worker))                                                                                                                                                                                      |
| Cron misbehaving                      | deploy with `"triggers": { "crons": [] }` in `wrangler.jsonc` (removing the key does not disable crons), or roll back                                                                                                                                                                       |
| Data corruption                       | D1 Time Travel, as a last resort: `wr d1 time-travel restore leadsgen --timestamp <unix seconds or RFC 3339>` (the free plan keeps a limited window)                                                                                                                                        |
| Take the site offline                 | dashboard: Worker > Domains & Routes > remove `sales.weaveward.com` (the certificate stays)                                                                                                                                                                                                 |

## Routine operations

- Watch Workers Logs for `tick.step_failed`, spikes of `auth.login_failed`, `inbound.forward_failed`, `config.invalid` and `webhook.signature_invalid`. Check bounce and complaint rates in the Resend dashboard.
- Check the database size with `wr d1 info leadsgen` against the 500 MB limit, and the KV writes against the daily budget of 900 (Settings > Sending).
- Once a month, export the database: `wr d1 export leadsgen --remote --output backups/leadsgen-<date>.sql`. The export holds password hashes and mail, so encrypt it (for example 7-Zip AES-256 or age) and keep it out of the repository (`backups/` is git-ignored). Review Activity and the suppression list.
- Rotate the CI token yearly and the Resend key on suspicion. Rotate the webhook secret with an overlap: store `RESEND_WEBHOOK_SECRET` as `"<old> <new>"`, switch Resend to the new secret, then store only the new one.
- New migrations only add tables, nullable or defaulted columns, or indexes, and an applied migration is never edited (CI checks this on pull requests). Data repair is a new migration, not a manual `d1 execute`; the seed and import scripts and the kill switch are the exceptions.

## Troubleshooting

| Symptom                                                                                             | Fix                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `The directory specified by the assets.directory field ... does not exist`                          | build the web app first (`pnpm --dir leadsgen-web build`); CI writes a stub `leadsgen-web/dist/index.html` for edge-only jobs                                                                                                             |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`                                                            | pnpm 12 refuses packages published less than a day ago, even with `--frozen-lockfile`. Pin an older version; never commit `minimumReleaseAgeExclude`                                                                                      |
| `ERR_PNPM_IGNORED_BUILDS` or a missing `workerd` binary                                             | `pnpm-workspace.yaml` must allow the `esbuild` and `workerd` builds; reinstall after fixing it                                                                                                                                            |
| `spawn ... workerd.exe ENOENT`, `wrangler types` hangs, or `internal error` from a local D1 command | a path passed Windows' 260-character limit: keep the checkout and any `--persist-to` directory short                                                                                                                                      |
| `prettier --check` or `cargo fmt --check` fails locally on every file                               | the files were checked out with CRLF before `.gitattributes` existed; CI checks out LF, so this is local only. To fix it, commit or stash your work first, then check everything out again: `git rm --cached -r -q . && git reset --hard` |
| POST from curl or a script gets `403 csrf_rejected` under `wrangler dev`                            | send `-H 'Sec-Fetch-Site: same-origin'` (see [Local development](#local-development))                                                                                                                                                     |
| curl in Git Bash sends `next=C:/Program Files/Git/...`                                              | prefix that curl command with `MSYS_NO_PATHCONV=1`, but do not export it (it breaks `pnpm`)                                                                                                                                               |
| `Address already in use` on 8787 after stopping `dev`                                               | an orphaned `workerd` holds the port. PowerShell: `Get-NetTCPConnection -LocalPort 8787 -State Listen \| ForEach-Object { Stop-Process -Id $_.OwningProcess }`                                                                            |
| `seed:user` says there is no terminal for the hidden prompt                                         | Git Bash's terminal is not a console for Node: use the `LEADSGEN_SEED_PASSWORD` route in [seed:user](#seeduser), or run it from PowerShell                                                                                                |
| `cf:bootstrap` says Wrangler is not logged in                                                       | `wr login`, then `wr whoami`                                                                                                                                                                                                              |
| `deploy.yml` fails on placeholder ids                                                               | run step 3 of the first-time setup and commit `wrangler.jsonc`                                                                                                                                                                            |
| Sign-ins fail with error 1102 in production                                                         | the PBKDF2 cost exceeded the CPU limit; see the `cpuTime` check in [Smoke tests and post-deploy checks](#smoke-tests-and-post-deploy-checks)                                                                                              |
