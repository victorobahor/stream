import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SHELL = `<!doctype html><title>StreamZone</title>${'<p>app shell</p>'.repeat(40)}`;
const SCRIPT = 'export const label = "match";\n'.repeat(400);
const MANIFEST = JSON.stringify({ name: 'StreamZone', description: 'Live sports '.repeat(40) });
const SITEMAP = `<urlset>${'<url><loc>https://example.test/</loc></url>'.repeat(20)}</urlset>`;
const PHOTO = randomBytes(600);
const SECRET = 'not for visitors';

let root: string;
let dist: string;
let server: ChildProcess;
let port: number;

/** server.mjs listens as soon as it is loaded, so it gets a process and a port of its own. */
function startServer(): Promise<number> {
  server = spawn(process.execPath, [resolve(__dirname, 'server.mjs')], {
    env: {
      ...process.env,
      PORT: '0',
      DIST_DIR: dist,
      // Nothing here asks for /api, and a mistake must not reach the real providers.
      PPV_BASE_URL: 'http://127.0.0.1:9/',
      STRMFREE_BASE_URL: 'http://127.0.0.1:9/',
    },
  });
  return new Promise((started, failed) => {
    let output = '';
    const read = (chunk: Buffer) => {
      output += chunk;
      const listening = output.match(/listening on :(\d+)/);
      if (listening) started(Number(listening[1]));
    };
    server.stdout?.on('data', read);
    server.stderr?.on('data', read);
    server.once('exit', code => failed(new Error(`server.mjs exited with ${code}:\n${output}`)));
  });
}

/** Sends the path as written and returns the bytes as received; fetch tidies up both. */
function get(path: string, acceptEncoding?: string) {
  return new Promise<{ status?: number; headers: http.IncomingHttpHeaders; body: Buffer }>((done, failed) => {
    const headers = acceptEncoding === undefined ? {} : { 'Accept-Encoding': acceptEncoding };
    http.get({ host: '127.0.0.1', port, path, headers, agent: false }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', failed);
  });
}

async function expectShell(path: string) {
  const res = await get(path);
  expect({ path, status: res.status, type: res.headers['content-type'], cache: res.headers['cache-control'] })
    .toEqual({ path, status: 200, type: 'text/html; charset=utf-8', cache: 'no-cache' });
  expect(res.body.toString()).toBe(SHELL);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'streamzone-server-'));
  dist = join(root, 'dist');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await Promise.all([
    writeFile(join(root, 'secret.txt'), SECRET),
    writeFile(join(root, 'secret'), SECRET),
    writeFile(join(dist, 'index.html'), SHELL),
    writeFile(join(dist, 'assets/index-abc123.js'), SCRIPT),
    writeFile(join(dist, 'manifest.webmanifest'), MANIFEST),
    writeFile(join(dist, 'sitemap.xml'), SITEMAP),
    writeFile(join(dist, 'photo.avif'), PHOTO),
    writeFile(join(dist, 'robots.txt'), 'User-agent: *\n'),
  ]);
  port = await startServer();
}, 30_000);

afterAll(async () => {
  server?.kill();
  await rm(root, { recursive: true, force: true });
});

describe('app addresses', () => {
  it('serves the app shell, revalidated on every visit', async () => {
    for (const path of ['/', '/index.html', '/all?q=final.js', '/today', '/multi-view', '/watch/ppv:123']) await expectShell(path);
    expect((await get('/')).headers['content-security-policy']).toContain("frame-src 'none'");
  });

  it('accepts addresses that are not valid percent-encoding', async () => {
    for (const path of ['/watch/100%', '/100%', '/all%', '/watch/%E0%A4%A', '/%ff']) await expectShell(path);
  });

  it('treats everything under /watch/ as a match, also an id that looks like a file', async () => {
    for (const path of ['/watch/some-match.js', '/watch/a/b.json', '/watch/robots.txt', '/watch/50%.css']) await expectShell(path);
  });

  it('never lets the shell be kept for an address under /assets/', async () => {
    for (const path of ['/assets/', '/assets/unknown', '/assets/100%']) await expectShell(path);
  });
});

