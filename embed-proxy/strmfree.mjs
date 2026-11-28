/**
 * StreamFree BFF — replaces Streamed (closed October 2026) as the primary catalog.
 *
 * Docs: https://strmfree.st/api (keyless)
 *   GET /api/v1/streams            → every scheduled/live stream
 *   GET /api/v1/sources/{key}      → embed variants + which are live now
 *
 * Mounted at `/api/strmfree/*`:
 *   /api/strmfree/matches          → APIMatch[] (client filters by category)
 *   /api/strmfree/stream/{key}     → Stream[]
 *
 * Playback: the embed page carries a signed playlist token, so the HLS proxy
 * resolves the m3u8 with plain HTTP (`resolveStrmfreePlaylist`) — no browser.
 */

const CONFIGURED_BASE = process.env.STRMFREE_BASE_URL
  ? process.env.STRMFREE_BASE_URL.replace(/\/?$/, '/')
  : null;
const STRMFREE_BASES = CONFIGURED_BASE
  ? [CONFIGURED_BASE]
  : ['https://strmfree.st/', 'https://streamfree.top/', 'https://strmfree.pk/'];
const PREFIX = '/api/strmfree';
// The API asks consumers not to poll on every page load.
const LIST_TTL_MS = Math.max(15_000, Number(process.env.STRMFREE_CACHE_TTL_MS || 60_000));
const SOURCES_TTL_MS = 30_000;
const LIVE_WINDOW_MS = 3 * 3_600_000;
const PRE_KICKOFF_PROBE_MS = 15 * 60_000;
const CHANNEL_STALE_MS = 24 * 3_600_000;
const MAX_LIVE_PROBES = 36;
const LIVE_PROBE_CONCURRENCY = 4;
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36';

/** StreamFree category → app sport id (the ids the sports bar uses). */
const CATEGORY_MAP = {
  soccer: 'football',
  football: 'american-football',
  combat: 'fight',
  racing: 'motor-sports',
};

/** Hosts StreamFree serves embeds/playlists from (official mirror directory). */
export const STRMFREE_HOSTS = new Set(['strmfree.st', 'streamfree.top', 'strmfree.pk']);

const cache = new Map();

function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = Promise.resolve().then(load);
  const entry = { value, expires: Date.now() + ttlMs };
  cache.set(key, entry);
  value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return value;
}

