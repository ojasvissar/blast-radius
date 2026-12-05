"use client";

import { useEffect, useState } from "react";
import { summarize, type Incident, type Snapshot } from "../lib/incident";

type Repo = Incident["repos"][number];
type IconName =
  | "target"
  | "arrow"
  | "refresh"
  | "search"
  | "check"
  | "alert"
  | "branch"
  | "clock"
  | "lock"
  | "external";
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    target: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5" />
        <circle cx="12" cy="12" r="1" />
      </>
    ),
    arrow: (
      <>
        <path d="M5 12h14m-5-5 5 5-5 5" />
      </>
    ),
    refresh: (
      <>
        <path d="M20 7v5h-5M4 17v-5h5" />
        <path d="M6 7a7 7 0 0 1 11-1l3 3M4 15l3 3a7 7 0 0 0 11-1" />
      </>
    ),
    search: (
      <>
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m16 16 4 4" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    alert: (
      <>
        <path d="m12 3 10 18H2L12 3Z" />
        <path d="M12 9v4m0 3v.2" />
      </>
    ),
    branch: (
      <>
        <circle cx="6" cy="5" r="2" />
        <circle cx="6" cy="19" r="2" />
        <circle cx="18" cy="5" r="2" />
        <path d="M6 7v10m0-5c7 0 12-1 12-5" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    lock: (
      <>
        <rect x="5" y="10" width="14" height="11" rx="2" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" />
      </>
    ),
    external: (
      <>
        <path d="M14 3h7v7m0-7-11 11M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

const time = (value: string) =>
  new Date(value).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "UTC",
  });
const windowTime = (value: string) => time(value).slice(0, 5);
const date = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
function Badge({
  children,
  tone = "neutral",
}: {
  children: React.ReactNode;
  tone?: string;
}) {
  return (
    <span className={`badge ${tone}`}>
      <span className="badge-dot" />
      {children}
    </span>
  );
}

function fixLabel(repo: Repo): [string, string] {
  // CI failure always wins over an optimistic merged flag from a producer.
  if (repo.pr?.ci === "failed" || repo.fix === "failed")
    return ["CI failed", "danger"];
  const labels: Record<Repo["fix"], [string, string]> = {
    not_started:
      repo.exposure === "clear"
        ? ["No fix needed", "neutral"]
        : ["Not started", "neutral"],
    in_progress: ["In progress", "blue"],
    awaiting_approval: ["Awaiting approval", "amber"],
    merged: ["Merged", "green"],
    failed: ["CI failed", "danger"],
    needs_human: ["Needs human", "danger"],
    skipped: ["Skipped by lead", "neutral"],
  };
  return labels[repo.fix];
}