describe('files', () => {
  it('keeps hashed assets for a year and other files for a day', async () => {
    const asset = await get('/assets/index-abc123.js');
    expect(asset.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    for (const path of ['/manifest.webmanifest', '/photo.avif', '/robots.txt', '/sitemap.xml']) {
      expect((await get(path)).headers['cache-control']).toBe('public, max-age=86400');
    }
  });

  it('names the type of the web app manifest and of AVIF images', async () => {
    expect((await get('/manifest.webmanifest')).headers['content-type']).toBe('application/manifest+json');
    expect((await get('/photo.avif')).headers['content-type']).toBe('image/avif');
  });

  it('answers 404 for a missing file, without letting that be kept', async () => {
    for (const path of ['/assets/index-old.js', '/missing.webmanifest', '/missing.avif']) {
      const res = await get(path);
      expect({ path, status: res.status, cache: res.headers['cache-control'] }).toEqual({ path, status: 404, cache: 'no-cache' });
    }
  });

  it('never leaves the dist directory', async () => {
    for (const path of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
      '/%2e%2e%2fsecret',
      '/..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd',
      '/assets/../../secret.txt',
      '/assets/..%2f..%2fsecret.txt',
      '/assets/%2e%2e%2f%2e%2e%2fsecret',
      '/watch/../../secret.txt',
      '/watch/..%2f..%2fsecret.txt',
      '/..%2fsecret.txt%',
      '/..%5csecret.txt',
      '/..%2fsecret.txt%00.js',
      `/${encodeURIComponent(join(root, 'secret.txt'))}`,
    ]) {
      const res = await get(path);
      const body = res.body.toString();
      expect([200, 403, 404], path).toContain(res.status);
      expect(res.status === 200 ? body === SHELL : !body.includes(SECRET), path).toBe(true);
    }
  });
});

describe('compression', () => {
  const asset = '/assets/index-abc123.js';

  it('sends Brotli or gzip when the client accepts it, and plain bytes otherwise', async () => {
    const answers = {
      br: await get(asset, 'gzip, deflate, br, zstd'),
      gzip: await get(asset, 'gzip, deflate'),
      withoutBrotli: await get(asset, 'br;q=0, gzip'),
      plain: await get(asset),
      refused: await get(asset, 'br;q=0, gzip;q=0'),
    };
    expect(answers.br.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(answers.br.body).toString()).toBe(SCRIPT);
    for (const res of [answers.gzip, answers.withoutBrotli]) {
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(gunzipSync(res.body).toString()).toBe(SCRIPT);
    }
    for (const res of [answers.plain, answers.refused]) {
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.body.toString()).toBe(SCRIPT);
    }
    for (const res of Object.values(answers)) {
      expect(res.headers.vary).toBe('Accept-Encoding');
      expect(res.headers['content-length']).toBe(String(res.body.length));
    }
  });

  it('covers pages, the manifest and XML', async () => {
    for (const [path, content] of [['/', SHELL], ['/watch/100%', SHELL], ['/manifest.webmanifest', MANIFEST], ['/sitemap.xml', SITEMAP]]) {
      const res = await get(path, 'br');
      expect(res.headers['content-encoding'], path).toBe('br');
      expect(brotliDecompressSync(res.body).toString()).toBe(content);
    }
  });

  it('leaves tiny files and images as they are', async () => {
    const tiny = await get('/robots.txt', 'gzip, br');
    expect(tiny.headers['content-encoding']).toBeUndefined();
    expect(tiny.headers.vary).toBe('Accept-Encoding');
    const photo = await get('/photo.avif', 'gzip, br');
    expect(photo.headers['content-encoding']).toBeUndefined();
    expect(photo.headers.vary).toBeUndefined();
    expect(photo.body.equals(PHOTO)).toBe(true);
  });

  it('serves a replaced file, not the copy compressed before', async () => {
    const file = join(dist, 'assets/late.css');
    for (const [index, css] of ['a { color: red }\n'.repeat(40), 'b { color: blue }\n'.repeat(40)].entries()) {
      await writeFile(file, css);
      await utimes(file, 1_700_000_000 + index, 1_700_000_000 + index);
      const res = await get('/assets/late.css', 'br');
      expect(brotliDecompressSync(res.body).toString()).toBe(css);
    }
  });
});
