# Blast Radius demo fixtures

Everything here is staged. The advisory is fictional, the bad package version is a harmless marker, and the logs contain no credentials. The phone numbers are reserved examples; replace them only in a local copy before a live rehearsal.

- `advisory-feed.json`: an array of OSV-style advisories. The staged advisory affects npm package `@br-demo/date-utils` at `1.4.1` and lists `1.4.2` as the fix. Read `database_specific.attack_window` for the UTC interval, start inclusive and end exclusive; `published` and `modified` are advisory metadata.
- `ci-runs.json`: an array of synthetic GitHub Actions runs, keyed by the combination of `repo` and `runId`. Each includes the workflow, UTC start/end, and commit SHA. Paths are relative to this directory. A missing log has `logExists: false` and `logPath: null`.
- `ci-logs/*.txt`: timestamped log excerpts. The `npm ci` step shows environment variable names with masked values, and the subsequent `npm ls` output shows the installed version.
- `owners.yaml`: example repo and secret owners (maps keyed by full repo name or secret name), a backup escalation contact, and the incident lead.
- `fixtures.test.mjs`: validates the log index and checks the expected CI findings. Run `node --test fixtures/osv-style/fixtures.test.mjs` from the repo root.

## Answer key

**5 repos scanned, 3 affected, 2 CI builds confirmed to have installed `1.4.1` during the window, and `NPM_TOKEN` exposed.** A third run is treated as compromised because its log is missing, not counted among the two confirmed installations.

All repos below are in `blast-radius-demo`. The lockfile column is the expected demo state, not data from the CI log fixtures.

| Repo | Expected lockfile | CI evidence |
| --- | --- | --- |
| `payments-api` | `1.4.1` | 4101: good before the window; 4102: bad in the window, with `NPM_TOKEN` |
| `legacy-billing` | `1.4.1` | 4103: overlaps the window, log missing; presume compromised and report why |
| `invoice-worker` | `1.4.1` | 4104: bad in the window, with `NPM_TOKEN`; 4105: bad version but outside the staged window |
| `customer-portal` | `1.4.0` | 4106: good version in the window |
| `reporting-api` | `1.4.2` | 4107: fixed version after the window |

The window is **2026-12-05 09:00–11:00 UTC**. For a logged run, use the `npm ci` step timestamp with the installed version; for a missing log, flag the run if its interval overlaps the window. `NPM_TOKEN` is observed in runs 4102 and 4104, but there is no evidence to name a secret from run 4103.
