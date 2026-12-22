/**
 * Production server: static `dist/` + StreamFree/PPV BFFs + native HLS
 * proxy. Used by Docker instead of nginx-only (which cannot run the BFFs).
 *
 *   node embed-proxy/server.mjs
 *   PORT=8080 DIST_DIR=./dist node embed-proxy/server.mjs
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptsEncoding, compressedFile, MIN_COMPRESS_BYTES } from './compression.mjs';
import { tryHandleHlsRequest } from './hlsNative.mjs';
import { tryHandlePpvRequest } from './ppv.mjs';
import { tryHandleStrmfreeRequest } from './strmfree.mjs';
import {
  appSecurityHeaders,
  isStaticAssetPath,
} from './securityHeaders.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 80);
const DIST = path.resolve(process.env.DIST_DIR || path.join(__dirname, '..', 'dist'));

// A single failed HLS mint must never take down the whole container.
// (Attaching a listener disables Node's default "crash on unhandledRejection".)
process.on('unhandledRejection', reason => {
  console.warn('[unhandledRejection]', reason instanceof Error ? reason.stack || reason.message : reason);
});
process.on('uncaughtException', err => {
  console.error('[uncaughtException]', err?.stack || err);
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

const COMPRESSIBLE_TYPES = new Set([
  'text/html; charset=utf-8',
  'text/javascript; charset=utf-8',
  'text/css; charset=utf-8',
  'application/json',
  'application/manifest+json',
  'application/xml; charset=utf-8',
  'image/svg+xml',
  'text/plain; charset=utf-8',
]);

const SECURITY_HEADERS = appSecurityHeaders({});

async function send(res, status, type, body, extraHeaders = {}, headerSet = SECURITY_HEADERS) {
  const headers = {
    'Content-Type': type,
    // Asks for the current page on every visit. "no-store" would also keep it
    // out of the back/forward cache.
    'Cache-Control': 'no-cache',
    ...headerSet,
    ...extraHeaders,
  };
  if (COMPRESSIBLE_TYPES.has(type)) headers['Vary'] = 'Accept-Encoding';

  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  headers['Content-Length'] = buf.length;
  res.writeHead(status, headers);
  res.end(buf);
}

async function sendApp(req, res, status, type, body, extraHeaders = {}) {
  await send(res, status, type, body, extraHeaders, appSecurityHeaders(req));
}

function safeJoin(root, reqPath) {
  const decoded = decodeURIComponent(reqPath.split('?')[0]);
  const rootResolved = path.resolve(root);
  const joined = path.resolve(rootResolved, '.' + path.normalize('/' + decoded));
  const prefix = rootResolved.endsWith(path.sep) ? rootResolved : rootResolved + path.sep;
  if (joined !== rootResolved && !joined.startsWith(prefix)) return null;
  return joined;
}

/**
 * True for addresses that never name a file. The id in /watch/<id> can end in
 * ".js", and a stray "%" ("/watch/100%") makes a path that does not decode.
 */
function isAppAddress(pathname) {
  if (pathname === '/' || pathname.startsWith('/watch/')) return true;
  try {
    decodeURIComponent(pathname);
    return false;
  } catch {
    return true;
  }
}

async function serveStatic(req, res, url) {
  const reqPath = isAppAddress(url.pathname) ? '/index.html' : url.pathname;
  let filePath = safeJoin(DIST, reqPath);
  if (!filePath) {
    await sendApp(req, res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    return;
  }

  let st;
  try {
    st = await fs.stat(filePath);
    if (st.isDirectory()) {
      filePath = path.join(DIST, 'index.html');
      st = await fs.stat(filePath);
    }
  } catch {
    if (isStaticAssetPath(reqPath)) {
      await sendApp(req, res, 404, 'text/plain; charset=utf-8', 'Not found');
      return;
    }
    filePath = path.join(DIST, 'index.html');
    try {
      st = await fs.stat(filePath);
    } catch {
      await sendApp(req, res, 404, 'text/plain; charset=utf-8', 'Not found');
      return;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {};
  // Pages stay "no-cache", also when one answers an unknown address under /assets/.
  if (ext !== '.html') {
    if (reqPath.startsWith('/assets/')) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    } else if (isStaticAssetPath(reqPath)) {
      headers['Cache-Control'] = 'public, max-age=86400';
    }
  }

  const compressible = COMPRESSIBLE_TYPES.has(type) && st.size >= MIN_COMPRESS_BYTES;
  const encoding = compressible && ['br', 'gzip'].find(name => acceptsEncoding(req, name));
  if (encoding) headers['Content-Encoding'] = encoding;
  const body = encoding ? await compressedFile(filePath, st.mtimeMs, encoding) : await fs.readFile(filePath);
  await sendApp(req, res, 200, type, body, headers);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (await tryHandleHlsRequest(req, res)) {
      return;
    }

    if (await tryHandlePpvRequest(req, res)) {
      return;
    }

    if (await tryHandleStrmfreeRequest(req, res)) {
      return;
    }


    await serveStatic(req, res, url);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...appSecurityHeaders(req),
      });
      res.end(`Server error: ${err?.message || err}`);
    }
  }
});

server.listen(PORT, () => {
  // PORT=0 takes any free port, so report the one in use.
  console.log(`StreamZone listening on :${server.address().port} (dist=${DIST}, embed proxy on)`);
});
