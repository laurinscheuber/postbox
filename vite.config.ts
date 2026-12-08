import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CSP_HEADER =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none';";

function collectDistFiles(dir: string, rootDir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectDistFiles(full, rootDir));
    } else if (entry.isFile() && entry.name !== 'sw.js' && !entry.name.endsWith('.map')) {
      const rel = `/${path.relative(rootDir, full).split(path.sep).join('/')}`;
      out.push(rel);
    }
  }
  return out.sort();
}

function postboxOfflineSwPlugin(): Plugin {
  let outDir = path.resolve(__dirname, 'dist');
  return {
    name: 'postbox-offline-sw',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === '/sw.js') {
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none';",
          );
          res.setHeader('Service-Worker-Allowed', '/');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
        next();
      });
    },
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (!fs.existsSync(outDir)) return;
      const files = collectDistFiles(outDir, outDir);
      const hash = crypto.createHash('sha256');
      for (const rel of files) {
        const stat = fs.statSync(path.join(outDir, rel.slice(1)));
        hash.update(`${rel}:${stat.size}\n`);
      }
      const version = hash.digest('hex').slice(0, 12);
      const precacheList = ['/', ...files];

      const swSource = `/* Postbox Offline App-Shell Service Worker (same-origin static assets only) */
const CACHE_NAME = 'postbox-shell-${version}';
const PRECACHE_URLS = ${JSON.stringify(precacheList, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('postbox-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Strictly refuse to proxy or cache any cross-origin request
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});
`;
      fs.writeFileSync(path.join(outDir, 'sw.js'), swSource, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), postboxOfflineSwPlugin()],
  resolve: {
    alias: {
      fs: path.resolve(__dirname, 'src/shims/fs.ts'),
      'node:fs': path.resolve(__dirname, 'src/shims/fs.ts'),
      stream: path.resolve(__dirname, 'src/shims/stream.ts'),
      'node:stream': path.resolve(__dirname, 'src/shims/stream.ts'),
    },
  },
  server: {
    headers: {
      'Content-Security-Policy': CSP_HEADER,
    },
  },
  preview: {
    headers: {
      'Content-Security-Policy': CSP_HEADER,
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2023',
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    globals: false,
  },
});
