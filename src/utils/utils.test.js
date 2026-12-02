import { describe, expect, it } from 'vitest';

import {
  currencyFormat,
  currencyToNumber,
  isCurrency,
  isNumber,
  textToNumber,
} from './numberUtils';
import { formatDateUnix, parseUnixFromString } from './timeUtils';
import { denormalizeDocument, normalizeDocument } from './documentUtils';
import { legacyRxdbDump } from '../test/fixtures/legacyDocuments';

describe('numberUtils', () => {
  it('formats and parses currency (de-AT)', () => {
    expect(currencyFormat(1234567.891, true)).toBe('1.234.567,89 €');
    expect(currencyToNumber('1.234,50 €')).toBe(1234.5);
    expect(isCurrency('10.000,5 €')).toBe(true);
    expect(isNumber('3,5')).toBe(true);
    expect(isNumber('abc')).toBe(false);
    expect(textToNumber('3,5')).toBe(3.5);
  });
});

describe('timeUtils', () => {
  it('formats and parses dates as DD.MM.YYYY', () => {
    const unix = parseUnixFromString('24.12.2026');
    expect(formatDateUnix(unix)).toBe('24.12.2026');
    expect(formatDateUnix(parseUnixFromString('1.2.2026'))).toBe('01.02.2026');
  });
});

describe('documentUtils', () => {
  it('normalizes and denormalizes documents without loss', () => {
    const doc = legacyRxdbDump.docs[0];
    const normalized = normalizeDocument(doc);
    expect(normalized.name).toBe('Max Mustermann');
    expect(normalized.alternatives).toHaveLength(1);

    const back = denormalizeDocument(normalized);
    expect(back.customer).toEqual(doc.customer);
    expect(back.positions.map((p) => p.id)).toEqual(
      doc.positions.map((p) => p.id),
    );
    expect(back.positions[1].alternatives[0].title).toBe('Gasbrennwerttherme');
  });
});