function httpError(message, statusCode, code) {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

async function upstreamJson(path) {
  let lastError;
  for (const base of STRMFREE_BASES) {
    try {
      const res = await fetch(new URL(path, base), {
        headers: { Accept: 'application/json', 'User-Agent': UA },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 404) throw httpError('StreamFree stream not found', 404);
      if (!res.ok) {
        lastError = httpError(`StreamFree HTTP ${res.status}`, res.status === 429 ? 429 : 502);
        if (res.status === 429) throw lastError;
        continue;
      }
      try {
        return await res.json();
      } catch {
        lastError = httpError('StreamFree returned non-JSON', 502);
        continue;
      }
    } catch (err) {
      if (err?.statusCode === 404 || err?.statusCode === 429) throw err;
      lastError = err;
    }
  }
  throw lastError || httpError('StreamFree unavailable', 502);
}

export function mapCategory(category) {
  const c = String(category || '').toLowerCase();
  return CATEGORY_MAP[c] || c || 'other';
}

function team(t) {
  return t?.name ? { name: t.name, badge: t.logo || '' } : undefined;
}

/** Normalize one `/api/v1/streams` row into StreamZone's APIMatch. */
export function normalizeStream(s, now = Date.now()) {
  const category = mapCategory(s.category);
  const date = Number(s.match_timestamp) > 0 ? Number(s.match_timestamp) * 1000 : 0;
  const home = team(s.team1);
  const away = team(s.team2);
  // Legacy payloads sent `live_sources[]`; current `/api/v1/streams` sends `iframe` +
  // `additional_sources: [{ quality, url, live }]` without a top-level live flag.
  // Always-on channels (Sky Sports F1, RedZone, etc.) stay listed with no teams
  // and a stale timestamp; active fixtures sit inside the 3h live window.
  const hasLegacyLiveList = Array.isArray(s.live_sources);
  const hasExplicitLive =
    (hasLegacyLiveList && s.live_sources.length > 0) ||
    (Array.isArray(s.additional_sources) && s.additional_sources.some(src => src?.live === true));
  const isAlwaysOnChannel = !hasLegacyLiveList && !home && !away && date > 0 && now - date >= CHANNEL_STALE_MS;
  const inLiveWindow = !hasLegacyLiveList && date > 0 && now >= date && now - date < LIVE_WINDOW_MS;
  const live = hasExplicitLive || isAlwaysOnChannel;
  return {
    id: s.stream_key,
    title: s.name || 'Match',
    category,
    ...(s.league ? { league: s.league } : {}),
    date,
    popular: (live || inLiveWindow) && Number(s.viewers) >= 50,
    status: live ? 'inprogress' : undefined,
    poster: s.thumbnail_url || undefined,
    ...(home && away ? { teams: { home, away } } : {}),
    sources: [{ source: 'strmfree', id: s.stream_key, category }],
  };
}

export function normalizeStreamList(payload, now = Date.now()) {
  const rows = Array.isArray(payload?.streams) ? payload.streams : [];
  return rows.filter(s => s?.stream_key && !s.is_external).map(s => normalizeStream(s, now));
}

function hasLiveSourceFlag(payload) {
  if (Array.isArray(payload?.live_sources) && payload.live_sources.length > 0) return true;
  return Array.isArray(payload?.sources) && payload.sources.some(s => typeof s === 'object' && s?.live === true);
}

/**
 * Verify whether in-window fixtures and 24/7 channels actually have a live
 * source on `/api/v1/sources/{key}` (StreamFree lists auto-created schedule
 * rows with `sources: []` even after kick-off). Uses bounded concurrency,
 * shares the per-key sources cache, and fails open on transient errors.
 */
export async function enrichLiveStatus(matches, rawRows, now = Date.now(), fetchSources = loadSources) {
  const rawByKey = new Map();
  for (const r of Array.isArray(rawRows) ? rawRows : []) {
    if (r?.stream_key) rawByKey.set(r.stream_key, r);
  }
  const candidates = [];
  for (const match of matches) {
    const raw = rawByKey.get(match.id);
    if (!raw || Array.isArray(raw.live_sources)) continue;
    const explicitLive = Array.isArray(raw.additional_sources) && raw.additional_sources.some(src => src?.live === true);
    if (explicitLive) continue;
    const inProbeWindow = match.date > 0 && now >= match.date - PRE_KICKOFF_PROBE_MS && now - match.date < LIVE_WINDOW_MS;
    const isChannel = match.status === 'inprogress';
    if (isChannel || inProbeWindow) {
      candidates.push({ match, raw, priority: (isChannel ? 1_000_000 : 0) + Number(raw.viewers || 0) });
    }
  }
  if (candidates.length === 0) return matches;

  candidates.sort((a, b) => b.priority - a.priority);
  const queue = candidates.slice(0, MAX_LIVE_PROBES);
  let idx = 0;
  let rateLimited = false;

  const worker = async () => {
    while (idx < queue.length && !rateLimited) {
      const { match, raw } = queue[idx++];
      try {
        const info = await fetchSources(match.id);
        if (info.hasLive) {
          match.status = 'inprogress';
          match.popular = Number(raw.viewers) >= 50;
        } else {
          match.status = 'offline';
          match.popular = false;
        }
      } catch (err) {
        if (err?.statusCode === 404) {
          match.status = 'offline';
          match.popular = false;
        } else if (err?.statusCode === 429) {
          rateLimited = true;
        }
        // Fail open on transient upstream/network errors.
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(LIVE_PROBE_CONCURRENCY, queue.length) }, worker));
  return matches;
}

/** Stream keys carry accented team names (`alavés-vs-barcelona`). */
const KEY_CHARS = String.raw`[\p{L}\p{N}_.-]+`;
const STREAM_KEY = new RegExp(`^${KEY_CHARS}$`, 'u');
const EMBED_PATH = new RegExp(`^/embed/${KEY_CHARS}/${KEY_CHARS}$`, 'u');

/** Sources are `{ quality, url, live? }` objects; older payloads were bare URLs. */
function sourceUrls(list) {
  return (Array.isArray(list) ? list : []).map(s => (typeof s === 'string' ? s : s?.url));
}

/** Variant label from an embed URL: `…/chelsea-vs-liverpool1080p2` → `1080p · Source 2`. */
function variantLabel(embedUrl) {
  const m = String(embedUrl).match(/(\d{3,4}p)(\d*)$/);
  if (!m) return 'Stream';
  return m[2] ? `${m[1]} · Source ${m[2]}` : m[1];
}

/**
 * Embed variants for one stream. Live variants only once any are up; before
 * that every listed variant, so the player can explain the stream hasn't started.
 */
export function normalizeSources(payload) {
  const legacyLive = sourceUrls(payload?.live_sources);
  const flaggedLive = Array.isArray(payload?.sources)
    ? sourceUrls(payload.sources.filter(s => typeof s === 'object' && s?.live === true))
    : [];
  const live = legacyLive.length ? legacyLive : flaggedLive;
  const list = live.length ? live : sourceUrls(payload?.sources);
  return list
    .filter(u => isStrmfreeEmbedUrl(u))
    .map((embedUrl, i) => ({
      id: `${payload.stream_key || 'stream'}-${i + 1}`,
      streamNo: i + 1,
      language: variantLabel(embedUrl),
      hd: /(1080|2160)p/.test(embedUrl),
      embedUrl,
      source: 'strmfree',
    }));
}

export function isStrmfreeEmbedUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' && STRMFREE_HOSTS.has(u.hostname) && EMBED_PATH.test(decodeURI(u.pathname));
  } catch {
    return false;
  }
}

