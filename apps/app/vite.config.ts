import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

// Dev server: proxies the REST API and MCP to the API (`pnpm --filter @hte/api dev:local`, default port 3300).
// Override with HTE_API_URL / HTE_AGENT_URL (environment or apps/app/.env.local).
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'HTE_'), ...process.env }
  const apiUrl = env.HTE_API_URL || 'http://localhost:3300'
  const proxy = { target: apiUrl, changeOrigin: false, xfwd: true }
  // The assistant (apps/agent, `pnpm dev:agent`): streamed chat, same origin so the session cookie is sent along;
  // `ws` for live speech-to-text (/agent/transcribe/realtime).
  const agentProxy = { target: env.HTE_AGENT_URL || 'http://localhost:3302', changeOrigin: false, xfwd: true, ws: true }
  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    build: {
      rolldownOptions: {
        output: {
          // Libraries in their own chunks (cached across app updates; keeps every chunk under Vite's 500 kB warning).
          codeSplitting: {
            groups: [
              { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
              { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/]/ },
              { name: 'radix', test: /node_modules[\\/](@radix-ui|radix-ui|@floating-ui|cmdk)[\\/]/ },
              { name: 'zod', test: /node_modules[\\/]zod[\\/]/ },
            ],
          },
        },
      },
    },
    server: {
      port: Number(env.HTE_APP_PORT || 5173),
      strictPort: true,
      proxy: { '/api': proxy, '/mcp': proxy, '/health': proxy, '/agent': agentProxy },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./vitest.setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      css: false,
      testTimeout: 15_000,
    },
  }
})
