import { gunzipSync } from 'node:zlib';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { __test, resolveStrmfreePlaylist, isStrmfreeEmbedUrl, tryHandleStrmfreeRequest } from './strmfree.mjs';
import { isAllowedMediaHost } from './hlsNative.mjs';

const { normalizeStream, normalizeStreamList, normalizeSources, enrichLiveStatus, parseEmbedPage, playlistPathFor, mapCategory } = __test;

const embedHtml = (live: boolean) => `
  const STREAM_NAME = 'Sky Sports F1';
  const SOURCE_SUFFIX = '2';
  const QUALITY = '1080p';
  const VARIANT = 'skyf1' + QUALITY + SOURCE_SUFFIX;
  const IS_LIVE = ${live};
  const _0x = {"1080p": {"_e": 1793214897, "_n": "7016d758", "_t": "TUPK-v5"}, "720p": {"_e": 1, "_n": "x", "_t": "y"}};
  const data = await window.sfFetch('/get-stream-key/skyf1').then(r => r.json());`;

describe('StreamFree catalog', () => {
  it('maps provider categories onto the app sport ids', () => {
    expect(mapCategory('soccer')).toBe('football');
    expect(mapCategory('football')).toBe('american-football');
    expect(mapCategory('combat')).toBe('fight');
    expect(mapCategory('racing')).toBe('motor-sports');
    expect(mapCategory('tennis')).toBe('tennis');
  });

  it('normalizes a scheduled match with teams and a strmfree source stub', () => {
    const m = normalizeStream({
      name: 'Chelsea vs Liverpool', category: 'soccer', stream_key: 'chelsea-vs-liverpool',
      match_timestamp: 1793215000, viewers: 0, thumbnail_url: 'https://streamfree.top/thumbnails/x',
      sources: ['https://strmfree.st/embed/soccer/chelsea-vs-liverpool1080p'], live_sources: [],
      team1: { name: 'Chelsea', logo: 'https://a.espncdn.com/c.png' }, team2: { name: 'Liverpool', logo: '' },
    });
    expect(m).toMatchObject({
      id: 'chelsea-vs-liverpool', title: 'Chelsea vs Liverpool', category: 'football',
      date: 1793215000_000, popular: false, status: undefined,
      teams: { home: { name: 'Chelsea', badge: 'https://a.espncdn.com/c.png' }, away: { name: 'Liverpool' } },
      sources: [{ source: 'strmfree', id: 'chelsea-vs-liverpool', category: 'football' }],
    });
  });

  it('flags streams with live variants as in progress and drops external ones', () => {
    const list = normalizeStreamList({ streams: [
      { name: 'Sky Sports F1', category: 'racing', stream_key: 'skyf1', match_timestamp: 1782403200, viewers: 80, live_sources: ['x'] },
      { name: 'Elsewhere', category: 'soccer', stream_key: 'ext', is_external: true, live_sources: ['x'] },
    ] });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: 'inprogress', popular: true, category: 'motor-sports' });
  });

  it('preserves league and verifies in-window/24-7 live status without probing far-future fixtures', async () => {
    const now = 1_795_872_000_000;
    const rawRows = [
      {
        name: 'Wolverhampton Wanderers vs Lincoln City', category: 'soccer', league: 'EFL Championship',
        stream_key: 'wolverhampton-wanderers-vs-lincoln-city', match_timestamp: Math.floor((now - 45 * 60_000) / 1000),
        viewers: 60, iframe: 'https://strmfree.st/embed/soccer/wolverhampton-wanderers-vs-lincoln-city1080p',
        additional_sources: [], team1: { name: 'Wolverhampton Wanderers', logo: '' }, team2: { name: 'Lincoln City', logo: '' },
      },
      {
        name: 'Arsenal vs Chelsea', category: 'soccer', league: 'Premier League',
        stream_key: 'arsenal-vs-chelsea', match_timestamp: Math.floor((now - 20 * 60_000) / 1000),
        viewers: 120, iframe: 'https://strmfree.st/embed/soccer/arsenal-vs-chelsea1080p',
        additional_sources: [], team1: { name: 'Arsenal', logo: '' }, team2: { name: 'Chelsea', logo: '' },
      },
      {
        name: 'Sky Sports Cricket', category: 'cricket', stream_key: 'skysportscricket',
        match_timestamp: Math.floor((now - 30 * 86_400_000) / 1000), viewers: 5,
        iframe: 'https://strmfree.st/embed/cricket/skysportscricket1080p', additional_sources: [],
      },
      {
        name: 'Future Match', category: 'soccer', league: 'La Liga',
        stream_key: 'future-match', match_timestamp: Math.floor((now + 4 * 3_600_000) / 1000),
        viewers: 0, iframe: 'https://strmfree.st/embed/soccer/future-match1080p', additional_sources: [],
        team1: { name: 'A', logo: '' }, team2: { name: 'B', logo: '' },
      },
    ];
    const matches = normalizeStreamList({ streams: rawRows }, now);
    expect(matches[0].league).toBe('EFL Championship');

    const probed: string[] = [];
    const fetchSources = vi.fn(async (key: string) => {
      probed.push(key);
      if (key === 'arsenal-vs-chelsea') return { streams: [{ id: '1' }], hasLive: true };
      return { streams: [], hasLive: false };
    });

    await enrichLiveStatus(matches, rawRows, now, fetchSources);
    expect(probed.sort()).toEqual(['arsenal-vs-chelsea', 'skysportscricket', 'wolverhampton-wanderers-vs-lincoln-city']);
    expect(matches.find(m => m.id === 'wolverhampton-wanderers-vs-lincoln-city')).toMatchObject({ status: 'offline', popular: false });
    expect(matches.find(m => m.id === 'arsenal-vs-chelsea')).toMatchObject({ status: 'inprogress', popular: true });
    expect(matches.find(m => m.id === 'skysportscricket')).toMatchObject({ status: 'offline', popular: false });
    expect(matches.find(m => m.id === 'future-match')?.status).toBeUndefined();
  });

  it('fails open when live verification encounters transient upstream errors or rate limits', async () => {
    const now = 1_795_872_000_000;
    const rawRows = [
      {
        name: 'Sky Sports F1', category: 'racing', stream_key: 'skyf1',
        match_timestamp: Math.floor((now - 30 * 86_400_000) / 1000), viewers: 200,
        iframe: 'https://strmfree.st/embed/racing/skyf11080p', additional_sources: [],
      },
    ];
    const matches = normalizeStreamList({ streams: rawRows }, now);
    const fetchSources = vi.fn(async () => {
      throw Object.assign(new Error('StreamFree HTTP 429'), { statusCode: 429 });
    });
    await enrichLiveStatus(matches, rawRows, now, fetchSources);
    expect(matches[0].status).toBe('inprogress');
  });

  it('lists only live variants once any are up, with readable labels', () => {
    const streams = normalizeSources({
      stream_key: 'skyf1',
      sources: ['https://strmfree.st/embed/racing/skyf11080p', 'https://strmfree.st/embed/racing/skyf11080p2'],
      live_sources: ['https://strmfree.st/embed/racing/skyf11080p2', 'https://evil.example/embed/x/1'],
    });
    expect(streams).toEqual([{
      id: 'skyf1-1', streamNo: 1, language: '1080p · Source 2', hd: true,
      embedUrl: 'https://strmfree.st/embed/racing/skyf11080p2', source: 'strmfree',
    }]);
    expect(normalizeSources({ stream_key: 'k', sources: ['https://strmfree.st/embed/soccer/k720p'], live_sources: [] }))
      .toMatchObject([{ language: '720p', hd: false }]);
  });
});

