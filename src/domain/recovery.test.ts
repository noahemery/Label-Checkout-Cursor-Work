import { describe, expect, it } from 'vitest';
import {
  RECOVERY_ALPHABET,
  generateRecoveryCode,
  newRecoveryRecord,
  normalizeRecoveryCode,
  parseRecoveryMap,
  verifyRecoveryCode,
  withoutRecord,
} from './recovery';

describe('generateRecoveryCode', () => {
  it('is three dash-separated groups of four unambiguous symbols', () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    for (const ch of code.replace(/-/g, '')) expect(RECOVERY_ALPHABET).toContain(ch);
    expect(code).not.toMatch(/[01OIL]/);
  });

  it('skips random bytes that would bias the alphabet', () => {
    // 240 is past the last full multiple of 30, so it must be thrown away.
    let calls = 0;
    const code = generateRecoveryCode((bytes) => {
      calls++;
      bytes.fill(calls === 1 ? 240 : 0);
      return bytes;
    });
    expect(code).toBe('2222-2222-2222');
    expect(calls).toBe(2);
  });

  it('does not repeat', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateRecoveryCode()));
    expect(codes.size).toBe(50);
  });
});

describe('normalizeRecoveryCode', () => {
  it('ignores case, spaces and dashes', () => {
    expect(normalizeRecoveryCode(' 7kqm 2xrd-9pmc ')).toBe('7KQM2XRD9PMC');
  });
});

describe('verifyRecoveryCode', () => {
  it('accepts the issued code however it is typed', async () => {
    const record = await newRecoveryRecord('7KQM-2XRD-9PMC');
    expect(await verifyRecoveryCode(record, '7kqm2xrd9pmc')).toBe(true);
  });

  it('rejects a different code', async () => {
    const record = await newRecoveryRecord('7KQM-2XRD-9PMC');
    expect(await verifyRecoveryCode(record, '7KQM-2XRD-9PMD')).toBe(false);
  });

  it('rejects when the admin has no code', async () => {
    expect(await verifyRecoveryCode(undefined, '7KQM-2XRD-9PMC')).toBe(false);
  });

  it('never stores the code itself', async () => {
    const record = await newRecoveryRecord('7KQM-2XRD-9PMC');
    expect(JSON.stringify(record)).not.toContain('7KQM');
  });

  it('salts each record, so the same code hashes differently', async () => {
    const a = await newRecoveryRecord('7KQM-2XRD-9PMC');
    const b = await newRecoveryRecord('7KQM-2XRD-9PMC');
    expect(a.hash).not.toBe(b.hash);
  });
});

describe('parseRecoveryMap', () => {
  it('reads a stored map', async () => {
    const rec = await newRecoveryRecord('7KQM-2XRD-9PMC');
    expect(parseRecoveryMap(JSON.stringify({ op1: rec }))).toEqual({ op1: rec });
  });

  it('treats missing or damaged settings as no codes', () => {
    expect(parseRecoveryMap(null)).toEqual({});
    expect(parseRecoveryMap('not json')).toEqual({});
    expect(parseRecoveryMap('[1,2]')).toEqual({});
    expect(parseRecoveryMap('{"op1":{"salt":1}}')).toEqual({});
  });
});

describe('withoutRecord — spending a code', () => {
  it('removes only that admin', async () => {
    const rec = await newRecoveryRecord('7KQM-2XRD-9PMC');
    expect(withoutRecord({ a: rec, b: rec }, 'a')).toEqual({ b: rec });
  });
});
