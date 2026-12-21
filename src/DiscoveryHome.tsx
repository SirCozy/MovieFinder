import { useEffect, useState } from 'react';
import { Film, ChevronRight } from 'lucide-react';

export type DiscoveryItem = {
  id: string; title: string; overview?: string; release_date?: string | null;
  genre?: string; poster_url?: string | null; source_url?: string | null;
  imdb_rating?: string | null; media_type?: 'movie' | 'tv' | 'anime';
};
type Props = { onOpen: (item: DiscoveryItem) => void; onAnime: () => void };
type Shelf = { key: string; title: string; eyebrow: string; items: DiscoveryItem[]; anime?: boolean };
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

function ShelfRow({ shelf, onOpen, onAnime }: { shelf: Shelf; onOpen: Props['onOpen']; onAnime: Props['onAnime'] }) {
  return <section className="discover-shelf">
    <div className="discover-shelf-heading"><div><small>{shelf.eyebrow}</small><h2>{shelf.title}</h2></div>
      {shelf.anime && <button onClick={onAnime}>Explore anime <ChevronRight size={15}/></button>}
    </div>
    {shelf.items.length ? <div className="discover-row">{shelf.items.map(item => <button className="discover-card" key={item.id} onClick={() => shelf.anime ? onAnime() : onOpen(item)}>
      <span className="discover-poster">{item.poster_url ? <img src={`${API_BASE}/api/v1/artwork?url=${encodeURIComponent(item.poster_url)}`} alt="" loading="lazy" decoding="async"/> : <span className="discover-poster-fallback"><Film/></span>}</span>
      <span className="discover-card-title">{item.title}</span><span className="discover-card-meta">{item.release_date?.slice(0,4) || 'Year unavailable'} · {item.genre || 'Movie'}</span>
    </button>)}</div> : <p className="discover-empty">This shelf is not available right now.</p>}
  </section>;
}

export default function DiscoveryHome({onOpen,onAnime}:Props) {
  const [shelves,setShelves]=useState<Record<string,DiscoveryItem[]>>({});
  const [loading,setLoading]=useState(true); const [error,setError]=useState(''); const [showLower,setShowLower]=useState(false);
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
    const node=document.getElementById('discover-lower-sentinel'); if(!node)return;
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setShowLower(true);observer.disconnect();}},{rootMargin:'320px'});
    observer.observe(node); return ()=>observer.disconnect();
  },[]);
  const upper:Shelf[]=[
    {key:'trending_movies',title:'Trending Movies',eyebrow:'WHAT EVERYONE IS WATCHING',items:shelves.trending_movies||[]},
    {key:'popular_tv',title:'Popular TV Shows',eyebrow:'BINGE-WORTHY SERIES',items:shelves.popular_tv||[]},
    {key:'trending_anime',title:'Trending Anime',eyebrow:'ANIME RIGHT NOW',items:shelves.trending_anime||[],anime:true},
  ];
  const lower:Shelf[]=[
    {key:'recently_released',title:'Recently Released',eyebrow:'NEW RELEASES',items:shelves.recently_released||[]},
    {key:'free_to_watch',title:'Free to Watch',eyebrow:'RIGHTS VERIFIED IN OUR CATALOG',items:shelves.free_to_watch||[]},
    {key:'recently_added',title:'Recently Added',eyebrow:'NEWLY APPROVED BY MOVIEFINDER',items:shelves.recently_added||[]},
    {key:'popular',title:'Popular Picks',eyebrow:'MORE TO EXPLORE',items:shelves.popular||[]},
  ];
  return <div className="discover-home">
    {loading&&<div className="discover-loading"><span className="loader"/> Loading your shelves…</div>}
    {error&&<div className="search-message error">{error}</div>}
    {upper.map(shelf=><ShelfRow key={shelf.key} shelf={shelf} onOpen={onOpen} onAnime={onAnime}/>)}
    <div id="discover-lower-sentinel" aria-hidden="true"/>
    {showLower&&lower.map(shelf=><ShelfRow key={shelf.key} shelf={shelf} onOpen={onOpen} onAnime={onAnime}/>)}
    {!loading&&!error&&(shelves.free_to_watch||[]).length===0&&<p className="discover-honesty">The Free to Watch shelf will appear when titles with approved, file-specific rights records are available. We will not fill it with unverified listings.</p>}
  </div>;
}