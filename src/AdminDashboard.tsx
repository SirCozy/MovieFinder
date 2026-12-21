import { useEffect, useState } from "react";
import { Activity, BarChart3, CalendarDays, Heart, KeyRound, RefreshCw, Users, Megaphone, Trash2, ShieldAlert } from "lucide-react";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
type RightsReview = { source:string; identifier:string; media_type?:string; provider?:string|null; external_id?:string|null; episode_label?:string|null; download_count?:number; license_types?:string|null; license_urls?:string|null; review_status:string; availability_status:string; created_at:string };
type Feedback = { id:number; category:string; message:string; contact_email:string|null; status:string; created_at:string };
type RightsReport = {id:number;reference:string;report_type:'copyright'|'counter_notice';original_report_id:number|null;moviefinder_url:string|null;source_url:string|null;work_title:string;reporter_name:string;reporter_contact:string;authority_evidence:string;signed_statement:string;status:string;reviewer_notes:string|null;action_taken:string|null;file_id:number|null;provider:string|null;provider_item_id:string|null;target_type:string;created_at:string;updated_at:string;events?:{event_type:string;previous_status:string|null;new_status:string|null;reviewer:string|null;notes:string|null;created_at:string}[]};
type Sponsor = { id:number; placement_key:string; sponsor_name:string; label:string; creative_url:string; destination_url:string; is_enabled:number; starts_at:string|null; ends_at:string|null };
type Security = {
  window:string; blocked_requests:number; unique_clients:number;
  by_endpoint:{endpoint:string;attempts:number;last_seen:string}[];
  traffic:{total_requests:number;allowed_requests:number;blocked_requests:number};
  filtered_analytics:{client_type:string;count:number}[];
};
type DailyReport = { report_date:string; total_events:number; unique_sessions:number; api_total:number; api_not_blocked:number; api_rejected:number; rate_limit_blocks:number; unique_blocked_clients:number; filtered_automated_events:number; event_breakdown_json:string; created_at:string };
type ReportsData = { daily_reports:DailyReport[] };
type Analytics = {
  total_events: number;
  unique_anonymous_sessions: number;
  events_by_name: { event_name: string; count: number }[];
  daily_events: { day: string; events: number }[];
  donations?: { successful_count: number; total_ngn: number; pending_count: number };
};

