# Incident board — owner E

A read-only, responsive Next.js app for the projector alongside the lead's
iMessage thread. All files are under `apps/board/`; no changes to `shared/`, no
approval or mutation endpoints, and no dependence on the unmerged fixtures PR.

## Run

Node.js 24+; from `apps/board/`:

```sh
npm ci
npm run dev
```

Open port 3000. With no environment variables, the board displays an explicitly
labeled **DEMO DATA** snapshot aligned with fixtures PR #1 and demo PR #3:
5 repos, 3 affected, 2 confirmed bad CI installs, 1 additional unverifiable
build, and `NPM_TOKEN` exposed. Missing CI logs remain presumed compromised;
skipping a repo does not make it clear. All contacts and response events in
this snapshot are fictional, and it contains no fabricated PR/session links.

```sh
npm test
npm run typecheck
npm run format:check
npm run build
npm start
```

There are no pre-commit hooks on the initial main branch. Dependencies and
versions are locked in `package-lock.json`.

## Live shared-state integration — owner A

`shared/state.ts` does not exist on main at the time of this PR. Rather than
invent its exports or introduce a conflicting shared contract, the only seam
is `lib/state.ts`. The board owns a **read model**, defined and runtime-validated
in `lib/incident.ts`; it is not a replacement for the shared agent state.

1. A exposes a sanitized snapshot from the **same durable store used by the
   agent**, mapped to `incidentSchema`. The upstream response is the incident
   object directly, not wrapped in `{ incident: ... }`.
2. Set `BOARD_STATE_URL` to that HTTPS JSON endpoint. For a private endpoint,
   set `BOARD_STATE_TOKEN`; it is sent server-to-server as a Bearer token.
   Neither variable is a `NEXT_PUBLIC_` variable or returned to the browser.
3. The browser polls the board's own `GET /api/incident` after each request,
   with a five-second delay. Requests are uncached and bounded by a timeout.

For example, a producer returns this shape (see `lib/demo.ts` for a complete,
validated five-repo snapshot):

```ts
import type { Incident } from "<path-to-board>/lib/incident";

const snapshot: Incident = {
  id: "BR-001",
  title: "Supply-chain incident",
  status: "investigating", // investigating | mitigating | monitoring | closed
  startedAt: "2026-12-05T11:31:00Z",
  updatedAt: "2026-12-05T11:31:00Z",
  package: {
    name: "@br-demo/date-utils",
    compromisedVersion: "1.4.1",
    safeVersion: "1.4.2",
  },
  attackWindow: {
    start: "2026-12-05T09:00:00Z",
    end: "2026-12-05T11:00:00Z",
  },
  repos: [], // name, owner (display name only), version, exposure, ci,
  // compromisedBuilds, fix, detail; optional pr and devinUrl
  secrets: [], // name (never value), owner, status, detail
  activity: [], // id, at (ISO timestamp), kind, text
};
// Return Response.json(snapshot) from the agent's authenticated state endpoint.
```

Unknown properties are stripped at the API boundary, including nested repo
fields; all display strings must already be sanitized by the producer. Never
include secret values, phone numbers or approval payloads in display strings.
PR links must be `https://github.com/<owner>/<repo>/pull/<number>` and Devin links
must be `https://app.devin.ai/sessions/<id>`. The board never marks a failed CI
check as fixed. Only a producer-confirmed `merged` state means merged.

If the configured feed fails or its schema is invalid, the API returns 503;
the UI retains the last received snapshot with a conspicuous interrupted-feed
banner and retries. On first-load failure, it shows an unavailable state.
**It never falls back from live mode to demo data.** With no active incident,
the producer can return an empty scope with an investigating status; there is
no invented current incident in live mode.

The board does not use filesystem writes or process-local agent state, which
would diverge between Vercel instances. Loopback HTTP is allowed only for local
development. Upstream redirects are rejected to avoid forwarding credentials.

## Vercel — deployment owner A

Connect this repository to a Vercel project and set:

| Setting          | Value           |
| ---------------- | --------------- |
| Root Directory   | `board`         |
| Framework Preset | Next.js         |
| Node.js Version  | 24.x            |
| Install Command  | `npm ci`        |
| Build Command    | `npm run build` |
| Output Directory | Next.js default |

No custom `vercel.json` or external font service is required. Each branch gets
the project's normal preview deployment; this PR does not create a Vercel
project or touch the agent's production deployment. Configure the two
server-side variables in both Preview and Production to enable live state.
Leave them unset only for the clearly marked staged demo.

Enable Vercel Deployment Protection for any workspace containing non-demo
incident information. This app is a **read-only viewer, not an authentication
system**; its same-origin JSON endpoint exposes the same display data as the
page. Upstream authentication alone does not make the board private.

### Preview smoke check

- Check the DEMO DATA label, scope counts, secret escalation and refusal events.
- Filter affected/attention repos, search by repo or owner, expand repo details.
- Point a preview at a test state producer; change PR CI, approvals, secret
  status and incident status, and confirm the board updates without reloading.
- Stop the producer: the board must show the last snapshot as interrupted,
  not revert to staged data. Restore it and confirm automatic recovery.
- Check the layout on a phone; the wide repo table scrolls inside its panel.

The fake dispatcher is owned outside `apps/board/`; it must write the shared store
used by the configured producer to drive these live checks end to end.
