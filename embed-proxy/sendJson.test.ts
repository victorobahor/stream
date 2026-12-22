import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { sendJson } from './sendJson.mjs';

const matches = Array.from({ length: 40 }, (_, i) => ({ id: String(i), title: `Atlético ${i} vs Alavés ${i}` }));

async function send(body: unknown, req: object, status = 200) {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: '' as string | Buffer,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    end(payload: string | Buffer) { this.body = payload; },
  };
  await sendJson(req as never, res as never, status, body);
  return res;
}

const accepting = (encoding: string) => ({ headers: { 'accept-encoding': encoding } });

describe('sendJson', () => {
  it('gzips a large answer for a client that accepts it', async () => {
    const res = await send(matches, accepting('gzip, deflate, br'), 203);
    expect(res.statusCode).toBe(203);
    expect(res.headers).toEqual({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
      'Content-Encoding': 'gzip',
    });
    expect(JSON.parse(gunzipSync(res.body).toString())).toEqual(matches);
    expect(res.body.length).toBeLessThan(JSON.stringify(matches).length / 2);
  });

  it('sends plain JSON to every other client, also one without headers', async () => {
    for (const req of [accepting('br'), accepting('gzip;q=0'), { headers: {} }, {}]) {
      const res = await send(matches, req);
      expect(res.headers).toEqual({
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Accept-Encoding',
      });
      expect(JSON.parse(String(res.body))).toEqual(matches);
    }
  });

  it('does not bother to compress a short answer', async () => {
    const res = await send({ error: 'Not found' }, accepting('gzip'), 404);
    expect(res.statusCode).toBe(404);
    expect(res.headers['Content-Encoding']).toBeUndefined();
    expect(res.body).toBe('{"error":"Not found"}');
  });

  it('reads as ordinary JSON over HTTP', async () => {
    const server = http.createServer((req, res) => sendJson(req, res, 200, matches));
    await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'Accept-Encoding': 'gzip' } });
      expect(res.headers.get('content-encoding')).toBe('gzip');
      expect(await res.json()).toEqual(matches);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