/**
 * Pull the playlist recipe out of an embed page without running it:
 * `VARIANT = STREAM_KEY + QUALITY + SOURCE_SUFFIX` (or legacy literal base),
 * the signed `_0x[VARIANT]` (or legacy `_0x[QUALITY]`) token,
 * `/get-stream-key/<key>`, and `IS_LIVE`.
 */
export function parseEmbedPage(html) {
  const text = String(html || '');
  const str = name => text.match(new RegExp(`const ${name} = '([^']*)'`))?.[1];
  const quality = str('QUALITY');
  const suffix = str('SOURCE_SUFFIX') ?? '';
  const streamKeyVar = str('STREAM_KEY');
  const literalBase = text.match(new RegExp(`const VARIANT = '(${KEY_CHARS})' \\+ QUALITY \\+ SOURCE_SUFFIX`, 'u'))?.[1];
  const base =
    literalBase ||
    (streamKeyVar && /const VARIANT = STREAM_KEY \+ QUALITY \+ SOURCE_SUFFIX/.test(text) ? streamKeyVar : undefined);
  const streamKey =
    text.match(new RegExp(`/get-stream-key/(${KEY_CHARS})`, 'u'))?.[1] ||
    streamKeyVar;
  if (!quality || !base || !streamKey) return null;
  const variant = `${base}${quality}${suffix}`;
  let token = null;
  try {
    const tokens = JSON.parse(text.match(/const _0x = (\{.*?\});/)?.[1] || 'null');
    token = tokens?.[variant] || tokens?.[quality] || null;
  } catch {
    token = null;
  }
  return {
    variant,
    streamKey,
    token,
    isLive: /const IS_LIVE = true;/.test(text),
  };
}

/** Same server choice as the embed's own `getStreamSource()`. */
export function playlistPathFor(variant, serverName) {
  if (serverName === 'externalcdn') return `/live-externalcdn/${variant}/index.m3u8`;
  if (serverName === 'tiktok') return `/live-tiktok/${variant}/index.m3u8`;
  if (serverName && serverName !== 'origin') return `/live-cdn/${variant}/index.m3u8`;
  return `/live/${variant}/index.m3u8`;
}

async function readText(url, referer) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: '*/*', ...(referer ? { Referer: referer } : {}) },
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
  });
  return { status: res.status, body: res.status === 200 ? await res.text() : '' };
}

/**
 * Resolve a StreamFree embed into its tokenised playlist URL. Upstream wants a
 * StreamFree Referer on playlist and segment requests; callers send `referer`.
 * @returns {Promise<{ playlistUrl: string, referer: string }>}
 */
