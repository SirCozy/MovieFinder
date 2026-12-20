import { useEffect, useState } from "react";
import { Activity, BarChart3, CalendarDays, Heart, KeyRound, RefreshCw, Users, Megaphone, Trash2, ShieldAlert } from "lucide-react";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
type Sponsor = { id:number; placement_key:string; sponsor_name:string; label:string; creative_url:string; destination_url:string; is_enabled:number; starts_at:string|null; ends_at:string|null };
type Security = { window:string; blocked_requests:number; unique_clients:number; by_endpoint:{endpoint:string;attempts:number;last_seen:string}[] };
type Analytics = {
  total_events: number;
  unique_anonymous_sessions: number;
  events_by_name: { event_name: string; count: number }[];
  daily_events: { day: string; events: number }[];
  donations?: { successful_count: number; total_ngn: number; pending_count: number };
};

export default function AdminDashboard() {
  const [authMode, setAuthMode] = useState<"loading"|"github"|"token">("loading");
  const [token, setToken] = useState(() => sessionStorage.getItem("mf_admin_token") || "");
  const [draft, setDraft] = useState(token);
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [security, setSecurity] = useState<Security | null>(null);
  const [sponsorBusy, setSponsorBusy] = useState(false);
  const [sponsorMessage, setSponsorMessage] = useState("");
  const [sponsorDraft, setSponsorDraft] = useState({ placement_key:"home-feed", sponsor_name:"", creative_url:"", destination_url:"", starts_at:"", ends_at:"" });

  async function loadAnalytics(secret = token, useSession = authMode === "github") {
    if (!secret.trim() && !useSession) {
      setError("Enter the admin token configured on the backend.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_BASE}/api/v1/admin/analytics`, {
        headers: secret ? { "X-Admin-Token": secret } : {},
      });
      if (!response.ok) {
        if (response.status === 401) throw new Error("That admin token was rejected.");
        if (response.status === 503) throw new Error("Admin access is not configured on the backend.");
        throw new Error(`Analytics request failed (${response.status}). Check the API URL and backend.`);
      }
      const result = await response.json() as Analytics;
      setData(result);
      const authHeaders: Record<string, string> = secret ? { "X-Admin-Token": secret } : {};
      const sponsorResponse = await fetch(`${API_BASE}/api/v1/admin/sponsors`, { headers: authHeaders });
      if (!sponsorResponse.ok) throw new Error("Analytics loaded, but sponsor management could not be opened.");
      const sponsorData = await sponsorResponse.json() as { placements:Sponsor[] };
      setSponsors(sponsorData.placements || []);
      const securityResponse = await fetch(`${API_BASE}/api/v1/admin/security`, { headers: authHeaders });
      if (!securityResponse.ok) throw new Error("Usage and sponsor data loaded, but security monitoring could not be opened.");
      setSecurity(await securityResponse.json() as Security);
      if (secret) { setToken(secret); sessionStorage.setItem("mf_admin_token", secret); }
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Could not load analytics.");
    } finally {
      setLoading(false);
    }
  }


  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/api/v1/admin/auth/status`).then(response => response.json()).then(async (status: {mode?:"github"|"token";authenticated?:boolean}) => {
      if (!active) return;
      const mode = status.mode === "github" ? "github" : "token";
      setAuthMode(mode);
      if (mode === "github") {
        sessionStorage.removeItem("mf_admin_token");
        if (status.authenticated) await loadAnalytics("", true);
      }
    }).catch(() => { if (active) setAuthMode("token"); });
    return () => { active = false; };
  }, []);

  async function logout() {
    await fetch(`${API_BASE}/api/v1/admin/auth/logout`, { method: "POST" });
    window.location.reload();
  }

  async function saveSponsor(event: React.FormEvent) {
    event.preventDefault(); setSponsorBusy(true); setSponsorMessage("");
    try {
      const response = await fetch(`${API_BASE}/api/v1/admin/sponsors`, { method:"POST", headers:{"Content-Type":"application/json",...(token ? {"X-Admin-Token":token} : {})}, body:JSON.stringify({...sponsorDraft,is_enabled:false,starts_at:sponsorDraft.starts_at || null,ends_at:sponsorDraft.ends_at || null}) });
      const result = await response.json() as {detail?:string}; if (!response.ok) throw new Error(result.detail || "Could not save sponsor.");
      setSponsorMessage("Saved as disabled. Enable it when ready.");
      setSponsorDraft({placement_key:"home-feed",sponsor_name:"",creative_url:"",destination_url:"",starts_at:"",ends_at:""});
      const refreshed=await fetch(`${API_BASE}/api/v1/admin/sponsors`,{headers:token?{"X-Admin-Token":token}:{}});
      const data=await refreshed.json() as {placements:Sponsor[]}; setSponsors(data.placements || []);
    } catch(err) { setSponsorMessage(err instanceof Error ? err.message : "Could not save sponsor."); }
    finally { setSponsorBusy(false); }
  }
  async function changeSponsor(sponsor:Sponsor, enabled:boolean) {
    setSponsorBusy(true); setSponsorMessage("");
    try {
      const response=await fetch(`${API_BASE}/api/v1/admin/sponsors`,{method:"POST",headers:{"Content-Type":"application/json",...(token?{"X-Admin-Token":token}:{})},body:JSON.stringify({...sponsor,is_enabled:enabled})});
      const result=await response.json() as {detail?:string}; if(!response.ok) throw new Error(result.detail || "Could not update sponsor.");
      setSponsors(current=>current.map(item=>item.id===sponsor.id?{...item,is_enabled:enabled?1:0}:item));
    } catch(err) { setSponsorMessage(err instanceof Error?err.message:"Could not update sponsor."); }
    finally { setSponsorBusy(false); }
  }
  async function deleteSponsor(id:number) {
    if(!window.confirm("Delete this sponsor placement?")) return;
    setSponsorBusy(true); setSponsorMessage("");
    try {
      const response=await fetch(`${API_BASE}/api/v1/admin/sponsors`,{method:"DELETE",headers:{"Content-Type":"application/json",...(token?{"X-Admin-Token":token}:{})},body:JSON.stringify({id})});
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
        <div><small>CONTROL ROOM</small><h1>Usage overview</h1><p>Understand usage and voluntary support for MovieFinder.</p></div>
        <button className="admin-refresh" onClick={() => loadAnalytics()} disabled={loading || (!token && authMode !== "github")}><RefreshCw size={16}/> Refresh</button>
      </div>
      {!data && <section className="admin-login">
        <KeyRound size={22}/>
        <h2>Admin access</h2>
        {authMode === "loading" ? <p>Checking administrator sign-in…</p> : authMode === "github" ? <>
          <p>Sign in with the authorized GitHub account. Only the configured GitHub username can access this dashboard.</p>
          <a className="admin-refresh" href={`${API_BASE}/api/v1/admin/auth/login`}>Continue with GitHub</a>
        </> : <>
          <p>Temporary administrator access. Enter the backend token while GitHub sign-in is being configured.</p>
          <form onSubmit={e => {e.preventDefault(); void loadAnalytics(draft, false);}}>
            <input type="password" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Admin token" autoComplete="current-password"/>
            <button disabled={loading}>{loading ? "Connecting…" : "Open dashboard"}</button>
          </form>
        </>}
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
          <div className="admin-panel-title"><div><ShieldAlert/><h2>API security monitor</h2></div><small>LAST 24 HOURS</small></div>
          <div className="security-summary">
            <article><span>Blocked requests</span><strong>{security?.blocked_requests.toLocaleString() || "0"}</strong></article>
            <article><span>Unique client hashes</span><strong>{security?.unique_clients.toLocaleString() || "0"}</strong></article>
          </div>
          {security?.by_endpoint.length ? <div className="security-events">{security.by_endpoint.map(item=><div key={item.endpoint}><b>{item.endpoint}</b><span>{item.attempts} blocked · last {new Date(item.last_seen + "Z").toLocaleString()}</span></div>)}</div> : <p className="admin-empty">No rate-limit blocks recorded in the last 24 hours. This is normal when traffic stays within limits.</p>}
          <p className="admin-empty">Client identifiers are one-way hashes. This monitor records blocked bursts, not browsing history or individual search terms.</p>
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
