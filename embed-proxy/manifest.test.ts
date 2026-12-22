import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRoute } from '../src/router';

const publicFile = (href: string) => resolve(__dirname, '../public', href.replace(/^\//, ''));
const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
const manifest = JSON.parse(readFileSync(publicFile('manifest.webmanifest'), 'utf8'));

/** Width, height and transparency, read from the PNG itself. */
function png(href: string) {
  const file = readFileSync(publicFile(href));
  const colourType = file[25];
  return {
    sizes: `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`,
    transparent: colourType === 4 || colourType === 6 || file.includes('tRNS'),
  };
}

describe('installing the app', () => {
  it('has every icon and manifest the page links to', () => {
    const links = [...html.matchAll(/<link rel="(icon|apple-touch-icon|manifest)" href="([^"]+)"/g)];
    expect(links.map(link => link[1]).sort()).toEqual(['apple-touch-icon', 'icon', 'manifest']);
    for (const [, , href] of links) expect(existsSync(publicFile(href)), href).toBe(true);
  });

  it('offers icons in the sizes it promises, plain and for Android to crop', () => {
    for (const icon of manifest.icons) expect(png(icon.src).sizes, icon.src).toBe(icon.sizes);
    const offered = manifest.icons.map((icon: { sizes: string; purpose: string }) => `${icon.purpose} ${icon.sizes}`);
    expect(offered).toEqual(expect.arrayContaining(['any 192x192', 'any 512x512', 'maskable 512x512']));
  });

  it('fills the icons that phones cut to shape themselves', () => {
    const cropped = manifest.icons.filter((icon: { purpose: string }) => icon.purpose === 'maskable');
    for (const { src } of cropped) expect(png(src).transparent, src).toBe(false);
    expect(png('/apple-touch-icon.png')).toEqual({ sizes: '180x180', transparent: false });
  });

  it('opens in a window of its own, in the name and colours of the site', () => {
    const colour = html.match(/<meta name="theme-color" content="([^"]+)"/)?.[1];
    expect(manifest).toMatchObject({
      name: 'StreamZone', short_name: 'StreamZone', lang: 'en', categories: ['sports', 'entertainment'],
      id: '/', scope: '/', display: 'standalone', theme_color: colour, background_color: colour,
    });
    expect(manifest.description).toBeTruthy();
  });

  it('starts on the live matches, with shortcuts to Today and Multi View', () => {
    const open = (href: string) => parseRoute(new URL(href, 'https://streamzone.test'));
    expect(open(manifest.start_url)).toMatchObject({ view: 'list', category: 'live' });
    expect(manifest.shortcuts.map((shortcut: { name: string; url: string }) => [shortcut.name, open(shortcut.url)]))
      .toMatchObject([['Today', { view: 'list', category: 'today' }], ['Multi View', { view: 'multiview' }]]);
  });
});
