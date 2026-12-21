/// <reference types="vitest" />
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';
import { devCspPreamble } from './src/build/devCsp';
import { PRECACHE_MAX_FILE_BYTES } from './src/build/precache';

function readWebPackageVersion(): string {
  try {
    const raw = readFileSync(path.resolve(import.meta.dirname, './package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Emits `dist/version.json` on every production build so `/api/instance/info`
 * and non-SW fallback update checks can detect new frontend deploys reliably
 * (even thin web deploys where the server version and git commit do not change).
 */
function emitVersionManifest(): Plugin {
  return {
    name: 'axon-version-manifest',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const hash = createHash('sha256');
      for (const fileName of Object.keys(bundle).sort()) {
        const entry = bundle[fileName];
        if (!entry) continue;
        hash.update(fileName);
        hash.update('\0');
        if (entry.type === 'chunk') {
          hash.update(entry.code);
        } else if (typeof entry.source === 'string') {
          hash.update(entry.source);
        } else {
          hash.update(entry.source);
        }
        hash.update('\0');
      }
      const buildId = hash.digest('hex').slice(0, 12);
      const manifest = {
        version: readWebPackageVersion(),
        buildId,
        builtAt: new Date().toISOString(),
      };
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });

      // Embed the buildId in index.html so SwAutoUpdate knows which bundle the
      // current page is already executing (preventing a redundant second reload
      // when F5 already fetched fresh HTML via NetworkFirst and the new SW
      // promotes in the background).
      const indexEntry = bundle['index.html'];
      if (indexEntry && indexEntry.type === 'asset' && typeof indexEntry.source === 'string') {
        const metaTag = `<meta name="axon-build-id" content="${buildId}" />`;
        if (indexEntry.source.includes('</head>')) {
          indexEntry.source = indexEntry.source.replace('</head>', `  ${metaTag}\n</head>`);
        }
      }
    },
  };
}

const NON_EN_LOCALE_RE = /[\\/]src[\\/]locales[\\/]([^\\/]+)[\\/]([^\\/]+)\.json$/;
const LAZY_SETTINGS_PANEL_RE =
  /[\\/]src[\\/]components[\\/]modals[\\/](?:settingsPanels|instanceSettingsPanels|spaceSettingsPanels)[\\/][^\\/]+\.tsx$/;

function classifyChunkFileName(facadeModuleId: string | null): string {
  if (facadeModuleId) {
    const localeMatch = NON_EN_LOCALE_RE.exec(facadeModuleId);
    if (localeMatch && localeMatch[1] !== 'en') {
      return `assets/locales/${localeMatch[1]}-${localeMatch[2]}-[hash].js`;
    }
    if (LAZY_SETTINGS_PANEL_RE.test(facadeModuleId)) {
      return 'assets/panels/[name]-[hash].js';
    }
  }
  return 'assets/[name]-[hash].js';
}

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        chunkFileNames: (chunkInfo) => classifyChunkFileName(chunkInfo.facadeModuleId),
        codeSplitting: {
          groups: [
            { name: 'vendor-livekit', test: /node_modules[\\/](?:livekit-client|@livekit)[\\/]/ },
            { name: 'vendor-react', test: /node_modules[\\/](?:react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
            { name: 'vendor-emoji', test: /node_modules[\\/](?:@emoji-mart|emoji-mart)[\\/]/ },
            { name: 'vendor-i18n', test: /node_modules[\\/](?:i18next|react-i18next)[\\/]/ },
            { name: 'vendor-markdown', test: /node_modules[\\/](?:react-markdown|remark-gfm|micromark|mdast|hast|unist|prism-react-renderer)[\\/]/ },
          ],
        },
      },
    },
  },
  plugins: [
    devCspPreamble(),
    react(),
    emitVersionManifest(),
    VitePWA({
      // 'prompt' keeps a new build waiting until SwAutoUpdate applies it, so an
      // update never reloads the page out from under a live voice session,
      // Watch Party, recording, or active transfer.
      registerType: 'prompt',
      includeAssets: ['icons/favicon-32.png', 'icons/favicon-16.png', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Axon',
        short_name: 'Axon',
        description: 'The self-hosted Discord and TeamSpeak alternative. HD voice, video, and screen share — open source and free (AGPL-3.0).',
        display: 'standalone',
        start_url: '/',
        theme_color: '#08080e',
        background_color: '#08080e',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Disable Workbox's Cache-First NavigationRoute and keep index.html out
        // of precache so a single F5 always fetches fresh HTML from the network
        // (and immediately loads new hashed JS/CSS chunks). Offline launches
        // fall back to the last good HTML stored in `axon-html-nav`.
        navigateFallback: null,
        runtimeCaching: [
          {
            // Keep API, WS, uploads, and desktop/server downloads out of SPA
            // HTML navigation caching so direct links never return HTML under
            // an installed PWA.
            urlPattern: ({ request, url }) => (
              request.mode === 'navigate'
              && ![/^\/api/, /^\/ws/, /^\/uploads/, /^\/desktop/].some((re) => re.test(url.pathname))
            ),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'axon-html-nav',
              networkTimeoutSeconds: 4,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 10 },
            },
          },
        ],
        // No skipWaiting: a new worker activates only on SwAutoUpdate's
        // SKIP_WAITING message. The one exception is replacing a worker from
        // before that flow, which public/sw-rollover.js handles.
        // clientsClaim only matters on the first install, where there is no
        // older worker to replace.
        importScripts: ['sw-rollover.js'],
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // CI fails when a precached file nears this limit; see src/build/precache.ts.
        maximumFileSizeToCacheInBytes: PRECACHE_MAX_FILE_BYTES,
        // Keep index.html (NetworkFirst navigation), on-demand locale/settings
        // chunks, and optional/live assets out of universal precache.
        globIgnores: [
          'index.html',
          '**/camera-effects/**',
          '**/mascot/*.mp4',
          '**/mascot/*.webm',
          '**/mascot/axo-mint-v2.bin',
          'assets/locales/**',
          'assets/panels/**',
          'version.json',
          '**/DesktopDownloadPanel*',
        ],
      },
    }),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.mts', '.json'],
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3005',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:3005',
        ws: true,
      },
    },
  },
});
