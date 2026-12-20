import { useState } from "react";
import { Activity, BarChart3, CalendarDays, Heart, KeyRound, RefreshCw, Users } from "lucide-react";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
type Analytics = {
  total_events: number;
  unique_anonymous_sessions: number;
  events_by_name: { event_name: string; count: number }[];
  daily_events: { day: string; events: number }[];
  donations?: { successful_count: number; total_ngn: number; pending_count: number };
};

export default function AdminDashboard() {
  const [token, setToken] = useState(() => sessionStorage.getItem("mf_admin_token") || "");
  const [draft, setDraft] = useState(token);
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function loadAnalytics(secret = token) {
    if (!secret.trim()) {
      setError("Enter the admin token configured on the backend.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_BASE}/api/v1/admin/analytics`, {
        headers: { "X-Admin-Token": secret },
      });
      if (!response.ok) {
        if (response.status === 401) throw new Error("That admin token was rejected.");
        if (response.status === 503) throw new Error("Admin access is not configured on the backend.");
        throw new Error(`Analytics request failed (${response.status}). Check the API URL and backend.`);
      }
      const result = await response.json() as Analytics;
      setData(result);
      setToken(secret);
      sessionStorage.setItem("mf_admin_token", secret);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Could not load analytics.");
    } finally {
      setLoading(false);
    }
  }

  const maxDaily = Math.max(1, ...(data?.daily_events.map(item => item.events) || [1]));
  const maxEvent = Math.max(1, ...(data?.events_by_name.map(item => item.count) || [1]));

  return <div className="admin-shell">
    <header className="admin-header">
      <a className="brand" href="/"><span className="mark">M</span>movie<span>finder</span></a>
      <span className="admin-tag">PRIVATE ANALYTICS</span>
    </header>
    <main className="admin-main">
      <div className="admin-title">
        <div><small>CONTROL ROOM</small><h1>Usage overview</h1><p>Understand usage and voluntary support for MovieFinder.</p></div>
        <button className="admin-refresh" onClick={() => loadAnalytics()} disabled={loading || !token}><RefreshCw size={16}/> Refresh</button>
      </div>
      {!data && <section className="admin-login">
        <KeyRound size={22}/>
        <h2>Admin access</h2>
        <p>Enter the secret configured as <code>ADMIN_API_TOKEN</code> on your backend. It is kept only for this browser tab session.</p>
        <form onSubmit={e => {e.preventDefault(); void loadAnalytics(draft);}}>
          <input type="password" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Admin token" autoComplete="current-password"/>
          <button disabled={loading}>{loading ? "Connecting…" : "Open dashboard"}</button>
        </form>
        {error && <p className="admin-error">{error}</p>}
      </section>}
      {data && <>
        <section className="admin-stats">
          <article><Activity/><span>Total tracked events</span><strong>{data.total_events.toLocaleString()}</strong></article>
          <article><Users/><span>Anonymous sessions</span><strong>{data.unique_anonymous_sessions.toLocaleString()}</strong></article>
          <article><CalendarDays/><span>Days with activity</span><strong>{data.daily_events.length}</strong></article>
          <article><Heart/><span>Verified support (NGN)</span><strong>₦{(data.donations?.total_ngn || 0).toLocaleString("en-NG")}</strong><small>{data.donations?.successful_count || 0} successful · {data.donations?.pending_count || 0} pending</small></article>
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
        <p className="admin-footnote">Anonymous aggregate analytics only. This dashboard does not identify individual visitors or show their searches.</p>
        {error && <p className="admin-error">{error}</p>}
      </>}
      {!data && <p className="admin-footnote">The dashboard is separate from the public movie experience. Analytics will remain empty until the backend is deployed and the app is configured to send events to it.</p>}
    </main>
  </div>;
}
