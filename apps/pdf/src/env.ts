import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = dirname(fileURLToPath(import.meta.url));

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  /** Directory with invoice-v2.typ, assets/ and fonts/ */
  TEMPLATES_DIR: z.string().default(resolve(here, '../templates')),
  TYPST_BIN: z.string().default('typst'),
  /** Max. Typst run time per render. */
  RENDER_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  /** Max. request body size. */
  MAX_BODY_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(2 * 1024 * 1024),
  /** Max. parallel Typst processes; further requests wait. */
  MAX_CONCURRENT_RENDERS: z.coerce.number().int().positive().default(4),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  return EnvSchema.parse(source);
}