function RepoRow({ repo }: { repo: Repo }) {
  const [expanded, setExpanded] = useState(false);
  const [fix, tone] = fixLabel(repo);
  const ciLabels = {
    compromised: "Bad install confirmed",
    unverifiable: "Missing logs · presumed hit",
    clear: "No exposure found",
    pending: "Checking CI window",
  };
  return (
    <>
      <tr className={expanded ? "expanded" : ""}>
        <td>
          <button
            className="repo-button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            aria-controls={`detail-${repo.name}`}
          >
            <span
              className={`repo-icon ${repo.exposure === "affected" ? "hit" : ""}`}
            >
              <Icon name="branch" size={17} />
            </span>
            <span>
              <strong>{repo.name}</strong>
              <small>{repo.owner}</small>
            </span>
            <span className="expand-mark">{expanded ? "−" : "+"}</span>
          </button>
        </td>
        <td>
          <code className={repo.exposure === "affected" ? "bad-version" : ""}>
            {repo.version}
          </code>
          <small className={repo.ci === "unverifiable" ? "warning-text" : ""}>
            {ciLabels[repo.ci]}
          </small>
        </td>
        <td>
          <Badge
            tone={
              repo.exposure === "affected"
                ? "danger"
                : repo.exposure === "clear"
                  ? "green"
                  : "amber"
            }
          >
            {repo.exposure === "affected"
              ? "Affected"
              : repo.exposure === "clear"
                ? "Clear"
                : "Unknown"}
          </Badge>
        </td>
        <td>
          <Badge tone={tone}>{fix}</Badge>
          {repo.pr && (
            <a
              className="pr-link"
              href={repo.pr.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              PR #{repo.pr.number}
              <Icon name="external" size={11} />
              <span>CI {repo.pr.ci}</span>
            </a>
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="detail-row">
          <td colSpan={4} id={`detail-${repo.name}`}>
            <p>{repo.detail}</p>
            {repo.devinUrl && (
              <a href={repo.devinUrl} target="_blank" rel="noopener noreferrer">
                Open Devin session <Icon name="external" size={13} />
              </a>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export function IncidentBoard() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [receivedAt, setReceivedAt] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    async function poll() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      setLoading(true);
      try {
        const response = await fetch("/api/incident", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Feed unavailable");
        const next: Snapshot = await response.json();
        if (active) {
          setSnapshot(next);
          setError(false);
          setReceivedAt(new Date().toISOString());
        }
      } catch {
        if (active) setError(true);
      } finally {
        clearTimeout(timeout);
        if (active) {
          setLoading(false);
          timer = setTimeout(poll, 5000);
        }
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [refresh]);

  const incident = snapshot?.incident;
  const counts = incident ? summarize(incident) : null;
  const repos =
    incident?.repos.filter((repo) => {
      const match = `${repo.name} ${repo.owner}`
        .toLowerCase()
        .includes(query.toLowerCase());
      return (
        match &&
        (filter === "all" ||
          (filter === "affected"
            ? repo.exposure === "affected"
            : ["awaiting_approval", "needs_human", "failed"].includes(
                repo.fix,
              ) || repo.pr?.ci === "failed"))
      );
    }) ?? [];

  return (
    <>
      <header className="site-header">
        <a href="/" className="brand" aria-label="Blast Radius home">
          <span className="brand-mark">
            <Icon name="target" size={25} />
          </span>
          blast radius<span className="brand-period">.</span>
        </a>
        <span className="nav-current">Incident board</span>
        <div className="header-right">
          <span className="read-only">
            <Icon name="lock" size={12} /> Read-only
          </span>
          <span className={`connection ${error ? "offline" : ""}`}>
            <span />
            {error
              ? "Feed interrupted"
              : snapshot?.mode === "live"
                ? "Connected"
                : snapshot
                  ? "Demo workspace"
                  : "Connecting"}
          </span>
        </div>
      </header>
      <main>
        <div className="breadcrumb">
          WORKSPACE <span>/</span> INCIDENTS <span>/</span>{" "}
          <strong>{incident?.id ?? "—"}</strong>
        </div>
        <section className="page-heading">
          <div>
            <div className="eyebrow">
              <span className="tiny-cross">+</span> RESPONSE, IN ONE PLACE
            </div>
            <h1>
              Incident overview<span>.</span>
            </h1>
            <p>
              A clear picture of the exposure. A coordinated path to resolution.
            </p>
          </div>
          <button
            className="refresh-button"
            onClick={() => setRefresh((value) => value + 1)}
            disabled={loading}
          >
            <Icon name="refresh" size={15} />
            {loading ? "Syncing…" : "Refresh"}
          </button>
        </section>

        <div aria-live="polite" className="feed-notice">
          {snapshot?.mode === "demo" && (
            <div className="demo-notice">
              <span>DEMO DATA</span>Staged package, CI logs and response events.
              No live actions are being taken.
            </div>
          )}
          {error && (
            <div className="error-notice" role="alert">
              <Icon name="alert" size={16} />
              {snapshot
                ? `Updates interrupted. Showing the last received snapshot (${receivedAt ? time(receivedAt) : "—"} UTC).`
                : "The incident feed is unavailable. No live state can be displayed."}{" "}
              Retrying automatically.
            </div>
          )}
        </div>

        {!incident || !counts ? (
          <section className="empty-state">
            <Icon name={error ? "alert" : "target"} size={32} />
            <h2>
              {error ? "Waiting for the incident feed" : "Connecting the dots…"}
            </h2>
            <p>
              {error
                ? "Your board will recover automatically when the feed is available."
                : "Loading the latest incident snapshot."}
            </p>
          </section>
        ) : (
          <>
            <section className="incident-strip" aria-label="Incident details">
              <div className="incident-symbol">
                <Icon name="target" size={30} />
              </div>
              <div className="incident-title">
                <div className="incident-meta">
                  {incident.id}
                  <span>·</span>
                  {incident.title}
                </div>
                <h2>
                  {incident.package.name}
                  <code>{incident.package.compromisedVersion}</code>
                </h2>
                <p>
                  Safe version <code>{incident.package.safeVersion}</code>
                  <span>·</span>Attack window{" "}
                  {date(incident.attackWindow.start)}{" "}
                  {windowTime(incident.attackWindow.start)} –{" "}
                  {date(incident.attackWindow.end)}{" "}
                  {windowTime(incident.attackWindow.end)} UTC
                </p>
              </div>
              <div className="incident-state">
                <Badge tone={incident.status === "closed" ? "green" : "amber"}>
                  {incident.status === "closed"
                    ? "Incident closed"
                    : incident.status === "mitigating"
                      ? "Mitigation in progress"
                      : incident.status === "monitoring"
                        ? "Monitoring"
                        : "Investigating"}
                </Badge>
                <small>Opened {time(incident.startedAt)} UTC</small>
              </div>
            </section>

            <section className="metrics" aria-label="Incident summary">
              <article>
                <span className="metric-label">
                  Repositories scanned <Icon name="branch" size={16} />
                </span>
                <div className="metric-value">
                  {counts.scanned.toString().padStart(2, "0")}
                  <span>repos</span>
                </div>
                <p>Across the incident scope</p>
              </article>
              <article className="metric-affected">
                <span className="metric-label">
                  Affected repositories <Icon name="target" size={16} />
                </span>
                <div className="metric-value">
                  {counts.affected.toString().padStart(2, "0")}
                  <span>of {counts.scanned}</span>
                </div>
                <p>
                  {counts.merged} fix{counts.merged === 1 ? "" : "es"} merged ·
                  skipped repos stay affected
                </p>
              </article>
              <article>
                <span className="metric-label">
                  Compromised CI builds <Icon name="clock" size={16} />
                </span>
                <div className="metric-value">
                  {counts.compromisedBuilds.toString().padStart(2, "0")}
                  <span>confirmed</span>
                </div>
                <p>
                  {counts.unverifiableRepos}{" "}
                  {counts.unverifiableRepos === 1 ? "repo" : "repos"} with
                  unverifiable builds
                </p>
              </article>
              <article>
                <span className="metric-label">
                  Exposed secrets <Icon name="lock" size={16} />
                </span>
                <div className="metric-value">
                  {counts.exposedSecrets.toString().padStart(2, "0")}
                  <span>unresolved</span>
                </div>
                <p>Rotation requires owner approval</p>
              </article>
            </section>

            <div className="board-grid">
              <div className="primary-column">
                <section className="panel repo-panel">
                  <div className="panel-heading">
                    <h2>
                      Repository scope <span>{incident.repos.length}</span>
                    </h2>
                    <span className="section-note">
                      Select a repo for details
                    </span>
                  </div>
                  <div className="table-tools">
                    <div
                      className="filters"
                      role="group"
                      aria-label="Filter repositories"
                    >
                      {[
                        ["all", "All repos"],
                        ["affected", "Affected"],
                        ["attention", "Needs attention"],
                      ].map(([key, label]) => (
                        <button
                          key={key}
                          aria-pressed={filter === key}
                          className={filter === key ? "selected" : ""}
                          onClick={() => setFilter(key)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <label className="search">
                      <Icon name="search" size={15} />
                      <input
                        type="search"
                        aria-label="Search repositories or owners"
                        placeholder="Find a repo…"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                    </label>
                  </div>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>REPOSITORY / OWNER</th>
                          <th>VERSION / CI EVIDENCE</th>
                          <th>EXPOSURE</th>
                          <th>RESPONSE</th>
                        </tr>
                      </thead>
                      <tbody>
                        {repos.map((repo) => (
                          <RepoRow
                            key={`${incident.id}:${repo.name}`}
                            repo={repo}
                          />
                        ))}
                        {repos.length === 0 && (
                          <tr>
                            <td colSpan={4} className="no-results">
                              No repositories match this view.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="table-footer">
                    <Icon name="check" size={13} />
                    <span>
                      Read-only visibility. Approvals happen in iMessage.
                    </span>
                    <span>
                      {repos.length} of {incident.repos.length} repos
                    </span>
                  </div>
                </section>

                <section className="panel secrets-panel">
                  <div className="panel-heading">
                    <h2>
                      Secret exposure <span>{incident.secrets.length}</span>
                    </h2>
                    <Icon name="lock" size={17} />
                  </div>
                  {incident.secrets.length === 0 ? (
                    <p className="no-secrets">
                      No secrets reported in this snapshot.
                    </p>
                  ) : (
                    incident.secrets.map((secret) => (
                      <article className="secret-row" key={secret.name}>
                        <span className="secret-icon">
                          <Icon name="lock" size={21} />
                        </span>
                        <div className="secret-description">
                          <div>
                            <code>{secret.name}</code>
                            <Badge
                              tone={
                                secret.status === "rotated" ? "green" : "amber"
                              }
                            >
                              {secret.status.replaceAll("_", " ")}
                            </Badge>
                          </div>
                          <p>{secret.detail}</p>
                          <small>Owner: {secret.owner}</small>
                        </div>
                      </article>
                    ))
                  )}
                </section>
              </div>
              <aside className="panel activity-panel">
                <div className="panel-heading">
                  <h2>Activity</h2>
                  <span className="activity-count">
                    {incident.activity.length}{" "}
                    {incident.activity.length === 1 ? "event" : "events"}
                  </span>
                </div>
                <p className="activity-subtitle">
                  Every decision leaves a trail.
                </p>
                <ol className="timeline">
                  {[...incident.activity]
                    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
                    .map((event) => (
                      <li key={event.id}>
                        <span className={`event-icon ${event.kind}`}>
                          <Icon
                            name={
                              event.kind === "refusal"
                                ? "lock"
                                : event.kind === "escalation"
                                  ? "alert"
                                  : event.kind === "fix"
                                    ? "branch"
                                    : event.kind === "steering"
                                      ? "arrow"
                                      : "check"
                            }
                            size={13}
                          />
                        </span>
                        <div>
                          <div className="event-meta">
                            <span>{event.kind}</span>
                            <time dateTime={event.at}>
                              {time(event.at)} UTC
                            </time>
                          </div>
                          <p>{event.text}</p>
                        </div>
                      </li>
                    ))}
                </ol>
                {incident.activity.length === 0 && (
                  <p className="no-secrets">No activity yet.</p>
                )}
                <div className="activity-footer">
                  <Icon name="clock" size={13} /> All event times in UTC
                </div>
              </aside>
            </div>
            <footer className="page-footer">
              <span>
                <span className="footer-dot" />{" "}
                {snapshot.mode === "demo"
                  ? "Staged snapshot"
                  : "Shared incident state"}{" "}
                <span className="footer-divider">/</span> Updated{" "}
                {time(incident.updatedAt)} UTC
              </span>
              <span>
                {error
                  ? "Connection interrupted"
                  : "Auto-refresh every 5 seconds"}
                <span className="footer-divider">/</span> blast radius.
              </span>
            </footer>
          </>
        )}
      </main>
    </>
  );
}
