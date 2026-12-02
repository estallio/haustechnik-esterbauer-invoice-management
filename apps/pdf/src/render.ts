import { execFile } from 'node:child_process';
import {
  copyFile,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export interface RenderOptions {
  templatesDir: string;
  typstBin: string;
  timeoutMs: number;
  /** Prefix of the temp dir (default `hte-pdf-`); tests use their own so parallel test files don't see each other's dirs. */
  tempPrefix?: string;
}

/** The template rejected the input (syntax/runtime error in Typst, e.g. missing fields). -> HTTP 422 */
export class TemplateError extends Error {
  override name = 'TemplateError';
}

/** Typst could not be run or took too long. -> HTTP 500 */
export class RenderFailure extends Error {
  override name = 'RenderFailure';
}

const TEMPLATE = 'invoice-v2.typ';

/**
 * Renders `invoice-v2.typ` with `data` and `company` and returns the PDF.
 *
 * The inputs are written to JSON files in a fresh temp dir and passed via `--input`. Typst only reads files below
 * its project root, so the template and its assets are linked into that temp dir and it becomes the root.
 * Fonts come exclusively from `<templatesDir>/fonts` (no system fonts), so output is identical on every machine.
 */
export async function renderPdf(
  data: unknown,
  company: unknown,
  opts: RenderOptions,
): Promise<Buffer> {
  const templates = resolve(opts.templatesDir);
  const dir = await mkdtemp(join(tmpdir(), opts.tempPrefix ?? 'hte-pdf-'));
  try {
    await writeFile(join(dir, 'data.json'), JSON.stringify(data));
    await writeFile(join(dir, 'company.json'), JSON.stringify(company));
    await copyFile(join(templates, TEMPLATE), join(dir, TEMPLATE));
    await symlink(join(templates, 'assets'), join(dir, 'assets'), 'dir');

    const args = [
      'compile',
      '--root',
      dir,
      '--ignore-system-fonts',
      '--font-path',
      join(templates, 'fonts'),
      '--input',
      'data=data.json',
      '--input',
      'company=company.json',
      join(dir, TEMPLATE),
      join(dir, 'out.pdf'),
    ];
    await new Promise<void>((resolveRun, reject) => {
      execFile(
        opts.typstBin,
        args,
        {
          timeout: opts.timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          env: { PATH: process.env.PATH },
        },
        (err, _stdout, stderr) => {
          if (!err) return resolveRun();
          const e = err as NodeJS.ErrnoException & {
            killed?: boolean;
            code?: number | string;
          };
          if (e.killed)
            return reject(
              new RenderFailure(`Typst timed out after ${opts.timeoutMs} ms`),
            );
          if (typeof e.code === 'number')
            return reject(new TemplateError(stderr.trim() || err.message));
          reject(
            new RenderFailure(
              `Could not run '${opts.typstBin}': ${err.message}`,
            ),
          );
        },
      );
    });
    return await readFile(join(dir, 'out.pdf'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
