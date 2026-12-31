import { useEffect, useState } from 'react';
import { trackEvent } from './analytics';
import AnimeExplorer from './AnimeExplorer';
import DiscoveryHome, { type DiscoveryItem } from './DiscoveryHome';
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
  mediaType?: 'movie' | 'tv';
};

type WatchProvider = { id:number; name:string; url:string; type:'free'|'sub'|'rent'|'buy'; region:string };

type SearchResponse = { results: Array<{
  id: string; title: string; overview?: string; release_date?: string | null;
  genre?: string; poster_url?: string | null; artwork_source?: string | null; source_url?: string | null;
  imdb_rating?: string | null; runtime?: string | null; director?: string | null; cast?: string[]; media_type?: 'movie' | 'tv';
}>; page?: number; total_pages?: number };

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
  const initialParams = new URLSearchParams(window.location.search);
  const [query, setQuery] = useState(initialParams.get('q') || '');
  const [page, setPage] = useState(Math.max(1, Math.min(500, Number(initialParams.get('page') || 1) || 1)));
  const [totalPages, setTotalPages] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);
  const [shareStatus, setShareStatus] = useState('');
  const [mediaType, setMediaType] = useState<'movie' | 'tv' | 'anime'>(initialParams.get('type') === 'tv' ? 'tv' : 'movie');
  const [tab, setTab] = useState(initialParams.get('type') === 'tv' ? 'TV Shows' : 'Movies');
  const [results, setResults] = useState<Movie[]>([]);
  const [selected, setSelected] = useState<Movie | null>(null);
  const [sourceCheck, setSourceCheck] = useState<{ title: string; provider_status?: Record<string, string>; provider_errors?: Record<string, string | null>; results: Array<{ title: string; year?: string | number | null; license_metadata?: string; license_review_status: string; availability_status: string; rights_note?: string; source?: string; metadata_error?: string | null; rejection_reason?: string | null; files: Array<{ name: string; format: string; size_bytes: number | null; quality?: string; download_url?: string | null }>; source_page: string | null; source_blocked?: boolean }> } | null>(null);
  const [watchProviders, setWatchProviders] = useState<WatchProvider[]>([]);
  const [providerLoading, setProviderLoading] = useState(false);
  const [providerMessage, setProviderMessage] = useState('');
  const [providerFallback, setProviderFallback] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [saved, setSaved] = useState<Movie[]>(() => { try { const value = JSON.parse(localStorage.getItem('moviefinder-watchlist') || '[]'); return Array.isArray(value) ? value.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string') : []; } catch { return []; } });

  useEffect(() => { try { localStorage.setItem('moviefinder-watchlist', JSON.stringify(saved)); } catch { /* Storage may be unavailable or full. */ } }, [saved]);
  const [menu, setMenu] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportCopied, setSupportCopied] = useState(false);
  const [supportStatus, setSupportStatus] = useState('');
  const [feedbackCategory, setFeedbackCategory] = useState<'bug' | 'idea' | 'general' | 'copyright'>('bug');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [feedbackEmail, setFeedbackEmail] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [rightsReportType, setRightsReportType] = useState<'copyright'|'counter_notice'>('copyright');
  const [rightsReportFields, setRightsReportFields] = useState({moviefinder_url:'',source_url:'',original_report_id:'',work_title:'',reporter_name:'',reporter_contact:'',authority_evidence:'',signed_statement:''});
  const [feedbackStatus, setFeedbackStatus] = useState('');

  useEffect(() => { trackEvent('page_view'); }, []);

  const makeMoviePath = (movie: Movie) => `/movie/${encodeURIComponent(movie.id)}-${(movie.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'title')}`;
  const openMovie = (movie: Movie) => { setSelected(movie); setSourceCheck(null); setShareStatus(''); window.history.pushState({ movie: movie.id }, '', makeMoviePath(movie)); trackEvent('movie_open'); };
  const closeMovie = () => { setSelected(null); setShareStatus(''); if (window.location.pathname.startsWith('/movie/')) window.history.pushState({}, '', `/${window.location.search}`); };
  const shareMovie = async (movie: Movie) => {
    const url = window.location.origin + makeMoviePath(movie);
    try {
      if (navigator.share) await navigator.share({ title: movie.title, text: `${movie.title}${movie.year ? ` (${movie.year})` : ''} on MovieFinder`, url });
      else { await navigator.clipboard.writeText(url); setShareStatus('Link copied.'); }
    } catch (err) { if (err instanceof Error && err.name !== 'AbortError') setShareStatus('Could not share automatically. Copy the page URL from your browser.'); }
  };

  useEffect(() => {
    const loadRoute = async () => {
      const match = window.location.pathname.match(/^\/movie\/([^/]+)/);
      if (!match) { setSelected(null); return; }
      const routeId = decodeURIComponent(match[1]).match(/^(tmdb-(movie|tv)-[0-9]+|[0-9]+)(?:-|$)/);
      if (!routeId) { setSelected(null); return; }
      const id = routeId[1]; const type = routeId[2] === 'tv' ? 'tv' : 'movie';
      setDetailLoading(true);
      try {
        const params = new URLSearchParams({ id, type });
        const response = await fetch(`${API_BASE}/api/v1/catalog/title?${params}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || 'Could not load this title.');
        setSelected({ id: data.id, title: data.title, year: data.release_date ? Number(String(data.release_date).slice(0,4)) || null : null, genre: data.genre || (type === 'movie' ? 'Movie' : 'TV show'), rating: data.imdb_rating || null, poster: data.poster_url || null, artworkSource: data.artwork_source || null, summary: data.overview || 'No description is available yet.', sourceUrl: data.source_url || null, status: 'unknown', subtitles: [], runtime: data.runtime || null, director: data.director || null, cast: Array.isArray(data.cast) ? data.cast : [], mediaType: type });
      } catch { setSearchError('This movie link could not be loaded. Please return to Discover and try again.'); }
      finally { setDetailLoading(false); }
    };
    void loadRoute();
    const onPopState = () => { const params = new URLSearchParams(window.location.search); setQuery(params.get('q') || ''); setPage(Math.max(1, Math.min(500, Number(params.get('page') || 1) || 1))); setMediaType(params.get('type') === 'tv' ? 'tv' : 'movie'); setTab(params.get('type') === 'tv' ? 'TV Shows' : 'Movies'); void loadRoute(); };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (query.trim()) params.set('q', query.trim()); else params.delete('q');
    if (page > 1) params.set('page', String(page)); else params.delete('page');
    if (mediaType !== 'movie') params.set('type', mediaType); else params.delete('type');
    const suffix = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${suffix ? `?${suffix}` : ''}`);
  }, [query, page, mediaType]);



  const submitFeedback = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (feedbackBusy) return;
    setFeedbackBusy(true);
    setFeedbackStatus('');
    try {
      if (feedbackCategory === 'copyright') {
        const response = await fetch(`${API_BASE}/api/v1/rights-reports`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({report_type:rightsReportType,...rightsReportFields,original_report_id:rightsReportFields.original_report_id ? Number(rightsReportFields.original_report_id) : null}) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || 'Could not submit the rights report. Please try again.');
        setFeedbackStatus(`Rights report ${data.reference || ''} received. Disabling a link on MovieFinder does not remove the original file from third-party providers like Internet Archive.`);
        setRightsReportFields({moviefinder_url:'',source_url:'',original_report_id:'',work_title:'',reporter_name:'',reporter_contact:'',authority_evidence:'',signed_statement:''});
        setFeedbackBusy(false);
        return;
      }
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

  const copyDonationAccount = async () => {
    try {
      await navigator.clipboard.writeText('8080995711');
      setSupportCopied(true);
      setSupportStatus('Account number copied. Thank you for supporting MovieFinder.');
      trackEvent('donation_account_copied');
    } catch {
      setSupportCopied(false);
      setSupportStatus('Could not copy automatically. Please copy the account number manually.');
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
        const params = new URLSearchParams({ query: term, type: mediaType, page: String(page) });
        const response = await fetch(`${API_BASE}/api/v1/catalog/search?${params.toString()}`, { signal: controller.signal });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.detail || 'Search is temporarily unavailable. Please try again.');
        }
        const data = await response.json() as SearchResponse;
        const mapped: Movie[] = (data.results || []).map(item => ({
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
          mediaType: item.media_type === 'tv' ? 'tv' : 'movie',
        }));
        setResults(mapped);
        setTotalPages(Math.max(1, Number(data.total_pages || 1)));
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
  }, [query, mediaType, page]);

  const checkAuthorizedSources = async (movie: Movie) => {
    setSourceCheck({ title: movie.title, results: [] });
    setSourceLoading(true);
    setSourceError('');
    try {
      const tmdbId = movie.id.match(/^tmdb-(?:movie|tv)-([1-9][0-9]*)$/)?.[1];
      const params = new URLSearchParams({ query: movie.title, type: movie.mediaType || "movie", ...(tmdbId ? { external_id: tmdbId } : {}), ...(movie.year ? { year: String(movie.year) } : {}) });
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

  useEffect(() => {
    if (!selected || !selected.mediaType) { setWatchProviders([]); setProviderMessage(''); setProviderFallback(false); setProviderLoading(false); return; }
    const controller = new AbortController();
    const media = selected.mediaType;
    setWatchProviders([]); setProviderMessage(''); setProviderFallback(false); setProviderLoading(true);
    fetch(`${API_BASE}/api/v1/providers/${media}/${encodeURIComponent(selected.id)}`, { signal: controller.signal })
      .then(async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.detail || 'Streaming availability is temporarily unavailable.'); return data; })
      .then(data => { setWatchProviders(Array.isArray(data.providers) ? data.providers : []); const unavailable = data.status === 'territory_not_enabled' || data.status === 'temporarily_unavailable'; setProviderFallback(unavailable); setProviderMessage(unavailable ? 'Streaming availability is not available for this region right now. Check local streaming apps or external listings.' : String(data.message || '')); })
      .catch(error => { if (!controller.signal.aborted) { setProviderFallback(true); setProviderMessage('Streaming availability could not be checked right now. Check local streaming apps or external listings.'); } })
      .finally(() => { if (!controller.signal.aborted) setProviderLoading(false); });
    return () => controller.abort();
  }, [selected]);

  const recordProviderClick = (providerId:number, movie:Movie) => {
    void fetch(`${API_BASE}/api/v1/providers/click`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({media_type:movie.mediaType || 'movie',media_id:movie.id,provider_id:providerId}), keepalive:true }).catch(() => {});
  };

  const toggle = (movie: Movie) => {
    const removing = saved.some(item => item.id === movie.id);
    trackEvent(removing ? 'watchlist_remove' : 'watchlist_add');
    setSaved(items => removing ? items.filter(item => item.id !== movie.id) : [movie, ...items]);
  };
  const visible = tab === 'My watchlist' ? saved.filter(m => !query.trim() || m.title.toLowerCase().includes(query.trim().toLowerCase())) : results;
  const tabs = ['Movies', 'TV Shows', 'Anime', 'My watchlist'];
  const downloadGuide = <ol className="download-guide-steps">
    <li>Tap <b>Download file</b> on a verified file. MovieFinder redirects your browser to the exact approved Internet Archive file.</li>
    <li>On mobile, if the video opens in the player instead of downloading, long-press the <b>Download file</b> link and choose <b>Download link</b>.</li>
    <li>Wait for the download to finish, then open it from your phone's Downloads folder with a video player such as VLC.</li>
  </ol>;
  if (tab === 'Anime') return <AnimeExplorer onBack={() => {setTab('Movies');setMediaType('movie');setQuery('');}} />;
  const openDiscoveryItem = (item: DiscoveryItem) => {
    if (item.media_type === 'anime') { setTab('Anime'); setMediaType('anime'); return; }
    openMovie({ id: item.id, title: item.title, year: item.release_date ? Number(item.release_date.slice(0,4)) || null : null, genre: item.genre || (item.media_type === 'tv' ? 'TV show' : 'Movie'), rating: item.imdb_rating || null, poster: item.poster_url || null, artworkSource: null, summary: item.overview || 'No description is available yet.', sourceUrl: item.source_url || null, status: 'unknown', subtitles: [], runtime: null, director: null, cast: [], mediaType: item.media_type === 'tv' ? 'tv' : 'movie' });
  };

  return <div className="app">
    <header><a className="brand" href="#top"><span className="mark"><Clapperboard size={20}/></span>movie<span>finder</span></a><nav>{tabs.map(t => <button className={tab === t ? 'active' : ''} key={t} onClick={() => {setTab(t);if(t==='Movies')setMediaType('movie');else if(t==='TV Shows')setMediaType('tv');else if(t==='Anime')setMediaType('anime');}}>{t}</button>)}</nav><button className="menu" onClick={() => setMenu(!menu)}><Menu/></button><button className="watch" onClick={() => setTab('My watchlist')}><Bookmark size={17}/> {saved.length}</button></header>
    {menu && <div className="mobile-nav">{tabs.map(t => <button key={t} onClick={() => {setTab(t);if(t==='Movies')setMediaType('movie');else if(t==='TV Shows')setMediaType('tv');else if(t==='Anime')setMediaType('anime');setMenu(false);}}>{t}</button>)}</div>}
    <main id="top"><section className={(tab === 'Movies' || tab === 'TV Shows') && query.trim().length < 2 ? "hero discover-hero" : "hero"}><div className="hero-copy"><small>MOVIES, TV & ANIME · AD-FREE</small><h1>Find something worth watching.</h1><p>Movies, TV shows and anime, all in one place. No ads, just browsing.</p><div className="search"><Search/><input value={query} onChange={e => {setQuery(e.target.value);setPage(1);}} placeholder={mediaType === 'anime' ? 'Search anime...' : mediaType === 'tv' ? 'Search TV shows...' : 'Search movies...'} list="movie-title-suggestions" aria-label={mediaType === 'anime' ? 'Search anime' : mediaType === 'tv' ? 'Search TV shows' : 'Search movies'}/><datalist id="movie-title-suggestions">{results.slice(0, 8).map(item => <option key={item.id} value={item.title}/>)}</datalist></div><div className="media-switch" role="group" aria-label="Browse category"><button className={mediaType === 'movie' ? 'selected' : ''} onClick={() => {setMediaType('movie');setTab('Movies');setQuery('');}}>Movies</button><button className={mediaType === 'tv' ? 'selected' : ''} onClick={() => {setMediaType('tv');setTab('TV Shows');setQuery('');}}>TV Shows</button><button className={mediaType === 'anime' ? 'selected' : ''} onClick={() => {setMediaType('anime');setTab('Anime');setQuery('');}}>Anime</button></div><div className="quick-searches"><span>Try a title</span>{(mediaType === 'movie' ? ['Inception', 'The Matrix', 'The Dark Knight'] : mediaType === 'tv' ? ['Breaking Bad', 'The Office', 'Planet Earth'] : ['Frieren', 'Solo Leveling', 'Demon Slayer']).map(title => <button key={title} onClick={() => {setTab(mediaType === 'tv' ? 'TV Shows' : mediaType === 'anime' ? 'Anime' : 'Movies');setQuery(title);}}>{title}</button>)}</div><div className="features"><span><Check size={14}/> Careful source checks</span><span><Bookmark size={14}/> Your watchlist, on this device</span><span><Film size={14}/> Saved watchlist</span></div></div></section>
    {(tab === 'Movies' || tab === 'TV Shows') && query.trim().length < 2 && <DiscoveryHome category={tab === 'TV Shows' ? 'tv' : 'movie'} onOpen={openDiscoveryItem} onAnime={() => {setTab('Anime');setMediaType('anime');}} />}
    {(query.trim().length >= 2 || tab === "My watchlist") && <section className="collection"><div className="heading"><div><small>SEARCH</small><h2>{tab === 'My watchlist' ? 'Your watchlist' : query.trim().length >= 2 ? 'Search results' : 'Find something good'}</h2><p>{query.trim().length >= 2 ? `Found ${results.length} matching ${mediaType === 'movie' ? 'movies' : mediaType === 'tv' ? 'TV shows' : 'anime'} for "${query.trim()}"` : 'Search movies, shows or anime.'}</p></div></div>
    {loading && <div className="search-state"><span className="loader"/> Searching the catalogue...</div>}
    {searchError && <div className="search-message error">{searchError}</div>}
    <div className="grid">{visible.map(m => <article className="movie" key={m.id} onClick={() => openMovie(m)}><div className="poster"><ArtworkImage src={m.poster} alt={m.title + ' artwork'} fallbackText={m.title} priority={results.indexOf(m) < 4}/><button className="save" aria-label="Save to watchlist" onClick={e => {e.stopPropagation();toggle(m);}}><Bookmark size={17} fill={saved.some(item => item.id === m.id) ? 'currentColor' : 'none'}/></button></div><h3>{m.title}</h3><p>{m.year || 'Year unavailable'} · {m.genre}</p><div className="meta"><span><Languages size={13}/> Subtitles coming later</span><b>{m.rating ? `IMDb ${m.rating}` : "Metadata"}</b></div></article>)}</div>
    {!loading && !searchError && query.trim().length < 2 && tab !== 'My watchlist' && <div className="empty"><Search/><h3>Search {mediaType === 'tv' ? 'TV shows' : mediaType === 'anime' ? 'anime' : 'movies'}</h3><p>Enter at least two characters to search the open catalogue.</p></div>}
    {!loading && !searchError && (tab === 'Movies' || tab === 'TV Shows') && query.trim().length >= 2 && totalPages > 1 && <div className="pagination"><button disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>Previous</button><span>Page {page} of {totalPages}</span><button disabled={page >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>Next</button></div>}
    {!loading && !searchError && query.trim().length >= 2 && visible.length === 0 && <div className="empty"><Film/><h3>{tab === 'My watchlist' ? 'Nothing saved from this search' : 'No matching titles found'}</h3><p>Try another title or switch categories.</p></div>}
    {tab === 'My watchlist' && query.trim().length < 2 && <div className="empty"><Bookmark/><h3>Your watchlist</h3><p>Search for a title and save it here.</p></div>}
    </section>}
    <section className="value"><div><Download/><b>Honest availability</b><p>Downloads are checked before they're added here.</p></div><div><Subtitles/><b>Subtitles are next</b><p>We are preparing subtitle support separately. It is not available in this launch version.</p></div><div><Play/><b>Your library, your way</b><p>Save movies to your watchlist on this device.</p></div></section><section className="feedback-section" id="feedback"><div className="feedback-copy"><small>HELP SHAPE THE BETA</small><h2>Found a bug or have an idea?</h2><p>Send feedback directly from MovieFinder. Reports are private and visible only to the MovieFinder team.</p><span>Do not include passwords, payment details, or other sensitive personal information. Email is optional and only used if we need to follow up.</span></div><form className="feedback-form" onSubmit={submitFeedback}><label>What is this about?<select value={feedbackCategory} onChange={e=>{setFeedbackCategory(e.target.value as 'bug'|'idea'|'general'|'copyright');setFeedbackStatus('');}}><option value="bug">Report a bug</option><option value="idea">Suggest an improvement</option><option value="general">General feedback</option><option value="copyright">Copyright / Takedown Request</option></select></label>{feedbackCategory==='copyright' ? <><label>Report type<select value={rightsReportType} onChange={e=>setRightsReportType(e.target.value as 'copyright'|'counter_notice')}><option value="copyright">Copyright / takedown request</option><option value="counter_notice">Counter-notice / restoration request</option></select></label>{rightsReportType==='counter_notice' && <label>Original report number<input required inputMode="numeric" value={rightsReportFields.original_report_id} onChange={e=>setRightsReportFields({...rightsReportFields,original_report_id:e.target.value.replace(/[^0-9]/g,'')})} placeholder="Enter the numeric report ID"/></label>}<label>MovieFinder page URL<input required type="url" maxLength={1000} value={rightsReportFields.moviefinder_url} onChange={e=>setRightsReportFields({...rightsReportFields,moviefinder_url:e.target.value})} placeholder="https://moviefinder.../movie/... or download link"/></label><label>Original source URL<input type="url" maxLength={1000} value={rightsReportFields.source_url} onChange={e=>setRightsReportFields({...rightsReportFields,source_url:e.target.value})} placeholder="https://archive.org/details/... (if applicable)"/></label><label>Copyrighted work title<input required maxLength={180} value={rightsReportFields.work_title} onChange={e=>setRightsReportFields({...rightsReportFields,work_title:e.target.value})}/></label><label>Your name<input required maxLength={120} value={rightsReportFields.reporter_name} onChange={e=>setRightsReportFields({...rightsReportFields,reporter_name:e.target.value})}/></label><label>Contact details<input required maxLength={254} value={rightsReportFields.reporter_contact} onChange={e=>setRightsReportFields({...rightsReportFields,reporter_contact:e.target.value})} placeholder="Email or phone number"/></label><label>Proof of ownership / authority<textarea required minLength={10} maxLength={3000} rows={3} value={rightsReportFields.authority_evidence} onChange={e=>setRightsReportFields({...rightsReportFields,authority_evidence:e.target.value})} placeholder="Explain your ownership or authority and include evidence links."/></label><label>Signed good-faith statement<textarea required minLength={20} maxLength={3000} rows={4} value={rightsReportFields.signed_statement} onChange={e=>setRightsReportFields({...rightsReportFields,signed_statement:e.target.value})} placeholder="Explain why you believe the use is unauthorised. Confirm the information is accurate and that you are the rights holder or authorised agent. Include your typed full name as your electronic signature."/></label><p className="rights-report-confirmation">Disabling a link on MovieFinder does not remove the original file from third-party providers like Internet Archive.</p></> : <><label>Your message<textarea required minLength={10} maxLength={3000} rows={4} value={feedbackMessage} onChange={e=>setFeedbackMessage(e.target.value)} placeholder="Tell us what happened or what you would like to see..."/></label><label>Email (optional)<input type="email" maxLength={254} value={feedbackEmail} onChange={e=>setFeedbackEmail(e.target.value)} placeholder="Only if you want us to follow up"/></label></>}<button type="submit" disabled={feedbackBusy || (feedbackCategory==='copyright' ? !rightsReportFields.work_title.trim() || !rightsReportFields.reporter_name.trim() || !rightsReportFields.reporter_contact.trim() || rightsReportFields.authority_evidence.trim().length<10 || rightsReportFields.signed_statement.trim().length<20 || !rightsReportFields.moviefinder_url.trim() || (rightsReportType==='counter_notice'&&!rightsReportFields.original_report_id.trim()) : feedbackMessage.trim().length<10)}>{feedbackBusy?'Sending…':feedbackCategory==='copyright'?'Submit rights report':'Send feedback'}</button>{feedbackStatus && <p className="feedback-status" role="status">{feedbackStatus}</p>}</form></section></main>
    <footer><span className="brand"><span className="mark"><Clapperboard size={16}/></span>movie<span>finder</span></span><span>Public beta · Ad-free movie discovery · Legal-source checks</span><details className="about-credit"><summary>About</summary><div className="about-credit-content"><b>About MovieFinder</b><p>MovieFinder helps you discover movies, TV shows and anime, with a focus on legally available free content.</p><p>Built by <strong>Sir Cozy</strong>.</p><a href="https://personal-portfolio-sircozy.vercel.app" target="_blank" rel="noreferrer">Developer portfolio ↗</a><a href="https://github.com/SirCozy/MovieFinder" target="_blank" rel="noreferrer">View project on GitHub ↗</a></div></details><details className="download-help footer-download-help"><summary>How downloads work</summary><div className="download-help-content"><h3>Downloading a verified file</h3>{downloadGuide}<p className="download-rights-note">Not every title has a free download. We only link files we've checked.</p></div></details><details className="tmdb-credit"><summary>Credits</summary><div className="tmdb-credit-content"><a href="https://www.themoviedb.org" target="_blank" rel="noreferrer"><img src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg" alt="The Movie Database (TMDB)"/></a><p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p></div></details><button className="footer-support" onClick={() => setSupportOpen(true)}>Support (optional)</button></footer>
    {supportOpen && <div className="overlay" onClick={() => setSupportOpen(false)}><section className="support-modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setSupportOpen(false)}><X/></button><Heart size={25}/><small>VOLUNTARY CONTRIBUTION</small><h2>Support MovieFinder</h2><p>Your contribution helps pay for hosting, maintenance, and new features. It is completely optional. No subscription and no special treatment for contributors.</p><div className="bank-transfer-details"><span>Bank</span><b>OPay</b><span>Account name</span><b>Emmanuel Daniel Itunuoluwa</b><span>Account number</span><strong>8080995711</strong></div><button className="support-checkout" onClick={copyDonationAccount}>{supportCopied ? <><Check size={16}/> Copied</> : 'Copy account number'}</button>{supportStatus && <p className="support-status" role="status">{supportStatus}</p>}<p className="support-note">Transfer any amount you wish using your banking app. Contributions are voluntary. MovieFinder does not receive automatic transfer confirmation, so please do not expect an instant receipt.</p></section></div>}
    {(detailLoading || selected) && window.location.pathname.startsWith('/movie/') && <div className="overlay detail-overlay"><section className="modal detail-modal" onClick={e => e.stopPropagation()}><button className="close" onClick={closeMovie}><X/></button>{detailLoading && !selected ? <div className="detail-loading">Loading movie details…</div> : selected && <><div className="detail-actions"><button onClick={() => void shareMovie(selected)}>Share movie</button><button onClick={async () => {try {await navigator.clipboard.writeText(window.location.href);setShareStatus('Link copied.');} catch {setShareStatus('Copy is unavailable in this browser.');}}}>Copy link</button></div><ArtworkImage src={selected.poster} alt={selected.title + ' artwork'} className="modal-poster" fallbackText={selected.title}/><div className="modal-content"><small>{selected.year || 'Release year unavailable'} · {selected.genre}</small><h2>{selected.title}</h2><p>{selected.summary}</p>{(selected.rating || selected.runtime || selected.director || selected.cast.length > 0) && <div className="movie-details-meta">{selected.rating && <span>IMDb {selected.rating}</span>}{selected.runtime && <span>{selected.runtime}</span>}{selected.director && <span>Directed by {selected.director}</span>}{selected.cast.length > 0 && <span>Cast: {selected.cast.join(", ")}</span>}</div>}<section className="status provider-status"><b>Where to Watch</b><p>Streaming links open directly with the provider. MovieFinder does not host or relay video.</p>{providerLoading && <div className="search-state"><span className="loader"/> Checking streaming availability...</div>}{!providerLoading && watchProviders.length > 0 && <div className="provider-links">{watchProviders.map(provider => <a className="provider-link" href={provider.url} key={provider.id+'-'+provider.region+'-'+provider.type} target="_blank" rel="noopener noreferrer" onClick={() => recordProviderClick(provider.id, selected)}><Play size={14}/> Watch on {provider.name}{provider.type !== 'free' ? ` · ${provider.type === 'sub' ? 'Subscription' : provider.type === 'rent' ? 'Rent' : 'Buy'}` : ' · Free'}</a>)}</div>}{!providerLoading && watchProviders.length === 0 && <><p className="provider-unavailable">{providerMessage || 'No verified streaming option was found for your region.'}</p>{providerFallback && selected && <a className="provider-link" href={`https://www.google.com/search?q=${encodeURIComponent(`${selected.title} ${selected.year || ''} where to watch`.trim())}`} target="_blank" rel="noopener noreferrer">Check external listings ↗</a>}</>}<small className="provider-attribution">Availability data by Watchmode</small></section><div className="status"><b>Download availability not checked</b><p>We have not searched the available free-source catalogues for this title yet. A catalogue match does not automatically mean a downloadable file is authorized.</p><button onClick={() => {trackEvent('download_source_check'); void checkAuthorizedSources(selected);}}><Search size={16}/> Find Free Downloads</button></div><div className="subtitles"><b><Languages size={16}/> Subtitles</b><p>Subtitle search is paused while we prepare provider access. We will enable it in a later update.</p></div>{selected.artworkSource && <a className="source-link" href={selected.artworkSource} target="_blank" rel="noreferrer">View artwork source and attribution ↗</a>}{selected.sourceUrl && <a className="source-link" href={selected.sourceUrl} target="_blank" rel="noreferrer">View metadata source ↗</a>}<button className="save-wide" onClick={() => toggle(selected)}><Bookmark size={16}/> {saved.some(item => item.id === selected.id) ? 'Saved to watchlist' : 'Add to watchlist'}</button>{shareStatus && <p className="share-status" role="status">{shareStatus}</p>}</div></>}</section></div>}
    {sourceCheck && <div className="overlay" onClick={() => {if (!sourceLoading) {setSourceCheck(null);setSourceError('');}}}><section className="modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => {if (!sourceLoading) {setSourceCheck(null);setSourceError('');}}} disabled={sourceLoading}><X/></button><div className="modal-content"><small>FREE DOWNLOAD SOURCE CHECK</small><h2>{sourceCheck.title}</h2><p>We check Internet Archive, the Library of Congress and Wikimedia Commons. Downloads only appear here after we've checked the file.</p>{sourceCheck.provider_status && <div className="source-provider-status">
  <p><b>Provider status:</b> Internet Archive: {sourceCheck.provider_status.internet_archive || 'unknown'} · Library of Congress: {sourceCheck.provider_status.library_of_congress || 'unknown'} · Wikimedia Commons: {sourceCheck.provider_status.wikimedia_commons || 'unknown'}</p>
  {(['internet_archive','library_of_congress','wikimedia_commons'] as const).filter(provider => sourceCheck.provider_status?.[provider] !== 'available').map(provider => <p className="search-message error" key={provider}><b>{provider === 'internet_archive' ? 'Internet Archive' : provider === 'library_of_congress' ? 'Library of Congress' : 'Wikimedia Commons'}:</b> {sourceCheck.provider_errors?.[provider] || 'This provider did not return complete results. Try again shortly.'}</p>)}
</div>}{sourceLoading && <div className="search-state"><span className="loader"/> Checking possible sources...</div>}{sourceError && <div className="search-message error">{sourceError}</div>}{!sourceLoading && !sourceError && sourceCheck.results.length === 0 && (Object.values(sourceCheck.provider_status || {}).some(status => status !== "available") ? <div className="search-message error"><h3>Some sources could not be checked</h3><p>No candidates were returned by the providers that responded. At least one provider was unavailable or returned partial results. Try again shortly.</p></div> : <div className="empty"><Search/><h3>No matching candidate found</h3><p>We could not find a matching listing in the sources checked. This does not mean the title is premium or unavailable elsewhere.</p></div>)}{!sourceLoading && sourceCheck.results.map((item, index) => <div className="status source-result" key={(item.source_page || item.title) + index}>
  <b>{item.title}{item.year ? ` (${item.year})` : ''}</b>
  <p><b>Source:</b> {item.source === 'library_of_congress' ? 'Library of Congress' : item.source === 'wikimedia_commons' ? 'Wikimedia Commons' : 'Internet Archive'}</p>
  <p>{item.rights_note || 'This listing still needs a rights review.'}</p>
  {item.metadata_error && <p className="search-message error">Archive metadata could not be checked ({item.metadata_error}). File details are unavailable right now. Please try again.</p>}
  {item.rejection_reason === "approved_file_lookup_unavailable" && <p className="search-message error">MovieFinder could not check its approved-file database. No direct download is enabled until that check succeeds.</p>}
  <p><b>Availability:</b> {item.availability_status === 'free_verified' ? 'Verified free download' : 'Not yet verified'}</p>
  <p><b>License metadata:</b> {item.license_metadata || 'Not provided'}</p>
  <p><b>Status:</b> {item.files.length ? 'Video file candidate found' : 'Catalogue listing only'}</p>
  {item.files.length === 0 && <p>No downloadable file details were returned by this catalogue. Open the original listing to inspect its record.</p>}
  {item.files.map(file => <div className="source-file" key={file.name}>
    <p><b>{file.name}</b><span>{file.quality || 'Quality unknown'} · {file.format}{file.size_bytes ? ` · ${(file.size_bytes / 1048576).toFixed(1)} MB` : ' · Size unavailable'}</span></p>
    {file.download_url ? <><a className="download-file" href={file.download_url.startsWith("/") ? `${API_BASE}${file.download_url}` : file.download_url} target="_blank" rel="noopener noreferrer"><Download size={15}/> Download file</a><p className="source-instruction">On mobile, if the video opens in the player, long-press the Download file link and choose Download link.</p></> : item.source_page && (item.source === 'internet_archive' || item.source === 'wikimedia_commons') ? <><a className="source-page-link" href={item.source_page} target="_blank" rel="noreferrer">{item.source === 'internet_archive' ? 'Open on Internet Archive' : 'Open on Wikimedia Commons'} ↗</a><p className="source-external-notice">External source. MovieFinder hasn't independently verified the rights or availability of this file. Check the source's terms before downloading.</p></> : <p className="rights-pending"><b>Rights review pending.</b> No direct download is available for this file yet.</p>}
  </div>)}
  {item.source_page && item.files.length === 0 ? <a className="source-page-link" href={item.source_page} target="_blank" rel="noreferrer">Open original source ↗</a> : !item.source_page ? <p className="rights-pending"><b>Source link disabled.</b> This listing is unavailable while a rights report is being reviewed.</p> : null}
  {item.source === 'internet_archive' && item.source_page && <><p className="source-instruction">On the Archive page, scroll below the player to <b>Download Options</b>, then choose an available video file.</p><details className="download-help contextual-download-help"><summary>How to download?</summary><div className="download-help-content">{downloadGuide}<p className="download-rights-note">Only download files you are authorized to access. A catalogue listing alone does not establish permission.</p></div></details></>}
</div>)}<button className="save-wide" onClick={() => {setSourceCheck(null);setSourceError('');}}>Back to MovieFinder</button></div></section></div>}
  </div>;
}
