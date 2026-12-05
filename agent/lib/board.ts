import type { Incident } from "../../shared/contracts";

export function publicState(incident: Incident | null) {
  if (!incident) return { incident: null };
  const strip = <T extends { phone?: string }>(p: T | undefined) => (p ? { name: (p as { name?: string }).name } : undefined);
  return {
    incident: {
      id: incident.id,
      status: incident.status,
      openedAt: incident.openedAt,
      closedAt: incident.closedAt,
      advisory: incident.advisory,
      lead: strip(incident.lead),
      repos: Object.values(incident.repos),
      secrets: Object.values(incident.secrets),
      approvals: Object.values(incident.approvals).map((a) => ({ ...a, owner: strip(a.owner), backup: strip(a.backup), approvedBy: strip(a.approvedBy), approvers: a.approvers.length })),
      compromisedBuilds: incident.scope?.compromisedBuilds ?? [],
      events: incident.events.slice(-40).reverse(),
    },
  };
}

export function boardHtml() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Blast Radius</title>
<style>
:root{--bg:#0b0d10;--card:#14181d;--line:#232a32;--fg:#e6e9ec;--mute:#8b96a3;--red:#ff5d5d;--amber:#f5b942;--green:#3ecf8e;--blue:#62a8ff}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;align-items:baseline;gap:16px;padding:20px 28px;border-bottom:1px solid var(--line)}
h1{font-size:20px;margin:0}h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--mute);margin:0 0 10px}
.pill{padding:2px 10px;border-radius:99px;font-size:12px;font-weight:600}
.open{background:#3a1414;color:var(--red)}.closed{background:#123224;color:var(--green)}
main{display:grid;grid-template-columns:2fr 1fr;gap:20px;padding:20px 28px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:20px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:8px 6px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-weight:500;border-top:0}
a{color:var(--blue);text-decoration:none}.mute{color:var(--mute)}
.s-merged,.s-rotated,.s-clean,.s-executed{color:var(--green)} .s-held,.s-cancelled{color:var(--mute,#8b8b8b)}.s-ci_failed,.s-needs_human,.s-affected,.s-exposed,.s-failed{color:var(--red)}
.s-awaiting_approval,.s-fix_in_progress,.s-pending,.s-approved{color:var(--amber)}.s-skipped{color:var(--mute)}
.ev{padding:6px 0;border-top:1px solid var(--line)}.ev:first-child{border-top:0}.ev b{font-weight:600;margin-right:6px}
.legend span{margin-right:14px}.real{color:var(--green)}.staged{color:var(--amber)}
@media(max-width:900px){main{grid-template-columns:1fr}}
</style></head><body>
<header><h1>Blast Radius</h1><span id="title" class="mute">No incident yet. Text the agent to start.</span><span id="status"></span><span id="clock" class="mute" style="margin-left:auto"></span></header>
<main><div>
<div class="card"><h2>Repositories</h2><table><thead><tr><th>Repo</th><th>Owner</th><th>Status</th><th>Fix</th></tr></thead><tbody id="repos"></tbody></table></div>
<div class="card"><h2>Secrets &amp; approvals</h2><table><thead><tr><th>#</th><th>Action</th><th>Owner</th><th>Status</th></tr></thead><tbody id="approvals"></tbody></table></div>
<div class="card"><h2>Compromised CI builds</h2><table><tbody id="builds"></tbody></table></div>
</div><div>
<div class="card"><h2>Timeline</h2><div id="events" class="mute">Waiting…</div></div>
<div class="card legend"><h2>Real vs staged</h2>
<div><span class="real">Real:</span> iMessage via Keiki, Eve agent loop, GitHub repos/PRs/merges, Devin session, OSV lookup, Actions secret API</div>
<div style="margin-top:6px"><span class="staged">Staged:</span> compromised @br-demo/date-utils 1.4.1 (harmless, ours), advisory feed, CI build logs</div></div>
</div></main>
<script>
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const label=s=>esc(String(s).replace(/_/g," "));
async function load(){
  const r=await fetch("board/state",{cache:"no-store"});const {incident:i}=await r.json();
  if(!i)return;
  document.getElementById("title").textContent=i.id+" · "+i.advisory.package+"@"+i.advisory.badVersions.join(", ")+" · "+i.advisory.id;
  const st=document.getElementById("status");st.className="pill "+i.status;st.textContent=i.status.toUpperCase();
  const end=i.closedAt?Date.parse(i.closedAt):Date.now();const m=Math.floor((end-Date.parse(i.openedAt))/1000);
  document.getElementById("clock").textContent=Math.floor(m/60)+"m "+String(m%60).padStart(2,"0")+"s";
  document.getElementById("repos").innerHTML=i.repos.map(r=>"<tr><td>"+esc(r.repo)+"</td><td>"+esc(r.owner)+"</td><td class=s-"+r.status+">"+label(r.status)+(r.note?"<div class=mute>"+esc(r.note)+"</div>":"")+"</td><td>"+(r.pr?"<a target=_blank href='"+esc(r.pr.url)+"'>#"+r.pr.number+"</a> <span class=mute>CI "+esc(r.pr.ci)+"</span>":"")+(r.devin?" <a target=_blank href='"+esc(r.devin.url)+"'>Devin</a> <span class=mute>"+esc(r.devin.status)+"</span>":"")+"</td></tr>").join("");
  document.getElementById("approvals").innerHTML=i.approvals.map(a=>"<tr><td>"+(a.kind==="merge"?"OK ":"ROTATE ")+a.ref+"</td><td>"+(a.kind==="merge"?"merge "+esc(a.target):"rotate "+esc(a.target))+"</td><td>"+esc(a.owner?.name)+(a.escalatedAt?" <span class=s-pending>→ "+esc(a.backup?.name)+"</span>":"")+"</td><td class=s-"+a.status+">"+label(a.status)+(a.approvedBy?" <span class=mute>by "+esc(a.approvedBy.name)+"</span>":"")+(a.result?"<div class=mute>"+esc(a.result)+"</div>":"")+"</td></tr>").join("")||"<tr><td class=mute>None</td></tr>";
  document.getElementById("builds").innerHTML=i.compromisedBuilds.map(b=>"<tr><td>"+esc(b.repo)+"</td><td>"+esc(b.buildId)+"</td><td class=s-"+(b.verdict==="unverifiable"?"pending":"failed")+">"+label(b.verdict)+"</td><td class=mute>"+esc(b.secrets.join(", "))+"</td></tr>").join("")||"<tr><td class=mute>None</td></tr>";
  document.getElementById("events").innerHTML=i.events.map(e=>"<div class=ev><b>"+new Date(e.at).toLocaleTimeString()+"</b>"+esc(e.text)+"</div>").join("");
}
load();setInterval(load,2000);
</script></body></html>`;
}
