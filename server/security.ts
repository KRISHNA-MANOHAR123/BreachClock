import path from 'node:path';

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.csv',
  '.tsv',
  '.json',
  '.xlsx',
  '.docx',
  '.pdf',
  '.txt',
]);

/** Strip HTML tags, null bytes, and ASCII control characters from untrusted user text. */
export function sanitizePlainText(input: string, maxLen: number = 200): string {
  return input
    .replace(/\0/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export interface UploadValidationResult {
  ok: boolean;
  safeFilename?: string;
  extension?: string;
  reason?: string;
}

/**
 * Validates uploaded files against strict extension allowlist, disguised executable/script
 * magic bytes, HTML/SVG/XXE injection signatures, and container format signatures.
 */
export function validateUploadedFile(originalName: string, buffer: Buffer): UploadValidationResult {
  if (!originalName || typeof originalName !== 'string') {
    return { ok: false, reason: 'Invalid filename' };
  }
  const base = path.basename(originalName).replace(/[\0\\/:*?"<>|]/g, '_');
  const safeFilename = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  if (!safeFilename || safeFilename.startsWith('.')) {
    return { ok: false, reason: 'Invalid filename' };
  }

  const ext = path.extname(safeFilename).toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      reason: `Unsupported file type '${ext || 'none'}'. Allowed types: ${Array.from(ALLOWED_UPLOAD_EXTENSIONS).join(', ')}`,
    };
  }

  // Block dangerous double extensions like report.pdf.exe or data.csv.html
  const lower = safeFilename.toLowerCase();
  const dangerousSub = /\.(exe|dll|bat|cmd|sh|ps1|js|mjs|cjs|php|py|rb|html|htm|svg|xml|xlsm|docm|pptm)\./i;
  if (dangerousSub.test(lower)) {
    return { ok: false, reason: 'Suspicious double file extension rejected' };
  }

  if (!buffer || buffer.byteLength === 0) {
    return { ok: false, reason: 'Uploaded file is empty' };
  }

  // Block binary executables (PE/MZ, ELF, Mach-O, shell shebang)
  const head4 = buffer.subarray(0, 4);
  if (
    (head4[0] === 0x4d && head4[1] === 0x5a) || // MZ (Windows PE)
    (head4[0] === 0x7f && head4[1] === 0x45 && head4[2] === 0x4c && head4[3] === 0x46) || // ELF
    (head4[0] === 0xfe && head4[1] === 0xed && head4[2] === 0xfa) || // Mach-O
    (head4[0] === 0xcf && head4[1] === 0xfa && head4[2] === 0xed && head4[3] === 0xfe) || // Mach-O 64
    (head4[0] === 0x23 && head4[1] === 0x21) // #! script shebang
  ) {
    return { ok: false, reason: 'Executable or script binary content rejected' };
  }

  // Validate container magic bytes for binary document formats
  if (ext === '.xlsx' || ext === '.docx') {
    if (
      buffer.byteLength < 4 ||
      head4[0] !== 0x50 ||
      head4[1] !== 0x4b ||
      (head4[2] !== 0x03 && head4[2] !== 0x05 && head4[2] !== 0x07)
    ) {
      return { ok: false, reason: `File content does not match valid ${ext.toUpperCase()} archive signature` };
    }
    return { ok: true, safeFilename, extension: ext };
  }

  if (ext === '.pdf') {
    const pdfMagic = buffer.subarray(0, 5).toString('latin1');
    if (pdfMagic !== '%PDF-') {
      return { ok: false, reason: 'File content does not match valid PDF header (%PDF-)' };
    }
    return { ok: true, safeFilename, extension: ext };
  }

  // Text-based formats (.csv, .tsv, .json, .txt) must not contain raw null bytes or active HTML/SVG payloads
  if (buffer.includes(0x00)) {
    return { ok: false, reason: 'Binary null bytes are not allowed in text-based uploads' };
  }
  const sampleText = buffer.subarray(0, 4096).toString('utf8');
  if (/<!\s*(?:DOCTYPE\s+html|ENTITY)\b|<script\b|<svg\b/i.test(sampleText)) {
    return { ok: false, reason: 'Active HTML, SVG, or XML entity content rejected from text upload' };
  }

  return { ok: true, safeFilename, extension: ext };
}
