import { useEffect, useState } from 'react';
import { ArrowLeft, Bookmark, Download, ExternalLink, Film, Search, X } from 'lucide-react';

type Anime = {
  id: string; title: string; overview?: string; release_date?: string | null;
  genre?: string; poster_url?: string | null; source_url?: string | null;
  imdb_rating?: string | null; runtime?: string | null; anime_status?: string;
};
type VerifiedFile = { id:number; filename:string; name:string; format?:string|null; size_bytes:number|null; episode_label?:string|null; download_url:string };
type WatchProvider = { id:number; name:string; url:string; type:'free'|'sub'|'rent'|'buy'; region:string };
type Candidate = {
  title: string; availability_status: string; license_review_status: string;
  source_page: string; rights_note?: string;
  files?: Array<{name:string;format:string;size_bytes:number|null;quality?:string;download_url?:string|null}>;
};
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

function Poster({src,title}:{src?:string|null;title:string}) {
  const [failed,setFailed]=useState(false);
  if (!src || failed) return <div className="anime-poster-fallback"><Film/><span>{title}</span></div>;
  return <img src={`${API_BASE}/api/v1/artwork?url=${encodeURIComponent(src)}`} alt={title} loading="lazy" onError={()=>setFailed(true)}/>;
}

export default function AnimeExplorer({onBack}:{onBack:()=>void}) {
  const [query,setQuery]=useState('');
  const [page,setPage]=useState(1);
  const [items,setItems]=useState<Anime[]>([]);
  const [totalPages,setTotalPages]=useState(1);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [selected,setSelected]=useState<Anime|null>(null);
  const [checking,setChecking]=useState(false);
  const [candidateError,setCandidateError]=useState('');
  const [candidates,setCandidates]=useState<Candidate[]>([]);
  const [sourceChecked,setSourceChecked]=useState(false);
  const [verifiedAnime,setVerifiedAnime]=useState<Anime[]>([]);
  const [verifiedFiles,setVerifiedFiles]=useState<VerifiedFile[]>([]);
  const [verifiedLoading,setVerifiedLoading]=useState(true);
  const [verifiedError,setVerifiedError]=useState('');
  const [watchProviders,setWatchProviders]=useState<WatchProvider[]>([]);
  const [providerLoading,setProviderLoading]=useState(false);
  const [providerMessage,setProviderMessage]=useState('');
  const [providerFallback,setProviderFallback]=useState(false);
  const [saved,setSaved]=useState<string[]>(()=>{try{return JSON.parse(localStorage.getItem('moviefinder-anime-watchlist')||'[]')}catch{return []}});
  useEffect(()=>{try{localStorage.setItem('moviefinder-anime-watchlist',JSON.stringify(saved))}catch{}},[saved]);
  useEffect(()=>{
    const term=query.trim();
    if(term.length===1){setItems([]);setLoading(false);setError('');return;}
    const controller=new AbortController();
    const timer=window.setTimeout(async()=>{
      setLoading(true);setError('');
      try{
        const params=new URLSearchParams({... (term ? {query:term} : {}),page:String(page)});
        const endpoint=term?'/api/v1/anime/search':'/api/v1/anime/featured';
        const response=await fetch(`${API_BASE}${endpoint}?${params}`,{signal:controller.signal});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error(data.detail||'Anime search is temporarily unavailable.');
        setItems(Array.isArray(data.results)?data.results:[]);
        setTotalPages(Math.max(1,Number(data.total_pages||1)));
      }catch(err){if(err instanceof Error&&err.name!=='AbortError'){setError(err.message);setItems([])}}
      finally{if(!controller.signal.aborted)setLoading(false)}
    },350);
    return()=>{window.clearTimeout(timer);controller.abort()};
  },[query,page]);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`${API_BASE}/api/v1/anime/verified`,{signal:controller.signal})
      .then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.detail||'Could not load verified anime.');return data;})
      .then(data=>{
        const results:Anime[]=Array.isArray(data.results)?data.results as Anime[]:[];
        const unique=new Map<string,Anime>();
        for(const item of results)unique.set(item.id,item);
        setVerifiedAnime(Array.from(unique.values()));
      })
      .catch(()=>{if(!controller.signal.aborted){setVerifiedAnime([]);setVerifiedError('Verified anime is temporarily unavailable. Try again later.');}})
      .finally(()=>{if(!controller.signal.aborted)setVerifiedLoading(false);});
    return ()=>controller.abort();
  },[]);
  useEffect(()=>{
    if(!selected){setVerifiedFiles([]);return;}
    const match=selected.id.match(/^anilist-([1-9][0-9]{0,9})$/);
    if(!match){setVerifiedFiles([]);return;}
    const controller=new AbortController();
    setVerifiedFiles([]);
    fetch(`${API_BASE}/api/v1/anime/verified?external_id=${match[1]}`,{signal:controller.signal})
      .then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.detail||'Could not load approved episodes.');return data;})
      .then(data=>setVerifiedFiles((Array.isArray(data.results)?data.results:[]).flatMap((item:any)=>Array.isArray(item.files)?item.files:[])))
      .catch(()=>{if(!controller.signal.aborted)setVerifiedFiles([]);});
    return ()=>controller.abort();
  },[selected]);
  useEffect(()=>{
    if(!selected){setWatchProviders([]);setProviderMessage('');setProviderFallback(false);setProviderLoading(false);return;}
    const match=selected.id.match(/^anilist-([1-9][0-9]{0,9})$/);
    if(!match){setWatchProviders([]);setProviderMessage('Streaming availability could not be matched to this title.');return;}
    const controller=new AbortController();
    const params=new URLSearchParams({title:selected.title,...(selected.release_date?{year:selected.release_date.slice(0,4)}:{})});
    setWatchProviders([]);setProviderMessage('');setProviderFallback(false);setProviderLoading(true);
    fetch(`${API_BASE}/api/v1/providers/anime/${match[1]}?${params}`,{signal:controller.signal})
      .then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.detail||'Streaming availability is temporarily unavailable.');return data;})
      .then(data=>{setWatchProviders(Array.isArray(data.providers)?data.providers:[]);const unavailable=data.status==='territory_not_enabled'||data.status==='temporarily_unavailable';setProviderFallback(unavailable);setProviderMessage(unavailable?'Streaming availability is not available for this region right now. Check local streaming apps or external listings.':String(data.message||''));})
      .catch(()=>{if(!controller.signal.aborted){setProviderFallback(true);setProviderMessage('Streaming availability could not be checked right now. Check local streaming apps or external listings.');}})
      .finally(()=>{if(!controller.signal.aborted)setProviderLoading(false);});
    return ()=>controller.abort();
  },[selected]);
  const checkSources=async(anime:Anime)=>{
    setChecking(true);setCandidateError('');setCandidates([]);setSourceChecked(false);
    try{
      const params=new URLSearchParams({query:anime.title,type:"anime",external_id:anime.id.replace(/^anilist-/,""),...(anime.release_date?{year:anime.release_date.slice(0,4)}:{})});
      const response=await fetch(`${API_BASE}/api/v1/download-candidates?${params}`);
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.detail||'Could not check free sources.');
      const all=Array.isArray(data.results)?data.results as Candidate[]:[];
      setCandidates(all);setSourceChecked(true);
    }catch(err){setCandidateError(err instanceof Error?err.message:'Could not check free sources.')}
    finally{setChecking(false)}
  };
  const recordProviderClick=(providerId:number,anime:Anime)=>{
    void fetch(`${API_BASE}/api/v1/providers/click`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({media_type:'anime',media_id:anime.id,provider_id:providerId}),
      keepalive:true,
    }).catch(()=>{});
  };
  const isSaved=selected? saved.includes(selected.id):false;
  return <div className="app anime-app">
    <header><a className="brand" href="#top" onClick={e=>{e.preventDefault();onBack()}}><span className="mark"><Film size={20}/></span>movie<span>finder</span></a><nav><button onClick={onBack}>Movies & TV</button><button className="active">Anime</button></nav><button className="watch" onClick={onBack}><ArrowLeft size={16}/> Back</button></header>
    <main id="top">
      <section className="hero anime-hero"><div className="hero-copy"><small>ANIME · AD-FREE</small><h1>Find your next anime.</h1><p>Search for anime, check out what's popular, and see which ones have free downloads.</p><div className="search"><Search/><input value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}} placeholder="Search by English or Japanese title" aria-label="Search anime"/></div><div className="quick-searches"><span>Try</span>{['Naruto','One Piece','Frieren','Your Name'].map(name=><button key={name} onClick={()=>{setQuery(name);setPage(1)}}>{name}</button>)}</div></div></section>
      <section className="collection verified-anime-shelf">
        <div className="heading"><div><small>FILE-SPECIFIC RIGHTS APPROVAL</small><h2>Verified Free-to-Watch Anime</h2><p>Only anime with approved, individually reviewed files appear here.</p></div></div>
        {verifiedLoading&&<div className="search-state"><span className="loader"/> Loading verified anime...</div>}
        {!verifiedLoading&&verifiedError&&<p className="search-message error">{verifiedError}</p>}{!verifiedLoading&&!verifiedError&&verifiedAnime.length===0&&<p className="anime-unavailable">No anime episodes or files have passed MovieFinder's rights review yet. This shelf will update when an approved file is added.</p>}
        <div className="grid anime-grid">{verifiedAnime.map(item=><article className="movie" key={item.id+'-'+item.title} onClick={()=>{setSelected(item);setCandidates([]);setCandidateError('');setSourceChecked(false);}}><div className="poster"><Poster src={item.poster_url} title={item.title}/></div><h3>{item.title}</h3><p>{item.release_date?.slice(0,4)||'Year unavailable'} · Verified anime</p><div className="meta"><span>Approved files</span><b>Free download</b></div></article>)}</div>
      </section>
      <section className="collection"><div className="heading"><div><small>FROM ANILIST</small><h2>{query.trim().length>=2?'Anime search results':'Trending right now'}</h2><p>{query.trim().length>=2?`Results for “${query.trim()}”`:'Popular picks from the anime community.'}</p></div></div>
        {loading&&<div className="search-state"><span className="loader"/> Searching anime...</div>}
        {error&&<div className="search-message error">{error}</div>}
        <div className="grid anime-grid">{items.map(item=><article className="movie" key={item.id} onClick={()=>{setSelected(item);setCandidates([]);setCandidateError('');setSourceChecked(false)}}><div className="poster"><Poster src={item.poster_url} title={item.title}/><button className="save" aria-label="Save anime" onClick={e=>{e.stopPropagation();setSaved(old=>old.includes(item.id)?old.filter(id=>id!==item.id):[item.id,...old])}}><Bookmark size={17} fill={saved.includes(item.id)?'currentColor':'none'}/></button></div><h3>{item.title}</h3><p>{item.release_date?.slice(0,4)||'Year unavailable'} · {item.genre||'Anime'}</p><div className="meta"><span>{item.runtime||'Anime'}</span><b>{item.imdb_rating?`Score ${item.imdb_rating}/10`:'AniList'}</b></div></article>)}</div>
        {!query.trim()&&items.length===0&&!loading&&!error&&<div className="empty"><Search/><h3>Find your next anime</h3><p>Search by English or Japanese title.</p></div>}
        {query.trim().length>0&&query.trim().length<2&&<div className="empty"><Search/><h3>Keep typing</h3><p>Enter at least two characters.</p></div>}
        {!loading&&!error&&query.trim().length>=2&&items.length===0&&<div className="empty"><Film/><h3>No matching anime found</h3><p>Try an alternate title or spelling.</p></div>}
        {totalPages>1&&query.trim().length>=2&&<div className="pagination"><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page} of {totalPages}</span><button disabled={page>=totalPages} onClick={()=>setPage(p=>p+1)}>Next</button></div>}
      </section>
    </main>
    {selected&&<div className="overlay" onClick={()=>setSelected(null)}><section className="modal anime-detail" onClick={e=>e.stopPropagation()}><button className="close" onClick={()=>setSelected(null)}><X/></button><Poster src={selected.poster_url} title={selected.title}/><div className="modal-content"><small>{selected.release_date?.slice(0,4)||'Release year unavailable'} · {selected.genre||'Anime'}</small><h2>{selected.title}</h2><p>{selected.overview||'No synopsis is available yet.'}</p><section className="status provider-status"><b><ExternalLink size={15}/> Where to Watch</b><p>Streaming services with a title-level match in your viewing region.</p>{providerLoading&&<div className="search-state"><span className="loader"/> Checking streaming availability...</div>}{!providerLoading&&watchProviders.length>0&&<div className="provider-links">{watchProviders.map(provider=><a className="provider-link" href={provider.url} key={provider.id+'-'+provider.region} target="_blank" rel="noopener noreferrer" onClick={()=>recordProviderClick(provider.id,selected)}><ExternalLink size={14}/> Watch on {provider.name}{provider.type !== 'free' ? ` · ${provider.type === 'sub' ? 'Subscription' : provider.type === 'rent' ? 'Rent' : 'Buy'}` : ' · Free'}</a>)}</div>}{!providerLoading&&watchProviders.length===0&&<><p className="provider-unavailable">{providerMessage||'No verified free streaming provider was found for this title in your country.'}</p>{providerFallback&&selected&&<a className="provider-link" href={`https://www.google.com/search?q=${encodeURIComponent(`${selected.title} ${selected.release_date?.slice(0,4)||''} where to watch`.trim())}`} target="_blank" rel="noopener noreferrer">Check external listings ↗</a>}</>}<small className="provider-attribution">Availability data by Watchmode</small></section>{verifiedFiles.length>0&&<div className="status verified-episode-list"><b>Verified episodes and files</b><p>These exact files have passed MovieFinder's rights review.</p>{verifiedFiles.map(file=><div className="source-file" key={file.id}><p><b>{file.episode_label||file.filename}</b><span>{file.format||'Video'}{file.size_bytes?` · ${(file.size_bytes/1048576).toFixed(1)} MB`:''}</span></p><a className="download-file" href={file.download_url.startsWith("/") ? `${API_BASE}${file.download_url}` : file.download_url} target="_blank" rel="noopener noreferrer"><Download size={15}/> Download file</a><p className="source-instruction">On mobile, if the video opens in the player, long-press the Download file link and choose Download link.</p></div>)}</div>}<div className="status"><b>Free download availability</b><p>We check each file before making it available to download.</p><button disabled={checking} onClick={()=>void checkSources(selected)}><Search size={16}/>{checking?' Checking sources...':' Find free downloads'}</button></div>{candidateError&&<p className="search-message error">{candidateError}</p>}{!checking&&!sourceChecked&&!candidateError&&<p className="anime-unavailable">Check for available downloads.</p>}{!checking&&sourceChecked&&candidates.length===0&&!candidateError&&<p className="anime-unavailable">No free download available right now.</p>}{candidates.map((candidate,i)=><div className="anime-source" key={i}><b>{candidate.title}</b><p>{candidate.availability_status==='free_verified'?'Free download available.':candidate.rights_note||"This download hasn't been approved yet."}</p>{candidate.availability_status==='free_verified'&&candidate.files?.filter(file=>file.download_url).map(file=><div className="source-file" key={file.name}><a className="download-file" href={file.download_url!.startsWith("/") ? `${API_BASE}${file.download_url}` : file.download_url!} target="_blank" rel="noopener noreferrer"><Download size={15}/>Download file · {file.quality||file.name}</a><p className="source-instruction">On mobile, if the video opens in the player, long-press the Download file link and choose Download link.</p></div>)}<a className="source-page-link" href={candidate.source_page} target="_blank" rel="noreferrer">Check source</a></div>)}<button className="save-wide" onClick={()=>setSaved(old=>old.includes(selected.id)?old.filter(id=>id!==selected.id):[selected.id,...old])}><Bookmark size={16}/>{isSaved?'Saved anime':'Save anime'}</button>{selected.source_url&&<a className="source-link" href={selected.source_url} target="_blank" rel="noreferrer">AniList page ↗</a>}</div></section></div>}
  </div>;
}
