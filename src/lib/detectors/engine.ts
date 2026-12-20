import { verifyVerhoeff } from './verhoeff.ts';
import { computeSaltedDedupHash, getSensitivityForType, maskPiiValue } from './masking.ts';
import type {
  CellClassification,
  ConfidenceLevel,
  DetectorFinding,
  PiiDataType,
  ScanResult,
  TableInput,
} from './types.ts';

const PAN_HOLDER_TYPES: Record<string, string> = {
  P: 'Individual',
  C: 'Company',
  H: 'Hindu Undivided Family (HUF)',
  F: 'Firm / LLP',
  A: 'Association of Persons (AOP)',
  T: 'Trust',
  B: 'Body of Individuals (BOI)',
  L: 'Local Authority',
  J: 'Artificial Juridical Person',
  G: 'Government',
  K: 'Krish / Judicial Entity',
};

const KNOWN_UPI_HANDLES = new Set([
  'upi',
  'ybl',
  'ibl',
  'axl',
  'okaxis',
  'okhdfcbank',
  'okicici',
  'oksbi',
  'paytm',
  'apl',
  'fbl',
  'sbi',
  'hdfcbank',
  'icici',
  'kotak',
  'axisbank',
  'indus',
  'pnb',
  'barodampay',
  'mahb',
  'cnrb',
  'aubank',
  'federal',
  'idfcbank',
  'rbl',
  'yesbank',
  'jio',
  'freecharge',
  'pingpay',
  'waaxis',
  'wahdfcbank',
  'waicici',
  'wasbi',
  'jupiteraxis',
  'postbank',
  'sliceaxis',
  'fam',
  'naviaxis',
]);

const HEADER_PATTERNS = {
  aadhaar: /(?<![a-zA-Z0-9])(aadhaar|aadhar|uidai|uid|kyc[\s_-]*id|ekyc)(?![a-zA-Z0-9])/i,
  pan: /(?<![a-zA-Z0-9])(pan|pan[\s_-]*(no|num|number|card|id)|tax[\s_-]*id)(?![a-zA-Z0-9])/i,
  mobile: /(?<![a-zA-Z0-9])(mobile|phone|mob|cell|whatsapp|contact[\s_-]*(no|num|number|phone)?|tel)(?![a-zA-Z0-9])/i,
  email: /(?<![a-zA-Z0-9])(email|e-?mail|mail[\s_-]*id)(?![a-zA-Z0-9])/i,
  ifsc: /(?<![a-zA-Z0-9])(ifsc|branch[\s_-]*code|neft|rtgs)(?![a-zA-Z0-9])/i,
  bankAccount: /(?<![a-zA-Z0-9])(bank|account|acct|a\/c|acc[\s_-]*(no|num|number)|beneficiary|payout|salary[\s_-]*acc)(?![a-zA-Z0-9])/i,
  upi: /(?<![a-zA-Z0-9])(upi|vpa|bhim|gpay|phonepe|paytm)(?![a-zA-Z0-9])/i,
  dob: /(?<![a-zA-Z0-9])(dob|d\.o\.b|date[\s_-]*of[\s_-]*birth|birth[\s_-]*date|birthdate|born)(?![a-zA-Z0-9])/i,
  nonPiiNumeric: /(?<![a-zA-Z0-9])(order|invoice|inv|sku|tracking|shipment|ticket|ref|serial|qty|amount|price|pin|zip|postal|barcode|txn)(?![a-zA-Z0-9])/i,
};

