import AdmZip from 'adm-zip';
import { parse as parseCsv } from 'csv-parse/sync';
import { classifyCell, type TableInput } from '../detectors/index.ts';

export type ExtractionStatus = 'ok' | 'partial' | 'unsupported';

export interface ExtractedContent {
  kind: 'tables' | 'text';
  tables?: TableInput[];
  text?: string;
  extractionStatus: ExtractionStatus;
  warnings: string[];
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function colRefToIndex(cellRef: string): number {
  const letters = cellRef.replace(/\d+/g, '');
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_BYTES = 15 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 100;

function assertSafeZipArchive(zip: AdmZip): AdmZip.IZipEntry[] {
  const entries = zip.getEntries();
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Invalid archive: exceeds maximum entry count (${MAX_ZIP_ENTRIES})`);
  }
  let totalDeclared = 0;
  for (const entry of entries) {
    const name = entry.entryName ?? '';
    if (name.startsWith('/') || name.includes('..') || name.includes('\\') || name.includes('\0')) {
      throw new Error('Invalid archive: unsafe entry path detected');
    }
    const declaredSize = entry.header?.size ?? 0;
    const compressedSize = entry.header?.compressedSize ?? 0;
    if (declaredSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error('Invalid archive: entry exceeds maximum uncompressed size');
    }
    totalDeclared += declaredSize;
    if (totalDeclared > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('Invalid archive: total uncompressed size exceeds budget');
    }
    if (declaredSize > 64 * 1024 && compressedSize > 0 && declaredSize / compressedSize > MAX_COMPRESSION_RATIO) {
      throw new Error('Invalid archive: suspicious compression ratio detected');
    }
  }
  return entries;
}

/**
 * Safely inflates a single ZIP entry enforcing actual inflated byte size, compression ratio,
 * and XML DTD/ENTITY rejection (defending against forged ZIP headers and zip bombs).
 */
function safeEntryText(entry: AdmZip.IZipEntry, totalInflatedSoFar: { bytes: number }): string {
  const declared = entry.header?.size ?? 0;
  if (declared > MAX_ZIP_ENTRY_BYTES) {
    throw new Error('Invalid archive: entry too large');
  }
  const buf = entry.getData();
  if (buf.byteLength > MAX_ZIP_ENTRY_BYTES) {
    throw new Error('Invalid archive: actual inflated entry exceeds maximum size');
  }
  totalInflatedSoFar.bytes += buf.byteLength;
  if (totalInflatedSoFar.bytes > MAX_ZIP_TOTAL_BYTES) {
    throw new Error('Invalid archive: total inflated content exceeds budget');
  }
  const compressed = entry.header?.compressedSize ?? 0;
  if (buf.byteLength > 64 * 1024 && compressed > 0 && buf.byteLength / compressed > MAX_COMPRESSION_RATIO) {
    throw new Error('Invalid archive: actual compression ratio exceeds safety threshold');
  }
  const xml = buf.toString('utf8');
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error('Invalid OOXML document: DTD or XML entity declarations are rejected');
  }
  return xml;
}

function extractXlsxTables(buffer: Buffer, filename: string): ExtractedContent {
  const zip = new AdmZip(buffer);
  const entries = assertSafeZipArchive(zip);
  const totalInflated = { bytes: 0 };
  const sharedStrings: string[] = [];
  const sharedEntry = zip.getEntry('xl/sharedStrings.xml');
  if (sharedEntry) {
    const xml = safeEntryText(sharedEntry, totalInflated);
    for (const si of xml.matchAll(/<si[\s>][\s\S]*?<\/si>/g)) {
      const texts = Array.from(si[0].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) =>
        decodeXmlEntities(m[1])
      );
      sharedStrings.push(texts.join(''));
    }
  }

  const tables: TableInput[] = [];
  for (const entry of entries) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/i.test(entry.entryName)) continue;
    const sheetLabel = entry.entryName.replace('xl/worksheets/', '').replace('.xml', '');
    const xml = safeEntryText(entry, totalInflated);
    const parsedRows: string[][] = [];
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowXml = rowMatch[1];
      const rowArr: string[] = [];
      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2];
        const refMatch = attrs.match(/\br="([A-Z]+\d+)"/);
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowArr.length;
        const cellType = typeMatch ? typeMatch[1] : '';
        let cellVal = '';
        if (cellType === 'inlineStr') {
          const tMatches = Array.from(inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) =>
            decodeXmlEntities(m[1])
          );
          cellVal = tMatches.join('');
        } else if (cellType === 's') {
          const vMatch = inner.match(/<v>(\d+)<\/v>/);
          if (vMatch) {
            cellVal = sharedStrings[Number(vMatch[1])] ?? '';
          }
        } else {
          const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
          cellVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        }
        while (rowArr.length <= colIdx) rowArr.push('');
        rowArr[colIdx] = cellVal;
      }
      if (rowArr.some((c) => c.trim() !== '')) {
        parsedRows.push(rowArr);
      }
    }
    if (parsedRows.length > 0) {
      tables.push({
        headers: parsedRows[0],
        rows: parsedRows.slice(1),
        sheetOrFile: `${filename}#${sheetLabel}`,
      });
    }
  }
  return { kind: 'tables', tables, extractionStatus: 'ok', warnings: [] };
}