describe('StreamFree object sources and accented keys', () => {
  const url = 'https://strmfree.st/embed/soccer/alavés-vs-barcelona1080p';

  it('reads { quality, url } sources', () => {
    const streams = normalizeSources({
      stream_key: 'alavés-vs-barcelona',
      sources: [{ quality: 'FHD', url }, { quality: 'SD', url: 'https://strmfree.st/embed/soccer/alavés-vs-barcelona540p' }],
      live_sources: [{ quality: 'FHD', url }, { quality: 'FHD', url: 'https://evil.example/embed/x/1' }, null],
    });
    expect(streams).toMatchObject([{ language: '1080p', hd: true, embedUrl: url, source: 'strmfree' }]);
    expect(streams).toHaveLength(1);
  });

  it('accepts accented embed URLs, raw or percent-encoded, and nothing looser', () => {
    expect(isStrmfreeEmbedUrl(url)).toBe(true);
    expect(isStrmfreeEmbedUrl(new URL(url).href)).toBe(true);
    expect(isStrmfreeEmbedUrl('https://strmfree.st/embed/soccer/a%2Fb')).toBe(false);
    expect(isStrmfreeEmbedUrl('https://strmfree.st/embed/soccer/%ff')).toBe(false);
  });

  it('parses an accented playlist recipe', () => {
    const html = embedHtml(true).replaceAll('skyf1', 'alavés');
    expect(parseEmbedPage(html)).toMatchObject({ variant: 'alavés1080p2', streamKey: 'alavés' });
  });
});

