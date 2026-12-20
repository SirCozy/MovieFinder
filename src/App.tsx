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
  const [sourceCheck, setSourceCheck] = useState<{ title: string; provider_status?: Record<string, string>; results: Array<{ title: string; year?: string | number | null; license_metadata?: string; license_review_status: string; availability_status: string; rights_note?: string; source?: string; files: Array<{ name: string; format: string; size_bytes: number | null; quality?: string; download_url?: string | null }>; source_page: string }> } | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [subtitleCheck, setSubtitleCheck] = useState<{ title: string; results: Array<{ id: string; file_id: string; language: string; language_name: string; release: string; year: string | null; moviehash_match: boolean; hearing_impaired: boolean; download_count: number; format: string; source_page: string }> } | null>(null);
  const [subtitleLoading, setSubtitleLoading] = useState(false);
  const [subtitleError, setSubtitleError] = useState('');
  const [subtitleLanguage, setSubtitleLanguage] = useState('en');
  const [subtitleDownloadBusy, setSubtitleDownloadBusy] = useState<string | null>(null);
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
      setSourceCheck({ title: movie.title, provider_status: data.provider_status || {}, results: Array.isArray(data.results) ? data.results : [] });
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : 'Could not check sources. Please try again.');
    } finally {
      setSourceLoading(false);
    }
  };

  const checkSubtitles = async (movie: Movie, language = subtitleLanguage) => {
    setSubtitleCheck({ title: movie.title, results: [] });
    setSubtitleLoading(true);
    setSubtitleError('');
    try {
      const params = new URLSearchParams({ query: movie.title, language, ...(movie.year ? { year: String(movie.year) } : {}) });
      const response = await fetch(`${API_BASE}/api/v1/subtitles/search?${params.toString()}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || data.message || 'Subtitle search is temporarily unavailable.');
      setSubtitleCheck({ title: movie.title, results: Array.isArray(data.results) ? data.results : [] });
      trackEvent('subtitle_search');
    } catch (err) {
      setSubtitleError(err instanceof Error ? err.message : 'Could not search subtitles.');
    } finally {
      setSubtitleLoading(false);
    }
  };

  const downloadSubtitle = async (fileId: string, key: string) => {
    const popup = window.open('about:blank', '_blank');
    setSubtitleDownloadBusy(key);
    setSubtitleError('');
    try {
      const response = await fetch(`${API_BASE}/api/v1/subtitles/download`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file_id: fileId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Could not prepare this subtitle.');
      if (!popup) throw new Error('Allow pop-ups for MovieFinder to open the subtitle download.');
      const link = new URL(data.link);
      if (link.protocol !== 'https:' || !['dl.opensubtitles.com', 'www.opensubtitles.com', 'opensubtitles.com'].includes(link.hostname)) throw new Error('Subtitle provider returned an unexpected download address.');
      popup.location.href = link.toString();
    } catch (err) {
      popup?.close();
      setSubtitleError(err instanceof Error ? err.message : 'Subtitle download failed.');
    } finally {
      setSubtitleDownloadBusy(null);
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
    <main id="top"><section className="hero"><div className="hero-copy"><small>YOUR NEXT MOVIE NIGHT STARTS HERE</small><h1>Find the film.<br/><em>Keep the feeling.</em></h1><p>Discover movies and TV shows, check where they're available, and find subtitles that fit. All in one place.</p><div className="search"><Search/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search movies and TV shows..." list="movie-title-suggestions" aria-label="Search movies and TV shows"/><datalist id="movie-title-suggestions">{results.slice(0, 8).map(item => <option key={item.id} value={item.title}/>)}</datalist></div><div className="media-switch" role="group" aria-label="Search category"><button className={mediaType === 'movie' ? 'selected' : ''} onClick={() => setMediaType('movie')}>Movies</button><button className={mediaType === 'tv' ? 'selected' : ''} onClick={() => setMediaType('tv')}>TV Shows</button></div><div className="quick-searches"><span>Try a title</span>{(mediaType === 'movie' ? ['Inception', 'The Matrix', 'The Dark Knight'] : ['Breaking Bad', 'The Office', 'Planet Earth']).map(title => <button key={title} onClick={() => {setTab('Discover');setQuery(title);}}>{title}</button>)}</div><div className="features"><span><Check size={14}/> Rights-checked downloads</span><span><Subtitles size={14}/> Subtitle status shown clearly</span><span><Film size={14}/> Saved watchlist</span></div></div></section>
    <section className="collection"><div className="heading"><div><small>OPEN METADATA SEARCH</small><h2>{tab === 'My watchlist' ? 'Your watchlist' : query.trim().length >= 2 ? 'Search results' : 'Find something good'}</h2><p>{query.trim().length >= 2 ? `Found ${results.length} matching ${mediaType === 'movie' ? 'movies' : 'TV shows'} for "${query.trim()}"` : 'Search a title to discover movies and television.'}</p></div></div>
    {loading && <div className="search-state"><span className="loader"/> Searching the catalogue...</div>}
    {searchError && <div className="search-message error">{searchError}</div>}
    <div className="grid">{visible.map(m => <article className="movie" key={m.id} onClick={() => {setSelected(m); trackEvent('movie_open');}}><div className="poster"><ArtworkImage src={m.poster} alt={m.title + ' artwork'} fallbackText={m.title} priority={results.indexOf(m) < 4}/><button className="save" aria-label="Save to watchlist" onClick={e => {e.stopPropagation();toggle(m);}}><Bookmark size={17} fill={saved.some(item => item.id === m.id) ? 'currentColor' : 'none'}/></button></div><h3>{m.title}</h3><p>{m.year || 'Year unavailable'} · {m.genre}</p><div className="meta"><span><Languages size={13}/> Subtitles not checked</span><b>{m.rating ? `IMDb ${m.rating}` : "Metadata"}</b></div></article>)}</div>
    {!loading && !searchError && query.trim().length < 2 && tab !== 'My watchlist' && <div className="empty"><Search/><h3>Search movies or TV shows</h3><p>Enter at least two characters to search the open catalogue.</p></div>}
    {!loading && !searchError && query.trim().length >= 2 && visible.length === 0 && <div className="empty"><Film/><h3>{tab === 'My watchlist' ? 'Nothing saved from this search' : 'No matching titles found'}</h3><p>Try another title or switch between Movies and TV Shows.</p></div>}
    {tab === 'My watchlist' && query.trim().length < 2 && <div className="empty"><Bookmark/><h3>Your watchlist</h3><p>Search for a title and save it here.</p></div>}
    </section>
    <section className="value"><div><Download/><b>Honest availability</b><p>We only label a download free when permission is verified.</p></div><div><Subtitles/><b>Subtitles made simple</b><p>Subtitle discovery will be connected separately.</p></div><div><Play/><b>Your library, your way</b><p>Save movies to your watchlist on this device.</p></div></section><section className="support-section"><div><small>KEEP MOVIEFINDER INDEPENDENT</small><h2>Enjoying MovieFinder?</h2><p>Voluntary support helps cover hosting, maintenance, and future improvements. The core experience will remain available without a subscription.</p></div><button onClick={() => setSupportOpen(true)}><Heart size={16}/> Support the developer</button></section></main>
    <footer><span className="brand"><span className="mark"><Clapperboard size={16}/></span>movie<span>finder</span></span><span>Movie discovery · Free-download checks in progress</span><button className="footer-support" onClick={() => setSupportOpen(true)}>Support MovieFinder</button></footer>
    {supportOpen && <div className="overlay" onClick={() => {if (!supportBusy) setSupportOpen(false);}}><section className="support-modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setSupportOpen(false)} disabled={supportBusy}><X/></button><Heart size={25}/><small>VOLUNTARY CONTRIBUTION</small><h2>Support MovieFinder</h2><p>Your contribution helps pay for hosting, maintenance, and new features. It is completely optional. No subscription and no special treatment for contributors.</p><div className="support-amounts">{[500,1000,2000,5000].map(amount => <button key={amount} className={supportAmount === amount ? 'selected' : ''} onClick={() => setSupportAmount(amount)} disabled={supportBusy}>₦{amount.toLocaleString('en-NG')}</button>)}</div><label className="support-email-label" htmlFor="support-email">Email for your Paystack receipt</label><input id="support-email" className="support-email" type="email" autoComplete="email" value={supportEmail} onChange={e => setSupportEmail(e.target.value)} placeholder="you@example.com" disabled={supportBusy}/>{supportStatus && <p className="support-status" role="status">{supportStatus}</p>}<button className="support-checkout" onClick={startDonation} disabled={supportBusy || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(supportEmail.trim())}>{supportBusy ? 'Please wait...' : `Continue securely · ₦${supportAmount.toLocaleString('en-NG')}`}</button><p className="support-note">Payments are processed securely by Paystack. MovieFinder does not store card details.</p></section></div>}
    {selected && <div className="overlay" onClick={() => setSelected(null)}><section className="modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setSelected(null)}><X/></button><ArtworkImage src={selected.poster} alt={selected.title + ' artwork'} className="modal-poster" fallbackText={selected.title}/><div className="modal-content"><small>{selected.year || 'Release year unavailable'} · {selected.genre}</small><h2>{selected.title}</h2><p>{selected.summary}</p>{(selected.rating || selected.runtime || selected.director || selected.cast.length > 0) && <div className="movie-details-meta">{selected.rating && <span>IMDb {selected.rating}</span>}{selected.runtime && <span>{selected.runtime}</span>}{selected.director && <span>Directed by {selected.director}</span>}{selected.cast.length > 0 && <span>Cast: {selected.cast.join(", ")}</span>}</div>}<div className="status"><b>Download availability not checked</b><p>We have not searched the available free-source catalogues for this title yet. A catalogue match does not automatically mean a downloadable file is authorized.</p><button onClick={() => {trackEvent('download_source_check'); void checkAuthorizedSources(selected);}}><Search size={16}/> Find Free Downloads</button></div><div className="subtitles"><b><Languages size={16}/> Subtitles</b><p>Search subtitle files by language. Exact video matches are prioritised when the provider has them.</p><div className="subtitle-controls"><select aria-label="Subtitle language" value={subtitleLanguage} onChange={e => {setSubtitleLanguage(e.target.value); setSubtitleCheck(null); setSubtitleError('');}}><option value="en">English</option><option value="fr">French</option><option value="es">Spanish</option><option value="pt-br">Portuguese (Brazil)</option><option value="de">German</option><option value="ar">Arabic</option><option value="ja">Japanese</option><option value="yo">Yoruba</option></select><button onClick={() => void checkSubtitles(selected)} disabled={subtitleLoading}><Search size={15}/> {subtitleLoading ? 'Searching...' : 'Find Subtitles'}</button></div>{subtitleError && <p className="search-message error">{subtitleError}</p>}{subtitleLoading && <div className="search-state"><span className="loader"/> Searching OpenSubtitles...</div>}{subtitleCheck && !subtitleLoading && !subtitleError && subtitleCheck.results.length === 0 && <p>No matching subtitles were returned for this language.</p>}{subtitleCheck?.results.map((item, index) => <div className="subtitle-result" key={item.id + item.file_id}><b>{item.language_name} · {item.moviehash_match ? 'Exact video match' : 'Title match'}</b><p>{item.release}{item.year ? ` (${item.year})` : ''} · {item.format.toUpperCase()}{item.hearing_impaired ? ' · SDH' : ''} · {item.download_count.toLocaleString()} downloads</p><button onClick={() => void downloadSubtitle(item.file_id, item.id + '-' + index)} disabled={subtitleDownloadBusy !== null}>{subtitleDownloadBusy === item.id + '-' + index ? 'Preparing...' : 'Download subtitle (.srt)'}</button><a className="source-link" href={item.source_page} target="_blank" rel="noreferrer">View at OpenSubtitles ↗</a></div>)}</div>{selected.artworkSource && <a className="source-link" href={selected.artworkSource} target="_blank" rel="noreferrer">View artwork source and attribution ↗</a>}{selected.sourceUrl && <a className="source-link" href={selected.sourceUrl} target="_blank" rel="noreferrer">View metadata source ↗</a>}<button className="save-wide" onClick={() => toggle(selected)}><Bookmark size={16}/> {saved.some(item => item.id === selected.id) ? 'Saved to watchlist' : 'Add to watchlist'}</button></div></section></div>}
    {sourceCheck && <div className="overlay" onClick={() => {if (!sourceLoading) {setSourceCheck(null);setSourceError('');}}}><section className="modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => {if (!sourceLoading) {setSourceCheck(null);setSourceError('');}}} disabled={sourceLoading}><X/></button><div className="modal-content"><small>FREE DOWNLOAD SOURCE CHECK</small><h2>{sourceCheck.title}</h2><p>MovieFinder checks Internet Archive and the Library of Congress film/video catalogue. A catalogue match is not automatically an authorized download. Direct downloads appear only after a file-specific rights review.</p>{sourceCheck.provider_status && <p><b>Sources checked:</b> {sourceCheck.provider_status.internet_archive === "available" ? "Internet Archive" : "Internet Archive unavailable"} · {sourceCheck.provider_status.library_of_congress === "available" ? "Library of Congress" : "Library of Congress unavailable"}</p>}{sourceLoading && <div className="search-state"><span className="loader"/> Checking possible sources...</div>}{sourceError && <div className="search-message error">{sourceError}</div>}{!sourceLoading && !sourceError && sourceCheck.results.length === 0 && <div className="empty"><Search/><h3>No matching candidate found</h3><p>We could not find a matching listing in the sources checked. This does not mean the title is premium or unavailable elsewhere.</p></div>}{!sourceLoading && sourceCheck.results.map((item, index) => <div className="status" key={item.source_page + index}><b>{item.title}{item.year ? ` (${item.year})` : ''}</b><p><b>Source:</b> {item.source === 'library_of_congress' ? 'Library of Congress' : 'Internet Archive'}</p><p>{item.rights_note || 'This listing still needs a rights review.'}</p><p><b>Availability:</b> {item.availability_status === 'free_verified' ? 'Verified free download' : 'Not yet verified'}</p><p><b>License metadata:</b> {item.license_metadata || 'Not provided'}</p><p><b>Status:</b> {item.files.length ? 'Video file candidate found' : 'Catalogue listing only'}</p>{item.files.length === 0 && <p>No downloadable file details were returned by this catalogue. Open the original listing to inspect its record.</p>}{item.files.map(file => <p key={file.name}>{file.name} · {file.quality || 'Quality unknown'} · {file.format}{file.size_bytes ? ` · ${(file.size_bytes / 1048576).toFixed(1)} MB` : ' · Size unavailable'}{file.download_url ? <> · <a className="source-link" href={file.download_url} target="_blank" rel="noreferrer">Download file ↗</a></> : <> · <b>Rights review pending</b> · MovieFinder cannot provide a direct download for this file yet.</>}</p>)}<a className="source-link" href={item.source_page} target="_blank" rel="noreferrer">{item.source === 'library_of_congress' ? 'Open Library of Congress listing ↗' : 'Open at Internet Archive ↗'}</a></div>)}<button className="save-wide" onClick={() => {setSourceCheck(null);setSourceError('');}}>Back to MovieFinder</button></div></section></div>}
  </div>;
}
