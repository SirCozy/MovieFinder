const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

function anonymousSessionId(): string | null {
  try {
    let id = sessionStorage.getItem("mf_analytics_session");
    if (!id) {
      id = typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
            const r = Math.random() * 16 | 0;
            return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
          });
      sessionStorage.setItem("mf_analytics_session", id);
    }
    return id;
  } catch {
    return null;
  }
}

export function trackEvent(eventName: string): void {
  const sessionId = anonymousSessionId();
  void fetch(`${API_BASE}/api/v1/analytics/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      event_name: eventName,
      anonymous_session_id: sessionId,
    }),
    keepalive: true,
  }).catch(() => {
    // Analytics must never interrupt the movie discovery experience.
  });
}
