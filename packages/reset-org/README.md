# Demo Reset Script (`packages/reset-org`)

Standalone org reset with `--seed` and `--dry-run`. The root `npm run reset` runs the app's own `scripts/reset.ts`.

Restores the five `blast-radius-demo` target repositories, dummy GitHub Actions secrets, and incident state in one command before every rehearsal and live demo.

## Setup

Requires Node.js 24+.

```sh
cd packages/reset-org && npm ci
```

Set `GITHUB_TOKEN` (a fine-grained token scoped to `blast-radius-demo` with **Contents**, **Pull requests**, and **Secrets** write access) in the environment or a gitignored `.env` at the repo root.

## Usage

From the repository root:

```sh
# Preview planned actions without mutating anything (works even without GITHUB_TOKEN)
node packages/reset-org/reset-org.ts --dry-run

# First-time setup: seed the 5 org repos from demo/repos/<repo> and tag demo-baseline
node packages/reset-org/reset-org.ts --seed

# Fast one-command reset before each rehearsal / demo:
# closes open PRs, resets main to demo-baseline, deletes fix branches,
# restores dummy NPM_TOKEN secrets, and clears local/remote incident state
node packages/reset-org/reset-org.ts
```

## Options & Environment Variables

- `GITHUB_TOKEN` / `GH_TOKEN`: fine-grained token for `blast-radius-demo`.
- `GITHUB_ORG` / `--org`: target org (default: `blast-radius-demo`).
- `DEMO_REPOS` / `--repos`: comma-separated repos (default: `payments-api,legacy-billing,invoice-worker,customer-portal,reporting-api`).
- `DEMO_BASELINE_TAG` / `--baseline-tag`: clean baseline tag (default: `demo-baseline`).
- `DEMO_DIR` / `--demo-dir`: local demo repos directory used by `--seed` or when `demo-baseline` is missing (default: `demo/repos`).
- `DEMO_SECRET_NAME` / `--secret-name`: Actions secret to restore (default: `NPM_TOKEN`).
- `DEMO_SECRET_REPOS` / `--secret-repos`: repos whose secret is restored (default: `payments-api,invoice-worker`).
- `DEMO_SECRET_VALUE` / `--secret-value`: placeholder value written back to the dummy secret (never printed).
- `STATE_FILE` / `--state-file`: local incident state JSON file(s) to remove (default: checks `.blast-radius/state.json`, `state/incident-state.json`, `data/incident-state.json`).
- `STATE_RESET_URL` / `--state-reset-url` + `STATE_RESET_TOKEN`: optional HTTP endpoint (`POST`) to clear remote incident state.

## Checks

```sh
cd packages/reset-org && npm run typecheck && npm test
```