function extractDocxText(buffer: Buffer): ExtractedContent {
  const zip = new AdmZip(buffer);
  assertSafeZipArchive(zip);
  const totalInflated = { bytes: 0 };
  const docEntry = zip.getEntry('word/document.xml');
  if (!docEntry) {
    return {
      kind: 'text',
      text: '',
      extractionStatus: 'partial',
      warnings: ['DOCX archive missing word/document.xml'],
    };
  }
  const xml = safeEntryText(docEntry, totalInflated);
  const paragraphs: string[] = [];
  for (const pMatch of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const runs = Array.from(pMatch[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)).map((m) =>
      decodeXmlEntities(m[1])
    );
    if (runs.length > 0) paragraphs.push(runs.join(''));
  }
  return { kind: 'text', text: paragraphs.join('\n'), extractionStatus: 'ok', warnings: [] };
}

function extractPdfText(buffer: Buffer): ExtractedContent {
  const latin = buffer.toString('latin1');
  const hasFlateStream = /\/Filter\s*\/FlateDecode/i.test(latin);
  const literals = Array.from(latin.matchAll(/\(([^()\\]{2,300})\)\s*Tj/g)).map((m) => m[1]);
  if (literals.length > 0) {
    const warnings = hasFlateStream
      ? ['PDF contains compressed FlateDecode streams; only uncompressed text literals were scanned (install a dedicated PDF parser/OCR sidecar for full coverage).']
      : [];
    return {
      kind: 'text',
      text: literals.join(' '),
      extractionStatus: hasFlateStream ? 'partial' : 'ok',
      warnings,
    };
  }
  if (hasFlateStream || !latin.startsWith('%PDF-')) {
    return {
      kind: 'text',
      text: '',
      extractionStatus: hasFlateStream ? 'unsupported' : 'partial',
      warnings: [
        hasFlateStream
          ? 'PDF uses compressed streams (FlateDecode) which are not decoded by the built-in lightweight extractor; manual review or OCR/PDF parser required.'
          : 'Unrecognized PDF text structure; no reliable text extracted.',
      ],
    };
  }
  return {
    kind: 'text',
    text: buffer.toString('utf8').replace(/[^\x20-\x7E\r\n\t]/g, ' '),
    extractionStatus: 'partial',
    warnings: ['PDF fallback ASCII scan used; coverage may be incomplete for complex layouts or images.'],
  };
}

export function extractFileContent(filename: string, buffer: Buffer): ExtractedContent {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const delimiter = lower.endsWith('.tsv') ? '\t' : ',';
    const text = buffer.toString('utf8');
    const records = parseCsv(text, {
      delimiter,
      relax_column_count: true,
      skip_empty_lines: true,
      trim: true,
    }) as string[][];
    if (records.length === 0) {
      return { kind: 'tables', tables: [], extractionStatus: 'ok', warnings: [] };
    }
    return {
      kind: 'tables',
      tables: [
        {
          headers: records[0],
          rows: records.slice(1),
          sheetOrFile: filename,
        },
      ],
      extractionStatus: 'ok',
      warnings: [],
    };
  }
  if (lower.endsWith('.xlsx')) {
    return extractXlsxTables(buffer, filename);
  }
  if (lower.endsWith('.docx')) {
    return extractDocxText(buffer);
  }
  if (lower.endsWith('.pdf')) {
    return extractPdfText(buffer);
  }
  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(buffer.toString('utf8'));
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        typeof parsed[0] === 'object' &&
        parsed[0] !== null
      ) {
        const headers = Array.from(
          new Set(
            parsed.flatMap((row) =>
              typeof row === 'object' && row ? Object.keys(row) : []
            )
          )
        );
        const rows = parsed.map((row) =>
          headers.map((h) => String((row as Record<string, unknown>)?.[h] ?? ''))
        );
        return {
          kind: 'tables',
          tables: [{ headers, rows, sheetOrFile: filename }],
          extractionStatus: 'ok',
          warnings: [],
        };
      }
      return {
        kind: 'text',
        text: buffer.toString('utf8'),
        extractionStatus: 'ok',
        warnings: [],
      };
    } catch {
      return {
        kind: 'text',
        text: buffer.toString('utf8'),
        extractionStatus: 'partial',
        warnings: ['Invalid JSON syntax; scanned as raw text fallback.'],
      };
    }
  }
  return {
    kind: 'text',
    text: buffer.toString('utf8'),
    extractionStatus: 'ok',
    warnings: [],
  };
}

