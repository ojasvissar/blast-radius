# Blast Radius

**A text-message incident responder for compromised npm packages.**

When a package you depend on is hijacked, you have to find every repo and CI build that pulled it in, open fixes, and get the right people to approve merges and rotate leaked secrets. That usually takes days. With Blast Radius you text one message and the agent handles the coordination over iMessage:

1. **You text it:** `date-utils 1.4.1 is compromised`
2. **It finds the damage:** it scans each repo's `package-lock.json`, the CI builds from the attack window, and the secrets those builds could read.
3. **It opens fixes:** a pin PR for each simple repo, and a [Devin](https://devin.ai) session for any repo that also needs code changes.
4. **It texts each owner** at the same time: *"Reply OK 1 to merge"*, *"Reply ROTATE 4 to rotate NPM_TOKEN"*.
5. **Only the real owner can approve.** The sender's phone number must match `owners.yaml`; approvals from anyone else are refused.
6. **Silent owners get escalated.** After 3 minutes the backup contact is texted.
7. **You stay in charge:** text `STATUS`, `SKIP <repo>` or `CLOSE` at any time. `CLOSE` gets you the final summary.

A live web board at `/board` shows the same progress.

---

## Try it in 2 minutes (no accounts needed)

You need **Node.js 24+**.

```sh
git clone https://github.com/ojasvissar/blast-radius && cd blast-radius
npm install
npm run demo
```

`npm run demo` plays a full incident in your terminal. You'll see every text the agent sends, including a wrong-person approval being refused, a skipped repo, a secret rotation, a Devin fix, and a silent owner escalated to the backup.

Without credentials nothing leaves your machine: PRs, CI and Devin are simulated from the sample repos in `demo/repos/`, and outgoing texts are written to `.data/outbox.jsonl`.

Other local commands:

| Command | What it does |
| --- | --- |
| `npm test` | Runs the test suite |
| `npx eve dev` | Starts the agent locally. The board is at http://localhost:2000/board |
| `npm run fake-keiki` | A local stand-in for iMessage, so you can text the running agent from `curl` (needs a model key, see below) |
| `npm run reset` | Clears the current incident before another run |

---

## Run it for real

### 1. Get the accounts

| What | Why | Env vars |
| --- | --- | --- |
| [Vercel AI Gateway](https://vercel.com/ai-gateway) key | The model behind the agent | `AI_GATEWAY_API_KEY` |
| [Keiki](https://onkeiki.com) agent | iMessage delivery | `KEIKI_API_KEY`, `KEIKI_AGENT_ID`, `KEIKI_SIGNING_SECRET` (optional) |
| GitHub token + an org for the demo repos | Opening, checking and merging PRs, and rotating Actions secrets | `GITHUB_TOKEN`, `DEMO_GITHUB_ORG` |
| Devin API key (service user) | The hard-repo fix | `DEVIN_API_KEY`, `DEVIN_ORG_ID` |
| Upstash / Vercel KV | Shared incident state once deployed (required on Vercel) | `KV_REST_API_URL`, `KV_REST_API_TOKEN` |

Copy `.env.example` to `.env` and fill these in. Any service you leave blank stays simulated.

### 2. Say who owns what

Edit `owners.yaml`, or copy it to `owners.local.yaml`, which git ignores, so real phone numbers stay out of the repo. It lists:

- the incident lead and a backup
- an owner and fix strategy for each repo (`pin` or `devin`, plus `frozen: true` for repos the lead may skip)
- an owner for each secret

### 3. Create the demo repos and deploy

```sh
npm run seed      # creates the 5 demo repos in DEMO_GITHUB_ORG with a dummy NPM_TOKEN
npx eve link      # connect a Vercel project
npx eve deploy
```

In Keiki, set the agent's dispatch URL to `https://<your-app>/keiki/v1/dispatch`. Everyone in `owners.yaml` should text the agent's number once first, because Keiki only starts a conversation with someone who has messaged that number before. If a text can't be delivered, the lead is told.

Run `npm run reset` before each rehearsal. It closes the fix PRs and restores the demo repos.

---

## Advisory watcher

Every 5 minutes, `agent/schedules/watch.ts` checks for new npm malware in [OSV](https://osv.dev) (`MAL-*` entries) and the [GitHub Advisory Database](https://github.com/advisories?query=type%3Amalware+ecosystem%3Anpm). It checks each hit against every repo's lockfile, and when one of your repos uses an affected version it texts the lead once:

```text
Blast Radius watch: MAL-2026-1234 (OSV) reports some-pkg as malicious: ...
Used in: payments-api (some-pkg@2.1.0, direct).
Reply "some-pkg 2.1.0 is compromised" to open an incident.
```

It only warns. Opening an incident, PRs and rotations still need the lead and owners.

- `npm run watch` runs one pass. Add `--reset` to forget which advisories were already sent.
- `WATCH_FEEDS=osv,github` picks the feeds. In dry run the default is `fixture`, the staged demo advisory, so `npm run demo` starts with the agent texting first.
- `WATCH_LOOKBACK_MS` sets how far back the first pass looks (default 24 hours).

## Text commands

| Who | Text | Effect |
| --- | --- | --- |
| Lead | anything naming the package, e.g. `lodash-x 2.1.0 is compromised` | Opens the incident |
| Owner | `OK <n>` | Approves merging fix *n*. It merges once CI is green |
| Owner | `ROTATE <n>` | Approves rotating secret *n* |
| Owner | `NO <n>` | Holds item *n* |
| Lead | `STATUS` | Shows the current summary |
| Lead | `SKIP <repo>` | Leaves a repo alone (e.g. a frozen one) |
| Lead | `CLOSE` | Closes the incident and sends the final summary |

Each number `<n>` is unique within the incident and is shown in the text that asks for it. Replies the agent can't map to exactly one action, such as "maybe later" or "close after CI passes", are treated as unclear, and the agent asks again.

## Safety rules

- Approvals are checked against the sender's phone number from the channel, never against names in the message text.
- A fix merges only after its owner approves **and** CI passes on that exact commit. A PR whose CI fails stays open and is reported as not fixed.
- Secrets are rotated only after their owner approves. Secret values are never logged or texted.
- A CI build with a missing log is treated as compromised.
- If Devin fails or takes too long, the agent opens a pin-only PR and marks the repo "needs human".

## Real vs. staged in the demo

- **Real:** iMessage delivery, the agent, GitHub PRs and merges, the Devin session, the [OSV](https://osv.dev) malware lookup, the GitHub Actions secret update.
- **Staged:** the "compromised" package `@br-demo/date-utils@1.4.1` (harmless), its advisory, and the CI build logs (`fixtures/`).

## Project layout

The root package is the Eve agent; `npm test` and `npm run build` run from here.

```
agent/                 the Eve agent
  instructions.md        how it talks to the lead and owners
  tools/                 tools the model can call
  channels/              iMessage (Keiki) and the /board page
  schedules/             tick (escalations, CI polling) and watch (advisory watcher)
  lib/                   incident engine, approvals, owners.yaml, watcher, board renderer
shared/                types, config, incident storage, texting
tools/
  scanner/               lockfile parsing, CI log check, OSV lookup
  watcher/               OSV + GitHub malware feeds and version-range matching
  fixers/                pin PRs, GitHub client, Devin client
  secrets/               GitHub Actions secret rotation
  risk/                  per-repo risk score
fixtures/              staged advisory and CI builds used by the agent
  osv-style/             the same incident as OSV-style JSON + raw CI logs
demo/                  the five sample repos and the fake @br-demo/date-utils package
scripts/               npm run demo / watch / seed / reset / fake-keiki
test/                  the agent's tests (npm test)
apps/board/            standalone Next.js board (own package.json)
packages/
  lockfile-parser/       standalone npm + pnpm lockfile parser (own package.json)
  reset-org/             standalone GitHub org reset with --seed / --dry-run (own package.json)
owners.yaml            who owns which repo and secret
```

`apps/` and `packages/` are independent: run `npm ci && npm test` inside each one.

Built with [Eve](https://eve.dev) and the [Keiki Eve extension](https://www.npmjs.com/package/@onkeiki/eve).
