import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { loadEnv } from './env.ts';

const env = loadEnv();
const app = createApp(env);

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`PDF service listening on http://localhost:${info.port}`);
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