/**
 * Executes privacy-preserving row erasure on connected CSV/JSON buffers by matching salted dedupHash
 * so raw PII never has to be stored in the requests database table.
 * Reports honestly when a file format (e.g. XLSX/DOCX/PDF) requires manual erasure.
 */
export function eraseMatchingRecordsFromBuffer(params: {
  filename: string;
  buffer: Buffer;
  targetDedupHash: string;
  tenantSalt: string;
}): {
  updatedBuffer: Buffer;
  rowsBefore: number;
  rowsAfter: number;
  removedCount: number;
  supported: boolean;
  warning?: string;
} {
  const lower = params.filename.toLowerCase();
  if (lower.endsWith('.csv')) {
    const records = parseCsv(params.buffer.toString('utf8'), {
      relax_column_count: true,
      skip_empty_lines: true,
    }) as string[][];
    if (records.length <= 1) {
      return {
        updatedBuffer: params.buffer,
        rowsBefore: 0,
        rowsAfter: 0,
        removedCount: 0,
        supported: true,
      };
    }
    const headers = records[0];
    const dataRows = records.slice(1);
    const keptRows = dataRows.filter((row) => {
      for (let i = 0; i < row.length; i++) {
        const hit = classifyCell(String(row[i] ?? ''), headers[i] ?? '', headers, params.tenantSalt);
        if (hit && hit.dedupHash === params.targetDedupHash) {
          return false;
        }
      }
      return true;
    });
    const serializeCell = (c: string) => (/[,"\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
    const csvOut = [headers, ...keptRows].map((r) => r.map(serializeCell).join(',')).join('\n');
    return {
      updatedBuffer: Buffer.from(csvOut, 'utf8'),
      rowsBefore: dataRows.length,
      rowsAfter: keptRows.length,
      removedCount: dataRows.length - keptRows.length,
      supported: true,
    };
  }
  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(params.buffer.toString('utf8'));
      if (Array.isArray(parsed)) {
        const before = parsed.length;
        const kept = parsed.filter((item) => {
          if (!item || typeof item !== 'object') return true;
          const headers = Object.keys(item);
          for (const h of headers) {
            const hit = classifyCell(
              String((item as Record<string, unknown>)[h] ?? ''),
              h,
              headers,
              params.tenantSalt
            );
            if (hit && hit.dedupHash === params.targetDedupHash) return false;
          }
          return true;
        });
        return {
          updatedBuffer: Buffer.from(JSON.stringify(kept, null, 2), 'utf8'),
          rowsBefore: before,
          rowsAfter: kept.length,
          removedCount: before - kept.length,
          supported: true,
        };
      }
      return {
        updatedBuffer: params.buffer,
        rowsBefore: 0,
        rowsAfter: 0,
        removedCount: 0,
        supported: false,
        warning: `Non-array JSON file '${params.filename}' requires manual erasure review`,
      };
    } catch {
      return {
        updatedBuffer: params.buffer,
        rowsBefore: 0,
        rowsAfter: 0,
        removedCount: 0,
        supported: false,
        warning: `Invalid JSON file '${params.filename}' could not be automatically erased`,
      };
    }
  }
  return {
    updatedBuffer: params.buffer,
    rowsBefore: 0,
    rowsAfter: 0,
    removedCount: 0,
    supported: false,
    warning: `Automated row erasure is not yet supported for '${params.filename}' (CSV and JSON arrays only); manual removal required.`,
  };
}
