import { defineConfig } from 'vite';
import { embedProxyPlugin } from './embed-proxy/vitePlugin';

export default defineConfig(({ mode }) => ({
  plugins: [embedProxyPlugin()],
  build: {
    target: 'es2022',
    // Writes nested rules out in full, for browsers that stopped updating in 2023 or 2024, as on many TVs.
    cssTarget: ['chrome107', 'edge107', 'firefox104', 'safari16'],
    minify: 'esbuild',
    // Emitted alongside the build but not referenced by it, so production stack
    // traces stay readable without serving sources to every visitor.
    sourcemap: 'hidden',
    // No manualChunks: multiview reaches back into shared modules such as api,
    // so forcing it into a named chunk hoists those out of the entry and makes
    // the entry depend on multiview — the opposite of lazy. Rollup's default
    // splitting already emits one multiview chunk plus one for hls.js.
  },
  esbuild: {
    // `log()` decides at runtime, so without this every call site ships.
    drop: mode === 'production' ? ['console', 'debugger'] : [],
  },
  server: {
    port: 3000,
    open: true,
    headers: {
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https: data:; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'none'; connect-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'self'",
    },
  },
}));
