import { useEffect, useState } from 'react';
import { trackEvent } from './analytics';
import { Bookmark, Check, Clapperboard, Download, Film, Heart, Languages, Menu, Play, Search, Subtitles, X } from 'lucide-react';

type Movie = {
  id: string;
  title: string;
  year: number | null;
  genre: string;
  rating: string | null;
  poster: string | null;
  artworkSource: string | null;
  summary: string;
  sourceUrl: string | null;
  status: 'unknown';
  subtitles: string[];
  runtime: string | null;
  director: string | null;
  cast: string[];
};

type SearchResponse = { results: Array<{
  id: string; title: string; overview?: string; release_date?: string | null;
  genre?: string; poster_url?: string | null; artwork_source?: string | null; source_url?: string | null;
  imdb_rating?: string | null; runtime?: string | null; director?: string | null; cast?: string[];
}> };

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

function ArtworkImage({ src, alt, className = "", fallbackText = "Artwork unavailable", priority = false }: {
  src: string | null; alt: string; className?: string; fallbackText?: string; priority?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <div className={`artwork-fallback ${className}`} role="img" aria-label={fallbackText}><Film size={28}/><span>{fallbackText}</span></div>;
  const imageUrl = `${API_BASE}/api/v1/artwork?url=${encodeURIComponent(src)}`;
  return <img className={className} src={imageUrl} alt={alt} loading={priority ? "eager" : "lazy"} decoding="async" fetchPriority={priority ? "high" : "auto"} onError={() => setFailed(true)}/>;
}


export default function App() {
  const [query, setQuery] = useState('');
  const [mediaType, setMediaType] = useState<'movie' | 'tv'>('movie');
  const [tab, setTab] = useState('Discover');
  const [results, setResults] = useState<Movie[]>([]);
  const [selected, setSelected] = useState<Movie | null>(null);
  const [sourceCheck, setSourceCheck] = useState<{ title: string; provider_status?: Record<string, string>; provider_errors?: Record<string, string | null>; results: Array<{ title: string; year?: string | number | null; license_metadata?: string; license_review_status: string; availability_status: string; rights_note?: string; source?: string; files: Array<{ name: string; format: string; size_bytes: number | null; quality?: string; download_url?: string | null }>; source_page: string }> } | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [saved, setSaved] = useState<Movie[]>(() => { try { const value = JSON.parse(localStorage.getItem('moviefinder-watchlist') || '[]'); return Array.isArray(value) ? value.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string') : []; } catch { return []; } });

  useEffect(() => { try { localStorage.setItem('moviefinder-watchlist', JSON.stringify(saved)); } catch { /* Storage may be unavailable or full. */ } }, [saved]);
  const [menu, setMenu] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportAmount, setSupportAmount] = useState(1000);
  const [supportEmail, setSupportEmail] = useState('');
  const [supportBusy, setSupportBusy] = useState(false);
  const [supportStatus, setSupportStatus] = useState('');
  const [feedbackCategory, setFeedbackCategory] = useState<'bug' | 'idea' | 'general'>('bug');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [feedbackEmail, setFeedbackEmail] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState('');

  useEffect(() => { trackEvent('page_view'); }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reference = params.get('reference') || params.get('trxref');
    if (params.get('donation') !== 'verify' || !reference) return;
    setSupportOpen(true);
    setSupportBusy(true);
    setSupportStatus('Checking payment directly with Paystack...');
    fetch(`${API_BASE}/api/v1/donations/verify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference }),
    }).then(async response => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Payment verification is temporarily unavailable.');
      setSupportStatus(data.message || (data.status === 'success' ? 'Donation verified. Thank you!' : 'Payment status is not confirmed yet.'));
    }).catch(err => setSupportStatus(err instanceof Error ? err.message : 'Could not verify payment. Please contact support with your payment reference.'))
      .finally(() => setSupportBusy(false));
    window.history.replaceState({}, '', window.location.pathname + window.location.hash);
  }, []);

  const submitFeedback = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (feedbackBusy) return;
    setFeedbackBusy(true);
    setFeedbackStatus('');
    try {
      const response = await fetch(`${API_BASE}/api/v1/feedback`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: feedbackCategory, message: feedbackMessage.trim(), email: feedbackEmail.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Could not send feedback. Please try again later.');
      setFeedbackStatus(data.message || 'Thanks. Your feedback has been received.');
      setFeedbackMessage('');
      setFeedbackEmail('');
      trackEvent('feedback_submit');
    } catch (err) {
      setFeedbackStatus(err instanceof Error ? err.message : 'Could not send feedback. Please try again later.');
    } finally { setFeedbackBusy(false); }
  };

  const startDonation = async () => {
    if (supportBusy) return;
    setSupportBusy(true);
    setSupportStatus('');
    try {
      const response = await fetch(`${API_BASE}/api/v1/donations/initialize`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: supportAmount, email: supportEmail.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Could not start secure checkout.');
      const checkout = new URL(data.authorization_url);
      if (checkout.protocol !== 'https:' || checkout.hostname !== 'checkout.paystack.com') throw new Error('Payment provider returned an unexpected checkout address.');
      window.location.assign(checkout.toString());
    } catch (err) {
      setSupportStatus(err instanceof Error ? err.message : 'Could not start checkout. Please try again.');
      setSupportBusy(false);
    }
  };

  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) {
      setResults([]);
      setSearchError('');
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setSearchError('');
      try {
        const params = new URLSearchParams({ query: term, type: mediaType });
        const response = await fetch(`${API_BASE}/api/v1/catalog/search?${params.toString()}`, { signal: controller.signal });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.detail || 'Search is temporarily unavailable. Please try again.');
        }
        const data = await response.json() as SearchResponse;
        const mapped = (data.results || []).map(item => ({
          id: item.id,
          title: item.title || 'Untitled',
          year: item.release_date ? Number(item.release_date.slice(0, 4)) || null : null,
          genre: item.genre || (mediaType === 'movie' ? 'Movie' : 'TV show'),
          rating: item.imdb_rating || null,
          poster: item.poster_url || null,
          artworkSource: item.artwork_source || null,
          summary: item.overview || 'No description is available yet.',
          sourceUrl: item.source_url || null,
          status: 'unknown' as const,
          subtitles: [],
          runtime: item.runtime || null,
          director: item.director || null,
          cast: Array.isArray(item.cast) ? item.cast : [],
        }));
        setResults(mapped);
        trackEvent('movie_search');
      } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError') {
          setSearchError(err.message);
          setResults([]);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 400);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, mediaType]);

  const checkAuthorizedSources = async (movie: Movie) => {
    setSelected(null);
    setSourceCheck({ title: movie.title, results: [] });
    setSourceLoading(true);
    setSourceError('');
    try {
      const params = new URLSearchParams({ query: movie.title, ...(movie.year ? { year: String(movie.year) } : {}) });
      const response = await fetch(`${API_BASE}/api/v1/download-candidates?${params.toString()}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Source checking is temporarily unavailable. Please try again.');
      setSourceCheck({ title: movie.title, provider_status: data.provider_status || {}, provider_errors: data.provider_errors || {}, results: Array.isArray(data.results) ? data.results : [] });
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : 'Could not check sources. Please try again.');
    } finally {
      setSourceLoading(false);
    }
  };

  const toggle = (movie: Movie) => {
    const removing = saved.some(item => item.id === movie.id);
    trackEvent(removing ? 'watchlist_remove' : 'watchlist_add');
    setSaved(items => removing ? items.filter(item => item.id !== movie.id) : [movie, ...items]);
  };
  const visible = tab === 'My watchlist' ? saved.filter(m => !query.trim() || m.title.toLowerCase().includes(query.trim().toLowerCase())) : results;
  const tabs = ['Discover', 'My watchlist'];

  return <div className="app">
    <header><a className="brand" href="#top"><span className="mark"><Clapperboard size={20}/></span>movie<span>finder</span></a><nav>{tabs.map(t => <button className={tab === t ? 'active' : ''} key={t} onClick={() => setTab(t)}>{t}</button>)}</nav><button className="menu" onClick={() => setMenu(!menu)}><Menu/></button><button className="watch" onClick={() => setTab('My watchlist')}><Bookmark size={17}/> {saved.length}</button></header>
    {menu && <div className="mobile-nav">{tabs.map(t => <button key={t} onClick={() => {setTab(t);setMenu(false);}}>{t}</button>)}</div>}
    <main id="top"><section className="hero"><div className="hero-copy"><small>PUBLIC BETA · AD-FREE MOVIE DISCOVERY</small><h1>Find the film.<br/><em>Keep the feeling.</em></h1><p>Discover movies and TV shows, and check free-source catalogues like the Internet Archive. Every download needs its own rights verification; direct downloads are not available yet.</p><div className="search"><Search/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search movies and TV shows..." list="movie-title-suggestions" aria-label="Search movies and TV shows"/><datalist id="movie-title-suggestions">{results.slice(0, 8).map(item => <option key={item.id} value={item.title}/>)}</datalist></div><div className="media-switch" role="group" aria-label="Search category"><button className={mediaType === 'movie' ? 'selected' : ''} onClick={() => setMediaType('movie')}>Movies</button><button className={mediaType === 'tv' ? 'selected' : ''} onClick={() => setMediaType('tv')}>TV Shows</button></div><div className="quick-searches"><span>Try a title</span>{(mediaType === 'movie' ? ['Inception', 'The Matrix', 'The Dark Knight'] : ['Breaking Bad', 'The Office', 'Planet Earth']).map(title => <button key={title} onClick={() => {setTab('Discover');setQuery(title);}}>{title}</button>)}</div><div className="features"><span><Check size={14}/> Careful source checks</span><span><Bookmark size={14}/> Your watchlist, on this device</span><span><Film size={14}/> Saved watchlist</span></div></div></section>
    <section className="collection"><div className="heading"><div><small>OPEN METADATA SEARCH</small><h2>{tab === 'My watchlist' ? 'Your watchlist' : query.trim().length >= 2 ? 'Search results' : 'Find something good'}</h2><p>{query.trim().length >= 2 ? `Found ${results.length} matching ${mediaType === 'movie' ? 'movies' : 'TV shows'} for "${query.trim()}"` : 'Search a title to discover movies and television.'}</p></div></div>
    {loading && <div className="search-state"><span className="loader"/> Searching the catalogue...</div>}
    {searchError && <div className="search-message error">{searchError}</div>}
    <div className="grid">{visible.map(m => <article className="movie" key={m.id} onClick={() => {setSelected(m); trackEvent('movie_open');}}><div className="poster"><ArtworkImage src={m.poster} alt={m.title + ' artwork'} fallbackText={m.title} priority={results.indexOf(m) < 4}/><button className="save" aria-label="Save to watchlist" onClick={e => {e.stopPropagation();toggle(m);}}><Bookmark size={17} fill={saved.some(item => item.id === m.id) ? 'currentColor' : 'none'}/></button></div><h3>{m.title}</h3><p>{m.year || 'Year unavailable'} · {m.genre}</p><div className="meta"><span><Languages size={13}/> Subtitles coming later</span><b>{m.rating ? `IMDb ${m.rating}` : "Metadata"}</b></div></article>)}</div>
    {!loading && !searchError && query.trim().length < 2 && tab !== 'My watchlist' && <div className="empty"><Search/><h3>Search movies or TV shows</h3><p>Enter at least two characters to search the open catalogue.</p></div>}
    {!loading && !searchError && query.trim().length >= 2 && visible.length === 0 && <div className="empty"><Film/><h3>{tab === 'My watchlist' ? 'Nothing saved from this search' : 'No matching titles found'}</h3><p>Try another title or switch between Movies and TV Shows.</p></div>}
    {tab === 'My watchlist' && query.trim().length < 2 && <div className="empty"><Bookmark/><h3>Your watchlist</h3><p>Search for a title and save it here.</p></div>}
    </section>
    <section className="value"><div><Download/><b>Honest availability</b><p>We only label a download free when permission is verified.</p></div><div><Subtitles/><b>Subtitles are next</b><p>We are preparing subtitle support separately. It is not available in this launch version.</p></div><div><Play/><b>Your library, your way</b><p>Save movies to your watchlist on this device.</p></div></section><section className="feedback-section" id="feedback"><div className="feedback-copy"><small>HELP SHAPE THE BETA</small><h2>Found a bug or have an idea?</h2><p>Send feedback directly from MovieFinder. Reports are private and visible only to the MovieFinder team.</p><span>Do not include passwords, payment details, or other sensitive personal information. Email is optional and only used if we need to follow up.</span></div><form className="feedback-form" onSubmit={submitFeedback}><label>What is this about?<select value={feedbackCategory} onChange={e=>setFeedbackCategory(e.target.value as 'bug'|'idea'|'general')}><option value="bug">Report a bug</option><option value="idea">Suggest an improvement</option><option value="general">General feedback</option></select></label><label>Your message<textarea required minLength={10} maxLength={3000} rows={4} value={feedbackMessage} onChange={e=>setFeedbackMessage(e.target.value)} placeholder="Tell us what happened or what you would like to see..."/></label><label>Email (optional)<input type="email" maxLength={254} value={feedbackEmail} onChange={e=>setFeedbackEmail(e.target.value)} placeholder="Only if you want us to follow up"/></label><button type="submit" disabled={feedbackBusy || feedbackMessage.trim().length<10}>{feedbackBusy?'Sending…':'Send feedback'}</button>{feedbackStatus && <p className="feedback-status" role="status">{feedbackStatus}</p>}</form></section></main>
    <footer><span className="brand"><span className="mark"><Clapperboard size={16}/></span>movie<span>finder</span></span><span>Public beta · Ad-free movie discovery · Legal-source checks</span><details className="tmdb-credit"><summary>Credits</summary><div className="tmdb-credit-content"><a href="https://www.themoviedb.org" target="_blank" rel="noreferrer"><img src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg" alt="The Movie Database (TMDB)"/></a><p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p></div></details><button className="footer-support" onClick={() => setSupportOpen(true)}>Support (optional)</button></footer>
    {supportOpen && <div className="overlay" onClick={() => {if (!supportBusy) setSupportOpen(false);}}><section className="support-modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setSupportOpen(false)} disabled={supportBusy}><X/></button><Heart size={25}/><small>VOLUNTARY CONTRIBUTION</small><h2>Support MovieFinder</h2><p>Your contribution helps pay for hosting, maintenance, and new features. It is completely optional. No subscription and no special treatment for contributors.</p><div className="support-amounts">{[500,1000,2000,5000].map(amount => <button key={amount} className={supportAmount === amount ? 'selected' : ''} onClick={() => setSupportAmount(amount)} disabled={supportBusy}>₦{amount.toLocaleString('en-NG')}</button>)}</div><label className="support-email-label" htmlFor="support-email">Email for your Paystack receipt</label><input id="support-email" className="support-email" type="email" autoComplete="email" value={supportEmail} onChange={e => setSupportEmail(e.target.value)} placeholder="you@example.com" disabled={supportBusy}/>{supportStatus && <p className="support-status" role="status">{supportStatus}</p>}<button className="support-checkout" onClick={startDonation} disabled={supportBusy || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(supportEmail.trim())}>{supportBusy ? 'Please wait...' : `Continue securely · ₦${supportAmount.toLocaleString('en-NG')}`}</button><p className="support-note">Payments are processed securely by Paystack. MovieFinder does not store card details.</p></section></div>}
    {selected && <div className="overlay" onClick={() => setSelected(null)}><section className="modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setSelected(null)}><X/></button><ArtworkImage src={selected.poster} alt={selected.title + ' artwork'} className="modal-poster" fallbackText={selected.title}/><div className="modal-content"><small>{selected.year || 'Release year unavailable'} · {selected.genre}</small><h2>{selected.title}</h2><p>{selected.summary}</p>{(selected.rating || selected.runtime || selected.director || selected.cast.length > 0) && <div className="movie-details-meta">{selected.rating && <span>IMDb {selected.rating}</span>}{selected.runtime && <span>{selected.runtime}</span>}{selected.director && <span>Directed by {selected.director}</span>}{selected.cast.length > 0 && <span>Cast: {selected.cast.join(", ")}</span>}</div>}<div className="status"><b>Download availability not checked</b><p>We have not searched the available free-source catalogues for this title yet. A catalogue match does not automatically mean a downloadable file is authorized.</p><button onClick={() => {trackEvent('download_source_check'); void checkAuthorizedSources(selected);}}><Search size={16}/> Find Free Downloads</button></div><div className="subtitles"><b><Languages size={16}/> Subtitles</b><p>Subtitle search is paused while we prepare provider access. We will enable it in a later update.</p></div>{selected.artworkSource && <a className="source-link" href={selected.artworkSource} target="_blank" rel="noreferrer">View artwork source and attribution ↗</a>}{selected.sourceUrl && <a className="source-link" href={selected.sourceUrl} target="_blank" rel="noreferrer">View metadata source ↗</a>}<button className="save-wide" onClick={() => toggle(selected)}><Bookmark size={16}/> {saved.some(item => item.id === selected.id) ? 'Saved to watchlist' : 'Add to watchlist'}</button></div></section></div>}
    {sourceCheck && <div className="overlay" onClick={() => {if (!sourceLoading) {setSourceCheck(null);setSourceError('');}}}><section className="modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => {if (!sourceLoading) {setSourceCheck(null);setSourceError('');}}} disabled={sourceLoading}><X/></button><div className="modal-content"><small>FREE DOWNLOAD SOURCE CHECK</small><h2>{sourceCheck.title}</h2><p>MovieFinder checks Internet Archive, the Library of Congress, and Wikimedia Commons. A catalogue match is not automatically an authorized download. Direct downloads appear only after a file-specific rights review.</p>{sourceCheck.provider_status && <p><b>Sources checked:</b> {sourceCheck.provider_status.internet_archive === "available" ? "Internet Archive" : "Internet Archive unavailable"} · {sourceCheck.provider_status.library_of_congress === "available" ? "Library of Congress" : "Library of Congress unavailable"}{sourceCheck.provider_errors?.library_of_congress ? ` (${sourceCheck.provider_errors.library_of_congress})` : ""}</p>}{sourceLoading && <div className="search-state"><span className="loader"/> Checking possible sources...</div>}{sourceError && <div className="search-message error">{sourceError}</div>}{!sourceLoading && !sourceError && sourceCheck.results.length === 0 && <div className="empty"><Search/><h3>No matching candidate found</h3><p>We could not find a matching listing in the sources checked. This does not mean the title is premium or unavailable elsewhere.</p></div>}{!sourceLoading && sourceCheck.results.map((item, index) => <div className="status" key={item.source_page + index}><b>{item.title}{item.year ? ` (${item.year})` : ''}</b><p><b>Source:</b> {item.source === 'library_of_congress' ? 'Library of Congress' : item.source === 'wikimedia_commons' ? 'Wikimedia Commons' : 'Internet Archive'}</p><p>{item.rights_note || 'This listing still needs a rights review.'}</p><p><b>Availability:</b> {item.availability_status === 'free_verified' ? 'Verified free download' : 'Not yet verified'}</p><p><b>License metadata:</b> {item.license_metadata || 'Not provided'}</p><p><b>Status:</b> {item.files.length ? 'Video file candidate found' : 'Catalogue listing only'}</p>{item.files.length === 0 && <p>No downloadable file details were returned by this catalogue. Open the original listing to inspect its record.</p>}{item.files.map(file => <p key={file.name}>{file.name} · {file.quality || 'Quality unknown'} · {file.format}{file.size_bytes ? ` · ${(file.size_bytes / 1048576).toFixed(1)} MB` : ' · Size unavailable'}{file.download_url ? <> · <a className="source-link" href={file.download_url} target="_blank" rel="noreferrer">Download file ↗</a></> : <> · <b>Rights review pending</b> · MovieFinder cannot provide a direct download for this file yet.</>}</p>)}<a className="source-link" href={item.source_page} target="_blank" rel="noreferrer">{item.source === 'library_of_congress' ? 'Open Library of Congress listing ↗' : item.source === 'wikimedia_commons' ? 'Open Wikimedia Commons file ↗' : 'Open at Internet Archive ↗'}</a></div>)}<button className="save-wide" onClick={() => {setSourceCheck(null);setSourceError('');}}>Back to MovieFinder</button></div></section></div>}
  </div>;
}
