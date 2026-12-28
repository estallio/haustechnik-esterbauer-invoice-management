import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadEnv } from '../src/env.ts';

const templates = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../templates',
);
const env = loadEnv({});

const hasTypst = (() => {
  try {
    execFileSync(env.TYPST_BIN, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasTypst) {
  const problem = `[pdf tests] '${env.TYPST_BIN}' not found in PATH (install Typst 0.15.x)`;
  // In CI a skipped layout test would look like a passed one.
  if (process.env.CI) throw new Error(problem);
  console.warn(`${problem}: render tests are skipped`);
}

const app = createApp(env);
const readJson = (name: string) =>
  JSON.parse(readFileSync(resolve(templates, name), 'utf8'));
const company = readJson('company.example.json');

const post = (
  body: BodyInit,
  headers: Record<string, string> = { 'Content-Type': 'application/json' },
) => app.request('/render', { method: 'POST', headers, body });

/** Page count from the /Count entry of the page tree (Typst writes an uncompressed page tree object). */
function pageCount(pdf: Buffer): number {
  const counts = [
    ...pdf
      .toString('latin1')
      .matchAll(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/g),
  ].map((m) => Number(m[1]));
  const alt = [
    ...pdf
      .toString('latin1')
      .matchAll(/\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages/g),
  ].map((m) => Number(m[1]));
  return Math.max(0, ...counts, ...alt);
}

describe('GET /health', () => {
  it('answers ok', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

describe('POST /render input handling (no Typst needed)', () => {
  it('400 for invalid JSON', async () => {
    const res = await post('{not json');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_json');
  });

  it('400 for a body without data/company', async () => {
    const res = await post(JSON.stringify({ foo: 1 }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_body');
  });

  it('413 for an oversized body', async () => {
    const small = createApp({ ...env, MAX_BODY_BYTES: 100 });
    const res = await small.request('/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: { positions: [], pad: 'x'.repeat(500) },
        company,
      }),
    });
    expect(res.status).toBe(413);
  });

  it('500 (not 422) when the Typst binary is missing', async () => {
    const broken = createApp({ ...env, TYPST_BIN: 'definitely-not-typst' });
    const res = await broken.request('/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: readJson('sample-v2.json'), company }),
    });
    expect(res.status).toBe(500);
  });
});

describe.skipIf(!hasTypst)('POST /render with Typst', () => {
  it.each([
    ['sample-v2.json', 3],
    ['sample-v2-firmenkunde.json', 4], // ohne Gruppen, Firmenkunde mit Betreff und UID
  ])('renders %s to a %i page PDF', async (file, pages) => {
    const res = await post(JSON.stringify({ data: readJson(file), company }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const pdf = Buffer.from(await res.arrayBuffer());
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pageCount(pdf)).toBe(pages);
  });

  it('422 with the Typst message when the template fails', async () => {
    // loose schema accepts this, the template cannot compute with a non-numeric tax rate
    const data = { ...readJson('sample-v2.json'), tax: 'viel' };
    const res = await post(JSON.stringify({ data, company }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe('template_error');
    expect(body.message).toMatch(/error/i);
  });

  it('422 when a position lacks required fields', async () => {
    const data = {
      ...readJson('sample-v2.json'),
      positions: [{ type: 'ITEM' }],
    };
    const res = await post(JSON.stringify({ data, company }));
    expect(res.status).toBe(422);
  });

  it('leaves no temp dirs behind', async () => {
    const { readdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const count = () =>
      readdirSync(tmpdir()).filter((f) => f.startsWith('hte-pdf-')).length;
    const before = count();
    await post(
      JSON.stringify({
        data: { ...readJson('sample-v2.json'), tax: 'x' },
        company,
      }),
    );
    expect(count()).toBe(before);
  });
});
