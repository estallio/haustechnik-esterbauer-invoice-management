import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { Env } from './env.ts';
import { RenderFailure, TemplateError, renderPdf } from './render.ts';

// TODO: validate with `TypstInputSchema` from `@hte/shared` (typst.ts) – the API already sends exactly that shape
// (`toTypstData`). Needs `@hte/shared` as dependency of apps/pdf (package.json, Dockerfile: copy packages/shared);
// invalid bodies then answer 400 instead of the Typst 422 (adjust the "template fails" tests). Until then the body
// is only checked loosely; the Typst template reports missing fields itself.
export const RenderBodySchema = z.object({
  data: z.looseObject({ positions: z.array(z.looseObject({})) }),
  company: z.looseObject({}),
});

/** Counting semaphore: at most `limit` Typst processes at once. */
function createLimiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export type AppEnv = Pick<
  Env,
  | 'TEMPLATES_DIR'
  | 'TYPST_BIN'
  | 'RENDER_TIMEOUT_MS'
  | 'MAX_BODY_BYTES'
  | 'MAX_CONCURRENT_RENDERS'
>;

export function createApp(env: AppEnv) {
  const app = new Hono();
  const limit = createLimiter(env.MAX_CONCURRENT_RENDERS);

  app.get('/health', (c) => c.json({ status: 'ok' }));

  app.post(
    '/render',
    bodyLimit({
      maxSize: env.MAX_BODY_BYTES,
      onError: (c) =>
        c.json(
          {
            error: 'payload_too_large',
            message: `Body exceeds ${env.MAX_BODY_BYTES} bytes`,
          },
          413,
        ),
    }),
    async (c) => {
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return c.json(
          { error: 'invalid_json', message: 'Request body is not valid JSON' },
          400,
        );
      }
      const parsed = RenderBodySchema.safeParse(json);
      if (!parsed.success) {
        return c.json(
          {
            error: 'invalid_body',
            message: 'Expected { data, company }',
            issues: parsed.error.issues,
          },
          400,
        );
      }

      try {
        const pdf = await limit(() =>
          renderPdf(parsed.data.data, parsed.data.company, {
            templatesDir: env.TEMPLATES_DIR,
            typstBin: env.TYPST_BIN,
            timeoutMs: env.RENDER_TIMEOUT_MS,
          }),
        );
        return c.body(new Uint8Array(pdf), 200, {
          'Content-Type': 'application/pdf',
          'Content-Length': String(pdf.length),
          'Cache-Control': 'no-store',
        });
      } catch (err) {
        if (err instanceof TemplateError)
          return c.json({ error: 'template_error', message: err.message }, 422);
        console.error('render failed', err);
        const message =
          err instanceof RenderFailure ? err.message : 'Internal error';
        return c.json({ error: 'render_failed', message }, 500);
      }
    },
  );

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'internal_error', message: 'Internal error' }, 500);
  });

  return app;
}
