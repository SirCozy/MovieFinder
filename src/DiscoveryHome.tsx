import { useEffect, useState } from 'react';
import { ArrowLeft, Film, Languages } from 'lucide-react';

export type DiscoveryItem = {
  id: string; title: string; overview?: string; release_date?: string | null;
  genre?: string; poster_url?: string | null; source_url?: string | null;
  imdb_rating?: string | null; media_type?: 'movie' | 'tv' | 'anime';
};
type Props = { category: 'movie' | 'tv'; onOpen: (item: DiscoveryItem) => void; onAnime: () => void };
type Shelf = { key: string; title: string; eyebrow: string; items: DiscoveryItem[]; anime?: boolean; emptyMessage?: string };
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

function DiscoveryCard({ item, index, anime, onOpen, onAnime }: {
  item: DiscoveryItem; index: number; anime?: boolean; onOpen: Props['onOpen']; onAnime: Props['onAnime'];
}) {
  const activate = () => anime || item.media_type === 'anime' ? onAnime() : onOpen(item);
  return <article className="movie discover-movie" role="button" tabIndex={0}
    onClick={activate}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } }}>
    <div className="poster">
      {item.poster_url
        ? <img src={`${API_BASE}/api/v1/artwork?url=${encodeURIComponent(item.poster_url)}`} alt={`${item.title} poster`} loading={index < 4 ? 'eager' : 'lazy'} decoding="async"/>
        : <div className="artwork-fallback"><Film size={26}/><span>{item.title}</span></div>}
    </div>
    <h3>{item.title}</h3>
    <p>{item.release_date?.slice(0,4) || 'Year unavailable'} · {item.genre || (item.media_type === 'tv' ? 'TV show' : anime ? 'Anime' : 'Movie')}</p>
    <div className="meta"><span><Languages size={13}/> Details</span><b>{item.imdb_rating ? `IMDb ${item.imdb_rating}` : anime ? 'Anime' : 'Explore'}</b></div>
  </article>;
}

function ShelfGrid({ shelf, onOpen, onAnime, onViewAll, expanded = false }: {
  shelf: Shelf; onOpen: Props['onOpen']; onAnime: Props['onAnime']; onViewAll: () => void; expanded?: boolean;
}) {
  const items = expanded ? shelf.items : shelf.items.slice(0, 2);
  return <section className="discover-shelf">
    <div className="discover-shelf-heading">
      <div><small>{shelf.eyebrow}</small><h2>{shelf.title}</h2></div>
      {!expanded && <button onClick={onViewAll}>{shelf.anime ? 'Explore all anime' : 'View all'}</button>}
    </div>
    {items.length ? <div className="grid discover-grid">{items.map((item, index) =>
      <DiscoveryCard key={item.id} item={item} index={index} anime={shelf.anime} onOpen={onOpen} onAnime={onAnime}/>
    )}</div> : <p className="discover-empty">{shelf.emptyMessage || 'This shelf is not available right now.'}</p>}
  </section>;
}

export default function DiscoveryHome({category,onOpen,onAnime}:Props) {
  const [shelves,setShelves]=useState<Record<string,DiscoveryItem[]>>({});
  const [loading,setLoading]=useState(true); const [error,setError]=useState(''); const [showLower,setShowLower]=useState(false);
  const [activeShelf,setActiveShelf]=useState<string | null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`${API_BASE}/api/v1/discover`,{signal:controller.signal})
      .then(async response=>{if(!response.ok) throw new Error('Discovery is temporarily unavailable.'); return response.json();})
      .then(data=>setShelves(data.shelves||{}))
      .catch(err=>{if(err instanceof Error&&err.name!=='AbortError')setError(err.message);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[]);
  useEffect(()=>{
    if(loading || activeShelf)return;
    const node=document.getElementById('discover-lower-sentinel'); if(!node)return;
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setShowLower(true);observer.disconnect();}},{rootMargin:'320px'});
    observer.observe(node); return ()=>observer.disconnect();
  },[loading,activeShelf]);
  const upper:Shelf[]=category === 'tv'
    ? [{key:'popular_tv',title:'Popular TV Shows',eyebrow:'POPULAR SERIES',items:shelves.popular_tv||[]}]
    : [{key:'trending_movies',title:'Trending Movies',eyebrow:'TRENDING NOW',items:shelves.trending_movies||[]}];
  const filterType = (items: DiscoveryItem[]) => items.filter(item => item.media_type === category);
  const lower:Shelf[]=[
    {key:'recently_released',title:'New Releases',eyebrow:'RECENTLY RELEASED',items:filterType(shelves.recently_released||[])},
    {key:'free_to_watch',title:'Free to Watch',eyebrow:'RIGHTS VERIFIED IN OUR CATALOG',items:filterType(shelves.free_to_watch||[]),emptyMessage:'Verified free-to-use titles will appear here after review.'},
    {key:'recently_added',title:'Recently Added',eyebrow:'NEWLY APPROVED BY MOVIEFINDER',items:filterType(shelves.recently_added||[]),emptyMessage:'Newly approved titles from the last 30 days will appear here.'},
    {key:'popular',title:'Popular Picks',eyebrow:'MORE TO EXPLORE',items:filterType(shelves.popular||[])},
  ];
  const allShelves=[...upper,...lower];
  const selected=allShelves.find(shelf=>shelf.key===activeShelf);
  return <div className="discover-home">
    {loading&&<div className="discover-loading"><span className="loader"/> Loading your picks…</div>}
    {error&&<div className="search-message error">{error}</div>}
    {!loading&&selected&&<div className="discover-expanded">
      <button className="discover-back" onClick={()=>setActiveShelf(null)}><ArrowLeft size={15}/> Back to Discover</button>
      <ShelfGrid shelf={selected} onOpen={onOpen} onAnime={onAnime} onViewAll={()=>setActiveShelf(null)} expanded/>
    </div>}
    {!loading&&!selected&&<>
      {upper.map(shelf=><ShelfGrid key={shelf.key} shelf={shelf} onOpen={onOpen} onAnime={onAnime} onViewAll={()=>setActiveShelf(shelf.key)}/>)}
      <div id="discover-lower-sentinel" aria-hidden="true"/>
      {showLower&&lower.map(shelf=><ShelfGrid key={shelf.key} shelf={shelf} onOpen={onOpen} onAnime={onAnime} onViewAll={()=>setActiveShelf(shelf.key)}/>)}
    </>}
  </div>;
}
