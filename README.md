# MovieFinder

MovieFinder is a mobile-first movie discovery and legal offline-viewing interface. The initial MVP focuses on the user experience: title discovery, watchlists, honest source-availability states, quality-selection UI, and subtitle-language discovery.

## Current status

- [x] Responsive dark cinema UI
- [x] Search and genre matching against a clearly labelled sample catalogue
- [x] Movie detail view
- [x] Watchlist interactions
- [x] Free / paid-only / no-verified-source messaging
- [x] Quality-picker UI for sample authorized listings
- [x] Subtitle language display (sample data)
- [ ] Live movie metadata API integration
- [ ] Live authorized-source adapters and download manager
- [ ] Live subtitle provider integration
- [ ] User-file subtitle generation
- [ ] Local media playback integration

**Important:** The current catalogue and source statuses are demonstration data. No live movie-source, download, or subtitle-provider integration is connected yet. A `free` sample status is not a real download entitlement and the demo download action intentionally does not fetch a file.

## Tech stack

- React + TypeScript + Vite
- Lucide icons
- CSS, responsive mobile-first layout

## Run locally

```bash
npm install
npm run dev
```

Create a production build:

```bash
npm run build
```

## Planned integrations

- TMDB for movie metadata and artwork (requires an API key and compliance with TMDB terms/attribution requirements).
- Internet Archive and other repositories only where the individual item has an explicit, verified download permission/license.
- OpenSubtitles or another authorized subtitle provider, subject to its API terms and credentials.
- Subtitle generation for user-provided or otherwise authorized media files.

## Product rules

1. Never infer that a title is downloadable just because a URL or file is publicly reachable.
2. Never bypass paywalls, DRM, premium restrictions, or copyright controls.
3. Distinguish `free_verified`, `paid_only`, and `no_verified_free_source`; the last state does not imply that a title is premium.
4. Show source, license/permission evidence, file size, format, and available quality before offering a download.
5. Keep basic discovery, watchlist, and subtitle functionality free where provider terms permit.
