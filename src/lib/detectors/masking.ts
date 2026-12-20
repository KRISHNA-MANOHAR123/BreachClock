import crypto from 'node:crypto';
import type { PiiDataType, SensitivityLevel } from './types.ts';

export function maskPiiValue(dataType: PiiDataType, raw: string): string {
  const trimmed = raw.trim();
  switch (dataType) {
    case 'AADHAAR_FORMAT': {
      const digits = trimmed.replace(/\D/g, '');
      return `XXXX XXXX ${digits.slice(-4)}`;
    }
    case 'PAN': {
      const clean = trimmed.toUpperCase();
      return `XXXXX**${clean.slice(-3)}`;
    }
    case 'INDIAN_MOBILE': {
      const digits = trimmed.replace(/\D/g, '');
      return `+91 XXXXXX${digits.slice(-4)}`;
    }
    case 'EMAIL': {
      const [local = '', domain = ''] = trimmed.split('@');
      const prefix = local.slice(0, Math.min(2, local.length));
      return `${prefix}***@${domain}`;
    }
    case 'IFSC': {
      const clean = trimmed.toUpperCase();
      return `${clean.slice(0, 5)}XXXX${clean.slice(-2)}`;
    }
    case 'BANK_ACCOUNT': {
      const digits = trimmed.replace(/\D/g, '');
      return `${'X'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
    }
    case 'UPI_ID': {
      const [handle = '', bank = ''] = trimmed.split('@');
      const prefix = handle.slice(0, Math.min(2, handle.length));
      return `${prefix}***@${bank}`;
    }
    case 'DOB': {
      const yearMatch = trimmed.match(/(19\d{2}|20\d{2})/);
      const year = yearMatch ? yearMatch[1] : 'XXXX';
      return `XX/XX/${year}`;
    }
  }
}

export function computeSaltedDedupHash(
  tenantSalt: string,
  dataType: PiiDataType,
  normalizedValue: string
): string {
  return crypto
    .createHmac('sha256', tenantSalt)
    .update(`${dataType}|${normalizedValue}`)
    .digest('hex');
}

export function getSensitivityForType(dataType: PiiDataType): SensitivityLevel {
  switch (dataType) {
    case 'AADHAAR_FORMAT':
    case 'PAN':
    case 'BANK_ACCOUNT':
      return 'CRITICAL';
    case 'UPI_ID':
    case 'DOB':
      return 'HIGH';
    case 'IFSC':
    case 'EMAIL':
      return 'MEDIUM';
    case 'INDIAN_MOBILE':
      return 'LOW';
  }
}
