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
      // Direct vs transitive exposure per repo, so the board can show "pulled in by a dependency".
      scope: incident.scope ? { findings: incident.scope.findings.map((f) => ({ repo: f.repo, affected: f.affected, direct: f.direct })) } : undefined,
      events: incident.events.slice(-40).reverse(),
    },
  };
}

/** The read-only incident board served at /board. It polls /board/state every 2 seconds. */
export function boardHtml() {
  return BOARD_HTML;
}

const BOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Blast Radius · Incident board</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@500&family=Instrument+Sans:wght@400;500;600&family=Martian+Mono:wght@300;400;500&display=swap">
<style>
/* VOICE: a plain, calm incident page a first-time visitor reads in seconds.
   IDEA: one incident overview: what package, how many repos, which ones, what happened.
   PICTURE: the repository scope table is the centrepiece; four counts above it, activity beside it.
   COLOUR and TYPE: #0a0a0a ground, #111 cards, red affected, amber waiting, blue in progress, green done; Instrument Sans, Martian Mono for versions.
   LAYOUT: top bar, title, demo strip, incident card, 4 counts, table + secret card left, activity right. */
:root{color-scheme:dark;--bg:#0a0a0a;--card:#111;--line:#1f1f1f;--ink:#ededed;--mute:#8a8a8a;--dim:#555;--red:#ff4b2b;--grn:#3ecf8e;--amb:#f5b83d;--blu:#7aa2ff}
*{box-sizing:border-box;min-width:0}[hidden]{display:none!important}html,body{background:var(--bg)}
body{margin:0;color:var(--ink);font:14px/1.5 "Instrument Sans",ui-sans-serif,system-ui,sans-serif;overflow-x:clip;-webkit-font-smoothing:antialiased}
.mono,code{font-family:"Martian Mono",ui-monospace,Menlo,monospace}
.wrap{width:min(1360px,100% - 40px);margin:0 auto}
@media(min-width:1001px){.rcol{position:relative;align-self:stretch}.act{position:absolute;inset:0;display:flex;flex-direction:column}.act .tl{flex:1;min-height:0;max-height:none!important}}
button,input{font:inherit;color:inherit}
button{min-height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:transparent;cursor:pointer;font-size:13px}
button:hover{background:#181818;border-color:#333}button:disabled{opacity:.35;cursor:default}:focus-visible{outline:2px solid var(--blu);outline-offset:2px}
a{color:var(--ink);text-decoration:underline;text-decoration-color:#444;text-underline-offset:3px}a:hover{text-decoration-color:var(--ink)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px}
.dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--c);flex:none}
.tag{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:6px;font-size:12px;white-space:nowrap;color:color-mix(in srgb,var(--c) 80%,#fff);background:color-mix(in srgb,var(--c) 12%,transparent);border:1px solid color-mix(in srgb,var(--c) 30%,transparent)}
.rip{transform-box:fill-box;transform-origin:center;animation:rip 2.6s cubic-bezier(.2,.6,.3,1) infinite}.rip.b2{animation-delay:1.3s}
@keyframes rip{from{transform:scale(1);opacity:.85}to{transform:scale(4.2);opacity:0}}
.tag.live .dot{animation:ping 1.6s infinite;color:var(--c)}
@keyframes ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,currentColor 65%,transparent)}100%{box-shadow:0 0 0 7px transparent}}
.chg td{animation:flash 1.6s ease-out}@keyframes flash{from{background:color-mix(in srgb,var(--fc,#f5b83d) 14%,transparent)}to{background:transparent}}
.tl li.new .ev{animation:slide .5s ease-out}.tl li.new .ic{animation:pop 1.2s ease-out}@keyframes slide{from{opacity:0;transform:translateX(8px)}}@keyframes pop{0%{box-shadow:0 0 0 0 var(--c)}100%{box-shadow:0 0 0 10px transparent}}
.scan{position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--c) 7%,transparent),transparent);transform:translateX(-100%);animation:scan 4.5s ease-in-out infinite}@keyframes scan{to{transform:translateX(100%)}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
</style>
</head>
<body>

<style>
.top{border-bottom:1px solid var(--line)}
.top .wrap{display:flex;align-items:stretch;gap:32px;min-height:52px}
.brand{display:flex;align-items:center;gap:9px;font:500 15px Unbounded,"Instrument Sans",sans-serif;letter-spacing:-.02em;white-space:nowrap}
.tab{display:flex;align-items:center;white-space:nowrap;font-size:13.5px;border-bottom:2px solid var(--ink);margin-bottom:-1px;padding:0 4px}
.right{margin-left:auto;display:flex;align-items:center;gap:20px;font-size:13px;color:var(--mute)}
.right span{display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
@media(max-width:560px){.right .ro{display:none}.top .wrap{gap:16px}.right .demo-ws{display:none}.ch .r{display:none}}
</style>
<header class="top"><div class="wrap">
  <div class="brand"><svg width="24" height="24" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23" fill="none" stroke="#3a3a3a" stroke-width="2.5"/><circle cx="26" cy="26" r="14" fill="none" stroke="#5a5a5a" stroke-width="2.5"/><circle cx="26" cy="26" r="6" fill="#ff4b2b"/><line x1="26" y1="26" x2="42.3" y2="9.7" stroke="#ededed" stroke-width="2.5" stroke-linecap="round"/></svg>blast radius</div>
  <nav class="tab" aria-current="page">Incident board</nav>
  <div class="right"><span class="ro">Read-only</span><span class="demo-ws"><span class="tag live" style="--c:var(--grn);background:none;border:0;padding:0;color:var(--mute)"><i class="dot"></i>Live</span></span></div>
</div></header>

<style>
.title{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:22px 0 16px}
h1{margin:0;font-size:30px;line-height:1.1;font-weight:500;letter-spacing:-.03em}
.crumb{font-size:12px;color:var(--mute)}.crumb b{color:var(--ink);font-weight:500}
.demo{margin-left:auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:5px 6px 5px 10px;border-radius:9px;background:#131313;border:1px solid var(--line);font-size:13px;color:var(--mute)}
.demo .badge{font:400 10px "Martian Mono",monospace;padding:2px 6px;border:1px solid #3a3a3a;border-radius:4px;color:var(--ink)}
.demo b{color:var(--ink);font-weight:500;max-width:46ch;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:inline-block;vertical-align:bottom}.demo .ctl{display:flex;gap:5px}@media(max-width:900px){.demo{margin-left:0;width:100%}.demo b{max-width:none;white-space:normal}}.demo .ctl button{min-height:28px;padding:0 10px}
</style>
<main class="wrap">
  <div class="title"><h1>Incident overview</h1><span class="crumb">Incidents / <b class="mono" id="crumbId">–</b></span>
  <div class="demo" id="demo" aria-live="polite"><span class="badge tag live" id="liveBadge" style="--c:var(--grn)"><i class="dot"></i>LIVE</span><span><b id="stepTxt">Connecting…</b></span></div></div>

<style>
.inc{position:relative;overflow:hidden;display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;padding:16px 20px;background:linear-gradient(120deg,#1a1110,#111 55%)}
.inc .ico{width:48px;height:48px;border-radius:12px;display:grid;place-items:center;background:#1c1c1c;border:1px solid #2a2a2a}
.inc .k{font-size:12px;color:var(--mute)}.inc h2{display:flex;align-items:center;gap:10px;margin:2px 0;font-size:22px;letter-spacing:-.02em;font-weight:500;letter-spacing:-.01em}
.inc h2 code{font-size:12px;padding:1px 7px;border-radius:5px;color:var(--red);background:#2a1310;border:1px solid #4a1d16}
.inc .s{font-size:12.5px;color:var(--mute)}.inc .s code{color:var(--ink)}
.inc .st{margin-left:auto;text-align:right;display:grid;gap:5px;justify-items:end}.inc .st small{color:var(--mute);font:12px "Martian Mono",monospace}
@media(max-width:640px){.inc .st{margin-left:0;justify-items:start;text-align:left}}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:12px}
@media(max-width:900px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
.stat{padding:14px 18px}.stat.hl{border-color:#4a2a14;background:linear-gradient(160deg,#1a130c,#111 60%)}
.stat .l{font-size:12.5px;color:var(--mute)}
.stat b{display:block;margin:6px 0 4px;font:400 27px/1.1 "Martian Mono",monospace;font-variant-numeric:tabular-nums}.stat b span{font:400 12.5px "Instrument Sans",sans-serif;color:var(--mute);margin-left:8px}
.stat small{font-size:12px;color:var(--mute)}
</style>
  <div class="card inc" id="inc"></div>
  <div class="stats" id="stats"></div>

<style>
.grid{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:14px;margin:14px 0 36px;align-items:start}
@media(max-width:1000px){.grid{grid-template-columns:minmax(0,1fr)}}
.left{display:grid;gap:12px}.rcol{display:flex;flex-direction:column;gap:12px}
.ch{display:flex;align-items:center;gap:10px;padding:16px 16px 0;font-size:17px;font-weight:500;letter-spacing:-.01em}
.ch .n{font:12px "Martian Mono",monospace;color:var(--mute);border:1px solid var(--line);border-radius:5px;padding:0 6px}.ch .r{margin-left:auto;font-size:12px;font-weight:400;color:var(--mute)}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 16px 10px}
.flt button{border:0;min-height:28px;font-size:12.5px;color:var(--mute)}.flt button[aria-pressed=true]{background:#1d1d1d;color:var(--ink)}
.bar input{margin-left:auto;width:190px;min-height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--line);background:#0c0c0c;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th{position:sticky;top:0;z-index:1;text-align:left;font-weight:400;font-size:11.5px;color:var(--mute);padding:7px 12px;background:#0d0d0d;border-block:1px solid var(--line)}
th:first-child,td:first-child{padding-left:16px}
td{padding:8px 12px;border-bottom:1px solid #1a1a1a;vertical-align:middle}
td small{display:block;font-size:11.5px;color:var(--mute)}
.ri{display:flex;align-items:center;gap:12px}.ri .b{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--c) 10%,#151515);border:1px solid color-mix(in srgb,var(--c) 28%,#222)}
.ri .b svg{width:15px;height:15px;stroke:color-mix(in srgb,var(--c) 75%,#fff);fill:none;stroke-width:1.7;stroke-linecap:round}
.ver{font:12px "Martian Mono",monospace}
.exp{width:28px;min-height:28px;padding:0;border:0;color:var(--mute);font-size:16px}
tr.more td{background:#0d0d0d;padding:10px 16px;font-size:13px;color:var(--mute)}tr.more b{color:var(--ink);font-weight:500}
tr.more dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 14px;margin:0}tr.more dd{margin:0;color:var(--ink)}
.foot{display:flex;justify-content:space-between;gap:10px;padding:9px 16px;border-top:1px solid var(--line);font-size:12px;color:var(--mute)}
@media(max-width:700px){.bar input{margin-left:0;width:100%}thead{display:none}#rows tr:not(.more){display:grid;grid-template-columns:1fr auto;gap:6px;padding:12px 16px;border-bottom:1px solid #1a1a1a}#rows td{border:0;padding:0}#rows td:first-child{padding:0}}
.sec{margin:10px 16px 14px;padding:10px 12px;border-radius:10px;display:flex;gap:14px;background:#131313;border:1px solid var(--line)}
.sec .b{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;flex:none;background:#1b1b1b}
.sec p{margin:4px 0 0;font-size:12.5px;color:var(--mute)}.sec small{display:block;margin-top:4px;color:var(--mute);font-size:12px}
</style>
  <div class="grid">
    <div class="left">
      <section class="card scope">
        <div class="ch">Repository scope<span class="n" id="repoN">0</span><span class="r">Select a repo for details</span></div>
        <div class="bar"><div class="flt" role="group" aria-label="Filter repos"><button type="button" data-f="all" aria-pressed="true">All repos</button><button type="button" data-f="hit" aria-pressed="false">Affected</button><button type="button" data-f="att" aria-pressed="false">Needs attention</button></div><input id="q" type="search" placeholder="Find a repo…" aria-label="Find a repo"></div>
        <div class="tw" style="overflow-x:auto"><table><thead><tr><th>Repository / owner</th><th>Version / CI evidence</th><th>Exposure</th><th>Response</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
        <div class="foot"><span>Read-only. Approvals happen in iMessage.</span><span id="shown"></span></div>
      </section>
      <section class="card"><div class="ch">Secret exposure<span class="n" id="secN">0</span></div><div id="secs"></div></section>
    </div>
    <div class="rcol">

<style>
.act{padding-bottom:6px}.act .sub{padding:2px 16px 0;margin:0;font-size:12.5px;color:var(--mute)}
.tl{list-style:none;margin:10px 0 0;padding:0 16px;max-height:520px;overflow:auto}
.tl li{display:grid;grid-template-columns:26px minmax(0,1fr);gap:10px;padding-bottom:12px;position:relative}
.tl li::before{content:"";position:absolute;left:12.5px;top:28px;bottom:2px;width:1px;background:#262626}.tl li:last-child::before{display:none}
.tl .ic{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--c) 12%,#141414);border:1px solid color-mix(in srgb,var(--c) 30%,#242424);color:var(--c);font-size:12px}
.tl .h{display:flex;justify-content:space-between;gap:8px;font:400 10px "Martian Mono",monospace;letter-spacing:.04em;color:var(--mute);padding-top:6px}.tl .h b{color:var(--c);font-weight:500}
.tl p{margin:3px 0 0;font-size:12.5px;line-height:1.5}
.act .ft{border-top:1px solid var(--line);padding:8px 16px 2px;font-size:12px;color:var(--mute)}
</style>
    <aside class="card act"><div class="ch">Activity<span class="r" id="evN"></span></div><p class="sub">Every decision leaves a trail.</p><ul class="tl" id="tl"></ul><div class="ft">Times in your local time zone</div></aside>
    </div>
  </div>
</main>

<script>
{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const okUrl=u=>typeof u==='string'&&/^https:\\/\\/(github\\.com|app\\.devin\\.ai)\\//.test(u);
const short=n=>String(n||'').replace(/ \\((incident lead|backup on-call)\\)$/,'');
const C={red:'var(--red)',grn:'var(--grn)',amb:'var(--amb)',blu:'var(--blu)',dim:'#777'};
const RESP={clean:['No fix needed',C.dim],affected:['Not started',C.red],fix_in_progress:['In progress',C.blu],awaiting_approval:['Awaiting approval',C.amb],merged:['Fixed',C.grn],ci_failed:['CI failed',C.red],needs_human:['Needs a human',C.red],skipped:['Skipped by lead',C.dim]};
const EK={opened:['Incident',C.red,'!'],scope:['Scan',C.red,'◎'],pr:['Fix',C.blu,'↗'],devin:['Fix',C.blu,'↗'],merged:['Merged',C.grn,'✓'],rotated:['Rotation',C.grn,'✓'],approved:['Approval',C.grn,'✓'],rejected:['Refusal',C.red,'✕'],escalated:['Escalation',C.amb,'!'],skip:['Steering',C.dim,'→'],closed:['Closed',C.grn,'✓']};
const tm=d=>new Date(d).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const dt=d=>new Date(d).toLocaleString([],{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const two=n=>String(n).padStart(2,'0');
let inc=null,lastJson=null,okAt=0,fail=false,filt='all',open=null,prevSt={},seen=null,prevN={};

function render(){
  const i=inc;
  $('crumbId').textContent=i?i.id:'none open';
  if(!i){
    $('inc').innerHTML=\`<div class="ico">\${mark('#3ecf8e',true)}</div><div><div class="k">No open incident</div><h2>All quiet</h2><div class="s">The agent checks OSV and GitHub advisories every 5 minutes.</div></div><div class="st"><span class="tag" style="--c:var(--grn)"><i class="dot"></i>Watching</span></div>\`;
    $('stats').innerHTML=stat('Repositories scanned','–','','')+stat('Affected repositories','–','','')+stat('Compromised CI builds','–','','')+stat('Exposed secrets','–','','');
    $('rows').innerHTML='<tr><td colspan="5" style="color:var(--mute)">Repos appear once an incident is scanned.</td></tr>';$('repoN').textContent=0;$('shown').textContent='';
    $('secs').innerHTML='<p style="padding:14px 20px 20px;margin:0;color:var(--mute)">Nothing exposed.</p>';$('secN').textContent=0;
    $('tl').innerHTML='<li style="display:block;color:var(--mute)">No events yet.</li>';$('evN').textContent='';return}
  const repos=i.repos||[],find=i.scope?.findings||[],builds=i.compromisedBuilds||[],secrets=i.secrets||[],apps=i.approvals||[];
  const f=r=>find.find(x=>x.repo===r.repo),hit=r=>f(r)?f(r).affected:r.status!=='clean';
  const affected=repos.filter(hit),merged=repos.filter(r=>r.status==='merged'),pend=apps.filter(a=>a.status==='pending'||a.status==='held');
  const closed=i.status==='closed';
  const [stW,stC]=closed?['Closed',C.grn]:pend.length?['Awaiting approval',C.amb]:repos.some(r=>r.status==='fix_in_progress')?['Mitigation in progress',C.blu]:['Ready to close',C.grn];
  $('inc').innerHTML=\`\${closed?'':\`<span class="scan" style="--c:\${stC}"></span>\`}<div class="ico">\${mark(closed?'#3ecf8e':'#ff4b2b',!closed)}</div><div><div class="k">\${esc(i.id)} · Supply-chain incident</div><h2>\${esc(i.advisory.package)} <code>\${esc(i.advisory.badVersions.join(', '))}</code></h2><div class="s">Safe version <code>\${esc(i.advisory.safeVersion)}</code> · Attack window \${esc(dt(i.advisory.windowStart))} – \${esc(dt(i.advisory.windowEnd))}</div></div><div class="st"><span class="tag\${closed?'':' live'}" style="--c:\${stC}"><i class="dot"></i>\${stW}</span><small>Opened \${esc(tm(i.openedAt))}\${closed&&i.closedAt?' · closed '+esc(tm(i.closedAt)):''}</small></div>\`;
  const unv=builds.filter(b=>b.verdict==='unverifiable'),conf=builds.length-unv.length,openSec=secrets.filter(s=>s.status!=='rotated');
  $('stats').innerHTML=stat('Repositories scanned',two(repos.length),'repos','Across the incident scope')
    +stat('Affected repositories',two(affected.length),'of '+repos.length,\`\${merged.length} fixes merged\${repos.some(r=>r.status==='skipped')?' · skipped repos stay affected':''}\`,true)
    +stat('Compromised CI builds',two(conf),'confirmed',unv.length?\`\${unv.length} more with missing logs, presumed hit\`:'In the attack window')
    +stat('Exposed secrets',two(openSec.length),openSec.length?'unresolved':'all rotated',openSec.length?'Rotation needs owner approval':\`\${secrets.length} rotated with approval\`);
  const att=r=>['affected','awaiting_approval','ci_failed','needs_human','fix_in_progress'].includes(r.status);
  const q=$('q').value.trim().toLowerCase();
  const list=repos.filter(r=>(filt==='all'||(filt==='hit'?hit(r):att(r)))&&(!q||(r.repo+' '+r.owner).toLowerCase().includes(q)));
  $('repoN').textContent=repos.length;$('shown').textContent=\`\${list.length} of \${repos.length} repos\`;
  $('rows').innerHTML=list.map(r=>{
    const h=hit(r),bl=builds.filter(b=>b.repo===r.repo),u=bl.some(b=>b.verdict==='unverifiable'),[rw,rc]=RESP[r.status]||RESP.clean;
    const a=pend.find(x=>x.target===r.repo),via=f(r)&&!f(r).direct&&h;
    const ev=!h?'Not installed':u?'Missing logs · presumed hit':bl.length?'Bad install confirmed':via?'Pulled in by a dependency':'No CI build in window';
    const sub=a?\`\${a.escalatedAt?short(a.backup?.name):short(a.owner?.name)} replies OK \${a.ref}\`:r.pr?\`PR #\${r.pr.number}\`:r.devin&&r.status==='fix_in_progress'?'Devin is on it':'';
    const isOpen=open===r.repo;
    const chg=prevSt[r.repo]!==undefined&&prevSt[r.repo]!==r.status;return \`<tr data-repo="\${esc(r.repo)}" class="\${chg?'chg':''}" style="cursor:pointer;--fc:\${rc}"><td><div class="ri"><span class="b" style="--c:\${h?C.red:C.grn}"><svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 8v8M18 10c0 4-6 3-10 6"/></svg></span><span>\${esc(r.repo)}<small>\${esc(short(r.owner))}</small></span></div></td>
      <td><span class="ver" style="color:\${h?'var(--red)':'var(--mute)'}">\${h?esc(i.advisory.badVersions[0]):'—'}</span><small style="\${u?'color:var(--amb)':''}">\${esc(ev)}</small></td>
      <td><span class="tag" style="--c:\${h?C.red:C.grn}"><i class="dot"></i>\${h?'Affected':'Clear'}</span></td>
      <td><span class="tag\${['awaiting_approval','fix_in_progress'].includes(r.status)?' live':''}" style="--c:\${rc}"><i class="dot"></i>\${esc(rw)}</span>\${sub?\`<small style="display:inline;margin-left:8px">\${esc(sub)}</small>\`:''}</td>
      <td style="width:40px"><button class="exp" type="button" aria-expanded="\${isOpen}" aria-label="Details for \${esc(r.repo)}">\${isOpen?'–':'+'}</button></td></tr>\`
     +(isOpen?\`<tr class="more"><td colspan="5"><dl>
      <dt>Fix</dt><dd>\${r.pr?\`\${okUrl(r.pr.url)?\`<a href="\${esc(r.pr.url)}" target="_blank" rel="noopener">PR #\${esc(r.pr.number)}</a>\`:'PR #'+esc(r.pr.number)} · \${r.pr.source==='devin'?'written by Devin':'version pin to '+esc(i.advisory.safeVersion)} · CI \${esc(r.pr.ci)}\`:r.devin?\`\${okUrl(r.devin.url)?\`<a href="\${esc(r.devin.url)}" target="_blank" rel="noopener">Devin session</a>\`:'Devin session'} · \${esc(r.devin.status)}\`:'None needed'}</dd>
      <dt>Approval</dt><dd>\${apps.filter(x=>x.target===r.repo).map(x=>\`OK \${esc(x.ref)}: \${esc(x.status==='executed'?'approved by '+short(x.approvedBy?.name):x.status==='cancelled'?'not needed':x.escalatedAt?'escalated to '+short(x.backup?.name):'waiting on '+short(x.owner?.name))}\`).join('<br>')||'None needed'}</dd>
      <dt>CI builds</dt><dd>\${bl.map(b=>\`\${esc(b.buildId)} · \${b.verdict==='unverifiable'?'log missing':'installed '+esc(i.advisory.badVersions[0])} · \${esc(dt(b.startedAt))}\`).join('<br>')||'None in the attack window'}</dd>
      \${via?\`<dt>How</dt><dd>Pulled in through \${esc(((i.nextTargets||[]).find(t=>t.dependsOnCompromised&&t.repos.includes(r.repo))||{}).package||'another package')}</dd>\`:''}\${r.note?\`<dt>Note</dt><dd>\${esc(r.note)}</dd>\`:''}</dl></td></tr>\`:'')}).join('')||'<tr><td colspan="5" style="color:var(--mute)">No repos match.</td></tr>';
  $('secN').textContent=secrets.length;
  $('secs').innerHTML=secrets.map(s=>{const a=apps.find(x=>x.kind==='rotate'&&x.target===s.name),c=s.status==='rotated'?C.grn:a?.escalatedAt?C.amb:s.status==='awaiting_approval'?C.amb:C.red;
    const w=s.status==='rotated'?'rotated':a?.escalatedAt?'escalated':s.status==='awaiting_approval'?'awaiting approval':'exposed';
    const txt=s.status==='rotated'?\`Rotated in \${s.repos.length} repos after \${esc(short(a?.approvedBy?.name||s.owner))} approved.\`:\`Readable by CI in \${esc(s.repos.join(', '))}. Not rotated without approval\${a?\`; \${esc(short(a.escalatedAt?a.backup?.name:s.owner))} replies ROTATE \${esc(a.ref)}\`:''}.\`;
    return \`<div class="sec"><span class="b"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="\${c}" stroke-width="1.7" stroke-linecap="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></span><div><code>\${esc(s.name)}</code> <span class="tag" style="--c:\${c};margin-left:6px"><i class="dot"></i>\${w}</span><p>\${txt}</p><small>Owner: \${esc(short(s.owner))}</small></div></div>\`}).join('')||'<p style="padding:14px 20px 20px;margin:0;color:var(--mute)">No secrets exposed.</p>';
  const evs=i.events||[];$('evN').textContent=plural(evs.length,'event');
  const first=seen===null;seen=seen||new Set();$('tl').innerHTML=evs.map(e=>{const[k,c,g]=EK[e.kind]||[e.kind,C.dim,'·'];const key=e.at+e.text,nw=!first&&!seen.has(key);return \`<li class="\${nw?'new':''}"><span class="ic" style="--c:\${c}">\${g}</span><div><div class="h" style="--c:\${c}"><b>\${esc(k.toUpperCase())}</b><span>\${esc(tm(e.at))}</span></div><p>\${linkify(tidy(e))}</p></div></li>\`}).join('');
  evs.forEach(e=>seen.add(e.at+e.text));repos.forEach(r=>prevSt[r.repo]=r.status);countUp();
}
const plural=(n,w)=>n+' '+w+(n===1?'':'s');
function countUp(){if(matchMedia('(prefers-reduced-motion:reduce)').matches)return;document.querySelectorAll('.stat b').forEach(b=>{const lbl=b.parentElement.querySelector('.l').textContent,t=b.firstChild,to=parseInt(t.textContent,10);if(isNaN(to)){prevN[lbl]=undefined;return}const from=prevN[lbl];prevN[lbl]=to;if(from===undefined||from===to)return;const t0=performance.now();const tick=n=>{const k=Math.min(1,(n-t0)/600),v=Math.round(from+(to-from)*(1-Math.pow(1-k,3)));t.textContent=String(v).padStart(2,'0');if(k<1)requestAnimationFrame(tick)};requestAnimationFrame(tick)})}
function stat(l,n,u,s,hl){return \`<div class="card stat\${hl?' hl':''}"><div class="l">\${l}</div><b style="\${hl&&n!=='00'&&n!=='–'?'color:var(--amb)':''}">\${esc(n)}<span>\${esc(u)}</span></b><small>\${esc(s)}</small></div>\`}
function mark(c,live){return \`<svg width="30" height="30" viewBox="0 0 52 52" aria-hidden="true" style="overflow:visible">\${live?\`<circle class="rip" cx="26" cy="26" r="6" fill="none" stroke="\${c}" stroke-width="1.5"/><circle class="rip b2" cx="26" cy="26" r="6" fill="none" stroke="\${c}" stroke-width="1.5"/>\`:''}<circle cx="26" cy="26" r="22" fill="none" stroke="#444" stroke-width="2.5"/><circle cx="26" cy="26" r="13" fill="none" stroke="#666" stroke-width="2.5"/><circle cx="26" cy="26" r="6" fill="\${c}"/></svg>\`}
function linkify(t){return String(t).split(/(https:\\/\\/\\S+)/).map(p=>{if(!/^https:\\/\\//.test(p))return esc(p);const u=p.replace(/[).,]+$/,'');if(!okUrl(u))return esc(p);const pr=u.match(/\\/pull\\/(\\d+)/);return \`<a href="\${esc(u)}" target="_blank" rel="noopener">\${pr?'PR #'+pr[1]:'Devin session'}</a>\`}).join('')}
function tidy(e){if(e.kind==='devin')return e.text.replace(/Devin session (https:\\/\\/\\S+)/,'Hard fix assigned to Devin: $1');if(e.kind==='escalated'){const m=e.text.match(/:\\s*(.+?) hasn't answered.*?(OK|ROTATE) (\\d+)/);if(m)return \`\${m[1]} didn’t answer, so #\${m[3]} was sent to the backup.\`}if(e.kind==='rejected')return e.text.replace('; not an owner','. Refused: not the named owner.');return e.text.replace(/ \\((incident lead|backup on-call)\\)/g,'')}

function liveLine(){const b=$('liveBadge');if(fail){b.style.setProperty('--c','var(--red)');b.lastChild.textContent='OFFLINE';$('stepTxt').textContent=okAt?'Connection lost. Showing the last update, retrying…':'Can’t reach the agent. Retrying…';return}
  b.style.setProperty('--c','var(--grn)');b.lastChild.textContent='LIVE';if(!okAt)return;const s=Math.max(0,Math.round((Date.now()-okAt)/1000));
  $('stepTxt').textContent=(inc?(inc.status==='closed'?'Incident closed · ':'Updating every 2 seconds · '):'No open incident · watching advisories · ')+(s<3?'updated just now':\`updated \${s}s ago\`)}
async function poll(){try{const r=await fetch('board/state',{cache:'no-store'});if(!r.ok)throw new Error(String(r.status));const d=await r.json();const j=JSON.stringify(d.incident??null);okAt=Date.now();fail=false;if(j!==lastJson){lastJson=j;inc=d.incident??null;if(inc&&open&&!(inc.repos||[]).some(r=>r.repo===open))open=null;render()}}catch{fail=true}finally{liveLine();setTimeout(poll,2000)}}
setInterval(liveLine,1000);
document.querySelector('.flt').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;filt=b.dataset.f;document.querySelectorAll('.flt button').forEach(x=>x.setAttribute('aria-pressed',x===b));render()});
$('q').addEventListener('input',render);
$('rows').addEventListener('click',e=>{if(e.target.closest('a'))return;const tr=e.target.closest('tr[data-repo]');if(!tr)return;open=open===tr.dataset.repo?null:tr.dataset.repo;render()});
render();poll();
}
</script>
</body>
</html>
`;
