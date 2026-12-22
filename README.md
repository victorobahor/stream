# StreamZone

Live sports streaming web application — browse, search, and watch live sports streams from **StreamFree** and **PPV**, merged into one ad-free catalog.

## Features

- **Dual providers** — StreamFree ([strmfree.st](https://strmfree.st/api)) as primary catalog, PPV merged in parallel. When one is slow or down, the other one's matches still show, with a note that some are missing. Streamed shut down in October 2026 and has been removed.
- **Browse matches** — Live, All, Today and Popular, in kick-off order and grouped by day
- **Real addresses** — every tab, sport, search, match and Multi View has its own URL, so Back, reload, new tabs and saved links all work
- **Quiet days** — when no match is on, Live says so, names the next one with a countdown and keeps 24/7 channels in a section of their own
- **Filter by sport** — dynamically loaded sports list with emoji icons
- **Search** by team, league or sport, in any word order and with or without accents
- **No ads** — every stream plays in the app's own `<video>`. Provider pages are read on the server as data and never framed (CSP `frame-src 'none'`), so provider ad scripts, popunders and trackers never load. Ads burned into the broadcast picture itself cannot be removed.
- **Multi-View mode** — watch up to 4 streams with adaptive quality, a 24-second forward buffer target, bounded back buffers, and independent recovery. One screen has sound at a time; matches that have not started wait and open by themselves.
- **Drag-and-drop** matches into stream slots, with session persistence via localStorage
- **EPL detection** — Premier League matches are labelled and come first among matches that start together
- **Auto-refresh** — the open list updates every 60 seconds without moving the page, reloading artwork or losing keyboard focus
- **Any screen, any input** — phone to wide desktop, keyboard, screen readers, 200% text, reduced motion and Windows high contrast
- **Dark theme** with system fonts; nothing loads from third-party font or script hosts
- **DOM XSS hardened** — external data is only ever written as text, and URLs go through `sanitizeUrl`

## Tech Stack

- **TypeScript** — strict mode, fully typed state and API layer
- **Vite** — dev server with HMR, esbuild-based production builds
- **Node server** — production: static SPA + `/api/hls/*` native HLS proxy + `/api/strmfree/*` and `/api/ppv/*` BFFs
- **Vitest** — unit tests for API merge, CSP, and provider BFFs
- **Docker** — multi-stage build (Vite + Playwright Chromium for HLS resolve)
- **StreamFree API** — keyless catalog via [strmfree.st/api](https://strmfree.st/api) (proxied under `/api/strmfree/*`)
- **PPV** — catalog via [ppv.st](https://ppv.st/api) (proxied under `/api/ppv/*`)

## Getting Started

### Development

```bash
npm install
npm run dev            # Vite + provider BFFs + embed proxy on http://localhost:3000
```

Changes to any `.ts` file in `src/` refresh instantly via HMR. The Vite plugin mounts the same provider and HLS handlers used in production.

### Production build

```bash
npm run build        # typecheck + bundle → dist/
PORT=8080 npm start   # full production server, including both providers and HLS
```

### Docker

```bash
docker-compose up -d --build
# or
docker build -t streamzone .
docker run -p 8080:80 --shm-size=2g streamzone
```

The app will be available at `http://localhost:8080`.

Chromium (Playwright) needs adequate `/dev/shm` for HLS resolve — `docker-compose.yml` sets `shm_size: "2gb"`.

### Commands

| Command | Description |
|---|---|
| `npm run dev` | Vite dev server with HMR + provider BFFs |
| `npm run build` | TypeScript check + Vite production build → `dist/` |
| `PORT=8080 npm start` | Full production server with HLS and provider endpoints |
| `npm run preview` | Static assets only; does not run the playback backend |
| `npm run test:e2e:local` | Real HLS playback with generated video, delays, and failures (requires FFmpeg + Playwright Chromium) |
| `npm run typecheck` | TypeScript check only (`tsc --noEmit`) |
| `npm test` | Run Vitest tests |

## Project Structure

```
├── index.html               # Single HTML page (data-action delegation, no inline handlers)
├── style.css                # Layer order and imports; the styles are in src/styles/
├── Dockerfile               # Multi-stage: Vite build + Playwright Node server
├── docker-compose.yml
├── .env.example             # Names of the optional settings; no .env file is read
├── vite.config.ts
├── tsconfig.json
├── package.json
├── embed-proxy/
│   ├── server.mjs           # Production: static dist + HLS + StreamFree/PPV BFFs
│   ├── vitePlugin.ts        # Dev middleware (same handlers)
│   ├── strmfree.mjs         # StreamFree BFF + browserless playlist resolver
│   ├── hlsNative.mjs        # Native HLS mint via Playwright
│   ├── ppv.mjs              # PPV BFF → api.ppv.st
│   ├── sendJson.mjs         # JSON answers for both BFFs, gzipped
│   ├── compression.mjs      # Brotli and gzip, kept in memory for static files
│   └── securityHeaders.mjs  # CSP and the other response headers
├── public/                  # Icons, web app manifest, robots.txt
└── src/
    ├── app.ts               # Entry point: routes, auto-refresh, page hide/show
    ├── router.ts            # Addresses, history and scroll positions
    ├── views.ts             # Puts one view on screen: lists, one match, Multi View
    ├── types.ts             # Sport, APIMatch, Stream, AppState... interfaces
    ├── state.ts             # Typed app state
    ├── api.ts               # StreamFree + PPV fetch, mergeMatchLists(), loadStreams()
    ├── schedule.ts          # Is it live, soon or over; grouping by day; channels
    ├── format.ts            # Dates, countdowns, stream names, sport emoji
    ├── helpers.ts           # URL sanitizing, filters, search, sorting
    ├── dom.ts               # h(), icon(), and reconcile() for lists that refresh in place
    ├── home.ts              # Live, All, Today, Popular: filters, search, empty and error states
    ├── cards.ts             # Match cards and schedule rows
    ├── chips.ts             # Sport filter; chipScroll.ts scrolls it sideways
    ├── player.ts            # One match: streams, failover, more to watch
    ├── hlsPlayer.ts         # Native video lifecycle, reconnect, and buffering
    ├── mediaStop.ts         # Stops or pauses playback when a view or the page goes away
    ├── toast.ts             # Short messages and screen-reader announcements
    ├── delegates.ts         # Global event delegation
    ├── multiview/           # Grid, slots, match list, picker dialog
    └── styles/              # tokens, base, components, layout, matches, player, multiview, utilities
```

## Providers & playback

| Provider | Catalog | Streams | Playback |
|---|---|---|---|
| **StreamFree** | Browser → `/api/strmfree/matches` (server BFF) | `/api/strmfree/stream/{key}` | Server reads the signed playlist from the embed page (no browser) → native HLS |
| **PPV** | Browser → `/api/ppv/*` (server BFF) | Same BFF for stream list | Chromium mints the playlist on the server → same native HLS path |

Matches present in both catalogs are merged into one card with both sources (StreamFree ranked above PPV). PPV-only rows use ids prefixed with `ppv:`. Upcoming games show a countdown instead of trying to play and reporting an outage; games that already finished are listed last, under Earlier.

Optional settings (see `.env.example`). They are environment variables, set before the command as in `PPV_BASE_URL=https://… npm run dev`, or under `environment:` in `docker-compose.yml`. A `.env` file is not read.

- `STRMFREE_BASE_URL` — default `https://strmfree.st/`
- `STRMFREE_CACHE_TTL_MS` — StreamFree list cache (default 60s; their API asks to be cached)
- `PPV_BASE_URL` — default `https://api.ppv.st/`
- `PPV_CACHE_TTL_MS` — BFF response cache (default 60s)
- Native playback is mandatory. The old `VITE_HLS_NATIVE=0` iframe fallback is no longer supported.

## Playback reliability

The server resolves provider pages with Playwright when required, then prefers Node media fetching. CDNs that require a browser retain a paused resolver page and use a remembered working transport. The app never receives provider scripts or iframe documents during playback. Unsupported wrappers show an unavailable/retry state.

The resolver validates the playlist body and allows provider retries. Three failures for the same playlist end the attempt early; navigation and capture share a 45-second deadline. `/api/hls/open` reports provider errors as HTTP 502 with `code: HLS_UPSTREAM_ERROR` and `upstreamStatus`, malformed playlists as 502 with `HLS_INVALID_PLAYLIST`, and no playlist as 504 with `HLS_RESOLVE_TIMEOUT`. Recent failures retain their status for 60 seconds, so clients can move to another source without repeating expensive resolves. Successful captures no longer wait for a provider-specific `mono.m3u8` filename before opening playback.

Delta troubleshooting: browser checks on 28–29 September 2026 found the Georgia–Ukraine, Belgium–France, and Latvia–Cyprus Delta playlists returning HTTP 500 in the provider's own player. Native HLS cannot repair an upstream outage; keep ad blocking enabled and use another available source or retry later. The local resolver tests reproduce this failure without relying on live broadcasts. The investigation used [Playwright network inspection](https://playwright.dev/docs/network) and [HLS.js error handling](https://github.com/video-dev/hls.js/blob/master/docs/API.md#errors).

Each player closes its server session when stopped, including late responses from abandoned opens. Multi View waits for eight seconds of video before starting; the main player waits for four. This adds startup time in exchange for protection against immediate stalls. Network failures after startup trigger at most two session renewals per two minutes, then try the remaining streams/providers. A 20-second no-progress watchdog catches stalled live playlists. Multi View retains unaffected video elements during source and layout changes.

Media caches are limited to 16 MiB / 64 entries per session. Concurrent identical requests share a fetch; live playlists expire after one second. Expired live playlists and a different quality's playlist are never substituted to conceal upstream failures. AES key, initialization map, and audio playlist URLs remain behind the proxy.

Production runs as one long-lived container via Docker Compose (resolver sessions live in process memory, so a single instance keeps them stable). CI pushes `streamzone:latest` to Docker Hub and GHCR on every push to `main`; update the host with `docker compose pull && docker compose up -d`. Provision enough memory for the two concurrent Chromium resolvers plus active sessions. Upstream outages, broadcast content, and viewer bandwidth still affect playback.

Run a real-provider check against a local production server after `npm run build` and `PORT=8080 npm start`:

```bash
BASE_URL=http://localhost:8080 PLAYBACK_MATCHES='Club Brugge|AEK Athens|NEC Nijmegen|Porto' npx playwright test e2e/multiview-playback.spec.ts
```

Use four unique titles that are live now; schedules and source availability change. The test uses the Live tab by default, selects PPV on panes whose cards carry it, requires all four to advance throughout a full minute, rejects iframe fallback, and attaches playback metrics. Local deterministic tests use generated HLS and need no live sports availability.

## Security

Everything from outside (match titles, team names, stream URLs, poster paths) is treated as text, never as markup:

- `h(tag, attributes, ...children)` in `src/dom.ts` builds every element; strings become text nodes
- `sanitizeUrl(url)` — blocks `javascript:`, `data:`, `vbscript:` protocols
- Event handlers use `data-action` + delegated listeners (no inline handlers)
- No `eval` and no `innerHTML`
- The HLS proxy only opens StreamFree player pages and iframes listed in the PPV catalog and only fetches media from allowlisted hosts; CSP `connect-src 'self'` and `frame-src 'none'`

## API

Both providers are consumed only through local BFFs (`/api/strmfree/...`, `/api/ppv/...`); see [API.md](API.md).
