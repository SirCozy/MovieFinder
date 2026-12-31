# Watchmode provider discovery

MovieFinder's provider resolver uses Watchmode's title-level streaming sources API for free, subscription, rental, and purchase options. It never treats provider homepages as title matches and never changes the separate Internet Archive / Wikimedia external-source or download-rights flows. Playback always happens on the provider's own site or app. MovieFinder does not host, proxy, relay, transcode, or cache video.

## Cloudflare configuration

1. Add the Watchmode API key as a Worker secret named `WATCHMODE_API_KEY`.
2. Add a Worker variable named `WATCHMODE_REGIONS` containing only comma-separated country codes enabled on that Watchmode account, for example `US,CA,GB`. This is configuration, not a user-controlled request parameter. The Worker still uses Cloudflare's `request.cf.country` to select the viewer's territory.
3. Keep the configured region list aligned with the account plan. Watchmode's free Developer plan currently allows streaming sources in up to three countries, provides 2,500 monthly credits, and is for non-commercial use with attribution. Paid plans have broader country coverage and commercial-use rights. Do not assume the free plan covers 54 countries.
4. The UI credits and links to Watchmode wherever provider availability is displayed.

The free Developer plan's non-commercial restriction needs to be assessed against MovieFinder's actual use and any sponsorship or revenue activity before enabling the key in production. If the app's use is commercial, obtain a suitable licence rather than relying on the free plan.

## Resolver behavior

- Movie and TV IDs are resolved directly from the existing TMDB identifiers.
- AniList IDs are not Watchmode IDs. Anime is matched by exact normalized title and release year; ambiguous or missing matches return no providers.
- Only Watchmode `free`, `sub`, `rent`, and `buy` rows for the exact Cloudflare country are returned.
- Only HTTPS, title-specific `web_url` destinations are exposed. Root provider homepages and Watchmode URLs are discarded. Watchmode is a behind-the-scenes data source, never a viewing destination. MovieFinder sends the viewer to the streaming provider; it never proxies, caches, or serves video bytes.
- Responses are cached by request and territory for up to six hours at the edge.
- Provider clicks are recorded as `provider_click`, separate from verified download events.
- Missing API credentials or unconfigured territories return an unavailable state; the feature does not silently fall back to generic provider homepages.

## API

`GET /api/v1/providers/:mediaType/:id`

Supported media types: `anime`, `movie`, and `tv`. Anime requests also pass `title` and `year` query parameters because AniList IDs cannot be used as Watchmode identifiers.

`POST /api/v1/providers/click`

Records a provider click in aggregate analytics. It does not record the title or provider identity.