/** Normalize NBSP and invisible Unicode spaces so formatting obfuscation cannot evade checks. */
function normalizeUnicodeWhitespace(input: string): string {
  return input
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function isValidCalendarDate(day: number, month: number, year: number): boolean {
  if (year < 1900 || year > 2026 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseDobCandidate(raw: string): string | null {
  const trimmed = normalizeUnicodeWhitespace(raw).trim();
  const dmy = trimmed.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](19\d{2}|20\d{2})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (isValidCalendarDate(day, month, year)) {
      return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const ymd = trimmed.match(/^(19\d{2}|20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (isValidCalendarDate(day, month, year)) {
      return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  return null;
}

/**
 * Classifies a single cell value using deterministic format + checksum + column/table context rules.
 * Never returns the raw value.
 */
export function classifyCell(
  rawValue: string,
  header: string = '',
  allHeaders: string[] = [],
  tenantSalt: string = 'default-salt'
): CellClassification | null {
  const val = normalizeUnicodeWhitespace(rawValue).trim();
  if (!val || val.length > 256) {
    return null;
  }
  const hasBankColumnNearby = allHeaders.some((h) => HEADER_PATTERNS.bankAccount.test(h));

  // 1. PAN: 5 letters, 4 digits, 1 letter, 4th letter valid holder type
  if (
    /^[A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z]$/.test(val) ||
    (HEADER_PATTERNS.pan.test(header) &&
      /^[A-Za-z]{3}[ABCFGHLJPTKabcfghljptk][A-Za-z]\d{4}[A-Za-z]$/.test(val))
  ) {
    const upper = val.toUpperCase();
    const holderCode = upper[3];
    const holderType = PAN_HOLDER_TYPES[holderCode] ?? 'Registered Entity';
    const hasHeader = HEADER_PATTERNS.pan.test(header);
    return {
      dataType: 'PAN',
      confidence: hasHeader ? 'HIGH' : 'MEDIUM',
      reason: hasHeader
        ? `Matched 10-character PAN structure (4th char '${holderCode}' = ${holderType}) and column header '${header}'`
        : `Matched 10-character PAN structure (4th char '${holderCode}' = ${holderType})`,
      maskedSample: maskPiiValue('PAN', upper),
      dedupHash: computeSaltedDedupHash(tenantSalt, 'PAN', upper),
    };
  }

  // 2. IFSC: 4 letters, '0', 6 alphanumeric
  if (
    /^[A-Z]{4}0[A-Z0-9]{6}$/.test(val) &&
    (/\d/.test(val.slice(5)) || HEADER_PATTERNS.ifsc.test(header))
  ) {
    const upper = val.toUpperCase();
    const hasHeader = HEADER_PATTERNS.ifsc.test(header);
    const highConf = hasHeader || hasBankColumnNearby;
    return {
      dataType: 'IFSC',
      confidence: highConf ? 'HIGH' : 'MEDIUM',
      reason: hasHeader
        ? `Matched 11-character IFSC format (5th char '0') and column header '${header}'`
        : hasBankColumnNearby
          ? `Matched 11-character IFSC format with nearby bank account column`
          : `Matched 11-character IFSC format (4 bank letters + '0' + 6 branch chars)`,
      maskedSample: maskPiiValue('IFSC', upper),
      dedupHash: computeSaltedDedupHash(tenantSalt, 'IFSC', upper),
    };
  }

  // 3. Email vs UPI ID (both contain '@')
  if (val.includes('@') && !/\s/.test(val)) {
    const parts = val.split('@');
    if (parts.length === 2 && parts[0].length >= 2 && parts[1].length >= 2) {
      const [local, domain] = parts;
      if (domain.includes('.')) {
        if (
          /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,15}$/.test(val) &&
          !domain.includes('..')
        ) {
          const normalized = val.toLowerCase();
          const hasHeader = HEADER_PATTERNS.email.test(header);
          return {
            dataType: 'EMAIL',
            confidence: hasHeader ? 'HIGH' : 'MEDIUM',
            reason: hasHeader
              ? `Matched RFC email syntax and column header '${header}'`
              : `Matched valid email address syntax`,
            maskedSample: maskPiiValue('EMAIL', normalized),
            dedupHash: computeSaltedDedupHash(tenantSalt, 'EMAIL', normalized),
          };
        }
      } else {
        const handleLower = domain.toLowerCase();
        const hasHeader = HEADER_PATTERNS.upi.test(header);
        if (
          /^[A-Za-z0-9._-]{2,64}$/.test(local) &&
          /^[A-Za-z]{2,32}$/.test(domain) &&
          (KNOWN_UPI_HANDLES.has(handleLower) || hasHeader)
        ) {
          const normalized = val.toLowerCase();
          return {
            dataType: 'UPI_ID',
            confidence: KNOWN_UPI_HANDLES.has(handleLower) && hasHeader ? 'HIGH' : 'MEDIUM',
            reason: KNOWN_UPI_HANDLES.has(handleLower)
              ? `Matched UPI VPA format with recognized PSP handle '@${handleLower}'`
              : `Matched UPI VPA format in column '${header}'`,
            maskedSample: maskPiiValue('UPI_ID', normalized),
            dedupHash: computeSaltedDedupHash(tenantSalt, 'UPI_ID', normalized),
          };
        }
      }
    }
  }

  // 4. Explicit Indian Mobile
  const mobileExplicitMatch = val.match(/^(?:\+91[\s-]?|0)([6-9]\d{9})$/);
  const mobileBareMatch = val.match(/^([6-9]\d{9})$/);
  const mobile91Match = val.match(/^91[\s-]([6-9]\d{9})$/);
  if (
    mobileExplicitMatch ||
    mobile91Match ||
    (mobileBareMatch && !HEADER_PATTERNS.bankAccount.test(header))
  ) {
    const core10 = (mobileExplicitMatch?.[1] ?? mobile91Match?.[1] ?? mobileBareMatch?.[1])!;
    if (
      !mobileExplicitMatch &&
      !mobile91Match &&
      HEADER_PATTERNS.nonPiiNumeric.test(header) &&
      !HEADER_PATTERNS.mobile.test(header)
    ) {
      return null;
    }
    const hasMobileHeader = HEADER_PATTERNS.mobile.test(header);
    const conf: ConfidenceLevel = hasMobileHeader
      ? 'HIGH'
      : mobileExplicitMatch || mobile91Match
        ? 'MEDIUM'
        : 'LOW';
    return {
      dataType: 'INDIAN_MOBILE',
      confidence: conf,
      reason: hasMobileHeader
        ? `Matched 10-digit Indian mobile prefix (6–9) reinforced by column header '${header}'`
        : mobileExplicitMatch || mobile91Match
          ? `Matched +91/0 prefixed 10-digit Indian mobile number`
          : `Matched 10-digit Indian mobile prefix (6–9); standalone low-to-medium sensitivity`,
      maskedSample: maskPiiValue('INDIAN_MOBILE', core10),
      dedupHash: computeSaltedDedupHash(tenantSalt, 'INDIAN_MOBILE', core10),
    };
  }

  // 5. Aadhaar-format number: 12 digits starting 2-9 + Verhoeff checksum
  const aadhaarMatch = val.match(/^([2-9]\d{3})[\s-]?(\d{4})[\s-]?(\d{4})$/);
  if (aadhaarMatch && !HEADER_PATTERNS.bankAccount.test(header)) {
    const digits12 = `${aadhaarMatch[1]}${aadhaarMatch[2]}${aadhaarMatch[3]}`;
    const hasFormatting = /[\s-]/.test(val);
    const hasAadhaarHeader = HEADER_PATTERNS.aadhaar.test(header);
    const isOrderColumn = HEADER_PATTERNS.nonPiiNumeric.test(header) && !hasAadhaarHeader;
    if (!isOrderColumn && verifyVerhoeff(digits12)) {
      const conf: ConfidenceLevel = hasAadhaarHeader || hasFormatting ? 'HIGH' : 'MEDIUM';
      return {
        dataType: 'AADHAAR_FORMAT',
        confidence: conf,
        reason: hasAadhaarHeader
          ? `Matched 12-digit Aadhaar format (first digit 2–9), passed Verhoeff checksum, and matched header '${header}'`
          : `Matched 12-digit Aadhaar format (first digit 2–9) and passed Verhoeff checksum`,
        maskedSample: maskPiiValue('AADHAAR_FORMAT', digits12),
        dedupHash: computeSaltedDedupHash(tenantSalt, 'AADHAAR_FORMAT', digits12),
      };
    }
  }

  // 6. Bank Account: 9-18 digits, CONTEXT REQUIRED
  const bankDigitsMatch = val.match(/^(\d{9,18})$/);
  if (bankDigitsMatch && HEADER_PATTERNS.bankAccount.test(header)) {
    const digits = bankDigitsMatch[1];
    return {
      dataType: 'BANK_ACCOUNT',
      confidence:
        hasBankColumnNearby && allHeaders.some((h) => HEADER_PATTERNS.ifsc.test(h))
          ? 'HIGH'
          : 'MEDIUM',
      reason: `Matched ${digits.length}-digit bank account number with banking column header '${header}'`,
      maskedSample: maskPiiValue('BANK_ACCOUNT', digits),
      dedupHash: computeSaltedDedupHash(tenantSalt, 'BANK_ACCOUNT', digits),
    };
  }

  // 7. Date of Birth: valid calendar date, CONTEXT REQUIRED
  if (HEADER_PATTERNS.dob.test(header)) {
    const isoDob = parseDobCandidate(val);
    if (isoDob) {
      return {
        dataType: 'DOB',
        confidence: 'HIGH',
        reason: `Matched valid calendar birth date under DOB column header '${header}'`,
        maskedSample: maskPiiValue('DOB', isoDob),
        dedupHash: computeSaltedDedupHash(tenantSalt, 'DOB', isoDob),
      };
    }
  }

  return null;
}

/**
 * Scans tabular records (CSV/XLSX/JSON rows) and aggregates findings with coverage percentage.
 */
export function scanTable(input: TableInput, tenantSalt: string = 'default-salt'): ScanResult {
  const totalRows = input.rows.length;
  if (totalRows === 0) {
    return { findings: [], coveragePct: 100, unitsScanned: 0, totalUnits: 0 };
  }
  const maxRows =
    input.maxSampleRows && input.maxSampleRows > 0
      ? Math.min(totalRows, input.maxSampleRows)
      : totalRows;
  const sampledRows = input.rows.slice(0, maxRows);
  const coveragePct = Number(((sampledRows.length / totalRows) * 100).toFixed(2));
  const locPrefix = input.sheetOrFile ? `${input.sheetOrFile}` : 'table';

  interface Bucket {
    dataType: PiiDataType;
    location: string;
    count: number;
    maskedSample: string;
    dedupSet: Set<string>;
    confidence: ConfidenceLevel;
    reason: string;
  }

  const buckets = new Map<string, Bucket>();

  for (let r = 0; r < sampledRows.length; r++) {
    const row = sampledRows[r];
    for (let c = 0; c < row.length; c++) {
      const header = input.headers[c] ?? `col_${c + 1}`;
      const hit = classifyCell(String(row[c] ?? ''), header, input.headers, tenantSalt);
      if (!hit) continue;
      const key = `${hit.dataType}|${header}`;
      const existing = buckets.get(key);
      if (!existing) {
        buckets.set(key, {
          dataType: hit.dataType,
          location: `${locPrefix} > col:${header}`,
          count: 1,
          maskedSample: hit.maskedSample,
          dedupSet: new Set([hit.dedupHash]),
          confidence: hit.confidence,
          reason: hit.reason,
        });
      } else {
        existing.count += 1;
        existing.dedupSet.add(hit.dedupHash);
        if (hit.confidence === 'HIGH' && existing.confidence !== 'HIGH') {
          existing.confidence = 'HIGH';
          existing.reason = hit.reason;
        }
      }
    }
  }

  const findings: DetectorFinding[] = Array.from(buckets.values()).map((b) => ({
    dataType: b.dataType,
    sensitivity: getSensitivityForType(b.dataType),
    count: b.count,
    uniqueCount: b.dedupSet.size,
    location: b.location,
    maskedSample: b.maskedSample,
    dedupHashes: Array.from(b.dedupSet),
    confidence: b.confidence,
    reason: b.reason,
  }));

  return {
    findings,
    coveragePct,
    unitsScanned: sampledRows.length,
    totalUnits: totalRows,
  };
}

/**
 * Scans unstructured free text (DOCX/PDF/TXT/LLM output check) using context windows and checksums.
 * Never persists or returns raw PII values.
 */
export function scanText(
  text: string,
  tenantSalt: string = 'default-salt',
  options?: { locationLabel?: string; maxBytes?: number }
): ScanResult {
  const normalizedInput = normalizeUnicodeWhitespace(text);
  const totalBytes = Buffer.byteLength(normalizedInput, 'utf8');
  if (totalBytes === 0) {
    return { findings: [], coveragePct: 100, unitsScanned: 0, totalUnits: 0 };
  }
  let workingText = normalizedInput;
  if (options?.maxBytes && totalBytes > options.maxBytes) {
    workingText = Buffer.from(normalizedInput, 'utf8').subarray(0, options.maxBytes).toString('utf8');
  }
  const scannedBytes = Buffer.byteLength(workingText, 'utf8');
  const coveragePct = Number(((scannedBytes / totalBytes) * 100).toFixed(2));
  const loc = options?.locationLabel ?? 'document:body';

  interface Bucket {
    dataType: PiiDataType;
    count: number;
    maskedSample: string;
    dedupSet: Set<string>;
    confidence: ConfidenceLevel;
    reason: string;
  }

  const buckets = new Map<PiiDataType, Bucket>();
  const occupiedSpans: Array<[number, number]> = [];
  const isOverlapping = (start: number, end: number) =>
    occupiedSpans.some(([s, e]) => start < e && end > s);

  const record = (
    start: number,
    end: number,
    dataType: PiiDataType,
    normalized: string,
    rawForMask: string,
    confidence: ConfidenceLevel,
    reason: string
  ) => {
    if (isOverlapping(start, end)) return;
    occupiedSpans.push([start, end]);
    const hash = computeSaltedDedupHash(tenantSalt, dataType, normalized);
    const existing = buckets.get(dataType);
    if (!existing) {
      buckets.set(dataType, {
        dataType,
        count: 1,
        maskedSample: maskPiiValue(dataType, rawForMask),
        dedupSet: new Set([hash]),
        confidence,
        reason,
      });
    } else {
      existing.count += 1;
      existing.dedupSet.add(hash);
    }
  };

  // 1. PAN
  const panRe = /\b([A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z])\b/g;
  for (const m of workingText.matchAll(panRe)) {
    const val = m[1];
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 40), Math.min(workingText.length, start + val.length + 40));
    const hasCtx = HEADER_PATTERNS.pan.test(ctx);
    record(start, start + val.length, 'PAN', val, val, hasCtx ? 'HIGH' : 'MEDIUM', `Matched 10-character PAN format (holder '${val[3]}')`);
  }

  // 2. IFSC
  const ifscRe = /\b([A-Z]{4}0[A-Z0-9]{6})\b/g;
  for (const m of workingText.matchAll(ifscRe)) {
    const val = m[1];
    if (!/\d/.test(val.slice(5))) continue;
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 50), Math.min(workingText.length, start + val.length + 50));
    record(start, start + val.length, 'IFSC', val, val, HEADER_PATTERNS.ifsc.test(ctx) || HEADER_PATTERNS.bankAccount.test(ctx) ? 'HIGH' : 'MEDIUM', 'Matched 11-character IFSC code');
  }

  // 3. Email
  const emailRe = /\b([A-Za-z0-9._%+-]{2,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,15})\b/g;
  for (const m of workingText.matchAll(emailRe)) {
    const val = m[1];
    if (val.includes('..')) continue;
    const start = m.index!;
    record(start, start + val.length, 'EMAIL', val.toLowerCase(), val.toLowerCase(), 'MEDIUM', 'Matched email syntax in text');
  }

  // 4. UPI ID
  const upiRe = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._-]{2,64}@([A-Za-z]{2,32}))(?![A-Za-z0-9.-]*\.[A-Za-z])/g;
  for (const m of workingText.matchAll(upiRe)) {
    const full = m[1];
    const handle = m[2].toLowerCase();
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 40), Math.min(workingText.length, start + full.length + 40));
    if (KNOWN_UPI_HANDLES.has(handle) || HEADER_PATTERNS.upi.test(ctx)) {
      record(start, start + full.length, 'UPI_ID', full.toLowerCase(), full.toLowerCase(), 'MEDIUM', `Matched UPI VPA handle '@${handle}'`);
    }
  }

  // 5. Aadhaar-format (12 digits starting 2-9 + Verhoeff)
  const aadhaarRe = /(?<!\d)([2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4})(?!\d)/g;
  for (const m of workingText.matchAll(aadhaarRe)) {
    const raw = m[1];
    const digits = raw.replace(/\D/g, '');
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 45), Math.min(workingText.length, start + raw.length + 45));
    if (HEADER_PATTERNS.nonPiiNumeric.test(ctx) && !HEADER_PATTERNS.aadhaar.test(ctx)) continue;
    if (verifyVerhoeff(digits)) {
      const high = HEADER_PATTERNS.aadhaar.test(ctx) || /[\s-]/.test(raw);
      record(start, start + raw.length, 'AADHAAR_FORMAT', digits, digits, high ? 'HIGH' : 'MEDIUM', 'Matched 12-digit Aadhaar format and passed Verhoeff checksum');
    }
  }

  // 6. Indian Mobile
  const mobRe = /(?<!\d)((?:\+91[\s-]?|0)?([6-9]\d{9}))(?!\d)/g;
  for (const m of workingText.matchAll(mobRe)) {
    const full = m[1];
    const core10 = m[2];
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 45), Math.min(workingText.length, start + full.length + 45));
    const hasMobileCtx = HEADER_PATTERNS.mobile.test(ctx);
    const hasBankCtx = HEADER_PATTERNS.bankAccount.test(ctx) && !hasMobileCtx;
    if (hasBankCtx && !full.startsWith('+91')) continue;
    record(start, start + full.length, 'INDIAN_MOBILE', core10, core10, hasMobileCtx ? 'HIGH' : full.startsWith('+91') ? 'MEDIUM' : 'LOW', hasMobileCtx ? 'Matched Indian mobile number with nearby phone context' : 'Matched 10-digit Indian mobile number');
  }

  // 7. Bank Account (9-18 digits, CONTEXT REQUIRED)
  const bankRe = /(?<!\d)(\d{9,18})(?!\d)/g;
  for (const m of workingText.matchAll(bankRe)) {
    const digits = m[1];
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 60), Math.min(workingText.length, start + digits.length + 30));
    if (HEADER_PATTERNS.bankAccount.test(ctx)) {
      record(start, start + digits.length, 'BANK_ACCOUNT', digits, digits, 'MEDIUM', `Matched ${digits.length}-digit bank account number with nearby banking context`);
    }
  }

  // 8. Date of Birth (CONTEXT REQUIRED)
  const dobRe = /\b(\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{1,4})\b/g;
  for (const m of workingText.matchAll(dobRe)) {
    const raw = m[1];
    const start = m.index!;
    const ctx = workingText.slice(Math.max(0, start - 50), Math.min(workingText.length, start + raw.length + 25));
    if (HEADER_PATTERNS.dob.test(ctx)) {
      const iso = parseDobCandidate(raw);
      if (iso) {
        record(start, start + raw.length, 'DOB', iso, iso, 'HIGH', 'Matched valid birth date near DOB keyword');
      }
    }
  }

  const findings: DetectorFinding[] = Array.from(buckets.values()).map((b) => ({
    dataType: b.dataType,
    sensitivity: getSensitivityForType(b.dataType),
    count: b.count,
    uniqueCount: b.dedupSet.size,
    location: loc,
    maskedSample: b.maskedSample,
    dedupHashes: Array.from(b.dedupSet),
    confidence: b.confidence,
    reason: b.reason,
  }));

  return {
    findings,
    coveragePct,
    unitsScanned: scannedBytes,
    totalUnits: totalBytes,
  };
}

