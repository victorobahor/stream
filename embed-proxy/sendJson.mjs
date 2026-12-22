import { acceptsEncoding, gzip, MIN_COMPRESS_BYTES } from './compression.mjs';

/** Answer an API request, gzipped when that pays off. Resolves once the answer is sent. */
export async function sendJson(req, res, status, body) {
  const json = JSON.stringify(body);
  const compress = Buffer.byteLength(json) >= MIN_COMPRESS_BYTES && acceptsEncoding(req, 'gzip');
  const payload = compress ? await gzip(json) : json;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Accept-Encoding');
  if (compress) res.setHeader('Content-Encoding', 'gzip');
  res.end(payload);
}
