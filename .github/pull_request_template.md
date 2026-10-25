## What and why

<!-- What changes, why, and anything a reviewer should look at first. -->

## Checks

- [ ] Rust: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`
- [ ] Web: `pnpm --dir leadsgen-web lint`, `format:check`, `test`, `build`
- [ ] Edge: `pnpm --dir leadsgen-edge typecheck`, `lint`, `format:check`, `test`, `check:fixtures`, `build`

## Safety

- [ ] No secrets, `leadsgen.toml`, `.dev.vars`, `.env` files, databases or resumes are committed
- [ ] `leadsgen-edge/wrangler.jsonc` has no `addresses` key (Email Routing changes stay in the dashboard)
- [ ] Applied migrations are unchanged; any new migration only adds tables, nullable or defaulted columns, or indexes
- [ ] No `dangerouslySetInnerHTML` in `leadsgen-web`; the built `index.html` has no inline scripts
- [ ] Ops scripts that change Cloudflare or database state (`cf:bootstrap`, `seed:user`, `import:profile`) still print a plan by default and act only with `--apply`; no secret appears in argv, files or logs

## Manual QA

- [ ] Legacy mode: `cargo run -p leadsgen-api` with `pnpm --dir leadsgen-web dev` shows only the three outreach pages, behaves as before, and makes no `/api/mail` requests
- [ ] Edge mode: `pnpm --dir leadsgen-edge dev`, then `LEADSGEN_API_TARGET=http://127.0.0.1:8787 pnpm --dir leadsgen-web dev`; sign in, use the changed screens, and `pnpm --dir leadsgen-edge tick` for anything the scheduler does
- [ ] `pnpm --dir leadsgen-edge smoke -- --base http://localhost:8787` passes against `wrangler dev` (`/login` 200, `/` 302, `/api/settings` 401)
- [ ] A user created with `seed:user -- --local` can sign in, and `/api/settings` then returns the five legacy keys plus `capabilities` (`smoke -- --login` covers it)
- [ ] Light and dark themes, the collapsed sidebar and a 375 px wide window
- [ ] The DevTools console shows no CSP violations
