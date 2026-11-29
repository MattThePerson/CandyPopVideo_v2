import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { VitePWA } from 'vite-plugin-pwa'
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

const DEV_PORT = 7125;

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    tailwindcss(), // before Svelte
    svelte(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        // Don't apply the navigation fallback to curated-site iframe paths —
        // those should hit Go's static handler and return the real HTML files.
        navigateFallbackDenylist: [/^\/curated-sites\//, /^\/embed\//],
      },
      manifest: {
        name: 'CandyPop Video',
        short_name: 'cpop vids',
        start_url: '/search',
        display: 'standalone',
        background_color: '#222222',
        theme_color: '#cc22bb',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
        ],
      },
      // lets you test installability with `npm run dev`
      devOptions: { enabled: true },
    }),
  ], /* plugins */
  build: {
    chunkSizeWarningLimit: 2000,
  },
  resolve: {
    alias: {
      '$lib': path.resolve('./src/lib'),
    },
  },
  server: {
    proxy: {
      '/api':            `http://localhost:${DEV_PORT}`,
      '/media':          `http://localhost:${DEV_PORT}`,
      '/embed':          `http://localhost:${DEV_PORT}`,
      '/static':         `http://localhost:${DEV_PORT}`,
      '/curated-sites':  `http://localhost:${DEV_PORT}`,
    },
  },
})
