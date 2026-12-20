import { describe, expect, it } from 'vitest';
import {
  classifyCell,
  containsRawPii,
  verifyVerhoeff,
} from '../src/lib/detectors/index.ts';
import {
  DeterministicRng,
  evaluateDetectorBenchmark,
  generateInvalidVerhoeff12Digit,
  generateSyntheticAadhaarFormat,
  generateSyntheticPan,
} from '../src/lib/synthetic/index.ts';

describe('Verhoeff & Indian PII Detectors', () => {
  it('validates synthetic Aadhaar-format checksums and rejects corrupted digits', () => {
    const rng = new DeterministicRng(42);
    const valid = generateSyntheticAadhaarFormat(rng);
    const clean = valid.replace(/\s+/g, '');
    expect(verifyVerhoeff(clean)).toBe(true);

    const invalid = generateInvalidVerhoeff12Digit(rng).replace(/\s+/g, '');
    expect(verifyVerhoeff(invalid)).toBe(false);
  });

  it('normalizes Unicode NBSP and zero-width obfuscation in Aadhaar detection', () => {
    const rng = new DeterministicRng(99);
    const raw = generateSyntheticAadhaarFormat(rng).replace(/\s+/g, '');
    const obfuscated = `${raw.slice(0, 4)}\u00A0${raw.slice(4, 8)}\u200B${raw.slice(8)}`;
    const hit = classifyCell(obfuscated, 'aadhaar_uid', ['aadhaar_uid'], 'test-salt');
    expect(hit).not.toBeNull();
    expect(hit?.dataType).toBe('AADHAAR_FORMAT');
    expect(hit?.maskedSample).not.toContain(raw);
    expect(containsRawPii(obfuscated).hasPii).toBe(true);
  });

  it('detects PAN, IFSC, UPI, mobile, email, bank account, and DOB with context gating', () => {
    const rng = new DeterministicRng(123);
    const pan = generateSyntheticPan(rng);
    expect(classifyCell(pan, 'pan_no', ['pan_no'], 's')?.dataType).toBe('PAN');
    expect(classifyCell('HDFC0001234', 'ifsc', ['ifsc'], 's')?.dataType).toBe('IFSC');
    expect(classifyCell('HDFCO001234', 'ifsc', ['ifsc'], 's')).toBeNull();
    expect(classifyCell('priya@okhdfcbank', 'upi_id', ['upi_id'], 's')?.dataType).toBe('UPI_ID');
    expect(classifyCell('+91 9876543210', 'phone', ['phone'], 's')?.dataType).toBe('INDIAN_MOBILE');
    expect(classifyCell('demo@example.invalid', 'email', ['email'], 's')?.dataType).toBe('EMAIL');
    expect(classifyCell('12345678901234', 'bank_account_no', ['bank_account_no'], 's')?.dataType).toBe(
      'BANK_ACCOUNT'
    );
    expect(classifyCell('12345678901234', 'tracking_code', ['tracking_code'], 's')).toBeNull();
    expect(classifyCell('14/08/1995', 'date_of_birth', ['date_of_birth'], 's')?.dataType).toBe('DOB');
    expect(classifyCell('14/08/2025', 'invoice_date', ['invoice_date'], 's')).toBeNull();
  });

  it('containsRawPii ignores properly masked tokens and catches raw PAN/mobile/email', () => {
    expect(containsRawPii('XXXX-XXXX-1234').hasPii).toBe(false);
    expect(containsRawPii('AB*****4F').hasPii).toBe(false);
    expect(containsRawPii('Contact raw: priya.sharma@salon.in').hasPii).toBe(true);
    expect(containsRawPii('Call 9876543210 now').hasPii).toBe(true);
  });

  it('achieves >= 0.98 precision and recall on the synthetic labelled benchmark', () => {
    const report = evaluateDetectorBenchmark(40, 20270513);
    expect(report.totalSamples).toBeGreaterThanOrEqual(400);
    for (const metric of report.metrics) {
      expect(metric.precision, `${metric.dataType} precision`).toBeGreaterThanOrEqual(0.98);
      expect(metric.recall, `${metric.dataType} recall`).toBeGreaterThanOrEqual(0.98);
    }
  });
});
