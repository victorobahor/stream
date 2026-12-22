/** Compression for the static files and the API answers. */
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotli = promisify(zlib.brotliCompress);
export const gzip = promisify(zlib.gzip);

/** Smaller answers gain next to nothing. */
export const MIN_COMPRESS_BYTES = 256;

/**
 * 9 takes 0.1 to 0.3 s for the 400 kB hls.js chunk. 11 saves another 8 % but
 * would keep the first visitor waiting for well over a second.
 */
const BROTLI_QUALITY = 9;

/** True when the client lists `encoding` and does not rule it out with `q=0`. */
export function acceptsEncoding(req, encoding) {
  const header = String(req?.headers?.['accept-encoding'] || '').toLowerCase();
  return header.split(',').some(entry => {
    const [name, ...params] = entry.split(';').map(part => part.trim());
    return name === encoding && !params.some(param => /^q=0(\.0*)?$/.test(param));
  });
}

/** @type {Map<string, Promise<Buffer>>} */
const compressedFiles = new Map();

/**
 * A static file as `br` or `gzip`, compressed on the first request and then kept.
 * Nothing is evicted, so this is only for the few files in `dist`.
 * @returns {Promise<Buffer>}
 */
export function compressedFile(filePath, mtimeMs, encoding) {
  const key = `${encoding}:${mtimeMs}:${filePath}`;
  const hit = compressedFiles.get(key);
  if (hit) return hit;
  // Kept as a promise, so visitors who arrive meanwhile wait for the same run.
  const bytes = fs.readFile(filePath).then(raw => encoding === 'br'
    ? brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } })
    : gzip(raw));
  compressedFiles.set(key, bytes);
  bytes.catch(() => compressedFiles.delete(key));
  return bytes;
}