export default function AdminDashboard() {
  const [authMode, setAuthMode] = useState<"loading"|"github"|"unconfigured">("loading");
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [rightsReports, setRightsReports] = useState<RightsReport[]>([]);
  const [adminTab, setAdminTab] = useState<"overview"|"rights">("overview");
  const [rightsActionBusy, setRightsActionBusy] = useState(false);
  const [rightsReviewer, setRightsReviewer] = useState('');
  const [rightsDecisionNotes, setRightsDecisionNotes] = useState('');
  const [rightsActionMessage, setRightsActionMessage] = useState('');
  const [rightsReviews, setRightsReviews] = useState<RightsReview[]>([]);
  const [rightsBusy, setRightsBusy] = useState(false);
  const [rightsMessage, setRightsMessage] = useState("");
  const [rightsDraft, setRightsDraft] = useState({source:"internet_archive",media_type:"movie",provider:"tmdb",external_id:"",title:"",episode_label:"",identifier:"",reviewer:"",rights_authority_evidence:"",license_text:"",file_inspection_note:"",approved_file_names:"",rights_confirmed:false,license_applies_to_file:false,attribution_reviewed:false,rights_basis:"public_domain",license_url:"",licensor_name:"",licensor_authority_url:"",licensor_authority_verified:false,creator:"",attribution_title:"",attribution_source_url:"",attribution_changes:"No changes made.",identity_confirmed:false,identity_evidence_url:""});
  const [security, setSecurity] = useState<Security | null>(null);
  const [reports, setReports] = useState<ReportsData | null>(null);
  const [sponsorBusy, setSponsorBusy] = useState(false);
  const [sponsorMessage, setSponsorMessage] = useState("");
  const [sponsorDraft, setSponsorDraft] = useState({ placement_key:"home-feed", sponsor_name:"", creative_url:"", destination_url:"", starts_at:"", ends_at:"" });

  async function loadAnalytics() {
    setLoading(true); setError("");
    try {
      const response = await fetch(`${API_BASE}/api/v1/admin/analytics`);
      if (!response.ok) {
        if (response.status === 401) throw new Error("Your administrator session has expired. Sign in again.");
        if (response.status === 503) throw new Error("GitHub administrator access is not configured.");
        throw new Error(`Analytics request failed (${response.status}). Check the API URL and backend.`);
      }
      setData(await response.json() as Analytics);
      const sponsorResponse = await fetch(`${API_BASE}/api/v1/admin/sponsors`);
      if (!sponsorResponse.ok) throw new Error("Analytics loaded, but sponsor management could not be opened.");
      const sponsorData = await sponsorResponse.json() as { placements:Sponsor[] };
      setSponsors(sponsorData.placements || []);
      const securityResponse = await fetch(`${API_BASE}/api/v1/admin/security`);
      if (!securityResponse.ok) throw new Error("Usage and sponsor data loaded, but security monitoring could not be opened.");
      setSecurity(await securityResponse.json() as Security);
      const reportsResponse = await fetch(`${API_BASE}/api/v1/admin/reports`);
      if (!reportsResponse.ok) throw new Error("Usage data loaded, but daily report history could not be opened.");
      setReports(await reportsResponse.json() as ReportsData);
      const rightsResponse = await fetch(`${API_BASE}/api/v1/admin/rights-reviews`);
      if (!rightsResponse.ok) throw new Error("Usage data loaded, but rights-review records could not be opened.");
      setRightsReviews(await rightsResponse.json() as RightsReview[]);
      const feedbackResponse = await fetch(`${API_BASE}/api/v1/admin/feedback`);
      if (!feedbackResponse.ok) throw new Error("Usage data loaded, but beta feedback could not be opened.");
      setFeedback(await feedbackResponse.json() as Feedback[]);
      const rightsReportsResponse = await fetch(`${API_BASE}/api/v1/admin/rights-reports`);
      if (!rightsReportsResponse.ok) throw new Error('Usage data loaded, but rights reports could not be opened.');
      setRightsReports(await rightsReportsResponse.json() as RightsReport[]);
    } catch (err) { setData(null); setError(err instanceof Error ? err.message : "Could not load analytics."); }
    finally { setLoading(false); }
  }


  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/api/v1/admin/auth/status`).then(response => response.json()).then(async (status: {mode?:"github"|"unconfigured";authenticated?:boolean}) => {
      if (!active) return;
      const mode = status.mode === "github" ? "github" : "unconfigured";
      setAuthMode(mode);
      if (mode === "github" && status.authenticated) await loadAnalytics();
    }).catch(() => { if (active) setAuthMode("unconfigured"); });
    return () => { active = false; };
  }, []);

  async function logout() {
    await fetch(`${API_BASE}/api/v1/admin/auth/logout`, { method: "POST" });
    window.location.reload();
  }

  async function updateRightsReport(report:RightsReport, action:'review'|'disable'|'restore'|'reject') {
    const reviewer = rightsReviewer.trim();
    const notes = rightsDecisionNotes.trim();
    if (!reviewer || !notes) { setRightsActionMessage('Enter the reviewer name and decision notes before taking an action.'); return; }
    setRightsActionBusy(true); setRightsActionMessage('');
    try {
      const response=await fetch(`${API_BASE}/api/v1/admin/rights-reports`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:report.id,action,reviewer:reviewer.trim(),notes:notes.trim()})});
      const result=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(result.detail||'Could not update this rights report.');
      setRightsActionMessage(`${report.reference} updated: ${result.status || action}.`);
      const refreshed=await fetch(`${API_BASE}/api/v1/admin/rights-reports`);
      if(refreshed.ok)setRightsReports(await refreshed.json() as RightsReport[]);
    } catch(err) {setRightsActionMessage(err instanceof Error?err.message:'Could not update rights report.');}
    finally {setRightsActionBusy(false);}
  }


  async function saveRightsReview(event: React.FormEvent) {
    event.preventDefault(); setRightsBusy(true); setRightsMessage("");
    try {
      const evidence = {
        title: rightsDraft.title.trim(),
        identity_confirmed: rightsDraft.identity_confirmed,
        identity_evidence_url: rightsDraft.identity_evidence_url.trim(),
        rights_basis: rightsDraft.rights_basis,
        license_url: rightsDraft.license_url.trim(),
        licensor_name: rightsDraft.licensor_name.trim(),
        licensor_authority_url: rightsDraft.licensor_authority_url.trim(),
        licensor_authority_verified: rightsDraft.licensor_authority_verified,
        creator: rightsDraft.creator.trim(),
        attribution_title: rightsDraft.attribution_title.trim(),
        attribution_source_url: rightsDraft.attribution_source_url.trim(),
        attribution_changes: rightsDraft.attribution_changes.trim(),
        reviewer: rightsDraft.reviewer.trim(),
        rights_authority_evidence: rightsDraft.rights_authority_evidence.trim(),
        license_text: rightsDraft.license_text.trim(),
        file_inspection_note: rightsDraft.file_inspection_note.trim(),
        reviewed_at: new Date().toISOString(),
        rights_confirmed: rightsDraft.rights_confirmed,
        license_applies_to_file: rightsDraft.license_applies_to_file,
        attribution_reviewed: rightsDraft.attribution_reviewed,
        approved_file_names: rightsDraft.approved_file_names.split("\n").map(name=>name.trim()).filter(Boolean),
      };
      const response=await fetch(`${API_BASE}/api/v1/admin/rights-reviews`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({source:rightsDraft.source,media_type:rightsDraft.media_type,provider:rightsDraft.provider,external_id:rightsDraft.external_id.trim(),episode_label:rightsDraft.episode_label.trim()||null,identifier:rightsDraft.identifier.trim(),evidence})});
      const result=await response.json() as {detail?:string;availability_status?:string;missing_evidence?:string[];reason_code?:string};
      if(!response.ok) throw new Error((result.detail || "Could not save rights review.") + (result.reason_code ? " [" + result.reason_code + "]" : ""));
      setRightsMessage(result.availability_status==="free_verified"?"Approved. Only the listed, reviewed files can now show direct download links.":"Saved as pending. Missing evidence: " + ((result.missing_evidence || []).join(", ") || "manual review required") + ".");
      const refreshed=await fetch(`${API_BASE}/api/v1/admin/rights-reviews`);
      if(refreshed.ok) setRightsReviews(await refreshed.json() as RightsReview[]);
    } catch(err) { setRightsMessage(err instanceof Error?err.message:"Could not save rights review."); }
    finally { setRightsBusy(false); }
  }

  async function saveSponsor(event: React.FormEvent) {
    event.preventDefault(); setSponsorBusy(true); setSponsorMessage("");
    try {
      const response = await fetch(`${API_BASE}/api/v1/admin/sponsors`, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({...sponsorDraft,is_enabled:false,starts_at:sponsorDraft.starts_at || null,ends_at:sponsorDraft.ends_at || null}) });
      const result = await response.json() as {detail?:string}; if (!response.ok) throw new Error(result.detail || "Could not save sponsor.");
      setSponsorMessage("Saved as disabled. Enable it when ready.");
      setSponsorDraft({placement_key:"home-feed",sponsor_name:"",creative_url:"",destination_url:"",starts_at:"",ends_at:""});
      const refreshed=await fetch(`${API_BASE}/api/v1/admin/sponsors`,{});
      const data=await refreshed.json() as {placements:Sponsor[]}; setSponsors(data.placements || []);
    } catch(err) { setSponsorMessage(err instanceof Error ? err.message : "Could not save sponsor."); }
    finally { setSponsorBusy(false); }
  }
  async function changeSponsor(sponsor:Sponsor, enabled:boolean) {
    setSponsorBusy(true); setSponsorMessage("");
    try {
      const response=await fetch(`${API_BASE}/api/v1/admin/sponsors`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...sponsor,is_enabled:enabled})});
      const result=await response.json() as {detail?:string}; if(!response.ok) throw new Error(result.detail || "Could not update sponsor.");
      setSponsors(current=>current.map(item=>item.id===sponsor.id?{...item,is_enabled:enabled?1:0}:item));
    } catch(err) { setSponsorMessage(err instanceof Error?err.message:"Could not update sponsor."); }
    finally { setSponsorBusy(false); }
  }
  async function deleteSponsor(id:number) {
    if(!window.confirm("Delete this sponsor placement?")) return;
    setSponsorBusy(true); setSponsorMessage("");
    try {
      const response=await fetch(`${API_BASE}/api/v1/admin/sponsors`,{method:"DELETE",headers:{"Content-Type":"application/json",},body:JSON.stringify({id})});
      if(!response.ok) throw new Error("Could not delete sponsor.");
      setSponsors(current=>current.filter(item=>item.id!==id));
    } catch(err) { setSponsorMessage(err instanceof Error?err.message:"Could not delete sponsor."); }
    finally { setSponsorBusy(false); }
  }

  const maxDaily = Math.max(1, ...(data?.daily_events.map(item => item.events) || [1]));
  const maxEvent = Math.max(1, ...(data?.events_by_name.map(item => item.count) || [1]));

  return <div className="admin-shell">
    <header className="admin-header">
      <a className="brand" href="/"><span className="mark">M</span>movie<span>finder</span></a>
      <span className="admin-tag">PRIVATE ANALYTICS</span>
      {data && authMode === "github" && <button className="admin-refresh" onClick={() => void logout()}>Sign out</button>}
    </header>
    <main className="admin-main">
      <div className="admin-title">
        <div><small>CONTROL ROOM</small><h1>{adminTab === "rights" ? "Rights & Takedowns" : "Usage overview"}</h1><p>{adminTab === "rights" ? "Review copyright reports, counter-notices and link enforcement." : "Understand usage and voluntary support for MovieFinder."}</p></div>
        <button className="admin-refresh" onClick={() => loadAnalytics()} disabled={loading || authMode !== "github"}><RefreshCw size={16}/> Refresh</button>
      </div>
      {data && <nav className="admin-tabs" aria-label="Control Room sections"><button className={adminTab === "overview" ? "active" : ""} aria-current={adminTab === "overview" ? "page" : undefined} onClick={() => {setAdminTab("overview");window.scrollTo({top:0,behavior:"smooth"});}}>Overview</button><button className={adminTab === "rights" ? "active" : ""} aria-current={adminTab === "rights" ? "page" : undefined} onClick={() => {setAdminTab("rights");document.getElementById("rights-reports")?.scrollIntoView({behavior:"smooth"});}}>Rights Reports{rightsReports.some(report=>report.status==="pending") ? <span className="admin-tab-count">{rightsReports.filter(report=>report.status==="pending").length}</span> : null}</button></nav>}
      {!data && <section className="admin-login">
        <KeyRound size={22}/>
        <h2>Admin access</h2>
        {authMode === "loading" ? <p>Checking administrator sign-in…</p> : authMode === "github" ? <>
          <p>Sign in with the authorized GitHub account. Only the configured GitHub username can access this dashboard.</p>
          <a className="admin-refresh" href={`${API_BASE}/api/v1/admin/auth/login`}>Continue with GitHub</a>
        </> : <p>GitHub administrator access is not configured. The admin dashboard is locked until OAuth settings are restored.</p> }
        {error && <p className="admin-error">{error}</p>}
      </section>}
      {data && <>
        <section className="admin-stats">
          <article><Activity/><span>Total tracked events</span><strong>{data.total_events.toLocaleString()}</strong></article>
          <article><Users/><span>Anonymous sessions</span><strong>{data.unique_anonymous_sessions.toLocaleString()}</strong></article>
          <article><CalendarDays/><span>Days with activity</span><strong>{data.daily_events.length}</strong></article>
          <article><Heart/><span>Verified support (NGN)</span><strong>₦{(data.donations?.total_ngn || 0).toLocaleString("en-NG")}</strong><small>{data.donations?.successful_count || 0} successful · {data.donations?.pending_count || 0} pending</small></article>
        </section>
        <section className="admin-panel security-panel">
          <div className="admin-panel-title"><div><ShieldAlert/><h2>API protection · rate-limit blocks</h2></div><small>LAST 24 HOURS</small></div>
          <div className="security-summary">
            <article><span>Rate-limit blocks</span><strong>{security?.blocked_requests.toLocaleString() || "0"}</strong></article>
            <article><span>Unique hashed clients blocked</span><strong>{security?.unique_clients.toLocaleString() || "0"}</strong></article>
          </div>
          {security?.by_endpoint.length ? <div className="security-events">{security.by_endpoint.map(item=><div key={item.endpoint}><b>{item.endpoint}</b><span>{item.attempts} blocked · last {new Date(item.last_seen + "Z").toLocaleString()}</span></div>)}</div> : <p className="admin-empty">No rate-limit blocks recorded in the last 24 hours. This is normal when traffic stays within limits.</p>}
          <p className="admin-empty">This card counts requests rejected by rate limits only. Hashed client counts refer only to clients that triggered a rate-limit block, not all visitors.</p>
          <div className="admin-panel-title"><div><Activity/><h2>API traffic</h2></div><small>LAST 24 HOURS</small></div>
          <div className="security-summary">
            <article><span>Total API requests</span><strong>{security?.traffic.total_requests.toLocaleString() || "0"}</strong></article>
            <article><span>Not blocked</span><strong>{security?.traffic.allowed_requests.toLocaleString() || "0"}</strong></article>
            <article><span>Rejected (401 / 403 / 429)</span><strong>{security?.traffic.blocked_requests.toLocaleString() || "0"}</strong></article>
          </div>
          <p className="admin-empty">Traffic counts cover Worker API routes. “Not blocked” means the request was not rejected with an authentication, origin, or rate-limit status; it does not guarantee a successful operation.</p>
          <p className="admin-empty">Automated analytics events filtered in the last 24 hours: {(security?.filtered_analytics || []).reduce((sum,item)=>sum+item.count,0).toLocaleString()} {security?.filtered_analytics.map(item=>`· ${item.client_type.replace(/_/g," ")}: ${item.count.toLocaleString()}`).join(" ")}</p>
        </section>
        <section className="admin-panels">
          <article className="admin-panel">
            <div className="admin-panel-title"><div><BarChart3/><h2>Daily activity</h2></div><small>LAST 30 ACTIVE DAYS</small></div>
            {data.daily_events.length ? <div className="daily-chart">{data.daily_events.map(item => <div className="daily-row" key={item.day}><time>{item.day}</time><div className="bar-track"><i style={{width:`${Math.max(3, item.events / maxDaily * 100)}%`}}/></div><b>{item.events}</b></div>)}</div> : <p className="admin-empty">No activity recorded yet. Events will appear after users interact with the app.</p>}
          </article>
          <article className="admin-panel">
            <div className="admin-panel-title"><div><Activity/><h2>Feature usage</h2></div></div>
            {data.events_by_name.length ? <div className="event-chart">{data.events_by_name.map(item => <div className="event-row" key={item.event_name}><div><span>{item.event_name.replace(/_/g, " ")}</span><b>{item.count}</b></div><div className="bar-track"><i style={{width:`${Math.max(3, item.count / maxEvent * 100)}%`}}/></div></div>)}</div> : <p className="admin-empty">No events recorded yet.</p>}
          </article>
        </section>


        <section className="admin-panel sponsor-admin">
          <div className="admin-panel-title"><div><CalendarDays/><h2>Reports &amp; history</h2></div><small>DAILY ARCHIVE · LAST 365 DAYS</small></div>
          <div className="security-summary">
            <article><span>Live lifetime events</span><strong>{data.total_events.toLocaleString()}</strong></article>
            <article><span>Live lifetime anonymous sessions</span><strong>{data.unique_anonymous_sessions.toLocaleString()}</strong></article>
            <article><span>Archived days</span><strong>{reports?.daily_reports.length.toLocaleString() || "0"}</strong></article>
          </div>
          <p className="admin-empty">Lifetime totals are live counts from the existing analytics ledger, including activity before this archive and the current day. Daily snapshots are immutable and begin after the first successful scheduled run; older daily activity remains in the existing chart.</p>
          <div className="sponsor-list">{reports?.daily_reports.length ? reports.daily_reports.map(item=><article key={item.report_date}><div><b>{item.report_date}</b><small>{item.total_events.toLocaleString()} events · {item.unique_sessions.toLocaleString()} sessions · {item.api_total.toLocaleString()} API requests</small><small>{item.rate_limit_blocks.toLocaleString()} rate-limit blocks · {item.filtered_automated_events.toLocaleString()} filtered automated events</small></div></article>) : <p className="admin-empty">No daily snapshots yet. The first report will be saved after the next UTC day closes.</p>}</div>
        </section>

                <section id="rights-reports" className="admin-panel sponsor-admin rights-reports-panel">
<div className="admin-panel-title"><div><ShieldAlert/><h2>Copyright &amp; Rights Reports</h2></div><small>PRIVATE REVIEW QUEUE · LATEST 100</small></div>
<p className="admin-empty">Review complaints and counter-notices here. Disabling a MovieFinder link does not remove the original file from its third-party provider. Every decision and enforcement action is recorded.</p>
          <div className="rights-reviewer-fields"><label>Reviewer name<input value={rightsReviewer} onChange={e=>setRightsReviewer(e.target.value)} maxLength={120} placeholder="Your name"/></label><label>Decision notes<input value={rightsDecisionNotes} onChange={e=>setRightsDecisionNotes(e.target.value)} maxLength={2000} placeholder="Reason for the action"/></label></div>
{rightsActionMessage && <p className="admin-empty" role="status">{rightsActionMessage}</p>}
<div className="sponsor-list">{rightsReports.length?rightsReports.map(report=><article className="rights-report-item" key={report.id}><div><b>{report.reference} · {report.report_type.replace('_',' ')}</b><small>{report.work_title} · {report.status} · {new Date(report.created_at.replace(' ','T')+'Z').toLocaleString()}</small><small>From: {report.reporter_name} · {report.reporter_contact}</small><small>Target: {report.target_type} {report.file_id?'· file #'+report.file_id:''} {report.provider_item_id?'· '+report.provider+':'+report.provider_item_id:''}</small>{report.moviefinder_url&&<a href={report.moviefinder_url} target="_blank" rel="noreferrer">MovieFinder URL</a>}{report.source_url&&<a href={report.source_url} target="_blank" rel="noreferrer">Original source URL</a>}<p>{report.authority_evidence}</p><p>{report.signed_statement}</p>{report.reviewer_notes&&<small>Latest notes: {report.reviewer_notes}</small>}{report.events?.length ? <details><summary>Audit history ({report.events.length})</summary>{report.events.map((event,index)=><p key={index}><small>{event.event_type} · {event.previous_status||'—'} → {event.new_status||'—'} · {event.reviewer||'system'} · {new Date(event.created_at.replace(' ','T')+'Z').toLocaleString()}</small><br/>{event.notes}</p>)}</details>:null}</div><div className="sponsor-actions rights-report-actions"><button disabled={rightsActionBusy||report.status==='rejected'||report.status==='restored'} onClick={()=>void updateRightsReport(report,'review')}>Review</button><button disabled={rightsActionBusy||report.status==='disabled'||report.status==='rejected'||report.report_type==='counter_notice'} onClick={()=>void updateRightsReport(report,'disable')}>Disable link</button><button disabled={rightsActionBusy||(report.status!=='disabled'&&!(report.report_type==='counter_notice'&&['pending','under_review'].includes(report.status)))} onClick={()=>void updateRightsReport(report,'restore')}>Restore</button><button disabled={rightsActionBusy||report.status==='rejected'} onClick={()=>void updateRightsReport(report,'reject')}>Reject</button></div></article>):<p className="admin-empty">No rights reports have been submitted.</p>}</div>
</section>
<section className="admin-panel sponsor-admin">
          <div className="admin-panel-title"><div><Activity/><h2>Beta feedback</h2></div><small>PRIVATE SUBMISSIONS · LATEST 100</small></div>
          <p className="admin-empty">Feedback sent through the public form. Optional contact emails are shown only when a user chooses to provide one.</p>
          <div className="sponsor-list">{feedback.length ? feedback.map(item=><article className="feedback-admin-item" key={item.id}><div><b>{item.category.replace(/_/g," ")} · #{item.id}</b><small>{new Date(item.created_at.replace(" ","T")+"Z").toLocaleString()} · {item.status}</small><p>{item.message}</p>{item.contact_email && <small>Follow-up: {item.contact_email}</small>}</div></article>) : <p className="admin-empty">No feedback has been submitted yet.</p>}</div>
        </section>

<section className="admin-panel sponsor-admin">
          <div className="admin-panel-title"><div><ShieldAlert/><h2>Download rights reviews</h2></div><small>FILE-SPECIFIC APPROVAL</small></div>
          <p className="admin-empty">Only approve a file after confirming the exact original work, the rights holder's authority, and the selected files. CC0 and CC BY must match the canonical license URL on the Archive record; CC BY also needs complete attribution. Public Domain Mark is supporting evidence only, never a license.</p>
          <form className="sponsor-form" onSubmit={saveRightsReview}>
            <label>Source<select value={rightsDraft.source} onChange={e=>setRightsDraft({...rightsDraft,source:e.target.value})}><option value="internet_archive">Internet Archive</option></select></label>
            <label>Media type<select value={rightsDraft.media_type} onChange={e=>{const media_type=e.target.value;setRightsDraft({...rightsDraft,media_type,provider:media_type==="anime"?"anilist":"tmdb"});}}><option value="movie">Movie</option><option value="tv">TV show</option><option value="anime">Anime</option></select></label>
            <label>Metadata provider<select value={rightsDraft.provider} onChange={e=>setRightsDraft({...rightsDraft,provider:e.target.value})}><option value="tmdb">TMDB</option><option value="anilist">AniList</option></select></label>
            <label>External metadata ID<input value={rightsDraft.external_id} onChange={e=>setRightsDraft({...rightsDraft,external_id:e.target.value})} placeholder={rightsDraft.media_type==="anime"?"AniList ID, e.g. 1":"TMDB ID"} required/></label>
            <label>Title<input required maxLength={180} value={rightsDraft.title} onChange={e=>setRightsDraft({...rightsDraft,title:e.target.value})} placeholder="Exact movie, series or anime title"/></label>
            <label>Episode label (optional)<input maxLength={80} value={rightsDraft.episode_label} onChange={e=>setRightsDraft({...rightsDraft,episode_label:e.target.value})} placeholder="EP 01 / Season 1 Episode 1"/></label>
            <label>Internet Archive identifier<input required value={rightsDraft.identifier} onChange={e=>setRightsDraft({...rightsDraft,identifier:e.target.value})} placeholder="Exact Archive identifier"/></label>
            <label>Reviewer<input required value={rightsDraft.reviewer} onChange={e=>setRightsDraft({...rightsDraft,reviewer:e.target.value})}/></label>
            <label><input type="checkbox" checked={rightsDraft.identity_confirmed} onChange={e=>setRightsDraft({...rightsDraft,identity_confirmed:e.target.checked})}/> I confirmed this Archive record is the exact original work, not a remake or unrelated upload.</label>
            <label>Original-work identity evidence URL<input required type="url" value={rightsDraft.identity_evidence_url} onChange={e=>setRightsDraft({...rightsDraft,identity_evidence_url:e.target.value})} placeholder="Authoritative catalogue, archive or rights-holder record"/></label>
            <label>Rights-holder / authoritative evidence<textarea required value={rightsDraft.rights_authority_evidence} onChange={e=>setRightsDraft({...rightsDraft,rights_authority_evidence:e.target.value})} placeholder="Link or explanation establishing who owns the rights and their authority"/></label>
            <label>Exact license text<textarea required value={rightsDraft.license_text} onChange={e=>setRightsDraft({...rightsDraft,license_text:e.target.value})}/></label>
            <label>Rights basis<select value={rightsDraft.rights_basis} onChange={e=>{const rights_basis=e.target.value;const license_url=rights_basis==="cc0"?"https://creativecommons.org/publicdomain/zero/1.0/":rights_basis==="cc_by_4_0"?"https://creativecommons.org/licenses/by/4.0/":rights_basis==="pdm_supporting"?"https://creativecommons.org/publicdomain/mark/1.0/":"";setRightsDraft({...rightsDraft,rights_basis,license_url});}}>
              <option value="public_domain">Public domain / other documented legal basis</option>
              <option value="cc0">CC0 1.0</option>
              <option value="cc_by_4_0">CC BY 4.0</option>
              <option value="pdm_supporting">Public Domain Mark (supporting hint only)</option>
            </select></label>
            <label>Canonical license URL<input type="url" value={rightsDraft.license_url} onChange={e=>setRightsDraft({...rightsDraft,license_url:e.target.value})} placeholder="Use the exact Creative Commons URL"/></label>
            <label>Licensor / rights-holder name<input value={rightsDraft.licensor_name} onChange={e=>setRightsDraft({...rightsDraft,licensor_name:e.target.value})} placeholder="Person or organization granting the rights"/></label>
            <label>Licensor authority evidence URL<input type="url" value={rightsDraft.licensor_authority_url} onChange={e=>setRightsDraft({...rightsDraft,licensor_authority_url:e.target.value})} placeholder="Official creator, studio or rights-holder page"/></label>
            <label><input type="checkbox" checked={rightsDraft.licensor_authority_verified} onChange={e=>setRightsDraft({...rightsDraft,licensor_authority_verified:e.target.checked})}/> I verified this licensor is the rights holder or is authorized to license this exact work.</label>
            <label>Creator (required for CC BY)<input value={rightsDraft.creator} onChange={e=>setRightsDraft({...rightsDraft,creator:e.target.value})} placeholder="Original creator or credited author"/></label>
            <label>Attribution title<input value={rightsDraft.attribution_title} onChange={e=>setRightsDraft({...rightsDraft,attribution_title:e.target.value})} placeholder="Title to use in the credit"/></label>
            <label>Attribution source URL<input type="url" value={rightsDraft.attribution_source_url} onChange={e=>setRightsDraft({...rightsDraft,attribution_source_url:e.target.value})} placeholder="Original work or source page"/></label>
            <label>Changes made<input value={rightsDraft.attribution_changes} onChange={e=>setRightsDraft({...rightsDraft,attribution_changes:e.target.value})} placeholder="No changes made, or describe changes"/></label>
            <label>File inspection notes<textarea required value={rightsDraft.file_inspection_note} onChange={e=>setRightsDraft({...rightsDraft,file_inspection_note:e.target.value})}/></label>
            <label>Approved video filenames (one exact filename per line)<textarea value={rightsDraft.approved_file_names} onChange={e=>setRightsDraft({...rightsDraft,approved_file_names:e.target.value})} placeholder="Only filenames actually inspected"/></label>
            <label><input type="checkbox" checked={rightsDraft.rights_confirmed} onChange={e=>setRightsDraft({...rightsDraft,rights_confirmed:e.target.checked})}/> Rights authority confirmed</label>
            <label><input type="checkbox" checked={rightsDraft.license_applies_to_file} onChange={e=>setRightsDraft({...rightsDraft,license_applies_to_file:e.target.checked})}/> License applies to the selected file(s)</label>
            <label><input type="checkbox" checked={rightsDraft.attribution_reviewed} onChange={e=>setRightsDraft({...rightsDraft,attribution_reviewed:e.target.checked})}/> Attribution requirements reviewed</label>
            <button className="admin-refresh" disabled={rightsBusy}>{rightsBusy?"Saving…":"Save rights review"}</button>
          </form>
          {rightsMessage && <p className="admin-empty">{rightsMessage}</p>}
          <div className="sponsor-list">{rightsReviews.length?rightsReviews.slice(0,20).map((item,index)=><article key={item.source+item.identifier+index}><div><b>{item.identifier}</b><small>{item.media_type||"movie"} · {item.provider||"legacy"} {item.external_id||""} · {item.availability_status} · {item.review_status} · {item.license_types||"manual / public-domain basis"} · {item.download_count||0} downloads</small></div></article>):<p className="admin-empty">No rights reviews recorded yet.</p>}</div>
        </section>

        <section className="admin-panel sponsor-admin">
          <div className="admin-panel-title"><div><Megaphone/><h2>Sponsor placements</h2></div><small>MANUAL CONTROL · HTTPS ONLY</small></div>
          <p className="admin-empty">Reserved ad placements. New placements start disabled. Static image creatives only; no third-party scripts.</p>
          <form className="sponsor-form" onSubmit={saveSponsor}>
            <label>Placement key<input required minLength={2} maxLength={40} value={sponsorDraft.placement_key} onChange={e=>setSponsorDraft({...sponsorDraft,placement_key:e.target.value.toLowerCase().replace(/\s+/g,"-")})}/></label>
            <label>Sponsor name<input required maxLength={80} value={sponsorDraft.sponsor_name} onChange={e=>setSponsorDraft({...sponsorDraft,sponsor_name:e.target.value})}/></label>
            <label>Image creative URL (HTTPS)<input required type="url" value={sponsorDraft.creative_url} onChange={e=>setSponsorDraft({...sponsorDraft,creative_url:e.target.value})} placeholder="https://..."/></label>
            <label>Destination URL (HTTPS)<input required type="url" value={sponsorDraft.destination_url} onChange={e=>setSponsorDraft({...sponsorDraft,destination_url:e.target.value})} placeholder="https://..."/></label>
            <div className="sponsor-dates"><label>Starts at<input type="datetime-local" value={sponsorDraft.starts_at} onChange={e=>setSponsorDraft({...sponsorDraft,starts_at:e.target.value})}/></label><label>Ends at<input type="datetime-local" value={sponsorDraft.ends_at} onChange={e=>setSponsorDraft({...sponsorDraft,ends_at:e.target.value})}/></label></div>
            <button className="admin-refresh" disabled={sponsorBusy}>{sponsorBusy?"Saving…":"Save disabled placement"}</button>
          </form>
          {sponsorMessage && <p className="admin-empty">{sponsorMessage}</p>}
          <div className="sponsor-list">{sponsors.length?sponsors.map(sponsor=><article key={sponsor.id}><div><b>{sponsor.sponsor_name}</b><small>{sponsor.placement_key} · {sponsor.is_enabled?"Enabled":"Disabled"}</small></div><div className="sponsor-actions"><button disabled={sponsorBusy} onClick={()=>changeSponsor(sponsor,!sponsor.is_enabled)}>{sponsor.is_enabled?"Disable":"Enable"}</button><button disabled={sponsorBusy} aria-label="Delete placement" onClick={()=>deleteSponsor(sponsor.id)}><Trash2 size={14}/></button></div></article>):<p className="admin-empty">No sponsor placements yet.</p>}</div>
        </section>
        <p className="admin-footnote">Anonymous aggregate analytics only. This dashboard does not identify individual visitors or show their searches.</p>
        {error && <p className="admin-error">{error}</p>}
      </>}
      {!data && <p className="admin-footnote">The dashboard is separate from the public movie experience. Analytics will remain empty until the backend is deployed and the app is configured to send events to it.</p>}
    </main>
  </div>;
}
