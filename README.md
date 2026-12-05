# Blast Radius

An iMessage incident-response agent for npm supply-chain compromises. The lead texts the agent a compromised package; it scans the repos and CI history, opens fix PRs (direct pin PRs, or a Devin session for the hard repo), texts every repo and secret owner in parallel, takes approvals by text, checks each approver against `owners.yaml`, escalates silent owners to a backup, and texts the lead a summary. A browser board shows the incident live.

Built on [Eve](https://eve.dev) (agent runtime on Vercel) with the [Keiki](https://onkeiki.com) Eve extension for iMessage.

## Demo flow

| Step | Who | Text |
| --- | --- | --- |
| 1 | Lead | `date-utils 1.4.1 is compromised` -> scope: 4/5 repos, 4 CI builds (1 with no log, treated as compromised), NPM_TOKEN exposed |
| 2 | Agent | Opens pin PRs (payments-api, web-storefront via npm override, legacy-billing), starts Devin on auth-service, texts owners |
| 3 | Judge 2 | `OK 12` -> rejected: not the owner of payments-api |
| 4 | Lead | `skip legacy-billing` (frozen repo) |
| 5 | Judge 1 | `OK 12` -> merged once CI is green |
| 6 | Judge 2 | `ROTATE 1` -> dummy NPM_TOKEN rotated in all four repos |
| 7 | Agent | Devin PR arrives for auth-service -> Judge 2 `OK 15` |
| 8 | Judge 1 | silent on #13 -> after 3 min the backup is texted and can approve |
| 9 | Lead | `CLOSE` -> final summary |

Failure paths: wrong sender, unclear reply ("maybe"), silent owner, missing CI log, Devin failure/timeout (falls back to a pin PR, marks the repo `needs human`), fix PR CI failure (not merged, stays not fixed, owner texted).

**Real:** iMessage via Keiki, the Eve agent loop, GitHub repos/PRs/merges, the Devin session, the OSV lookup (`check_osv`, e.g. `flatmap-stream@0.1.1`), the GitHub Actions secret API call.
**Staged:** `@br-demo/date-utils` 1.4.1 (harmless, ours) and its advisory (`fixtures/advisories.ts`), CI build logs (`fixtures/ci/builds.ts`).

## Layout

| Path | What |
| --- | --- |
| `agent/` | Eve agent: `instructions.md`, `tools/*` (one file per tool), `extensions/keiki.ts`, `schedules/tick.ts`, `channels/board.ts` |
| `agent/lib/incident.ts` | Incident engine: open, handle message, tick (CI / Devin / escalation), summary |
| `agent/lib/approvals.ts`, `agent/lib/owners.ts` | Reply parser, sender check against `owners.yaml`, escalation |
| `tools/scanner/` | npm lockfile parsing (v1-v3), CI window check, OSV lookup, scope report |
| `tools/risk/` | Risk ranking and next likely targets |
| `tools/fixers/` | Pin edits, GitHub PR/merge client, Devin API client (each with a dry-run twin) |
| `tools/secrets/` | Dummy Actions secret rotation (libsodium sealed box) |
| `shared/` | Contracts, config, incident store (file locally, Upstash/Vercel KV on Vercel), texting |
| `demo/repos/` | The five demo repos (seeded into the demo org) |
| `board/` | Incident board page |
| `scripts/` | `demo`, `reset`, `seed`, `fake-keiki` |

## Run locally

Requires Node 24.

```sh
npm install
npm test            # lockfile, approvals and full incident-flow tests
npm run demo        # replays the whole demo in dry run, printing every text
npx eve dev --no-ui # agent + board at http://localhost:3000/board
```

Without `GITHUB_TOKEN`, `DEVIN_API_KEY` and `KEIKI_API_KEY` everything runs in dry run: PRs and CI are simulated from `demo/repos`, Devin is simulated (`BLAST_DRY_DEVIN=fail|slow` to exercise fallbacks), and outbound texts go to `.data/outbox.jsonl`.

To drive the real agent loop without Keiki, set `AI_GATEWAY_API_KEY` and `KEIKI_SIGNING_SECRET=dev`, start `eve dev`, then `npm run fake-keiki` and send texts as any number:

```sh
curl -XPOST localhost:4100/say -d '{"from":"+15550000001","text":"date-utils 1.4.1 is compromised"}'
```

## Live setup

1. Copy `.env.example` to `.env` and fill it in. Put real phone numbers in `owners.local.yaml` (gitignored) or `OWNERS_YAML`.
2. `npm run seed` creates the five repos in `DEMO_GITHUB_ORG` with a dummy `NPM_TOKEN`.
3. `npx eve link` and `npx eve deploy`, then set the Keiki agent's push `dispatchUrl` to `https://<app>/keiki/v1/dispatch`.
4. Everyone texts the agent's line once (Keiki lines need the contact to message first).
5. `npm run reset` before each rehearsal.