export async function resolveStrmfreePlaylist(embedUrlRaw, read = readText) {
  if (!isStrmfreeEmbedUrl(embedUrlRaw)) throw httpError('Invalid or disallowed embed URL', 400);
  const embed = new URL(embedUrlRaw);
  const page = await read(embed.href);
  if (page.status === 404) throw httpError('Stream provider page returned HTTP 404', 502, 'HLS_UPSTREAM_ERROR');
  if (page.status !== 200) throw httpError(`Stream provider page returned HTTP ${page.status}`, 502, 'HLS_UPSTREAM_ERROR');
  const recipe = parseEmbedPage(page.body);
  if (!recipe) throw httpError('This provider has no supported ad-free player', 422);
  if (!recipe.isLive) throw httpError("This stream hasn't started yet", 425, 'STREAM_NOT_STARTED');

  let serverName = 'origin';
  try {
    const keyInfo = await read(new URL(`/get-stream-key/${recipe.streamKey}`, embed.origin).href, embed.href);
    const data = keyInfo.status === 200 ? JSON.parse(keyInfo.body) : null;
    if (data?.is_external) throw httpError('This provider has no supported ad-free player', 422);
    if (data?.server_name) serverName = data.server_name;
  } catch (err) {
    if (err?.statusCode) throw err;
    // The embed itself falls back to the origin path when this lookup fails.
  }

  const playlist = new URL(playlistPathFor(recipe.variant, serverName), embed.origin);
  if (recipe.token) {
    if (recipe.token._t != null) playlist.searchParams.set('_t', String(recipe.token._t));
    if (recipe.token._ta != null) playlist.searchParams.set('_ta', String(recipe.token._ta));
    if (recipe.token._e != null) playlist.searchParams.set('_e', String(recipe.token._e));
    if (recipe.token._s != null) playlist.searchParams.set('_s', String(recipe.token._s));
    if (recipe.token._sa != null) playlist.searchParams.set('_sa', String(recipe.token._sa));
    if (recipe.token._n != null) playlist.searchParams.set('_n', String(recipe.token._n));
  }
  return { playlistUrl: playlist.href, referer: embed.href };
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function loadSources(key) {
  return cached(`sources:${key}`, SOURCES_TTL_MS, async () => {
    const payload = await upstreamJson(`api/v1/sources/${encodeURIComponent(key)}`);
    return { streams: normalizeSources(payload), hasLive: hasLiveSourceFlag(payload) };
  });
}

/**
 * Handle `/api/strmfree/*` only.
 * @returns {Promise<boolean>} true if handled
 */
export async function tryHandleStrmfreeRequest(req, res) {
  const rawUrl = req.url || '';
  if (!rawUrl.startsWith(PREFIX)) return false;
  const { pathname } = new URL(rawUrl, 'http://localhost');
  const rest = pathname.slice(PREFIX.length) || '/';

  try {
    if (rest === '/matches' || rest === '/matches/') {
      const matches = await cached('streams', LIST_TTL_MS, async () => {
        const payload = await upstreamJson('api/v1/streams');
        const now = Date.now();
        const normalized = normalizeStreamList(payload, now);
        return enrichLiveStatus(normalized, payload?.streams, now);
      });
      sendJson(res, 200, matches);
      return true;
    }

    const streamMatch = rest.match(/^\/stream\/([\w.%-]+)\/?$/);
    if (streamMatch) {
      const key = decodeURIComponent(streamMatch[1]);
      if (!STREAM_KEY.test(key)) {
        sendJson(res, 400, { error: 'Bad stream key' });
        return true;
      }
      const { streams } = await loadSources(key);
      sendJson(res, 200, streams);
      return true;
    }

    sendJson(res, 404, { error: 'Not found' });
    return true;
  } catch (err) {
    // An unknown key is "no streams", not an outage.
    if (err?.statusCode === 404) {
      sendJson(res, 200, []);
      return true;
    }
    sendJson(res, err?.statusCode || 502, { error: err instanceof Error ? err.message : String(err) });
    return true;
  }
}

export const __test = { normalizeStream, normalizeStreamList, normalizeSources, enrichLiveStatus, parseEmbedPage, playlistPathFor, mapCategory, variantLabel };