/**
 * Safety guard used by Ledger, Logger, and AI Draft Output Validator:
 * returns true if any raw unmasked PII token is detected in the given string.
 * Only ignores exact BreachClock-masked output formats so raw strings cannot bypass scanning.
 */
export function containsRawPii(text: string): { hasPii: boolean; matchedTypes: PiiDataType[] } {
  const scrubbedMasks = normalizeUnicodeWhitespace(text)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[UUID]')
    .replace(/\bXXXX XXXX \d{4}\b/g, '[MASKED]')
    .replace(/\bXXXXX\*\*[0-9]{2}[A-Z]\b/g, '[MASKED]')
    .replace(/\b[A-Z]{4}0XXXX[A-Z0-9]{2}\b/g, '[MASKED]')
    .replace(/\bX{4,14}\d{4}\b/g, '[MASKED]')
    .replace(/\+91 XXXXXX\d{4}\b/g, '[MASKED]')
    .replace(/\b[A-Za-z0-9]{1,2}\*{3}@[A-Za-z0-9.-]+/g, '[MASKED]')
    .replace(/\bXX\/XX\/(?:19\d{2}|20\d{2}|XXXX)\b/g, '[MASKED]');
  const res = scanText(scrubbedMasks, 'safety-check');
  return {
    hasPii: res.findings.length > 0,
    matchedTypes: res.findings.map((f) => f.dataType),
  };
}