describe('StreamFree playlist resolution', () => {
  it('parses the playlist recipe from the embed page without running it', () => {
    expect(parseEmbedPage(embedHtml(true))).toEqual({
      variant: 'skyf11080p2', streamKey: 'skyf1', isLive: true,
      token: { _e: 1793214897, _n: '7016d758', _t: 'TUPK-v5' },
    });
    expect(parseEmbedPage('<html>nothing</html>')).toBeNull();
  });

  it('follows the embed player server choice', () => {
    expect(playlistPathFor('v', 'origin')).toBe('/live/v/index.m3u8');
    expect(playlistPathFor('v', 'externalcdn')).toBe('/live-externalcdn/v/index.m3u8');
    expect(playlistPathFor('v', 'tiktok')).toBe('/live-tiktok/v/index.m3u8');
    expect(playlistPathFor('v', 'edge-2')).toBe('/live-cdn/v/index.m3u8');
  });

  it('parses and resolves the current STREAM_KEY + _0x[VARIANT] + externalcdn embed format', async () => {
    const currentEmbed = `
      const STREAM_NAME = 'AFC Bournemouth vs Celta Vigo';
      const STREAM_KEY = 'afc-bournemouth-vs-celta-vigo';
      const SOURCE_SUFFIX = '';
      const QUALITY = '1080p';
      const VARIANT = STREAM_KEY + QUALITY + SOURCE_SUFFIX;
      const IS_LIVE = true;
      const _0x = {"afc-bournemouth-vs-celta-vigo1080p": {"_e": 1795745569, "_s": "sigS", "_sa": "sigSa", "_t": "tokT", "_ta": "tokTa"}};
      const data = await window.sfFetch('/get-stream-key/afc-bournemouth-vs-celta-vigo').then(r => r.json());`;
    expect(parseEmbedPage(currentEmbed)).toEqual({
      variant: 'afc-bournemouth-vs-celta-vigo1080p',
      streamKey: 'afc-bournemouth-vs-celta-vigo',
      isLive: true,
      token: { _e: 1795745569, _s: 'sigS', _sa: 'sigSa', _t: 'tokT', _ta: 'tokTa' },
    });
    const read = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: currentEmbed })
      .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ server_name: 'externalcdn', is_external: false }) });
    const out = await resolveStrmfreePlaylist('https://strmfree.st/embed/soccer/afc-bournemouth-vs-celta-vigo1080p', read);
    expect(out).toEqual({
      playlistUrl: 'https://strmfree.st/live-externalcdn/afc-bournemouth-vs-celta-vigo1080p/index.m3u8?_t=tokT&_ta=tokTa&_e=1795745569&_s=sigS&_sa=sigSa',
      referer: 'https://strmfree.st/embed/soccer/afc-bournemouth-vs-celta-vigo1080p',
    });
  });

  it('normalizes the current /api/v1/streams and per-source live flag', () => {
    const now = 1_795_716_700_000;
    const liveMatch = normalizeStream({
      name: 'AC Milan vs Olympiacos', category: 'soccer', stream_key: 'ac-milan-vs-olympiacos',
      match_timestamp: Math.floor((now - 30 * 60_000) / 1000), viewers: 550,
      iframe: 'https://strmfree.st/embed/soccer/ac-milan-vs-olympiacos1080p', additional_sources: [],
      team1: { name: 'AC Milan', logo: '' }, team2: { name: 'Olympiacos', logo: '' },
    }, now);
    expect(liveMatch.popular).toBe(true);
    expect(liveMatch.status).toBeUndefined();

    const channel = normalizeStream({
      name: 'Sky Sports F1', category: 'racing', stream_key: 'skyf1',
      match_timestamp: Math.floor((now - 10 * 86_400_000) / 1000), viewers: 60,
      iframe: 'https://strmfree.st/embed/racing/skyf11080p', additional_sources: [],
    }, now);
    expect(channel.status).toBe('inprogress');
    expect(channel.popular).toBe(true);

    const sources = normalizeSources({
      stream_key: 'ac-milan-vs-olympiacos',
      sources: [
        { quality: 'FHD', url: 'https://strmfree.st/embed/soccer/ac-milan-vs-olympiacos1080p', live: false },
        { quality: 'FHD', url: 'https://strmfree.st/embed/soccer/ac-milan-vs-olympiacos1080p2', live: true },
      ],
    });
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ language: '1080p · Source 2', hd: true });
  });

  it('builds the signed playlist URL and the Referer upstream requires', async () => {
    const read = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: embedHtml(true) })
      .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ server_name: 'origin', is_external: false }) });
    const out = await resolveStrmfreePlaylist('https://strmfree.st/embed/racing/skyf11080p2', read);
    expect(out).toEqual({
      playlistUrl: 'https://strmfree.st/live/skyf11080p2/index.m3u8?_t=TUPK-v5&_e=1793214897&_n=7016d758',
      referer: 'https://strmfree.st/embed/racing/skyf11080p2',
    });
    expect(read).toHaveBeenLastCalledWith('https://strmfree.st/get-stream-key/skyf1', 'https://strmfree.st/embed/racing/skyf11080p2');
  });

  it('reports streams that are not live yet as not started', async () => {
    const read = vi.fn().mockResolvedValue({ status: 200, body: embedHtml(false) });
    await expect(resolveStrmfreePlaylist('https://strmfree.st/embed/soccer/x1080p', read))
      .rejects.toMatchObject({ statusCode: 425, code: 'STREAM_NOT_STARTED' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('only accepts StreamFree embed URLs', async () => {
    expect(isStrmfreeEmbedUrl('https://strmfree.st/embed/racing/skyf11080p')).toBe(true);
    expect(isStrmfreeEmbedUrl('https://strmfree.st/api/v1/streams')).toBe(false);
    expect(isStrmfreeEmbedUrl('https://strmfree.st.evil.example/embed/a/b')).toBe(false);
    await expect(resolveStrmfreePlaylist('https://evil.example/embed/a/b', vi.fn())).rejects.toMatchObject({ statusCode: 400 });
  });

  it('lets the media proxy reach StreamFree hosts and CDN shards only', () => {
    expect(isAllowedMediaHost('strmfree.st')).toBe(true);
    expect(isAllowedMediaHost('strmfree.pk')).toBe(true);
    expect(isAllowedMediaHost('cdn1.strmfree.st')).toBe(true);
    expect(isAllowedMediaHost('strmfree.st.evil.example')).toBe(false);
    expect(isAllowedMediaHost('evilstrmfree.st')).toBe(false);
  });
});

describe('StreamFree routes', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function call(url: string, headers?: Record<string, string>) {
    const res = { statusCode: 0, body: '' as string | Buffer, setHeader() {}, end(b: string | Buffer) { this.body = b; } };
    const handled = await tryHandleStrmfreeRequest({ url, headers } as never, res as never);
    return { handled, status: res.statusCode, body: res.body };
  }

  it('has sent the gzipped match list by the time it resolves', async () => {
    const streams = Array.from({ length: 5 }, (_, i) => ({
      name: `Home ${i} vs Away ${i}`, category: 'soccer', stream_key: `match-${i}`, live_sources: [],
    }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ streams }))));
    const { status, body } = await call('/api/strmfree/matches', { 'accept-encoding': 'gzip' });
    expect(status).toBe(200);
    expect(JSON.parse(gunzipSync(body).toString()).map((m: { id: string }) => m.id))
      .toEqual(['match-0', 'match-1', 'match-2', 'match-3', 'match-4']);
  });

  it('lists the streams of a match, and none for a match the provider does not know', async () => {
    const url = 'https://strmfree.st/embed/soccer/known1080p';
    vi.stubGlobal('fetch', vi.fn(async (input: URL) => input.pathname.endsWith('/known')
      ? new Response(JSON.stringify({ stream_key: 'known', sources: [{ quality: 'FHD', url }] }))
      : new Response('', { status: 404 })));
    const known = await call('/api/strmfree/stream/known');
    expect(JSON.parse(String(known.body))).toMatchObject([{ id: 'known-1', embedUrl: url }]);
    expect(await call('/api/strmfree/stream/unknown')).toEqual({ handled: true, status: 200, body: '[]' });
  });

  it('answers bad requests and provider outages with a JSON error, and leaves other paths alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    expect(await call('/api/strmfree/nope')).toMatchObject({ status: 404, body: '{"error":"Not found"}' });
    expect(await call('/api/strmfree/stream/a%2Fb')).toMatchObject({ status: 400, body: '{"error":"Bad stream key"}' });
    expect(await call('/api/strmfree/stream/any')).toMatchObject({ status: 502, body: '{"error":"StreamFree HTTP 503"}' });
    expect(await call('/api/ppv/matches')).toEqual({ handled: false, status: 0, body: '' });
  });
});
