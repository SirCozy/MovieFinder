import { useEffect, useState } from 'react';
import { Film, Languages } from 'lucide-react';

export type DiscoveryItem = {
  id: string; title: string; overview?: string; release_date?: string | null;
  genre?: string; poster_url?: string | null; source_url?: string | null;
  imdb_rating?: string | null; media_type?: 'movie' | 'tv' | 'anime';
};
type Props = { onOpen: (item: DiscoveryItem) => void; onAnime: () => void };
type Shelf = { key: string; title: string; eyebrow: string; items: DiscoveryItem[]; anime?: boolean; emptyMessage?: string };
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\\/$/, '');

function ShelfGrid({ shelf, onOpen, onAnime }: { shelf: Shelf; onOpen: Props['onOpen']; onAnime: Props['onAnime'] }) {
  return <section className="discover-shelf">
    <div className="discover-shelf-heading">
      <div><small>{shelf.eyebrow}</small><h2>{shelf.title}</h2></div>
      {shelf.anime && <button onClick={onAnime}>Explore anime</button>}
    </div>
    {shelf.items.length ? <div className="grid discover-grid">{shelf.items.map((item, index) =>
      <article className="movie discover-movie" key={item.id} role="button" tabIndex={0}
        onClick={() => shelf.anime ? onAnime() : onOpen(item)}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); shelf.anime ? onAnime() : onOpen(item); } }}>
        <div className="poster">
          {item.poster_url
            ? <img src={`${API_BASE}/api/v1/artwork?url=${encodeURIComponent(item.poster_url)}`} alt={`${item.title} poster`} loading={index < 4 ? 'eager' : 'lazy'} decoding="async"/>
            : <div className="artwork-fallback"><Film size={26}/><span>{item.title}</span></div>}
        </div>
        <h3>{item.title}</h3>
        <p>{item.release_date?.slice(0,4) || 'Year unavailable'} · {item.genre || (item.media_type === 'tv' ? 'TV show' : shelf.anime ? 'Anime' : 'Movie')}</p>
        <div className="meta"><span><Languages size={13}/> Details</span><b>{item.imdb_rating ? `IMDb ${item.imdb_rating}` : shelf.anime ? 'Anime' : 'Explore'}</b></div>
      </article>
    )}</div> : <p className="discover-empty">{shelf.emptyMessage || 'This shelf is not available right now.'}</p>}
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
    if(loading)return;
    const node=document.getElementById('discover-lower-sentinel'); if(!node)return;
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setShowLower(true);observer.disconnect();}},{rootMargin:'320px'});
    observer.observe(node); return ()=>observer.disconnect();
  },[loading]);
  const upper:Shelf[]=[
    {key:'trending_movies',title:'Movies',eyebrow:'TRENDING NOW',items:shelves.trending_movies||[]},
    {key:'trending_anime',title:'Anime',eyebrow:'POPULAR ANIME',items:shelves.trending_anime||[],anime:true},
    {key:'popular_tv',title:'TV Shows',eyebrow:'POPULAR SERIES',items:shelves.popular_tv||[]},
  ];
  const lower:Shelf[]=[
    {key:'recently_released',title:'Recently Released',eyebrow:'NEW RELEASES',items:shelves.recently_released||[]},
    {key:'free_to_watch',title:'Free to Watch',eyebrow:'RIGHTS VERIFIED IN OUR CATALOG',items:shelves.free_to_watch||[],emptyMessage:'Verified free-to-use titles will appear here after review.'},
    {key:'recently_added',title:'Recently Added',eyebrow:'NEWLY APPROVED BY MOVIEFINDER',items:shelves.recently_added||[],emptyMessage:'Newly approved titles from the last 30 days will appear here.'},
    {key:'popular',title:'Popular Picks',eyebrow:'MORE TO EXPLORE',items:shelves.popular||[]},
  ];
  return <div className="discover-home">
    {loading&&<div className="discover-loading"><span className="loader"/> Loading your picks…</div>}
    {error&&<div className="search-message error">{error}</div>}
    {!loading&&upper.map(shelf=><ShelfGrid key={shelf.key} shelf={shelf} onOpen={onOpen} onAnime={onAnime}/>)}
    <div id="discover-lower-sentinel" aria-hidden="true"/>
    {!loading&&showLower&&lower.map(shelf=><ShelfGrid key={shelf.key} shelf={shelf} onOpen={onOpen} onAnime={onAnime}/>)}
  </div>;
}
