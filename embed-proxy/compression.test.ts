import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptsEncoding, compressedFile } from './compression.mjs';

describe('acceptsEncoding', () => {
  const accepts = (header: string, encoding: string) => acceptsEncoding({ headers: { 'accept-encoding': header } }, encoding);

  it('finds an encoding in the list browsers send', () => {
    expect(accepts('gzip, deflate, br, zstd', 'br')).toBe(true);
    expect(accepts('GZIP;q=0.8,br;q=1.0', 'gzip')).toBe(true);
    expect(accepts('gzip, deflate', 'br')).toBe(false);
  });

  it('respects a client that rules an encoding out', () => {
    expect(accepts('br;q=0, gzip', 'br')).toBe(false);
    expect(accepts('gzip; q=0.000', 'gzip')).toBe(false);
    expect(accepts('gzip;q=0.001', 'gzip')).toBe(true);
  });

  it('does not take another name for the one asked about', () => {
    expect(accepts('x-gzip-custom, brotli', 'gzip')).toBe(false);
    expect(accepts('x-gzip-custom, brotli', 'br')).toBe(false);
  });

  it('reads a request without the header as plain only', () => {
    expect(acceptsEncoding({ headers: {} }, 'gzip')).toBe(false);
    expect(acceptsEncoding({}, 'gzip')).toBe(false);
  });
});

describe('compressedFile', () => {
  let dir: string;
  const css = 'a { color: red }\n'.repeat(100);

  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'streamzone-compress-')); });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('compresses a version of a file once, however many visitors ask', async () => {
    const file = join(dir, 'app.css');
    await writeFile(file, css);
    const [first, second] = await Promise.all([compressedFile(file, 1, 'br'), compressedFile(file, 1, 'br')]);
    expect(brotliDecompressSync(first).toString()).toBe(css);
    expect(second).toBe(first);
    expect(await compressedFile(file, 1, 'br')).toBe(first);
  });

  it('keeps encodings and versions of a file apart', async () => {
    const file = join(dir, 'page.css');
    await writeFile(file, css);
    expect(gunzipSync(await compressedFile(file, 1, 'gzip')).toString()).toBe(css);
    expect(brotliDecompressSync(await compressedFile(file, 1, 'br')).toString()).toBe(css);
    await writeFile(file, 'b { color: blue }');
    expect(gunzipSync(await compressedFile(file, 2, 'gzip')).toString()).toBe('b { color: blue }');
  });

  it('tries again after a file could not be read', async () => {
    const file = join(dir, 'late.css');
    await expect(compressedFile(file, 1, 'gzip')).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(file, css);
    expect(gunzipSync(await compressedFile(file, 1, 'gzip')).toString()).toBe(css);
  });
});
