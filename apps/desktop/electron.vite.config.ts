import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Renderer Content-Security-Policy. Production allows no inline or remote
 * script, and no remote images/fonts (archived articles must not phone home).
 * Dev adds what Vite HMR + React Refresh need.
 */
const CSP_PROD = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');
const CSP_DEV = CSP_PROD.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace(
  "connect-src 'self'",
  "connect-src 'self' ws://localhost:* http://localhost:*"
);

function cspPlugin(): Plugin {
  let dev = false;
  return {
    name: 'foundry-csp',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    transformIndexHtml(html) {
      return html.replace('%FOUNDRY_CSP%', dev ? CSP_DEV : CSP_PROD);
    }
  };
}

export default defineConfig({
  main: {
    build: {
      // Only `dependencies` (the native better-sqlite3) stay external; the workspace packages
      // (@foundry/core, @foundry/mcp-server) and their pure-JS deps are bundled, so the packaged
      // app needs nothing from the monorepo.
      externalizeDeps: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          mcp: resolve(__dirname, 'src/main/mcp.ts')
        }
      }
    }
  },
  preload: {
    build: {
      // Sandboxed preloads must be a single CommonJS file that only requires 'electron'.
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react(), tailwindcss(), cspPlugin()],
    build: {
      // electron-vite leaves output unminified; minifying the renderer cuts it ~3x and speeds first paint.
      minify: true,
      rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } }
    }
  }
});
